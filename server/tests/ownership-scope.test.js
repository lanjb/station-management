'use strict';
require('./_env');
/**
 * 数据范围 = 归属主体（与角色无关）—— 开口径测试
 * 运行：node tests/ownership-scope.test.js
 *
 * 起因（2026-12-08）：合作方账号「换个角色就看不到数据」。现场人员被 stationIds
 * 再窄一层，而点位在建站前 stationId 恒为空，于是只剩「本人上报」一条路，
 * 新配的现场账号登进去一片空白（廖致清、汪洋、朱方凯等一批都踩过）。
 *
 * 现在锁死三件事：
 *   ① 同主体内三种角色（管理员 / 现场人员 / 只读对账）拿到的数据完全一致；
 *   ② 归属判定顺序：站点实体 > 点位自身 partnerId > 所在区域（区域可继承上级）；
 *   ③ 任何情况下不越出本主体（下级区域已单独归属别家时，上级也看不到）。
 */
const DB = require('../lib/store');
const R = require('../lib/rules');

let pass = 0, fail = 0;
const ok = (cond, msg) => {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg); }
};
const section = t => console.log('\n' + t);
const ids = arr => arr.map(x => x.id).sort().join(',');

/* ---------------- 造一个最小库：两条区域链 + 一个「站点与点位归属不一致」的样本 ---------------- */
function mkDb() {
  return {
    counties: [
      { id: 'C-CITY', name: '湖州市', parentId: '' },                        // 顶级，无合作方
      { id: 'C-DIST', name: '南浔区', parentId: 'C-CITY', partnerId: 'PA-A' },
      { id: 'C-TOWN', name: '南浔镇', parentId: 'C-DIST' },                   // 下级，随上级 → PA-A
      { id: 'C-OTHER', name: '吴兴区', parentId: 'C-CITY', partnerId: 'PA-B' }
    ],
    partners: [
      { id: 'PA-A', name: '甲主体', short: '甲', countyIds: ['C-DIST'], status: '合作中' },
      { id: 'PA-B', name: '乙主体', short: '乙', countyIds: ['C-OTHER'], status: '合作中' }
    ],
    stations: [
      { id: 'ST-A1', name: '甲一站', partnerId: 'PA-A', countyId: 'C-DIST', state: '已启用' },
      { id: 'ST-A2', name: '甲二站', partnerId: 'PA-A', countyId: 'C-TOWN', state: '已启用' },
      { id: 'ST-B1', name: '乙一站', partnerId: 'PA-B', countyId: 'C-OTHER', state: '已启用' }
    ],
    points: [
      { id: 'P1', name: '甲区点位', partnerId: 'PA-A', countyId: 'C-DIST' },
      { id: 'P2', name: '甲镇点位', partnerId: 'PA-A', countyId: 'C-TOWN', stationId: 'ST-A2' },
      // 下面两条是「归属按外键推」的关键样本
      { id: 'P3', name: '无主体字段·靠区域继承', partnerId: '', countyId: 'C-TOWN' },
      { id: 'P4', name: '乙区点位', partnerId: 'PA-B', countyId: 'C-OTHER' },
      // 点位写着乙，但已挂到甲站的站上 → 以站点为准（现场争议以站点为准）
      { id: 'P5', name: '挂错主体的点位', partnerId: 'PA-B', countyId: 'C-OTHER', stationId: 'ST-A1' }
    ],
    users: [
      { id: 'UA1', name: '甲管理员', role: 'partner_admin', partnerId: 'PA-A', stationIds: [] },
      { id: 'UA2', name: '甲现场', role: 'partner_staff', partnerId: 'PA-A', stationIds: [] },
      { id: 'UA3', name: '甲对账', role: 'partner', partnerId: 'PA-A', stationIds: [] },
      { id: 'UB1', name: '乙管理员', role: 'partner_admin', partnerId: 'PA-B', stationIds: [] },
      { id: 'UOUR', name: '运营', role: 'admin' }
    ],
    cabinets: [
      { id: 'CB1', stationId: 'ST-A1', state: '已租', tenantId: 'T1' },
      { id: 'CB2', stationId: 'ST-B1', state: '已租', tenantId: 'T1' }
    ],
    tenants: [{ id: 'T1', name: '租户一' }],
    orders: [
      { id: 'WO1', stationId: 'ST-A1', assignee: '' },
      { id: 'WO2', stationId: 'ST-B1', assignee: '' },
      { id: 'WO3', stationId: 'ST-B1', assignee: '甲现场' }   // 跨主体协同：指派到我头上
    ],
    inspections: [], contracts: [], bills: [], meters: [], logs: [], marks: [],
    roles: [
      { id: 'admin', caps: ['*'] },
      { id: 'partner_admin', caps: ['readonly.partner'] },
      { id: 'partner_staff', caps: ['readonly.partner'] },
      { id: 'partner', caps: ['readonly.partner'] },
      { id: 'tenant', caps: ['readonly.tenant'] }
    ]
  };
}

