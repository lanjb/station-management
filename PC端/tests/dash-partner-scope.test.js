'use strict';
/**
 * 工作台按身份范围出数 自检
 * 运行：node tests/dash-partner-scope.test.js
 *
 * 起因（2026-12-08）：廖致清配成「合作方 · 管理员 / 湖州华数」后登 PC 端，
 * 工作台四个 KPI 全是 0、待办清单 0 项，看着像没数据。实际他名下 16 个点位
 * 全在建设中、16 份方案已下达、16 个施工任务待施工——工作台压根没有「建设中」
 * 这一档，也没把「本范围规模」摆出来。
 *
 * 查什么：
 *   ① 建设中的点位计入「建设中」KPI，并算出「待提交建设结果」；
 *   ② 待办清单里有「建设结果待提交」，挂起的点位单列且不重复计；
 *   ③ 本范围规模把点位 / 方案 / 任务 / 站点 / 柜位 / 出租率摆出来；
 *   ④ 没有站点时给明确空态，不再是一堆 0；
 *   ⑤ TASKS 有声明（此前验收判定读 TASKS 会抛 ReferenceError）。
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

const runnable = code + '\n;globalThis.__T = { page_dash, dashStats, replaceAll, setIdentity, POINTS, SCHEMES, TASKS, STATIONS, ' +
  'CABINETS, BUILDS, ORDERS, ACCEPT, USERS, ROLES, ME: () => me };';
vm.runInThisContext(runnable, { filename: 'pc-inline.js' });
const T = globalThis.__T;

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 300))); }
};
const section = t => console.log('\n' + t);

/* ---------------- 造一份「湖州华数」形态的数据：16 点位全在建设、0 站点 ---------------- */
const ME_ID = 'U-T14';
T.replaceAll(T.USERS, [
  { id: ME_ID, name: '廖致清', role: 'partner_admin', partnerId: 'PA-03', partnerRole: 'admin',
    stationIds: [], scope: '合作方 · 湖州华数（湖州区） · 本主体全部', status: '启用' }
]);
T.setIdentity(ME_ID);

const mkPoint = i => ({
  id: 'PT' + (100 + i), code: 'XJ-2026-00' + (10 + i), name: '南浔点位' + i,
  county: '湖州区', countyId: 'C-01', partnerId: 'PA-03',
  address: '南浔区某路 ' + i + ' 号', lng: 120.4, lat: 30.8, acc: 8,
  reporter: '廖致清', reporterRole: '合作方管理员', createdAt: '2026-12-0' + ((i % 8) + 1) + ' 09:00',
  stage: '建设', plan: '建设', archive: '', received: true, stationId: '',
  hold: null, buildInfo: null, acceptedAt: '', acceptedBy: '', acceptedRound: 0,
  photos: [], judges: [], logs: [], remark: '', cable: '', cableLen: 0,
  cabinetCount: 2, baseCount: 1, powerLng: '', powerLat: '', powerAcc: 0, powerAt: ''
});
const points = [];
for (let i = 1; i <= 16; i++) points.push(mkPoint(i));
// 第 16 个挂起：现场无法建设，等平台处理
points[15].hold = { active: true, reason: '供电未到位，等待增容' };
T.replaceAll(T.POINTS, points);

T.replaceAll(T.SCHEMES, points.map((p, i) => ({
  id: 'SC' + (i + 1), pointId: p.id, ver: 'V1.0', cabinets: 2,
  power: '既有 380V 接入', spec: '落地双柜', issuedAt: '2026-12-06 10:00', issuedBy: '周颖', files: []
})));
T.replaceAll(T.TASKS, points.map((p, i) => ({
  id: 'TK' + (i + 1), pointId: p.id, planVersion: 'V1.0', issuedAt: '2026-12-06 10:00',
  cabinetCount: 2, powerCondition: '既有 380V', requirement: '按图施工',
  status: i === 15 ? '已挂起' : '待施工', files: []
})));
T.replaceAll(T.STATIONS, []);
T.replaceAll(T.CABINETS, []);
T.replaceAll(T.ORDERS, []);
T.replaceAll(T.ACCEPT, []);
Object.keys(T.BUILDS).forEach(k => delete T.BUILDS[k]);

/* ---------------- [1] 统计口径 ---------------- */
section('[1] 统计口径：16 个点位全在建设，1 个挂起');
const s = T.dashStats();
check('总点位 16', s.total === 16, s.total);
check('建设中 16', s.building.length === 16, s.building.length);
check('待提交建设结果 15（挂起那个单列，不重复计）', s.buildingPending.length === 15, s.buildingPending.length);
check('挂起 1', s.hold.length === 1, s.hold.length);
check('已接收待判定为 0（阶段已过规划）', s.waitPlan.length === 0, s.waitPlan.length);
check('站点 0 / 柜位 0', s.enabled.length === 0 && s.rentable === 0, s.rentable);
check('施工任务在途 15（挂起的不算待施工）', s.taskPending.length === 15, s.taskPending.length);

