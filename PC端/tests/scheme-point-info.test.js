'use strict';
/**
 * 编制方案时点「详情」看初选资料 自检
 * 运行：node tests/scheme-point-info.test.js
 *
 * 查什么：
 *   ① 编制方案抽屉的「绑定点位」旁边有「详情」按钮，且按钮读的是当前选中值；
 *   ② 点详情走第三层只读浮层，**不关抽屉**——填了一半的供电条件/施工要求不能丢；
 *   ③ 只读视图里不出现接收 / 调整区县等会改状态的按钮；
 *   ④ 详情把初选该有的信息都铺出来（照片、坐标、施工规格、现场备注、区县、上报人）；
 *   ⑤ 非只读的常规详情不受影响（接收按钮该在还在）。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = path.resolve(__dirname, '../index.html');
const src = fs.readFileSync(FILE, 'utf8');
const code = src.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/\/\* 启动 \*\/[\s\S]*$/, '');

/* 记录 mask 的开关，用来验「关掉资料层后抽屉还在、遮罩别乱收」 */
const maskCls = { _on: false, add(c) { if (String(c).indexOf('on') > -1) this._on = true; }, remove() { this._on = false; }, contains() { return this._on; }, toggle() {} };

function makeEl() {
  const el = {
    innerHTML: '', textContent: '', value: '', scrollTop: 0, style: {}, dataset: {}, children: [], onclick: null,
    classList: { _set: new Set(), add(c) { this._set.add(c); }, remove(c) { this._set.delete(c); }, contains(c) { return this._set.has(c); }, toggle() {} },
    appendChild(n) { this.children.push(n); }, remove() { this._removed = true; }, setAttribute() {}, focus() {},
    querySelector() { return makeEl(); }, querySelectorAll() { return []; },
    addEventListener() {}, closest() { return null; }
  };
  return el;
}
const cache = {};
const cached = sel => (cache[sel] = cache[sel] || makeEl());
global.document = {
  querySelector: sel => (sel === '#mask' ? { classList: maskCls } : cached(sel)),
  getElementById: id => cached('#' + id),
  createElement: () => makeEl(),
  addEventListener() {},
  body: { dataset: {} },
  hidden: false
};
global.window = { addEventListener() {}, scrollTo() {} };
global.location = { hash: '', protocol: 'http:', search: '', token: '', href: 'http://x/' };
try { Object.defineProperty(global, 'navigator', { value: { userAgent: 'node' }, configurable: true }); } catch (e) {}
global.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve({ ok: false }) });
// 关闭动画走 setTimeout：这里同步执行，便于断言「移除」这一动作
global.setTimeout = fn => { try { fn && fn(); } catch (e) {} return 0; };

const runnable = code + '\n;globalThis.__T = { ACTIONS, openDrawer, openInfoPanel, closeInfoPanel, showPointInfoPanel, pointDetail, POINTS, SCHEMES, STATIONS, pointById, ' +
  'get drawerEl(){ return drawerEl; }, get infoEl(){ return infoEl; }, get panelEl(){ return panelEl; } };';
vm.runInThisContext(runnable, { filename: 'pc-inline.js' });
const T = globalThis.__T;

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 300))); }
};

/* ---------- ① 入口：下拉旁边有「详情」 ---------- */
console.log('\n[1] 编制方案表单的「详情」入口');

