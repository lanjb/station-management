'use strict';
/**
 * PC 端「完工实际用料 + 完工备注」自检（无需浏览器）
 * 运行：node tests/build-spec.test.js
 *
 * 查什么：
 *   ① 建设与验收对照表多一行「实际用料」，把上报计划与完工实际并排放；
 *   ② 线材或长度变了要判「与计划不一致」，不是错，但验收要看一眼；
 *   ③ 点位详情有「完工实测」一行，含备注全文。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = path.resolve(__dirname, '../index.html');
const html = fs.readFileSync(FILE, 'utf8');
const m = html.match(/<script>([\s\S]*?)<\/script>/);
if (!m) { console.error('未找到 script'); process.exit(1); }
let code = m[1].replace(/\/\* 启动 \*\/[\s\S]*$/, '');

function makeEl() {
  return {
    innerHTML: '', textContent: '', value: '', scrollTop: 0, style: {}, dataset: {}, children: [], onclick: null,
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    appendChild(n) { this.children.push(n); }, remove() {}, setAttribute() {}, focus() {},
    querySelector() { return makeEl(); }, querySelectorAll() { return []; },
    addEventListener() {}, closest() { return null; }
  };
}
const elCache = {};
const cachedEl = sel => (elCache[sel] = elCache[sel] || makeEl());
global.document = {
  querySelector: sel => cachedEl(sel),
  getElementById: id => cachedEl('#' + id),
  createElement: () => makeEl(),
  addEventListener() {},
  body: { dataset: {}, appendChild() {} },
  hidden: false
};
global.window = { addEventListener() {}, scrollTo() {}, open() { return { focus() {} }; } };
global.location = { hash: '#build', protocol: 'http:', search: '', href: 'http://x/' };
try { Object.defineProperty(global, 'navigator', { value: { userAgent: 'node' }, configurable: true }); } catch (e) {}
global.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve({ ok: false }) });
global.setTimeout = fn => { try { fn && fn(); } catch (e) {} return 0; };

code += '\n;globalThis.__T = { POINTS, BUILDS, SCHEMES, S, page_build, pointDetail };';
try {
  vm.runInThisContext(code, { filename: 'pc-inline.js' });
} catch (e) {
  console.error('脚本执行失败：', e.message);
  process.exit(1);
}
const T = globalThis.__T;

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 300))); }
};

// 找一条有方案、已提交完工的点位造数据；没有就手工塞一条
const p = T.POINTS[0];
p.cable = '6方'; p.cableLen = 30; p.baseCount = 3; p.cabinetCount = 3;
p.plan = '建设';
p.stage = '验收';
p.buildInfo = {
  at: '2026-12-03 15:20', by: '现场', cable: '10方', cableLen: 45, baseCount: 0,
  meterReading: 120, meterNo: 'M-001', deviceNos: 'GB-001', note: '柜体右移 1 米，走线沿墙'
};
T.BUILDS[p.id] = {
  pointId: p.id, started: '2026-12-03', finished: '2026-12-03', submittedAt: '2026-12-03 15:20',
  photos: 3, note: '柜体右移 1 米，走线沿墙', cable: '10方', cableLen: 45, baseCount: 0,
  meterReading: 120, meterNo: 'M-001', deviceCount: 2, deviceNos: 'GB-001'
};
// 让建设验收页选中这条点位
T.S.f.buildSel = p.id;

let out = '';
try {
  out = T.page_build();
} catch (e) {
  console.log('  ! page_build 渲染失败：' + e.message);
}
check('建设验收页可渲染', typeof out === 'string' && out.length > 100);

if (typeof out === 'string' && out.length > 100) {
  check('对照表有「实际用料」行', out.indexOf('实际用料') > -1);
  check('并排给上报计划', out.indexOf('上报计划') > -1);
  check('实际值显示到位', out.indexOf('10方') > -1 && out.indexOf('45 米') > -1 && out.indexOf('基座 0 个') > -1);
  check('不一致时标出来', out.indexOf('与计划不一致') > -1);
  check('完工备注进对照表', out.indexOf('柜体右移 1 米') > -1);
}

// 详情面板：完工实测一行
const pd = T.pointDetail(p);
check('点位详情有「完工实测」', pd.main.indexOf('完工实测') > -1);
check('详情里有实际用料与备注', pd.main.indexOf('10方') > -1 && pd.main.indexOf('柜体右移 1 米') > -1);
check('无 undefined 泄漏', pd.main.indexOf('undefined') === -1,
  (pd.main.match(/.{0,60}undefined.{0,60}/) || [''])[0]);

console.log('\nPC 端完工实际用料自检：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
