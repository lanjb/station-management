'use strict';
require('./_env');
// 自动化测试用「直传 userId」通道：线上默认关闭，只认登录令牌
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 人员的区域属性 + 区域层级锁定合作方
 * 运行：node tests/region-scope.test.js
 *
 * 业务口径（2026-12-08）：
 *   ① 人员除所属主体外还有「数据区域」；只看这些区域（含下级）的数据；
 *   ② 上级区域看得到下级，下级看不到上级；
 *   ③ 未设区域 = 本主体全部（主体级账号，兼容历史数据）；
 *   ④ 配置下级区域时合作方不能单独指定，永远等于上级合作方；
 *   ⑤ 账号编辑不传手机号时，原手机号不变（前端脱敏回显，不用重填）。
 */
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

let pass = 0, fail = 0;
const ok = (cond, msg, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra))); }
};
const section = t => console.log('\n' + t);

const U_ADMIN = 'U01';
const countyOf = name => DB.load().counties.find(c => c.name === name);

let seq = 0;
function mkPoint(countyId, partnerId) {
  const d = DB.load();
  seq += 1;
  const p = {
    id: 'PT9' + String(seq).padStart(2, '0'),
    code: 'TEST-RS' + String(seq).padStart(2, '0'),
    name: '区域测试点位' + seq, address: '测试路 ' + seq + ' 号',
    countyId, partnerId, lng: 120.1 + seq / 1000, lat: 30.1 + seq / 1000, acc: 8,
    stage: '初选', planResult: '', archive: '', received: false, stationId: '',
    reporter: '张伟', reporterId: 'U06', reporterRole: '选址员',
    createdAt: DB.now(), updatedAt: DB.now(),
    photos: [], judges: [], logs: []
  };
  d.points.push(p);
  DB.save();
  return p;
}

const tests = [];
const test = (n, f) => tests.push({ name: n, fn: f });

/* ================= 1. 纯函数：区域范围 ================= */

test('账号区域含下级：登记南浔区 → 可见南浔区 + 南浔镇', async () => {
  const d = DB.load();
  const top = (await call('POST', '/api/regions?userId=' + U_ADMIN,
    { name: '湖州市', city: '湖州市', partnerId: 'PA-01' })).json.data.region;
  const dist = (await call('POST', '/api/regions?userId=' + U_ADMIN,
    { name: '南浔区', city: '湖州市', parentId: top.id })).json.data.region;
  const town = (await call('POST', '/api/regions?userId=' + U_ADMIN,
    { name: '南浔镇', city: '湖州市', parentId: dist.id })).json.data.region;

  const u = { id: 'UT1', role: 'partner_admin', partnerId: 'PA-01', countyIds: [dist.id] };
  const scope = R.userScopeCountyIds(DB.load(), u);
  ok(scope.indexOf(dist.id) > -1 && scope.indexOf(town.id) > -1, '应含本级与下级', scope);
  ok(scope.indexOf(top.id) === -1, '不该含上级', scope);
  ok(R.userCountyIds(u).length === 1, '登记区域只有 1 个');

  // 下级账号只拿到自己
  const low = { id: 'UT2', role: 'partner_admin', partnerId: 'PA-01', countyIds: [town.id] };
  const lowScope = R.userScopeCountyIds(DB.load(), low);
  ok(lowScope.length === 1 && lowScope[0] === town.id, '下级账号只含自己', lowScope);
});

test('未设区域 = 本主体全部（兼容历史账号）', async () => {
  const d = DB.load();
  const u = d.users.find(x => x.id === 'U04');
  ok(R.userScopeCountyIds(d, u).length === 0, '没有区域属性时应为空（= 不限）');
  ok(R.inUserRegion(d, u, { countyId: countyOf('萧山区').id }), '萧山区数据应可见');
  ok(R.inUserRegion(d, u, { countyId: countyOf('余杭区').id }), '别家区域数据也放行（由主体过滤兜底）');
});

/* ================= 2. 接口：区域受限账号的可见范围 ================= */

let U_UP = '', U_LOW = '';
let PT_DIST = null, PT_TOWN = null;

test('建两个区域受限账号（上级 / 下级）', async () => {
  const up = await call('POST', '/api/users', {
    name: '南浔区管理员', phone: '13911110001', role: 'partner_admin',
    partnerId: 'PA-01', countyIds: [countyOf('南浔区').id], password: 'Qs@123456'
  }, U_ADMIN);
  ok(up.json.ok, '上级账号应能建：' + up.json.message);
  U_UP = up.json.data.id;
  ok((up.json.data.countyIds || []).length === 1, '区域应落库', up.json.data.countyIds);

  const low = await call('POST', '/api/users', {
    name: '南浔镇管理员', phone: '13911110002', role: 'partner_admin',
    partnerId: 'PA-01', countyIds: [countyOf('南浔镇').id], password: 'Qs@123456'
  }, U_ADMIN);
  ok(low.json.ok, '下级账号应能建：' + low.json.message);
  U_LOW = low.json.data.id;
});