/* ---------------- [2] 渲染：不再像没数据 ---------------- */
section('[2] 渲染：KPI 与待办');
const html = T.page_dash();
check('有「建设中」KPI，数字 16', /建设中[\s\S]{0,200}?>16</.test(html), '');
check('副标题写「待提交建设结果 15 个」', html.indexOf('待提交建设结果 15 个') > -1, '');
check('待办清单共 16 项（15 建设 + 1 挂起）', /待办清单<span class="sub">共 16 项<\/span>/.test(html), '');
const buildRows = (html.match(/建设结果待提交/g) || []).length;
check('「建设结果待提交」出现 15 次', buildRows === 15, buildRows);
check('「点位已挂起」出现 1 次', (html.match(/点位已挂起/g) || []).length === 1, '');
check('挂起原因带进详情', html.indexOf('供电未到位') > -1, '');

section('[3] 本范围规模');
check('有「本范围规模」卡', html.indexOf('本范围规模') > -1, '');
check('点位 16 个', /点位[\s\S]{0,80}?>16<small>个</.test(html), '');
check('方案已下达 16 份', /方案已下达[\s\S]{0,80}?>16<small>份</.test(html), '');
check('施工任务 16 份', /施工任务[\s\S]{0,80}?>16<small>份</.test(html), '');
check('站点 0 个', /站点[\s\S]{0,80}?>0<small>个</.test(html), '');
check('身份范围写在标题右侧', html.indexOf('合作方 · 湖州华数（湖州区） · 本主体全部') > -1, '');

section('[4] 无站点空态');
check('租赁概况给「本范围暂无站点」', html.indexOf('本范围暂无站点') > -1, '');
check('说明验收启用后才有柜位可租', html.indexOf('验收合格并建档启用后才有柜位可租') > -1, '');
check('应付/应收给「无计租基础」', html.indexOf('无计租基础') > -1, '');

section('[5] TASKS 已声明（此前验收判定会抛 ReferenceError）');
check('TASKS 是数组', Array.isArray(T.TASKS), typeof T.TASKS);
check('按点位能查到任务', !!(T.TASKS.find(t => t.pointId === 'PT101')), '');

section('[6] 边界：空范围说清原因，不交白板');
T.replaceAll(T.POINTS, []);
T.replaceAll(T.SCHEMES, []);
T.replaceAll(T.TASKS, []);
const empty = T.page_dash();
check('空范围出空态页，不是空白工作台', empty.indexOf('此范围内暂无数据') > -1, empty.slice(0, 160));
check('空范围不出现「待提交建设结果」', empty.indexOf('待提交建设结果') < 0, '');
check('管理员空范围：说明所属主体名下还没有数据', empty.indexOf('名下还没有点位与站点') > -1, empty.slice(0, 400));

section('[7] 现场人员与管理员同一套说明：范围只跟主体，与角色无关');
T.replaceAll(T.USERS, [
  { id: ME_ID, name: '廖致清', role: 'partner_staff', partnerId: 'PA-03', partnerRole: 'staff',
    stationIds: [], scope: '合作方 · 湖州华数（湖州区） · 本主体全部站点', status: '启用' }
]);
T.setIdentity(ME_ID);
const staffEmpty = T.page_dash();
check('不再劝用户改角色（口径已统一）', staffEmpty.indexOf('改为「合作方 · 管理员」') < 0, '');
check('说明范围只由所属主体决定', staffEmpty.indexOf('与角色无关') > -1, '');
check('给出排查方向：检查归属合作方', staffEmpty.indexOf('归属合作方') > -1, '');
check('现场人员空态与管理员空态同源', staffEmpty.indexOf('名下还没有点位与站点') > -1, '');

section('[8] 现场人员名下有数据时照常出统计');
T.replaceAll(T.POINTS, [mkPoint(1)]);
T.replaceAll(T.SCHEMES, [{ id: 'SCX', pointId: 'PT101', ver: 'V1.0', cabinets: 2, power: '', spec: '', issuedAt: '', issuedBy: '', files: [] }]);
T.replaceAll(T.TASKS, [{ id: 'TKX', pointId: 'PT101', status: '待施工', files: [] }]);
const staffOne = T.page_dash();
check('有 1 个点位就出「建设中 1」', staffOne.indexOf('建设中') > -1 && staffOne.indexOf('此范围内暂无数据') < 0, '');

console.log('\n────────────────────────────────────');
console.log('工作台按范围出数：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