check('newScheme 的绑定点位字段带 action', /k:\s*'pointId'[\s\S]{0,240}action:\s*\{\s*label:\s*'详情'/.test(src), '');
check('action 指向 schemePointInfo', /action:\s*\{\s*label:\s*'详情',\s*act:\s*'schemePointInfo'\s*\}/.test(src), '');
check('下拉与按钮同行的渲染分支存在', /f\.action[\s\S]{0,160}data-selact/.test(src), '');
check('按钮样式独立（不被下拉拉宽）', /\.f-sel-row\s*\{[^}]*display:\s*flex/.test(src) && /\.f-sel-act\s*\{[^}]*flex:\s*none/.test(src), '');
check('给了按钮绑定（读当前选中值）', /querySelectorAll\('\[data-selact\]'\)[\s\S]{0,420}select\[data-k=/.test(src), '');
check('ACTIONS 里有 schemePointInfo', typeof T.ACTIONS.schemePointInfo === 'function', typeof T.ACTIONS.schemePointInfo);
check('没选点位时先提示，不静默', /schemePointInfo:[\s\S]{0,220}请先选择点位/.test(src), '');

/* ---------- ② 点详情：开只读层，抽屉不关 ---------- */
console.log('\n[2] 点「详情」不打断填表');

// 造条件：一个已判建设的点位，编制方案会有候选
const pt = T.POINTS[0];
pt.plan = '建设';
pt.stage = '建设';
pt.received = true;
pt.name = '南浔镇泰安路 128 号';
pt.code = 'XJ-2026-0001';
pt.address = '南浔镇泰安路 128 号（农贸市场东门）';
pt.cable = '3×6 平方';
pt.cableLen = 42;
pt.cabinetCount = 1;
pt.baseCount = 2;
pt.remark = '门口有台阶，柜子要垫高 10cm';
pt.lng = 120.4231;
pt.lat = 30.8765;
pt.acc = 12;
pt.reporter = '廖致清';
pt.reporterRole = '现场人员';
pt.createdAt = '2026-12-05 16:05';
pt.photos = [
  { url: '/api/photos/PIC-1?k=k', label: '现场', time: '2026-12-05 16:05' },
  { url: '/api/photos/PIC-2?k=k', label: '位置', time: '2026-12-05 16:06' },
  { url: '/api/photos/PIC-3?k=k', label: '供电', time: '2026-12-05 16:07' }
];

// 先开编制方案抽屉
T.ACTIONS.newScheme();
check('编制方案抽屉已打开', !!T.drawerEl, String(!!T.drawerEl));
const drawerBefore = T.drawerEl;

T.ACTIONS.schemePointInfo({ pointId: pt.id });
check('点详情后打开只读浮层', !!T.infoEl, String(!!T.infoEl));
check('只读浮层是 panel-info（层级高于抽屉）', T.infoEl && /panel panel-info/.test(T.infoEl.className), T.infoEl && T.infoEl.className);
check('★ 抽屉还在（填的内容不丢）', T.drawerEl === drawerBefore, '');
check('抽屉没被清空重建', T.drawerEl && T.drawerEl.innerHTML.length > 0, '');
check('遮罩保持开启', maskCls._on === true, String(maskCls._on));
check('底部给了「关闭，继续编制方案」', /关闭，继续编制方案/.test(T.infoEl.innerHTML), '');
check('标题写明是初选资料且只读', /初选资料/.test(T.infoEl.innerHTML) && /只读/.test(T.infoEl.innerHTML), '');

/* ---------- ③ 只读：不出改状态的按钮 ---------- */
console.log('\n[3] 只读视图不出现会改状态的按钮');

const roHTML = T.infoEl.innerHTML;
check('没有「接收并进入规划」', !/data-act="receivePoint"/.test(roHTML), '');
check('没有「调整区县 / 合作方」', !/data-act="assignPoint"/.test(roHTML), '');
check('没有「去规划工作台」跳转', !/data-to="plan"/.test(roHTML), '');
check('给了只读说明', /不会改变点位状态/.test(roHTML), '');

/* ---------- ④ 初选信息要铺全 ---------- */
console.log('\n[4] 初选该有的信息都在');

[
  ['点位名称', /南浔镇泰安路 128 号/],
  ['点位地址', /农贸市场东门/],
  ['施工规格（线材/长度/柜体/基座）', /3×6 平方[\s\S]{0,80}42 米[\s\S]{0,80}柜体 1 个[\s\S]{0,80}基座 2 个/],
  ['现场备注', /门口有台阶，柜子要垫高/],
  ['现场坐标与精度', /120\.423100[\s\S]{0,80}30\.876500[\s\S]{0,80}精度约 12 米/],
  ['上报人与时间', /廖致清[\s\S]{0,40}现场人员[\s\S]{0,60}2026-12-05 16:05/],
  ['三类照片', /PIC-1[\s\S]*PIC-2[\s\S]*PIC-3/]
].forEach(([name, re]) => check(name, re.test(roHTML), ''));

check('照片可点开原图（zoomPhoto 仍在）', /data-act="zoomPhoto"/.test(roHTML), '');
check('区县行仍显示归属', /所属区县/.test(roHTML), '');

/* ---------- ⑤ 常规详情不受影响 ---------- */
console.log('\n[5] 常规点位详情不改样');

const normal = T.pointDetail(T.pointById(pt.id));
check('默认（非只读）仍有接收按钮', /data-act="receivePoint"/.test(normal.side), '');
check('默认仍有去规划工作台', /data-to="plan"/.test(normal.side), '');
check('默认不带只读说明', !/不会改变点位状态/.test(normal.side), '');
const roDetail = T.pointDetail(T.pointById(pt.id), { readonly: true });
// 2026-12-31：Admin 在已接收 / 建设阶段也能调所属区县，常规 main 会多一个「调整」按钮；
// 只读视图不允许出现它，资料行其余部分仍需与常规逐字一致
check('Admin 在建设阶段仍可见「调整」入口', /data-act="assignPoint"/.test(normal.main), '');
const normalNoBtn = normal.main.replace(/　<button class="link-btn sm" data-act="assignPoint"[^>]*>调整<\/button>/, '');
check('只读的 main 与常规详情逐字一致（资料不变，只少按钮）', roDetail.main === normalNoBtn,
  roDetail.main.length + ' vs ' + normalNoBtn.length);

/* ---------- ⑥ 关掉只读层：抽屉接着用 ---------- */
console.log('\n[6] 关掉只读层后继续填表');

T.closeInfoPanel();
check('只读层已移除', T.infoEl === null, String(T.infoEl));
check('抽屉仍在（可以接着填）', T.drawerEl === drawerBefore, '');
check('遮罩仍开（因为抽屉还开着）', maskCls._on === true, String(maskCls._on));

/* 再开一次、换点位，确认读的是当前选中值而不是缓存 */
const pt2 = T.POINTS[1] || pt;
pt2.plan = '建设'; pt2.stage = '建设'; pt2.received = true;
pt2.photos = pt.photos.slice();
pt2.lng = 120.5; pt2.lat = 30.9; pt2.acc = 8;
T.ACTIONS.schemePointInfo({ pointId: pt2.id });
check('换点位再点详情，按新点位渲染', T.infoEl && T.infoEl.innerHTML.indexOf(String(pt2.code)) > -1,
  pt2.code);
T.closeInfoPanel();

console.log('\n────────────────────────────────────');
console.log('编制方案·点位详情：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