test('上级账号看得到下级区域的数据', async () => {
  PT_DIST = mkPoint(countyOf('南浔区').id, 'PA-01');
  PT_TOWN = mkPoint(countyOf('南浔镇').id, 'PA-01');
  const b = await call('GET', '/api/bootstrap?userId=' + U_UP);
  const got = b.json.data.points.map(p => p.id);
  ok(got.indexOf(PT_DIST.id) > -1, '本级点位可见');
  ok(got.indexOf(PT_TOWN.id) > -1, '下级点位可见');
});

test('下级账号只看得到自己区域的数据', async () => {
  const b = await call('GET', '/api/bootstrap?userId=' + U_LOW);
  const got = b.json.data.points.map(p => p.id);
  ok(got.indexOf(PT_TOWN.id) > -1, '本级点位可见');
  ok(got.indexOf(PT_DIST.id) === -1, '上级点位不可见', got);
  ok(b.json.data.viewer.scope.indexOf('南浔镇') > -1, '范围文案应写清区域', b.json.data.viewer.scope);
});

test('下级账号改不了区域外的点位（403）', async () => {
  const r = await call('POST', '/api/points/' + PT_DIST.id + '/basic', {
    name: '改个名', address: 'x', lng: 120.1, lat: 30.1, photos: []
  }, U_LOW);
  ok(r.status === 403 || r.json.code === 'FORBIDDEN', '应 403', r.status + ' ' + r.json.code);
});

test('区域不属于本主体时拒绝建号（INVALID）', async () => {
  const r = await call('POST', '/api/users', {
    name: '跨区账号', phone: '13911110003', role: 'partner_admin',
    partnerId: 'PA-01', countyIds: [countyOf('余杭区').id], password: 'Qs@123456'
  }, U_ADMIN);
  ok(r.status === 400 && r.json.code === 'INVALID', '应 400 INVALID', r.status + ' ' + r.json.code);
  ok(/数据区域/.test(r.json.message), '提示要说清是区域问题：' + r.json.message);
});

/* ================= 3. 手机号：不传就不变（脱敏编辑） ================= */

test('编辑账号不传手机号：原号码不变', async () => {
  const before = DB.load().users.find(u => u.id === U_LOW).phone;
  const r = await call('PUT', '/api/users/' + U_LOW, { name: '南浔镇管理员（改名）' }, U_ADMIN);
  ok(r.json.ok, '应成功：' + r.json.message);
  const after = DB.load().users.find(u => u.id === U_LOW);
  ok(after.phone === before, '手机号不该被清空或改写', { before, after: after.phone });
  ok(after.name === '南浔镇管理员（改名）', '姓名应更新');
});

test('编辑账号传了打码手机号会被拒（不能把掩码写进库）', async () => {
  const r = await call('PUT', '/api/users/' + U_LOW, { phone: '139****0002' }, U_ADMIN);
  ok(r.status === 400 && /手机号/.test(r.json.message), '应 400 并说清手机号格式', r.status + ' ' + r.json.message);
  ok(DB.load().users.find(u => u.id === U_LOW).phone === '13911110002', '库里的号不该被污染');
});

/* ================= 4. 区域层级锁定合作方 ================= */

test('下级区域自动继承上级合作方', async () => {
  const dist = countyOf('南浔区');
  ok(dist.partnerId === 'PA-01', '下级区域应带上级的合作方', dist.partnerId);
  ok(R.partnerCountyIds(DB.load().partners.find(p => p.id === 'PA-01')).indexOf(dist.id) === -1,
    '下级区域不进「管辖区域」名单（由上级继承）');
});

test('显式给下级指定别家合作方 → 409 PARENT_PARTNER_LOCKED', async () => {
  const r = await call('POST', '/api/regions?userId=' + U_ADMIN,
    { name: '南浔镇二片', city: '湖州市', parentId: countyOf('南浔区').id, partnerId: 'PA-02' });
  ok(r.status === 409 && r.json.code === 'PARENT_PARTNER_LOCKED', '应 409', r.status + ' ' + r.json.code);
});

test('上级换合作方：未确认不划转 → REGION_IN_USE', async () => {
  const top = countyOf('湖州市');
  const r = await call('PUT', '/api/regions/' + top.id + '?userId=' + U_ADMIN, { partnerId: 'PA-02' });
  ok(r.status === 409 && r.json.code === 'REGION_IN_USE', '应 409 REGION_IN_USE', r.status + ' ' + r.json.code);
});

