'use strict';
require('./_env');
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 平台最高方（总部主体）：人员默认查看全部区域数据，不用配置
 * 运行：node tests/partner-platform.test.js
 *
 * 业务口径（2026-12-30）：
 *   ① 平台最高方是「合作方主体」上的标记（partners.isPlatform），全库只能有一家；
 *   ② 该主体下的全部人员（管理员/现场/只读）默认查看全部区域数据，
 *      不需要给每个人配「数据区域」；账号上即便留着旧区域配置也不生效；
 *   ③ 读范围与我方一致（点位/站点/人员/区域/合作方全量），能做什么仍由角色 caps 决定；
 *   ④ 普通合作方口径不变：只看本主体 + 自己区域，跨主体一律 403。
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
const U_PA1_ADMIN = 'U04';   // 杭州巧储合作方管理员
const U_PA1_STAFF = 'U06';   // 杭州巧储现场人员
const U_PA2_ADMIN = 'U08';   // 群力资产合作方管理员
const U_PA2_STAFF = 'U09';   // 群力资产现场人员

/** 当前库里的全域条数（用于对照平台方能看到多少） */
const totalOf = () => {
  const d = DB.load();
  return {
    points: (d.points || []).length,
    stations: (d.stations || []).length,
    counties: (d.counties || []).length,
    partners: (d.partners || []).length,
    users: (d.users || []).length
  };
};

/** 一份能通过全部必填校验的上报体（三类照片 + 施工规格 + 供电坐标） */
let seq = 0;
function reportBody(countyId, extra) {
  seq += 1;
  return Object.assign({
    name: '平台方全域上报测试点' + seq,
    address: '测试路 ' + seq + ' 号',
    countyId,
    lng: 119.9 + seq / 1000,
    lat: 30.2 + seq / 1000,
    acc: 8,
    cable: '6方',
    cableLen: 30,
    cabinetCount: 2,
    baseCount: 2,
    powerLng: 119.901 + seq / 1000,
    powerLat: 30.201 + seq / 1000,
    photos: [
      { cat: 'site', url: '/api/photos/PIC-9001?k=t' },
      { cat: 'around', url: '/api/photos/PIC-9002?k=t' },
      { cat: 'power', url: '/api/photos/PIC-9003?k=t' }
    ]
  }, extra || {});
}

