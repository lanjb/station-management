'use strict';
/**
 * PC 端「范围只看所属主体」自检
 * 运行：node tests/scope-by-partner.test.js
 *
 * 起因（2026-12-08）：合作方账号换个角色就变「没数据」。根因有两处——
 *   ① 服务端把现场人员按 stationIds 再窄一层（点位未建站时 stationId 恒空 → 只剩本人上报）；
 *   ② PC 端按角色切页面白名单，现场人员连方案/账单/报表入口都没有。
 * 现在统一为：可见范围只由「归属主体」决定，角色只决定能不能改。
 *
 * 查什么：
 *   ① 三种合作方角色可见页面完全一致，租户仍收窄；
 *   ② 归属判定与服务端同序：站点 > 自身 partnerId > 所在区域（可继承上级）；
 *   ③ 空态说明按主体讲，不再劝用户去改角色；
 *   ④ 「负责站点」全部改为「参与站点」且注明不影响可见范围；
 *   ⑤ 合作方详情/应付账单的统计用同一套归属判定，不出现「列表有、统计 0」。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = path.resolve(__dirname, '../index.html');
const src = fs.readFileSync(FILE, 'utf8');
const code = src.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/\/\* 启动 \*\/[\s\S]*$/, '');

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
  querySelector: sel => cached(sel),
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
global.setTimeout = fn => { try { fn && fn(); } catch (e) {} return 0; };

const runnable = code + '\n;globalThis.__T = { routeAllowed, ROUTE_BY_ROLE, PARTNER_ROUTES, ownerPartnerOf, ' +
  'countyOwnerOf, regionPartnerOf, dashEmpty, page_dash, staffScopeText, readonly, ' +
  'replaceAll, setIdentity, POINTS, STATIONS, PARTNERS, COUNTIES, USERS, CABINETS, SCHEMES, TASKS, ' +
  'BUILDS, ORDERS, ACCEPT, ME: () => me };';
vm.runInThisContext(runnable, { filename: 'pc-inline.js' });
const T = globalThis.__T;

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 300))); }
};
const section = t => console.log('\n' + t);

/* ---------------- 身份：同主体三种角色 ---------------- */
const PARTNER_ID = 'PA-T';
T.replaceAll(T.PARTNERS, [
  { id: PARTNER_ID, name: '测试主体有限公司', short: '测试主体', countyIds: ['C-A'], status: '合作中' },
  { id: 'PA-OTHER', name: '别家主体', short: '别家', countyIds: ['C-B'], status: '合作中' }
]);
T.replaceAll(T.COUNTIES, [
  { id: 'C-CITY', name: '某市', parentId: '' },
  { id: 'C-A', name: '甲区', parentId: 'C-CITY', partnerId: PARTNER_ID },
  { id: 'C-A1', name: '甲区某镇', parentId: 'C-A' },              // 随上级
  { id: 'C-B', name: '乙区', parentId: 'C-CITY', partnerId: 'PA-OTHER' }
]);
T.replaceAll(T.STATIONS, [
  { id: 'ST-A1', name: '甲一站', partnerId: PARTNER_ID, county: '甲区', state: '已启用', rentable: 2, rented: 1, N: 2 },
  { id: 'ST-B1', name: '乙一站', partnerId: 'PA-OTHER', county: '乙区', state: '已启用', rentable: 2, rented: 0, N: 2 }
]);
T.replaceAll(T.POINTS, [
  { id: 'PT-A1', name: '甲区点位', partnerId: PARTNER_ID, countyId: 'C-A', county: '甲区', stage: '建设', received: true, reporter: '甲', photos: [], judges: [], plan: '建设' },
  { id: 'PT-A2', name: '随区域归属的点位', partnerId: '', countyId: 'C-A1', county: '甲区某镇', stage: '初选', received: false, reporter: '甲', photos: [], judges: [] },
  { id: 'PT-A3', name: '站点覆盖归属', partnerId: 'PA-OTHER', stationId: 'ST-A1', countyId: 'C-B', county: '乙区', stage: '建设', received: true, reporter: '甲', photos: [], judges: [], plan: '建设' },
  { id: 'PT-B1', name: '乙区点位', partnerId: 'PA-OTHER', countyId: 'C-B', county: '乙区', stage: '初选', received: false, reporter: '乙', photos: [], judges: [] }
]);
T.replaceAll(T.SCHEMES, []);
T.replaceAll(T.TASKS, []);
T.replaceAll(T.ORDERS, []);
T.replaceAll(T.CABINETS, []);
T.replaceAll(T.USERS, [
  { id: 'UX1', name: '甲管理员', role: 'partner_admin', partnerId: PARTNER_ID, partnerRole: 'admin', stationIds: [], scope: '', status: '启用' },
  { id: 'UX2', name: '甲现场', role: 'partner_staff', partnerId: PARTNER_ID, partnerRole: 'staff', stationIds: ['ST-A1'], scope: '', status: '启用' },
  { id: 'UX3', name: '甲对账', role: 'partner', partnerId: PARTNER_ID, partnerRole: '', stationIds: [], scope: '', status: '启用' },
  { id: 'UY1', name: '乙管理员', role: 'partner_admin', partnerId: 'PA-OTHER', partnerRole: 'admin', stationIds: [], scope: '', status: '启用' }
]);

