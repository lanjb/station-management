'use strict';
/**
 * PC 端多页签自检（无需浏览器）
 * 运行：node tests/tabs.test.js
 *
 * 查什么：
 *   1. 点左侧功能 = 新开页签，不覆盖当前页；重复点同一功能只切不重开
 *   2. 页签 HTML：当前页高亮、工作台不可关闭、其余带关闭按钮
 *   3. 关闭当前页后激活相邻页签；工作台关不掉；关闭其他只留工作台 + 当前
 *   4. 越权页签在切换身份时被摘掉，不留点进去就报无权访问的空壳
 *   5. 页签落盘 / 恢复：刷新后还在，越权项在恢复时滤掉
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = path.resolve(__dirname, '../index.html');
const html = fs.readFileSync(FILE, 'utf8');
const code = html.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/\/\* 启动 \*\/[\s\S]*$/, '');

function makeEl() {
  return {
    innerHTML: '', textContent: '', value: '', scrollTop: 0, style: {}, dataset: {}, children: [], onclick: null,
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    appendChild(n) { this.children.push(n); }, remove() {}, setAttribute() {}, focus() {},
    querySelector() { return makeEl(); }, querySelectorAll() { return []; },
    addEventListener() {}, closest() { return null; }
  };
}
const cache = {};
const cached = sel => (cache[sel] = cache[sel] || makeEl());
global.document = {
  querySelector: sel => cached(sel),
  getElementById: id => cached('#' + id),
  createElement: () => makeEl(),
  addEventListener() {},
  body: { dataset: {} },
  hidden: false
};
global.window = { addEventListener() {}, scrollTo() {} };
global.location = { hash: '', protocol: 'http:', search: '', href: 'http://x/' };
const store = {};
global.localStorage = {
  getItem: k => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: k => { delete store[k]; }
};
try { Object.defineProperty(global, 'navigator', { value: { userAgent: 'node' }, configurable: true }); } catch (e) {}
global.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve({ ok: false }) });
global.setTimeout = fn => { try { fn && fn(); } catch (e) {} return 0; };

const runnable = code + '\n;globalThis.__T = { S, go, render, renderTabs, closeTab, closeOtherTabs, pruneTabs, ' +
  'saveTabs, loadTabs, setIdentity, routeAllowed, HOME_ROUTE, TABS_KEY };';
vm.runInThisContext(runnable, { filename: 'pc-inline.js' });
const T = globalThis.__T;

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 300))); }
};
const routes = () => T.S.pages.map(p => p.route).join(',');
const reset = (route) => {
  T.S.pages = [{ route: T.HOME_ROUTE, scroll: 0 }];
  T.S.route = route || T.HOME_ROUTE;
  T.S.f = {};
};
const tabbarHTML = () => cached('#tabbar').innerHTML;

console.log('\n[1] 打开页签：新开而非覆盖');
reset();
T.go('plan');
check('点规划页后新增页签', routes() === 'dash,plan', routes());
check('当前页切到规划', T.S.route === 'plan');
T.go('plan');
check('重复点同一功能不重复开', routes() === 'dash,plan', routes());
T.go('build');
check('再点建设与验收，前两页仍在', routes() === 'dash,plan,build', routes());
check('三个页签都在页签栏里', (tabbarHTML().match(/data-tab="/g) || []).length === 3);

console.log('\n[2] 页签渲染');
T.go('plan');
const h = tabbarHTML();
check('当前页签高亮', /class="tab on"[^>]*data-tab="plan"/.test(h), h.slice(0, 200));
check('工作台固定在第一且无关闭按钮', /class="tab home"[^>]*data-tab="dash"/.test(h) && !/data-tabx="dash"/.test(h));
check('其余页签带关闭按钮', /data-tabx="build"/.test(h));
check('页签文案取页面名称', h.indexOf('建设与验收') > -1 && h.indexOf('规划工作台') > -1);
check('页签数 > 1 时出现「关闭其他」', /id="tabCloseOthers"/.test(cached('#tabTools').innerHTML));

console.log('\n[3] 关闭页签');
T.closeTab('build');
check('关掉非当前页签，当前页不动', T.S.route === 'plan' && routes() === 'dash,plan', routes());
T.go('build');
T.closeTab('build');
check('关掉当前页签后激活相邻页签', T.S.route === 'plan' && routes() === 'dash,plan', T.S.route + ' / ' + routes());
T.closeTab('dash');
check('工作台关不掉', routes() === 'dash,plan', routes());
T.go('intake');
T.closeOtherTabs();
check('关闭其他只留工作台 + 当前', routes() === 'dash,intake', routes());

console.log('\n[4] 越权页签');
reset('plan');
T.S.pages.push({ route: 'system', scroll: 0 });
T.setIdentity('U05'); // 现场人员：只保留现场作业相关页
check('切换身份后越权页签被摘掉', routes().indexOf('system') < 0, routes());
check('当前页也越权时退回工作台', (() => { reset('system'); T.setIdentity('U05'); return T.S.route === 'dash'; })(), T.S.route);
check('允许访问的页签不动', (() => { reset('build'); T.setIdentity('U06'); return T.routeAllowed('build') && routes().indexOf('build') > -1; })(), routes());
T.setIdentity('U11');

console.log('\n[5] 落盘与恢复');
reset();
T.go('plan');
T.go('bill');
T.saveTabs();
check('页签写入本地存储', !!store[T.TABS_KEY], store[T.TABS_KEY]);
const back = T.loadTabs();
check('恢复的页签顺序一致', back && back.routes.join(',') === 'dash,plan,bill', back && back.routes.join(','));
check('记住最后停留的页', back.cur === 'bill');
store[T.TABS_KEY] = JSON.stringify({ r: ['dash', 'plan', 'system', 'nope'], c: 'system' });
const filter1 = T.loadTabs();
check('恢复时滤掉不存在的路由', filter1.routes.indexOf('nope') < 0, filter1.routes.join(','));
T.setIdentity('U06'); // 现场人员看不到系统页
check('恢复时按身份滤掉越权页签', T.loadTabs().routes.indexOf('system') < 0, T.loadTabs().routes.join(','));
T.setIdentity('U11');
store[T.TABS_KEY] = 'not-json';
check('坏数据不抛异常', T.loadTabs() === null);

console.log('\n[6] 每页记住滚动位置');
reset();
cached('#view').scrollTop = 240;
T.go('plan');
T.go('dash');
check('切回原页签恢复滚动位置', cached('#view').scrollTop === 240, cached('#view').scrollTop);

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