/** 修订体：沿用该点位现有照片，保证三类齐备 */
function reviseBody(p, extra) {
  return Object.assign({
    name: (p.name || '点位') + '·平台方修订',
    address: (p.address || '测试路') + '（核实）',
    remark: '平台方核对资料',
    lng: p.lng,
    lat: p.lat,
    cable: p.cable || '6方',
    cableLen: p.cableLen || 30,
    cabinetCount: p.cabinetCount || 2,
    baseCount: p.baseCount || 2,
    powerLng: p.powerLng || p.lng,
    powerLat: p.powerLat || p.lat,
    photos: (p.photos || []).map(x => ({ cat: x.cat, label: x.label || '', url: x.url }))
      .filter(x => /^\/api\/photos\//.test(x.url))
  }, extra || {});
}

const tests = [];
const test = (n, f) => tests.push({ name: n, fn: f });

/* ================= 1. 标记设置 ================= */

test('平台最高方可通过接口设置（PUT /api/partners/PA-01）', async () => {
  const r = await call('PUT', '/api/partners/PA-01', { isPlatform: true }, U_ADMIN);
  ok(r.status === 200 && r.json.ok, '设置成功：' + r.status + ' ' + JSON.stringify(r.json.message || ''));
  ok(DB.load().partners.find(p => p.id === 'PA-01').isPlatform === true, '库里 PA-01.isPlatform = true');
});

test('平台最高方全库只能有一家：再给 PA-02 设置被拒', async () => {
  const r = await call('PUT', '/api/partners/PA-02', { isPlatform: true }, U_ADMIN);
  ok(r.status === 400 || r.status === 409, '被拒：' + r.status);
  ok(/平台最高方只能设一家/.test(r.json.message || ''), '文案说清唯一性：' + (r.json.message || ''));
  ok(!DB.load().partners.find(p => p.id === 'PA-02').isPlatform, 'PA-02 未被写上平台标记');
});

/* ================= 2. 读范围：全域 ================= */

test('平台方管理员：即使账号上仍配着区域（C-XS），bootstrap 也是全量', async () => {
  // 模拟「账号上留着旧的数据区域配置」——平台方不应被它限制
  const d = DB.load();
  d.users.find(u => u.id === U_PA1_ADMIN).countyIds = ['C-XS'];
  DB.save();

  const r = await call('GET', '/api/bootstrap', null, U_PA1_ADMIN);
  const b = r.json.data;
  const all = totalOf();
  ok(r.status === 200 && b.viewer.isPlatform === true, 'viewer.isPlatform = true');
  ok(/平台方/.test(b.viewer.scope) && /全部区域/.test(b.viewer.scope),
    '范围文案标明平台方全域：' + b.viewer.scope);
  ok(b.points.length === all.points, '点位全量：' + b.points.length + ' / ' + all.points);
  ok(b.stations.length === all.stations, '站点全量：' + b.stations.length + ' / ' + all.stations);
  ok(b.counties.length === all.counties, '区域全量：' + b.counties.length + ' / ' + all.counties);
  ok(b.partners.length === all.partners, '合作方全量：' + b.partners.length + ' / ' + all.partners);
  ok(b.users.some(u => u.id === U_PA2_STAFF), '能看到别家主体（PA-02）的人员');
  ok(b.points.some(p => p.partnerId === 'PA-02'), '能看到别家主体（PA-02）的点位');
});

test('平台方现场人员（未配区域）：同样是全域', async () => {
  const r = await call('GET', '/api/bootstrap', null, U_PA1_STAFF);
  const b = r.json.data;
  const all = totalOf();
  ok(b.viewer.isPlatform === true, 'viewer.isPlatform = true');
  ok(b.points.length === all.points, '点位全量：' + b.points.length + ' / ' + all.points);
  ok(b.stations.length === all.stations, '站点全量：' + b.stations.length + ' / ' + all.stations);
  ok(b.counties.length === all.counties && b.partners.length === all.partners, '区域与合作方全量');
});

test('平台方只读账号（partner）也默认全域，不用单独配置', async () => {
  const r = await call('GET', '/api/bootstrap', null, 'U10');
  const b = r.json.data;
  ok(b.viewer.isPlatform === true, 'viewer.isPlatform = true');
  ok(b.points.length === totalOf().points, '点位全量：' + b.points.length);
});

test('普通合作方口径不变：PA-02 管理员只看本主体', async () => {
  const r = await call('GET', '/api/bootstrap', null, U_PA2_ADMIN);
  const b = r.json.data;
  const d = DB.load();
  ok(b.viewer.isPlatform === false, 'viewer.isPlatform = false');
  ok(b.points.every(p => R.ownerPartnerId(d, p) === 'PA-02'), '点位全部归 PA-02');
  ok(b.stations.every(s => R.ownerPartnerId(d, s) === 'PA-02'), '站点全部归 PA-02');
  ok(b.partners.length === 1 && b.partners[0].id === 'PA-02', '合作方只有自己一家');
  ok(b.counties.every(c => c.id === 'C-YH'), '区域只有本主体管辖：' + JSON.stringify(b.counties.map(c => c.id)));
  ok(!b.users.some(u => u.partnerId === 'PA-01'), '看不到 PA-01 的人员');
});

test('区域列表接口：平台方看全部区域，普通合作方仍只看本主体', async () => {
  const all = totalOf().counties;
  const r1 = await call('GET', '/api/regions', null, U_PA1_ADMIN);
  ok(r1.status === 200 && (r1.json.data.list || r1.json.data || []).length === all,
    '平台方区域全量：' + r1.status + ' ' + JSON.stringify((r1.json.data || {}).summary || ''));
  const r2 = await call('GET', '/api/regions', null, U_PA2_ADMIN);
  const list2 = (r2.json.data || {}).list || r2.json.data || [];
  ok(r2.status === 200 && list2.length === 1 && list2[0].id === 'C-YH', 'PA-02 仍只看 C-YH');
});

/* ================= 3. 平台方上报 / 跨主体管理 ================= */

test('平台方现场人员可代报别家区域（余杭 PA-02），点位归属按所选区域走', async () => {
  const before = DB.load().points.length;
  const r = await call('POST', '/api/points', reportBody('C-YH'), U_PA1_STAFF);
  ok(r.status === 200 && r.json.ok, '上报成功：' + r.status + ' ' + JSON.stringify(r.json.message || ''));
  const d = DB.load();
  ok(d.points.length === before + 1, '库里新增 1 条点位');
  const np = d.points.find(p => p.name === '平台方全域上报测试点' + seq);
  ok(!!np && np.partnerId === 'PA-02', '归属按区域主体 PA-02，不挂到平台方自己：' + (np && np.partnerId));
  ok(!!np && np.countyId === 'C-YH', '区域 = C-YH');
});

test('平台方管理员可修订别家主体的初选点位（跨主体写放行）', async () => {
  const d = DB.load();
  const p = d.points.find(x => x.partnerId === 'PA-02' && x.stage === '初选' && !x.received && !x.planResult);
  ok(!!p, '有可修订的 PA-02 初选点位：' + (p && p.id));
  if (!p) return;
  const r = await call('POST', '/api/points/' + p.id + '/basic', reviseBody(p), U_PA1_ADMIN);
  ok(r.status === 200 && r.json.ok, '修订成功：' + r.status + ' ' + JSON.stringify(r.json.message || ''));
  ok(DB.load().points.find(x => x.id === p.id).name.indexOf('平台方修订') > -1, '名称已更新');
});

test('平台方管理员可删除别家主体的初选点位（跨主体写放行）', async () => {
  const d = DB.load();
  const p = d.points.find(x => x.partnerId === 'PA-02' && x.stage === '初选' && !x.received && !x.planResult
    && x.name.indexOf('平台方') === -1);
  ok(!!p, '有可删除的 PA-02 初选点位：' + (p && p.id));
  if (!p) return;
  const r = await call('POST', '/api/points/' + p.id + '/delete', {}, U_PA1_ADMIN);
  ok(r.status === 200 && r.json.ok, '删除成功：' + r.status + ' ' + JSON.stringify(r.json.message || ''));
  ok(!DB.load().points.some(x => x.id === p.id), '库里已移除');
});

test('普通合作方回归：PA-02 现场人员不能上报 PA-01 区域', async () => {
  const r = await call('POST', '/api/points', reportBody('C-XS'), U_PA2_STAFF);
  ok(r.status === 403, '越界上报仍 403：' + r.status);
  ok(/只能上报本合作方管辖区域/.test(r.json.message || ''), '文案不变：' + (r.json.message || ''));
});

test('普通合作方回归：PA-02 管理员不能修订 PA-01 点位', async () => {
  const d = DB.load();
  const p = d.points.find(x => x.partnerId === 'PA-01' && x.stage === '初选' && !x.received && !x.planResult);
  ok(!!p, '有可测的 PA-01 初选点位：' + (p && p.id));
  if (!p) return;
  const r = await call('POST', '/api/points/' + p.id + '/basic', reviseBody(p), U_PA2_ADMIN);
  ok(r.status === 403, '跨主体仍 403：' + r.status);
});

/* ================= 4. 纯函数口径 ================= */

test('isPlatformUser / isUniversalUser / scopeText', async () => {
  const d = DB.load();
  const u4 = d.users.find(u => u.id === U_PA1_ADMIN);
  const u8 = d.users.find(u => u.id === U_PA2_ADMIN);
  const u1 = d.users.find(u => u.id === U_ADMIN);
  ok(R.isPlatformUser(d, u4) === true, 'PA-01 账号是平台方用户');
  ok(R.isPlatformUser(d, u8) === false, 'PA-02 账号不是平台方用户');
  ok(R.isUniversalUser(d, u4) === true && R.isUniversalUser(d, u1) === true, '平台方与我方都算全域身份');
  ok(R.isUniversalUser(d, u8) === false, '普通合作方不是全域身份');
  ok(R.scopeText(d, u4).indexOf('平台方 · 杭州巧储 · 全部区域') === 0, 'scopeText 以平台方开头：' + R.scopeText(d, u4));
  ok(R.inUserRegion(d, u4, { countyId: 'C-YH' }) === true, '平台方不受区域限制');
  // 普通合作方账号配了区域时仍受区域限制（U08 种子里未设区域 = 本主体全部，这里补上区域配置再判）
  const u8Region = Object.assign({}, u8, { countyIds: ['C-YH'] });
  ok(R.inUserRegion(d, u8Region, { countyId: 'C-XS' }) === false, '普通合作方配了区域时仍拦别区');
});

/* ================= 5. 取消平台标记后回归原口径 ================= */

test('取消平台最高方：PA-01 人员回到「本主体 + 账号区域」口径', async () => {
  const r = await call('PUT', '/api/partners/PA-01', { isPlatform: false }, U_ADMIN);
  ok(r.status === 200 && r.json.ok, '取消成功：' + r.status);
  ok(DB.load().partners.find(p => p.id === 'PA-01').isPlatform === false, '库里 isPlatform = false');
  const b = (await call('GET', '/api/bootstrap', null, U_PA1_ADMIN)).json.data;
  const d = DB.load();
  ok(b.viewer.isPlatform === false, 'viewer.isPlatform = false');
  ok(b.points.every(p => R.ownerPartnerId(d, p) === 'PA-01'), '退回只看本主体点位');
  ok(b.partners.length === 1 && b.partners[0].id === 'PA-01', '合作方只有自己');
  // 恢复标记，供后续用例/收尾干净
  await call('PUT', '/api/partners/PA-01', { isPlatform: true }, U_ADMIN);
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
  console.log('平台最高方：' + pass + ' 通过 / ' + fail + ' 失败 / 共 ' + tests.length + ' 项');

  DB.reset();
  server.close();
  process.exit(fail ? 1 : 0);
})();