section('[1] 归属判定：站点 > 自身 partnerId > 所在区域');
check('点位自带 partnerId', T.ownerPartnerOf({ partnerId: PARTNER_ID, countyId: 'C-A' }) === PARTNER_ID);
check('点位没有 partnerId → 继承区域（甲区某镇 → 甲区）',
  T.ownerPartnerOf({ partnerId: '', countyId: 'C-A1' }) === PARTNER_ID,
  T.ownerPartnerOf({ partnerId: '', countyId: 'C-A1' }));
check('点位写着别家但挂在甲站上 → 以站点为准',
  T.ownerPartnerOf({ partnerId: 'PA-OTHER', countyId: 'C-B', stationId: 'ST-A1' }) === PARTNER_ID,
  T.ownerPartnerOf({ partnerId: 'PA-OTHER', countyId: 'C-B', stationId: 'ST-A1' }));
check('无任何线索时返回空串，不瞎猜', T.ownerPartnerOf({}) === '');
check('countyOwnerOf 顶级无合作方时返回空串', T.countyOwnerOf('C-CITY') === '');
check('不存在区域返回空串', T.countyOwnerOf('C-GHOST') === '');

section('[1b] 区域成环不死循环');
const savedCounties = T.COUNTIES.slice();
T.replaceAll(T.COUNTIES, savedCounties.concat([
  { id: 'C-L1', name: '环一', parentId: 'C-L2' },
  { id: 'C-L2', name: '环二', parentId: 'C-L1' }
]));
const t0 = Date.now();
T.countyOwnerOf('C-L1');
check('成环也能立刻返回（' + (Date.now() - t0) + 'ms）', Date.now() - t0 < 200);
T.replaceAll(T.COUNTIES, savedCounties);

section('[2] 三种合作方角色可见页面完全一致');
const routesOf = role => T.ROUTE_BY_ROLE[role].slice().sort().join(',');
check('管理员 / 现场人员 / 只读对账 白名单相同',
  routesOf('partner_admin') === routesOf('partner_staff') &&
  routesOf('partner_staff') === routesOf('partner'),
  '管:' + routesOf('partner_admin') + ' 现:' + routesOf('partner_staff'));
check('白名单包含方案 / 账单 / 报表 / 合作方',
  ['plan', 'bill', 'report', 'partner'].every(r => T.PARTNER_ROUTES.indexOf(r) > -1), T.PARTNER_ROUTES.join(','));

