'use strict';
/**
 * 空库渲染自检（业务数据被清空后，页面不能白屏、不能出现 undefined）
 * 运行：node tests/empty-data.test.js
 *
 * 为什么要有这个：点位与下游数据是可以被整体清空的（admin/purge），
 * 清空后是「准备录真实数据」的正常中间状态。页面里但凡有一处
 * `POINTS[0].xxx`、`arr.filter(...).length / 0`，空库时就白屏或显示 undefined，
 * 而日常测试跑的都是满数据，永远发现不了。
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

const runnable = code + `
;globalThis.__E = {
  PAGES, ACTIONS,
  POINTS, STATIONS, CABINETS, SCHEMES, CONTRACTS, METERS, INSPECTIONS, ORDERS, MESSAGES, MARKS, LOGS,
  COUNTIES, PARTNERS, USERS, ROLES, TENANTS
};`;
vm.runInThisContext(runnable, { filename: 'pc-inline-empty.js' });
const G = globalThis.__E;

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 240))); }
};

/* ---- 清空业务数据，只留组织数据（与 admin/purge 的结果一致） ---- */
const BIZ = ['POINTS', 'STATIONS', 'CABINETS', 'SCHEMES', 'CONTRACTS', 'METERS', 'INSPECTIONS', 'ORDERS', 'MESSAGES', 'MARKS', 'LOGS'];
log('清空前：' + BIZ.map(k => k + ' ' + G[k].length).join(' / '));
BIZ.forEach(k => { G[k].length = 0; });

function log(s) { console.log(s); }

console.log('\n[1] 空库下逐页渲染');
const routes = G.PAGES.reduce((a, g) => a.concat(g.items), []).map(i => i.id);
routes.forEach(r => {
  const fn = global['page_' + r];
  if (typeof fn !== 'function') { check(r + ' 渲染函数存在', false); return; }
  let out = '';
  try { out = fn(); } catch (e) {
    check(r + ' 渲染不抛异常', false, e.message);
    return;
  }
  const bad = typeof out === 'string' ? out.match(/.{0,40}undefined.{0,40}/) : null;
  check(r + ' 空库渲染正常且不含 undefined',
    typeof out === 'string' && out.length > 0 && !bad, bad ? bad[0] : '');
});

console.log('\n[2] 空库下的新建/详情入口不会崩');
process.on('unhandledRejection', e => {
  fail++;
  console.log('  ✗ 异步动作抛异常 :: ' + ((e && e.message) || e));
});
const tryAction = (act) => {
  const fn = G.ACTIONS[act];
  if (typeof fn !== 'function') { check(act + '：处理函数存在', false); return; }
  try { fn({}); check(act + '：空库不抛异常', true); }
  catch (e) { check(act + '：空库不抛异常', false, e.message); }
};
// 这些都依赖点位/站点/柜位这类已被清空的数据，空库时必须给提示而不是崩
['newStation', 'newCabinet', 'newScheme', 'newContract', 'newMeter', 'newInspect', 'newOrder', 'newMark']
  .forEach(tryAction);

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail === 0 ? 0 : 1);