const db = mkDb();
const u = id => db.users.find(x => x.id === id);

/* ================= ① 归属判定 ================= */
section('[1] 归属判定顺序：站点 > 自身 partnerId > 所在区域');
ok(R.ownerPartnerId(db, db.points.find(p => p.id === 'P1')) === 'PA-A', '点位自身 partnerId 生效');
ok(R.ownerPartnerId(db, db.points.find(p => p.id === 'P3')) === 'PA-A',
  '点位没有 partnerId 时继承区域（南浔镇 → 南浔区 → PA-A）');
ok(R.ownerPartnerId(db, db.points.find(p => p.id === 'P5')) === 'PA-A',
  '点位写着 PA-B 但挂在甲站上 → 以站点为准，归 PA-A');
ok(R.countyOwnerId(db, 'C-CITY') === null, '顶级区域没有合作方时返回 null，不瞎猜');
ok(R.ownerPartnerId(db, {}) === null, '空对象不返回垃圾值');

section('[1b] 区域环保护：脏数据不死循环');
const loop = mkDb();
loop.counties.push({ id: 'C-L1', name: '环一', parentId: 'C-L2' }, { id: 'C-L2', name: '环二', parentId: 'C-L1' });
const t0 = Date.now();
const loopOwner = R.countyOwnerId(loop, 'C-L1');
ok(Date.now() - t0 < 200, '成环也能在 200ms 内返回（' + loopOwner + '）');

/* ================= ② 三种角色同范围 ================= */
section('[2] 同主体内三种角色数据完全一致');
const a1 = R.scopedPoints(db, u('UA1'));
const a2 = R.scopedPoints(db, u('UA2'));
const a3 = R.scopedPoints(db, u('UA3'));
ok(ids(a1) === 'P1,P2,P3,P5', '管理员看到本主体 4 个点位：' + ids(a1));
ok(ids(a2) === ids(a1), '现场人员与管理员一致：' + ids(a2));
ok(ids(a3) === ids(a1), '只读对账与管理员一致：' + ids(a3));
ok(!a1.some(p => p.id === 'P4'), '不包含乙主体的点位');

const s1 = R.scopedStations(db, u('UA1')), s2 = R.scopedStations(db, u('UA2'));
ok(ids(s1) === 'ST-A1,ST-A2', '管理员看到本主体 2 个站点：' + ids(s1));
ok(ids(s2) === ids(s1), '现场人员站点范围一致：' + ids(s2));
ok(R.partnerStationIds(db, u('UA2')).sort().join(',') === 'ST-A1,ST-A2',
  'partnerStationIds 对现场人员返回本主体全部站点，不再按 stationIds 收窄');

const us1 = R.scopedUsers(db, u('UA1')), us2 = R.scopedUsers(db, u('UA2')), us3 = R.scopedUsers(db, u('UA3'));
ok(ids(us1) === 'UA1,UA2,UA3', '管理员看到本主体 3 个账号');
ok(ids(us2) === ids(us1) && ids(us3) === ids(us1), '现场人员 / 只读对账看到同一份人员名单');
ok(!us1.some(x => x.id === 'UB1'), '人员不越出本主体');

section('[2b] 范围文案三种角色同源');
const txt = ['UA1', 'UA2', 'UA3'].map(id => R.scopeText(db, u(id)));
ok(txt[0] === txt[1] && txt[1] === txt[2], '三种角色的范围文案一致：' + txt[0]);
ok(txt[0].indexOf('本主体全部') > -1 && /点位 4/.test(txt[0]), '文案带本主体口径与实时数量：' + txt[0]);