T.setIdentity('UX2');
check('现场人员能进合作方页（只读）', T.routeAllowed('partner'));
check('现场人员能进方案 / 账单 / 报表', T.routeAllowed('plan') && T.routeAllowed('bill') && T.routeAllowed('report'));
check('现场人员仍是只读业务数据', T.readonly() === true);

const savedRole = T.ME().role;
T.setIdentity('UY1');
check('别家主体看到的范围不含本主体点位',
  !T.POINTS.filter(p => T.ownerPartnerOf(p) === PARTNER_ID).some(p => p.id === 'PT-B1'), '');

section('[2b] 租户仍按柜位收窄');
T.replaceAll(T.USERS, T.USERS.concat([
  { id: 'UT1', name: '租户', role: 'tenant', tenantId: 'T1', stationIds: [], scope: '', status: '启用' }
]));
T.setIdentity('UT1');
check('租户看不到合作方页', T.routeAllowed('partner') === false);
check('租户仍可看柜位/账单/工单', T.routeAllowed('bill') && T.routeAllowed('ops'));

section('[3] 空态说明按主体讲，不再劝改角色');
T.setIdentity('UX1');
T.replaceAll(T.POINTS, []);
const emptyAdmin = T.dashEmpty();
T.setIdentity('UX2');
const emptyStaff = T.dashEmpty();
check('管理员空态提到所属主体名', emptyAdmin.indexOf('测试主体有限公司') > -1 || emptyAdmin.indexOf('名下还没有点位与站点') > -1, emptyAdmin.slice(0, 200));
check('现场人员空态不再出现「改为合作方 · 管理员」', emptyStaff.indexOf('改为「合作方 · 管理员」') < 0);
check('空态写明范围与角色无关', emptyStaff.indexOf('与角色无关') > -1, emptyStaff.slice(0, 300));
check('空态给出排查方向：归属合作方', emptyStaff.indexOf('归属合作方') > -1);
check('两种角色空态同源', emptyAdmin.indexOf('名下还没有点位与站点') > -1 && emptyStaff.indexOf('名下还没有点位与站点') > -1);

section('[4] 参与站点语义（不再是「负责站点」）');
check('人员列表列名为「参与站点」', T.staffScopeText({ stationIds: [] }) === '全部站点', T.staffScopeText({ stationIds: [] }));
check('有参与站点时列出站名', T.staffScopeText({ stationIds: ['ST-A1'] }) === '甲一站',
  T.staffScopeText({ stationIds: ['ST-A1'] }));

section('[5] 源码级：不留旧口径文案');
const badTexts = [
  '现场人员只能看到「负责站点」范围内',
  '现场人员只看本人上报与负责站点',
  '只看负责站点 + 本人上报的点位',
  '同主体其他人员的数据按站点隔离',
  '现场人员只看自己负责站点与自己上报的记录'
];
badTexts.forEach(t => check('已清除：' + t, src.indexOf(t) < 0));
const goodTexts = [
  '与角色无关',
  '本主体全部',
  '参与站点',
  '只看所属主体'
];
goodTexts.forEach(t => check('已写明：' + t, src.indexOf(t) > -1));

section('[6] 归属统计统一（不出现「列表有、统计 0」）');
check('合作方详情点位统计用 ownerPartnerOf',
  /const pts = POINTS\.filter\(x => ownerPartnerOf\(x\) === p\.id\)/.test(src));
check('合作方站点统计用 ownerPartnerOf',
  /function partnerStationsOf\(pid\) \{ return STATIONS\.filter\(s => ownerPartnerOf\(s\) === pid\); \}/.test(src));
check('应付账单按归属站点汇总',
  (src.match(/STATIONS\.filter\(s => ownerPartnerOf\(s\) === pt\.id\)/g) || []).length >= 2);
check('没有残留按 s.partnerId 直接比合作方的统计',
  !/STATIONS\.filter\(s => s\.partnerId === (r|pt|p)\.id\)/.test(src));

console.log('\n────────────────────────────────────');
console.log('PC 端范围按归属主体：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
