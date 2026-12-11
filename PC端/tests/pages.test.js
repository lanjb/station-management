'use strict';
/**
 * PC 端页面渲染与交互入口自检（无需浏览器）
 * 运行：node tests/pages.test.js
 *
 * 查什么：
 *   1. 13 个页面逐个渲染，不抛异常、产出 HTML 不含 undefined
 *   2. 页面上每个 data-act 都能在 ACTIONS 里找到处理函数（避免「点了没反应」）
 *   3. 详情入口统一为右侧面板：openPoint / detailStation / openScheme / orderDetail / userDetail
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
try { Object.defineProperty(global, 'navigator', { value: { userAgent: 'node' }, configurable: true }); } catch (e) {}
global.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve({ ok: false }) });
global.setTimeout = fn => { try { fn && fn(); } catch (e) {} return 0; };

const runnable = code + '\n;globalThis.__T = { PAGES, ACTIONS, POINTS, STATIONS, SCHEMES, ORDERS, USERS, openPanel, showPointPanel, showStationPanel, closePanel };';
vm.runInThisContext(runnable, { filename: 'pc-inline.js' });
const T = globalThis.__T;

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 300))); }
};

const routes = T.PAGES.reduce((a, g) => a.concat(g.items), []).map(i => i.id);
console.log('\n[1] 页面渲染（' + routes.length + ' 页）');
const acts = new Set();
routes.forEach(r => {
  const fn = global['page_' + r];
  if (typeof fn !== 'function') { check(r + ' 渲染函数存在', false); return; }
  let out = '';
  try { out = fn(); } catch (e) { check(r + ' 渲染不抛异常', false, e.message); return; }
  check(r + ' 渲染正常且不含 undefined', typeof out === 'string' && out.length > 0 && out.indexOf('undefined') === -1,
    out.match(/.{0,40}undefined.{0,40}/));
  (out.match(/data-act="([^"]+)"/g) || []).forEach(x => acts.add(x.slice(10, -1)));
});

console.log('\n[2] 交互入口均可命中处理函数');
const missing = [...acts].filter(a => typeof T.ACTIONS[a] !== 'function');
check('页面上共 ' + acts.size + ' 个 data-act 全部有处理函数', missing.length === 0, missing);

/* 现场备注：接收列表里要能看到现场写的那句话，否则规划岗得逐条点开详情才知道 */
console.log('\n[2.5] 初选接收列表展示现场备注');
const withNote = T.POINTS.find(p => p.remark);
check('种子数据里有备注点位', !!withNote, '没有备注点位，下面的断言就失去意义');
const intakeHTML = global['page_intake']();
check('接收列表出现「现场备注」字样', intakeHTML.indexOf('现场备注') > -1, intakeHTML.slice(0, 200));
if (withNote) {
  const frag = String(withNote.remark).split('\n')[0].slice(0, 12);
  check('接收列表带出备注正文', intakeHTML.indexOf(frag) > -1, '缺少 ' + frag);
}

console.log('\n[3] 详情统一走右侧面板');['openPoint', 'detailStation', 'openScheme', 'orderDetail', 'userDetail'].forEach(k => {
  check('ACTIONS.' + k + ' 存在', typeof T.ACTIONS[k] === 'function');
});

function renderPanel(fn, arg, name) {
  cached('#drawerRoot').children.length = 0;
  fn(arg);
  const root = cached('#drawerRoot');
  const node = root.children[root.children.length - 1];
  const h = node ? node.innerHTML : '';
  check(name + ' 走面板且结构完整',
    h.indexOf('panel-hd') > -1 && h.indexOf('panel-bd') > -1 && h.indexOf('panel-col') > -1 && h.indexOf('panel-side') > -1,
    h.slice(0, 160));
  check(name + ' 内容不含 undefined', h.indexOf('undefined') === -1, h.match(/.{0,40}undefined.{0,40}/));
  return h;
}

renderPanel(T.showPointPanel, T.POINTS[0].id, '点位详情');
renderPanel(T.showStationPanel, T.STATIONS[0].id, '站点详情');
T.ACTIONS.openScheme({ id: T.SCHEMES[0].id });
const schemeHTML = (cached('#drawerRoot').children.slice(-1)[0] || {}).innerHTML || '';
check('方案查看走面板', schemeHTML.indexOf('panel-hd') > -1 && schemeHTML.indexOf('方案') > -1, schemeHTML.slice(0, 120));
T.ACTIONS.orderDetail({ id: T.ORDERS[0].id });
const orderHTML = (cached('#drawerRoot').children.slice(-1)[0] || {}).innerHTML || '';
check('工单详情走面板', orderHTML.indexOf('panel-hd') > -1 && orderHTML.indexOf('处理流程') > -1, orderHTML.slice(0, 120));
T.ACTIONS.userDetail({ id: T.USERS[0].id });
const userHTML = (cached('#drawerRoot').children.slice(-1)[0] || {}).innerHTML || '';
check('账号详情走面板', userHTML.indexOf('panel-hd') > -1 && userHTML.indexOf('角色能力') > -1, userHTML.slice(0, 120));

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail === 0 ? 0 : 1);