/* ================= ③ 不越出本主体 ================= */
section('[3] 不越出本主体：下级区域归别家时上级也看不到');
const b1 = R.scopedPoints(db, u('UB1'));
ok(ids(b1) === 'P4', '乙主体只看到自己的点位（P5 已随站点归甲）：' + ids(b1));
ok(!R.scopedPoints(db, u('UA1')).some(p => p.partnerId === 'PA-B' && !p.stationId), '甲看不到乙的独立点位（P5 因挂甲站而可见）');

section('[3b] 我方与租户口径不变');
ok(R.scopedPoints(db, u('UOUR')).length === db.points.length, '我方运营看全域');
const tenant = { id: 'UT', name: '租户', role: 'tenant', tenantId: 'T1' };
ok(ids(R.scopedStations(db, tenant)) === 'ST-A1,ST-B1', '租户只看到自己柜位所在站点');
ok(R.scopedPoints(db, tenant).every(p => p.stationId === 'ST-A1'), '租户只看到承租站点上的点位（不因区域放大）');

/* ================= ④ 工单：指派给我的要看得到 ================= */
section('[4] 工单：本主体站点 + 指派给我（跨主体协同）');
ok(ids(R.scopedOrders(db, u('UA2'))) === 'WO1,WO3', '现场人员看到本主体站点工单 + 指派给自己的：' +
  ids(R.scopedOrders(db, u('UA2'))));
ok(ids(R.scopedOrders(db, u('UA1'))) === 'WO1', '管理员看本主体站点工单（WO3 站点不在本主体）');
ok(!R.scopedOrders(db, u('UA1')).some(o => o.id === 'WO2'), '看不到别家站点工单');

/* ================= ⑤ 真实库上跑一遍：同主体角色数量一致 ================= */
section('[5] 真实库校验：同主体、同区域范围一致');
// 注意：DB 被 _env 指到临时库（seed），这里直接读工作副本，验证真实主体下的角色一致性
let real = null;
try {
  real = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '../data/db.json'), 'utf8'));
} catch (e) { real = null; }
const lake = (real ? real.users : []).filter(x => x.partnerId === 'PA-03' && x.status !== '停用');
if (lake.length >= 2) {
  // 区域不同看到不同点位是设计如此：只负责「南太湖」的账号，该片区还没点位时就是 0，
  // 这不是 bug。所以按「数据区域」分组比较——同区域的人必须一致，跨区域不比。
  const groupOf = x => (Array.isArray(x.countyIds) ? x.countyIds.slice().sort().join(',') : '');
  const groups = {};
  lake.forEach(x => {
    const k = groupOf(x) || '（不设=全部）';
    (groups[k] = groups[k] || []).push(x);
  });
  const keys = Object.keys(groups);
  const detail = keys.map(k => {
    const counts = groups[k].map(x => R.scopedPoints(real, x).length);
    return k + '×' + counts.length + '→' + counts.join('/');
  });
  const sameInGroup = keys.every(k => {
    const counts = groups[k].map(x => R.scopedPoints(real, x).length);
    return counts.every(n => n === counts[0]);
  });
  ok(sameInGroup, 'PA-03 同区域账号看到同样多点位：' + detail.join(' | '));

  // 同一区域内：现场人员与管理员点位集合必须完全一致（区域决定看哪片，角色只管能不能改）
  const pairMsg = [];
  const pairOk = keys.every(k => {
    const g = groups[k];
    const staff = g.find(x => x.role === 'partner_staff');
    const admin = g.find(x => x.role === 'partner_admin');
    if (!staff || !admin) return true;
    const same = ids(R.scopedPoints(real, staff)) === ids(R.scopedPoints(real, admin));
    pairMsg.push(k + (same ? '✓' : '✗'));
    return same;
  });
  ok(pairOk, '同区域内现场人员与管理员点位集合一致' +
    (pairMsg.length ? '（' + pairMsg.join(' ') + '）' : '（无同区域成对样本）'));
} else {
  ok(true, '真实库里 PA-03 账号不足 2 个，跳过（不算失败）');
}

console.log('\n────────────────────────────────────');
console.log('数据范围按归属主体：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
