'use strict';
// 自动化测试用「直传 userId」通道：线上默认关闭，只认登录令牌
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 区域层级 + 点位归属调整
 * 运行：node tests/region-tree.test.js
 *
 * 守住的事：
 *   ① 区域可挂上级（多级），返回层级/上级/下级，父区域能看到子区域
 *   ② 不成环、不超深：挂到自己的下级 / 自己当上级 一律拒绝
 *   ③ 有下级区域的区域不能删（否则树断成孤儿）
 *   ④ 上级区域合作方能看下级区域**仍随自己**的数据；下级已单独归属别家则看不到（不跨主体）
 *   ⑤ 现场人员与管理员同范围：本主体全部数据（2026-12-08 口径：范围只跟主体走）
 *   ⑥ 点位改区县/合作方：只能改初选未接收的；合作方必须负责该区县；全程留痕
 */
require('./_env');
const { server } = require('../index');
const DB = require('../lib/store');
const R = require('../lib/rules');

let BASE = '';
async function call(method, p, body, uid) {
  const res = await fetch(BASE + p, {
    method,
    headers: Object.assign({ 'Content-Type': 'application/json' }, uid ? { 'x-user-id': uid } : {}),
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, json: await res.json().catch(() => ({ ok: false, message: 'no json' })) };
}

const tests = [];
const test = (n, f) => tests.push({ name: n, fn: f });
const ok = (cond, msg) => { if (!cond) throw new Error(msg); };

const U_ADMIN = 'U01';       // 我方运营管理员（*）
const U_PLANNER = 'U02';     // 我方规划（含 point.receive）
const U_PA1 = 'U04';         // PA-01 巧储 管理员
const U_PA1_STAFF = 'U06';   // PA-01 现场人员
const U_PA2 = 'U08';         // PA-02 群力 管理员

const countyOf = name => DB.load().counties.find(c => c.name === name);

let seq = 0;
/** 直接在库里造一条「已上报、待接收」的初选点位（走接口要先传三张照片，测试只关心归属） */
function mkPoint(countyId, partnerId, extra) {
  const d = DB.load();
  seq += 1;
  const id = 'PT8' + String(seq).padStart(2, '0');
  // 上报人跟着归属走：若造的是 PA-02 的点位却把上报人写成 PA-01 的人，
  // 「现场人员只看本人上报」会把范围判定搅乱，测出来的结论就不对了
  const rep = partnerId === 'PA-02' ? { name: '刘洋', id: 'U09' } : { name: '张伟', id: U_PA1_STAFF };
  const p = {
    id, code: 'TEST-AS' + String(seq).padStart(2, '0'),
    name: '归属测试点位' + seq, address: '测试路 ' + seq + ' 号',
    countyId, partnerId, lng: 120.1 + seq / 1000, lat: 30.1 + seq / 1000, acc: 8,
    stage: '初选', planResult: '', archive: '', received: false, stationId: '',
    reporter: rep.name, reporterId: rep.id, reporterRole: '选址员',
    createdAt: DB.now(), updatedAt: DB.now(),
    photos: [], judges: [], logs: []
  };
  Object.assign(p, extra || {});
  d.points.push(p);
  DB.save();
  return p;
}

/* ================= 区域层级 ================= */

test('新增顶级区域：level 1、无上级、childCount 0', async () => {
  const r = await call('POST', '/api/regions?userId=' + U_ADMIN,
    { name: '湖州市', city: '湖州市', partnerId: 'PA-01' });
  ok(r.json.ok, '应成功：' + r.json.message);
  const reg = r.json.data.region;
  ok(reg.level === 1, '应为 1 级，实际 ' + reg.level);
  ok(reg.parentId === '' && reg.parentName === '', '顶级区域不该有上级');
  ok(reg.childCount === 0 && Array.isArray(reg.childIds) && reg.childIds.length === 0, '不该有下级');
});

test('区域可挂上级：子区域 level 2，父区域 childIds 里出现它', async () => {
  const top = countyOf('湖州市');
  // 不传 partnerId：下级区域的合作方固定随上级（2026-12-08）
  const r = await call('POST', '/api/regions?userId=' + U_ADMIN,
    { name: '南浔区', city: '湖州市', parentId: top.id });
  ok(r.json.ok, '应成功：' + r.json.message);
  const reg = r.json.data.region;
  ok(reg.parentId === top.id, '上级未写入：' + reg.parentId);
  ok(reg.parentName === '湖州市', '应带上级名称：' + reg.parentName);
  ok(reg.level === 2, '应为 2 级，实际 ' + reg.level);
  ok(reg.partnerId === 'PA-01', '下级区域合作方应随上级 PA-01，实际 ' + reg.partnerId);

  const list = await call('GET', '/api/regions?userId=' + U_ADMIN);
  const topRow = list.json.data.list.find(x => x.id === top.id);
  ok(topRow.childIds.indexOf(reg.id) > -1, '父区域 childIds 未包含子区域');
  ok(topRow.childCount === 1, '父区域 childCount 应为 1，实际 ' + topRow.childCount);
});

test('支持三级：南浔镇挂到南浔区下', async () => {
  const parent = countyOf('南浔区');
  const r = await call('POST', '/api/regions?userId=' + U_ADMIN,
    { name: '南浔镇', city: '湖州市', parentId: parent.id });
  ok(r.json.ok, '应成功：' + r.json.message);
  ok(r.json.data.region.level === 3, '应为 3 级，实际 ' + r.json.data.region.level);
  ok(r.json.data.region.partnerId === 'PA-01', '三级区域同样随上级，实际 ' + r.json.data.region.partnerId);
});

test('下级区域不能单独指定合作方（PARENT_PARTNER_LOCKED）', async () => {
  const parent = countyOf('南浔区');
  const r = await call('POST', '/api/regions?userId=' + U_ADMIN,
    { name: '南浔镇别家', city: '湖州市', parentId: parent.id, partnerId: 'PA-02' });
  ok(r.status === 409 && r.json.code === 'PARENT_PARTNER_LOCKED',
    '应 409 PARENT_PARTNER_LOCKED，实际 ' + r.status + ' ' + r.json.code);
  ok(/上级/.test(r.json.message), '提示要说清「跟上级」：' + r.json.message);
  ok(!countyOf('南浔镇别家'), '被拒的区域不应落库');
});

test('改上级即跟随新上级的合作方（下级不能自己选）', async () => {
  const top = countyOf('湖州市');       // PA-01
  const r = await call('PUT', '/api/regions/' + countyOf('南浔镇').id + '?userId=' + U_ADMIN,
    { parentId: top.id, partnerId: 'PA-02' });
  ok(r.status === 409 && r.json.code === 'PARENT_PARTNER_LOCKED',
    '显式指定别家应被拒：' + r.status + ' ' + r.json.code);
  ok(countyOf('南浔镇').parentId === countyOf('南浔区').id, '被拒后上级不应变化');
});

test('上级区域不能是自己（400 INVALID）', async () => {
  const c = countyOf('南浔区');
  const r = await call('PUT', '/api/regions/' + c.id + '?userId=' + U_ADMIN, { parentId: c.id });
  ok(r.status === 400 && r.json.code === 'INVALID', '应 400，实际 ' + r.status + ' ' + r.json.code);
  ok(/不能是自己/.test(r.json.message), '提示要说清原因：' + r.json.message);
});

test('不能把区域挂到自己的下级下面（成环被拒）', async () => {
  const c = countyOf('南浔区');
  const kid = countyOf('南浔镇');
  const r = await call('PUT', '/api/regions/' + c.id + '?userId=' + U_ADMIN, { parentId: kid.id });
  ok(r.status === 400 && r.json.code === 'INVALID', '应 400，实际 ' + r.status + ' ' + r.json.code);
  ok(/环/.test(r.json.message), '提示应提到成环：' + r.json.message);
  ok(countyOf('南浔区').parentId === countyOf('湖州市').id, '被拒后上级不应变化');
});

test('上级区域不存在被拒，且不留半改', async () => {
  const c = countyOf('南浔区');
  const before = c.parentId;
  const r = await call('PUT', '/api/regions/' + c.id + '?userId=' + U_ADMIN, { parentId: 'C-99' });
  ok(r.status === 400 && /不存在/.test(r.json.message), '应 400：' + r.status + ' ' + r.json.message);
  ok(countyOf('南浔区').parentId === before, '被拒后上级不应变化');
});

test('层级上限 5 级：第 6 级被拒', async () => {
  const names = ['层级四', '层级五', '层级六'];
  let parentId = countyOf('南浔镇').id;
  const created = [];
  for (const n of names) {
    const r = await call('POST', '/api/regions?userId=' + U_ADMIN, { name: n, city: '湖州市', parentId });
    if (n === '层级六') {
      ok(r.status === 400 && /5 级/.test(r.json.message), '第 6 级应被拒：' + r.status + ' ' + r.json.message);
    } else {
      ok(r.json.ok, '第 ' + (created.length + 4) + ' 级应能建：' + r.json.message);
      created.push(r.json.data.region.id);
      parentId = r.json.data.region.id;
    }
  }
  ok(!countyOf('层级六'), '超深区域不应落库');
});

test('有下级区域的区域不能删除（409 REGION_HAS_CHILDREN）', async () => {
  const top = countyOf('湖州市');
  const r = await call('DELETE', '/api/regions/' + top.id + '?userId=' + U_ADMIN);
  ok(r.status === 409 && r.json.code === 'REGION_HAS_CHILDREN', '应 409，实际 ' + r.status + ' ' + r.json.code);
  ok(/下级区域/.test(r.json.message) && /南浔区/.test(r.json.message), '提示要列出下级：' + r.json.message);
  ok(!!countyOf('湖州市'), '区域不应被删');
});

/* ================= 上级看下级（人员的区域属性） ================= */

let U_REGION_UP = '';    // 南浔区（上级）
let U_REGION_LOW = '';   // 南浔镇（下级）
let PT_UP = null, PT_LOW = null;

test('建两个区域受限账号：上级区域 / 下级区域', async () => {
  const up = await call('POST', '/api/users', {
    name: '南浔区管理员', phone: '13900000001', role: 'partner_admin',
    partnerId: 'PA-01', countyIds: [countyOf('南浔区').id], password: 'Qs@123456'
  }, U_ADMIN);
  ok(up.json.ok, '上级账号应能建：' + up.json.message);
  U_REGION_UP = up.json.data.id;
  ok((up.json.data.countyIds || []).length === 1, '区域应落库：' + JSON.stringify(up.json.data.countyIds));

  const low = await call('POST', '/api/users', {
    name: '南浔镇管理员', phone: '13900000002', role: 'partner_admin',
    partnerId: 'PA-01', countyIds: [countyOf('南浔镇').id], password: 'Qs@123456'
  }, U_ADMIN);
  ok(low.json.ok, '下级账号应能建：' + low.json.message);
  U_REGION_LOW = low.json.data.id;
});

test('上级区域账号看得到下级区域的数据', async () => {
  PT_UP = mkPoint(countyOf('南浔区').id, 'PA-01');
  PT_LOW = mkPoint(countyOf('南浔镇').id, 'PA-01');
  const b = await call('GET', '/api/bootstrap?userId=' + U_REGION_UP);
  const ids = b.json.data.points.map(p => p.id);
  ok(ids.indexOf(PT_UP.id) > -1, '本区域点位应可见');
  ok(ids.indexOf(PT_LOW.id) > -1, '下级区域点位应可见（上级看下级）');
});

test('下级区域账号只看得到自己区域的数据', async () => {
  const b = await call('GET', '/api/bootstrap?userId=' + U_REGION_LOW);
  const ids = b.json.data.points.map(p => p.id);
  ok(ids.indexOf(PT_LOW.id) > -1, '本区域点位应可见');
  ok(ids.indexOf(PT_UP.id) === -1, '上级区域点位不该可见');
  const sub = R.countySubtree(DB.load(), countyOf('南浔镇').id);
  ok(b.json.data.counties.every(c => sub.indexOf(c.id) > -1),
    '区域列表只能是本级及其下级：' + b.json.data.counties.map(c => c.name).join(','));
  ok(b.json.data.counties.every(c => c.id !== countyOf('南浔区').id), '上级区域不该出现');
});

test('区域受限账号改不了区域外的点位（403）', async () => {
  const rev = await call('POST', '/api/points/' + PT_UP.id + '/basic', {
    name: '改个名', address: 'x', lng: 120.1, lat: 30.1, photos: []
  }, U_REGION_LOW);
  ok(rev.status === 403 || rev.json.code === 'FORBIDDEN', '应 403：' + rev.status + ' ' + rev.json.code);
  const del = await call('POST', '/api/points/' + PT_UP.id + '/delete', {}, U_REGION_LOW);
  ok(del.status === 403 || del.json.code === 'FORBIDDEN', '删除也应被拒：' + del.status + ' ' + del.json.code);
  ok(DB.load().points.some(p => p.id === PT_UP.id), '点位应仍在');
});

test('区域受限账号看不到上级区域的人，能看到本区域的人', async () => {
  const b = await call('GET', '/api/bootstrap?userId=' + U_REGION_LOW);
  const ids = b.json.data.users.map(u => u.id);
  ok(ids.indexOf(U_REGION_LOW) > -1, '自己要看得到');
  ok(ids.indexOf(U_REGION_UP) === -1, '上级区域的人不该看到');
});

test('未设区域的账号仍看本主体全部（主体级账号）', async () => {
  const b = await call('GET', '/api/bootstrap?userId=' + U_PA1);
  const ids = b.json.data.points.map(p => p.id);
  ok(ids.indexOf(PT_UP.id) > -1 && ids.indexOf(PT_LOW.id) > -1, '主体级账号应看到整棵树的数据');
});

test('下级区域不单列进合作方管辖区域（由上级继承）', async () => {
  const d = DB.load();
  const pa1 = d.partners.find(x => x.id === 'PA-01');
  const town = countyOf('南浔镇');
  ok(town.partnerId === 'PA-01', '区域记录上的归属应随上级：' + town.partnerId);
  ok(R.partnerCountyIds(pa1).indexOf(town.id) === -1, '下级区域不该进「管辖区域」名单');
  ok(R.countyOwnerId(d, town.id) === 'PA-01', '归属解析仍应得到 PA-01');
});


test('现场人员与管理员同范围：本主体全部点位都能看到', async () => {
  const db = DB.load();
  const b = await call('GET', '/api/bootstrap?userId=' + U_PA1_STAFF);
  const pts = b.json.data.points;
  const own = db.points.filter(p => R.ownerPartnerId(db, p) === 'PA-01');
  ok(pts.length === own.length, 'staff 应看到本主体全部点位：' + pts.length + '/' + own.length);
  ok(pts.every(p => R.ownerPartnerId(db, p) === 'PA-01'), '不应越出本主体');

  const admin = await call('GET', '/api/bootstrap?userId=' + U_PA1);
  ok(admin.json.data.points.length === pts.length,
    '现场人员与管理员可见数量应一致：' + pts.length + ' vs ' + admin.json.data.points.length);
});

test('区域接口给合作方返回 inherited 标记与下级区域', async () => {
  const r = await call('GET', '/api/regions?userId=' + U_PA1);
  ok(r.json.ok, '应可读：' + JSON.stringify(r.json).slice(0, 120));
  const ids = r.json.data.list.map(x => x.id);
  ok(ids.indexOf(countyOf('南浔区').id) > -1, '应含自己的区域');
  ok(ids.indexOf(countyOf('南浔镇').id) > -1, '应含下级区域');
  const town = r.json.data.list.find(x => x.id === countyOf('南浔镇').id);
  ok(town.inherited === true, '下级区域应标 inherited');
  ok(r.json.data.summary.inherited >= 1, '汇总应统计继承来的区域');
});

test('父区域的家底统计含下级（subtree），自身统计不受影响', async () => {
  const topId = countyOf('湖州市').id;
  const r = await call('GET', '/api/regions?userId=' + U_ADMIN);
  const top = r.json.data.list.find(x => x.id === topId);
  ok(top.stats.points === 0, '顶级区域自己没有点位，实际 ' + top.stats.points);
  ok(top.subtree.points >= 1, '含下级统计应有点位，实际 ' + top.subtree.points);
  ok(top.subtree.regions >= 4, '含下级区域数应覆盖整棵树，实际 ' + top.subtree.regions);
});

/* ================= 点位归属调整 ================= */

test('改区县：同一合作方下调到另一个区县，留痕并返回 changed', async () => {
  const target = countyOf('南浔区');   // PA-01 名下
  const p = mkPoint('C-XS', 'PA-01');
  const r = await call('POST', '/api/points/' + p.id + '/assign', { countyId: target.id }, U_PLANNER);
  ok(r.json.ok, '应成功：' + r.json.message);
  ok(r.json.data.changed === true, '应回 changed:true');
  const after = DB.load().points.find(x => x.id === p.id);
  ok(after.countyId === target.id, '区县未改：' + after.countyId);
  ok(after.partnerId === 'PA-01', '合作方应沿用（该区县也归 PA-01）');
  ok(after.assignCount === 1 && after.assignBy, '应记录调整次数与操作人');
  ok(after.logs.some(l => /调整归属/.test(l.text) && /区县/.test(l.text)), '点位日志应有区县变更');
});

test('改合作方：只给区县不给合作方时，按区县归属自动带出', async () => {
  const town = countyOf('余杭区');   // PA-02
  const p = mkPoint('C-XS', 'PA-01');
  const r = await call('POST', '/api/points/' + p.id + '/assign', { countyId: town.id }, U_ADMIN);
  ok(r.json.ok, '应成功：' + r.json.message);
  const after = DB.load().points.find(x => x.id === p.id);
  ok(after.partnerId === 'PA-02', '合作方应跟着区县变成 PA-02，实际 ' + after.partnerId);
  ok(after.logs.some(l => /合作方/.test(l.text)), '日志应记合作方变更');
});

test('合作方必须负责该区县：不负责时被拒并说清它管哪些', async () => {
  const town = countyOf('余杭区');   // 归 PA-02
  const p = mkPoint('C-XS', 'PA-01');
  const r = await call('POST', '/api/points/' + p.id + '/assign',
    { countyId: town.id, partnerId: 'PA-01' }, U_ADMIN);
  ok(r.status === 400 && r.json.code === 'INVALID', '应 400，实际 ' + r.status + ' ' + r.json.code);
  ok(/不负责/.test(r.json.message) && /余杭区/.test(r.json.message), '提示要说清冲突：' + r.json.message);
  ok(DB.load().points.find(x => x.id === p.id).countyId === 'C-XS', '被拒后归属不应变化');
});

test('已终止合作的合作方不能承接（INVALID）', async () => {
  const p = mkPoint('C-XS', 'PA-01');
  const d = DB.load();
  const pa1 = d.partners.find(x => x.id === 'PA-01');
  const keep = pa1.status;
  pa1.status = '已终止';
  const r = await call('POST', '/api/points/' + p.id + '/assign', { partnerId: 'PA-01' }, U_ADMIN);
  pa1.status = keep;
  ok(r.status === 400 && /已终止/.test(r.json.message), '应 400：' + r.status + ' ' + r.json.message);
});

test('归属没变化时返回 changed:false，不写日志', async () => {
  const p = mkPoint('C-XS', 'PA-01');
  const before = DB.load().points.find(x => x.id === p.id).logs.length;
  const r = await call('POST', '/api/points/' + p.id + '/assign', { countyId: 'C-XS' }, U_ADMIN);
  ok(r.json.ok && r.json.data.changed === false, '应 changed:false：' + JSON.stringify(r.json.data && r.json.data.changed));
  ok(DB.load().points.find(x => x.id === p.id).logs.length === before, '无变化不该加日志');
});

test('合作方身份不能改归属（403）', async () => {
  const p = mkPoint('C-XS', 'PA-01');
  const r = await call('POST', '/api/points/' + p.id + '/assign', { countyId: 'C-YH' }, U_PA1);
  ok(r.status === 403 || r.json.code === 'FORBIDDEN', '应 403，实际 ' + r.status + ' ' + r.json.code);
});

test('已接收 / 已进入规划：普通规划岗不能再改（LOCKED，提示找 Admin）', async () => {
  const p = mkPoint('C-XS', 'PA-01', { received: true, stage: '规划' });
  const r = await call('POST', '/api/points/' + p.id + '/assign', { countyId: 'C-YH' }, U_PLANNER);
  ok(r.json.code === 'LOCKED', '应为 LOCKED，实际 ' + r.status + ' ' + r.json.code);
  ok(/规划/.test(r.json.message) && /Admin/.test(r.json.message), '提示要说清当前阶段与请找 Admin：' + r.json.message);
  ok(DB.load().points.find(x => x.id === p.id).countyId === 'C-XS', '被拒后归属不应变化');
});

test('Admin 可纠正已进入规划的点位归属（区县 / 合作方一起变）', async () => {
  const p = mkPoint('C-XS', 'PA-01', { received: true, stage: '规划' });
  const r = await call('POST', '/api/points/' + p.id + '/assign', { countyId: countyOf('余杭区').id }, U_ADMIN);
  ok(r.json.ok, 'Admin 应可改：' + r.json.message);
  ok(r.json.data.changed === true, '应 changed:true');
  const after = DB.load().points.find(x => x.id === p.id);
  ok(after.countyId === countyOf('余杭区').id && after.partnerId === 'PA-02',
    '区县/合作方应一起更新：' + after.countyId + '/' + after.partnerId);
  ok(after.logs.some(l => /调整归属/.test(l.text)), '点位日志应记调整');
  const hit = (DB.load().logs || []).find(l => String(l.action || '').indexOf(p.code) > -1 && /调整点位归属/.test(l.action));
  ok(!!hit && /管理员/.test(hit.action), '审计日志应标出管理员调整：' + (hit && hit.action));
});

test('Admin 调整后：关联站点的区县 / 合作方同步更新', async () => {
  const d = DB.load();
  const p = mkPoint('C-XS', 'PA-01', { received: true, stage: '启用', stationId: 'ST-SYNC-1' });
  d.stations.push({
    id: 'ST-SYNC-1', code: 'TEST-ST-1', name: '同步测试站', pointId: p.id,
    countyId: 'C-XS', partnerId: 'PA-01', address: '测试路 1 号', lng: 120.1, lat: 30.1,
    N: 2, state: '已启用', openedAt: DB.now(), rentable: 2
  });
  DB.save();
  const r = await call('POST', '/api/points/' + p.id + '/assign', { countyId: countyOf('余杭区').id }, U_ADMIN);
  ok(r.json.ok, '应成功：' + r.json.message);
  const after = DB.load();
  const st = after.stations.find(s => s.id === 'ST-SYNC-1');
  ok(st.countyId === countyOf('余杭区').id, '站点区县应同步：' + st.countyId);
  ok(st.partnerId === 'PA-02', '站点合作方应同步：' + st.partnerId);
  ok(Array.isArray(r.json.data.syncedStations) && r.json.data.syncedStations.indexOf('ST-SYNC-1') > -1,
    '返回应带 syncedStations：' + JSON.stringify(r.json.data.syncedStations));
  const pp = after.points.find(x => x.id === p.id);
  ok(pp.logs.some(l => /同步站点/.test(l.text) && /ST-SYNC-1/.test(l.text)), '点位日志应写明同步了哪些站点');
  // 数据范围随即按新区县走：新主体（PA-02）能看到，原主体（PA-01）看不到（bootstrap 按身份裁剪）
  const b2 = await call('GET', '/api/bootstrap?userId=U08');
  ok(b2.json.ok && (b2.json.data.points || []).some(x => x.id === p.id), '新区县合作方应能看到该点位');
  const b1 = await call('GET', '/api/bootstrap?userId=U04');
  ok(b1.json.ok && !(b1.json.data.points || []).some(x => x.id === p.id), '原合作方不应再看到该点位');
  ok(!(b1.json.data.stations || []).some(x => x.id === 'ST-SYNC-1'), '原合作方不应再看到同步后的站点');
  ok((b2.json.data.stations || []).some(x => x.id === 'ST-SYNC-1'), '新区县合作方应能看到同步后的站点');
});

test('区县不存在给 400，且不改动点位', async () => {
  const p = mkPoint('C-XS', 'PA-01');
  const r = await call('POST', '/api/points/' + p.id + '/assign', { countyId: 'C-99' }, U_ADMIN);
  ok(r.status === 400 && /不存在/.test(r.json.message), '应 400：' + r.status + ' ' + r.json.message);
  ok(DB.load().points.find(x => x.id === p.id).countyId === 'C-XS', '不应改动');
});

test('调整归属写进审计日志（含编码与前后值）', async () => {
  const p = mkPoint('C-XS', 'PA-01');
  const code = p.code;
  await call('POST', '/api/points/' + p.id + '/assign', { countyId: countyOf('余杭区').id }, U_ADMIN);
  // 审计日志字段是 action（不是 text），老测试踩过一次，这里按真实结构断言
  const logs = DB.load().logs || [];
  const hit = logs.find(l => String(l.action || '').indexOf(code) > -1 && /调整点位归属/.test(l.action));
  ok(!!hit, '审计日志里应能按编码找到这次调整');
  ok(/余杭区/.test(hit.action), '日志应写清新区县：' + hit.action);
  ok(/巧储/.test(hit.action) && /群力/.test(hit.action), '日志应写清合作方前后值：' + hit.action);
});

/* ---------------- 运行 ---------------- */
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port;
  DB.reset();

  let pass = 0, fail = 0;
  const fails = [];
  for (const tc of tests) {
    try {
      await tc.fn();
      pass++;
      console.log('  PASS  ' + tc.name);
    } catch (e) {
      fail++;
      fails.push({ name: tc.name, msg: e.message });
      console.log('  FAIL  ' + tc.name + '  :: ' + e.message);
    }
  }
  console.log('\n────────────────────────────────────');
  console.log('区域层级与归属调整：' + pass + ' 通过 / ' + fail + ' 失败 / 共 ' + tests.length + ' 项');
  if (fail) fails.forEach(f => console.log('   ✗ ' + f.name + ' — ' + f.msg));

  DB.reset();
  server.close();
  process.exit(fail ? 1 : 0);
})();