test('上级换合作方并确认划转：整棵树与资产一起跟随', async () => {
  const top = countyOf('湖州市');
  const r = await call('PUT', '/api/regions/' + top.id + '?userId=' + U_ADMIN,
    { partnerId: 'PA-02', moveAssets: true });
  ok(r.json.ok, '应成功：' + r.json.message);
  const d = DB.load();
  ok(d.counties.find(c => c.id === top.id).partnerId === 'PA-02', '顶级区域应改归 PA-02');
  ok(d.counties.find(c => c.id === countyOf('南浔区').id).partnerId === 'PA-02', '下级区域应一起跟随');
  ok(d.points.find(p => p.id === PT_TOWN.id).partnerId === 'PA-02', '下级点位应一并划转');
  ok(R.partnerCountyIds(d.partners.find(p => p.id === 'PA-02')).indexOf(top.id) > -1,
    'PA-02 的管辖区域应含湖州市');
  ok(R.partnerCountyIds(d.partners.find(p => p.id === 'PA-01')).indexOf(top.id) === -1,
    'PA-01 的管辖区域应移除湖州市');
});

/* ================= 5. 合作方人员也能带区域 ================= */

test('合作方管理员新增人员时指定数据区域', async () => {
  const r = await call('POST', '/api/partners/PA-01/staff', {
    name: '片区现场', phone: '13911110009', title: '选址员',
    countyIds: [countyOf('萧山区').id], stationIds: []
  }, 'U04');
  ok(r.json.ok, '应成功：' + r.json.message);
  ok((r.json.data.countyIds || []).length === 1, '区域应落库', r.json.data.countyIds);
  ok(r.json.data.scope.indexOf('萧山区') > -1, '范围文案应含区域', r.json.data.scope);
});

test('合作方管理员给人员指定别家区域被拒', async () => {
  const r = await call('POST', '/api/partners/PA-01/staff', {
    name: '越界现场', phone: '13911110010', title: '选址员',
    countyIds: [countyOf('余杭区').id]
  }, 'U04');
  ok(r.status === 400 && /数据区域/.test(r.json.message), '应 400 并说明区域问题', r.status + ' ' + r.json.message);
});

/* ================= 6. 写操作闸门：先主体，后区域 ================= */

/**
 * 回归 2026-12-08 自检发现的口子：holdPoint 等建设类接口原先只有 caps 校验，
 * 没有主体校验；inUserRegion 对「未设区域」的账号一律放行，于是 A 合作方的
 * 现场人员能把 B 合作方的点位挂起。闸门必须先判主体、再判区域。
 */
test('跨主体写点位被拦（不只看列表裁剪）', async () => {
  const d = DB.load();
  const mine = mkPoint('C-XS', 'PA-01');
  const other = mkPoint('C-XS', 'PA-02');
  mine.stage = '建设';
  other.stage = '建设';
  DB.save();
  const staff = d.users.find(u => u.partnerId === 'PA-01' && u.role === 'partner_staff');

  const r1 = await call('POST', '/api/points/' + other.id + '/hold',
    { reason: '其他', note: '跨主体越权测试' }, staff.id);
  ok(r1.status === 403 && /不属于本合作方/.test(r1.json.message),
    '别家点位不能挂起：' + r1.status + ' ' + r1.json.message);

  const r2 = await call('POST', '/api/points/' + mine.id + '/hold',
    { reason: '其他', note: '本主体点位可以挂起' }, staff.id);
  ok(r2.status === 200, '本主体点位可以挂起：' + r2.status + ' ' + r2.json.message);
});

test('区域受限账号：本区域内可写、区域外 403', async () => {
  const d = DB.load();
  const xs = countyOf('萧山区');
  const yh = countyOf('余杭区');
  const inside = mkPoint('C-XS', 'PA-01');
  const outside = mkPoint('C-XS', 'PA-01');   // 同主体，但归在别处区域
  inside.stage = '建设';
  outside.stage = '建设';
  outside.countyId = yh.id;                    // 同主体、区域外
  outside.partnerId = 'PA-01';
  DB.save();

  const r0 = await call('POST', '/api/partners/PA-01/staff', {
    name: '仅萧山现场', phone: '13911110011', title: '选址员',
    countyIds: [xs.id]
  }, 'U04');
  ok(r0.json.ok, '建区域受限账号：' + r0.json.message);
  const uid = r0.json.data.id;

  const r1 = await call('POST', '/api/points/' + inside.id + '/hold',
    { reason: '其他', note: '本区域内应当可以' }, uid);
  ok(r1.status === 200, '区域内可写：' + r1.status + ' ' + r1.json.message);

  const r2 = await call('POST', '/api/points/' + outside.id + '/hold',
    { reason: '其他', note: '区域外应当被拒' }, uid);
  ok(r2.status === 403 && /数据区域/.test(r2.json.message),
    '区域外 403：' + r2.status + ' ' + r2.json.message);
});

/* ---------------- 运行 ---------------- */
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port;
  DB.reset();

  for (const tc of tests) {
    try { await tc.fn(); }
    catch (e) { fail++; console.log('  ✗ ' + tc.name + '  :: ' + e.message); }
  }
  console.log('\n────────────────────────────────────');
  console.log('区域属性与层级锁定：' + pass + ' 通过 / ' + fail + ' 失败 / 共 ' + tests.length + ' 项');

  DB.reset();
  server.close();
  process.exit(fail ? 1 : 0);
})();
