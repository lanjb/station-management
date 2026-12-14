'use strict';
require('./_env');
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 合作方在「自己名下的下级区域」上报初选点位
 * 运行：node tests/submit-child-region.test.js
 *
 * 事故背景（2026-12-14）：
 *   湖州华数（PA-03）直接登记的区域只有湖州区（C-01），南太湖（C-02）是 C-01 的子区域，
 *   只带 partnerId 不写进 partner.countyIds。上报校验当时只比 partnerCountyIds，
 *   于是南太湖的三名现场人员（U27/U28/U29）每次提交都被拒：
 *   「只能上报本合作方管辖区域内的点位（C-01）」。
 *
 * 口径：
 *   ① 管辖范围 = 直接登记区域 + 归到自己名下的下级区域（countyOwnerId 向上继承）；
 *   ② 下级区域若已划给别家（county.partnerId 指向别人），仍应拒绝；
 *   ③ 报错文案给区域名称，不再给 C-01 这种内部编码；
 *   ④ 别家主体的区域一律拒绝。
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

// 种子库里只有杭州两个区，湖州这套现场数据在测试内自建：
// 不依赖生产库，跑测试不会因为线上改了区域而变红。
const U_HZ_STAFF = 'U-HZ1';   // 湖州华数现场人员，数据区域 = 南太湖 C-02
const U_HZ_ADMIN = 'U-HZ2';   // 湖州华数合作方管理员，未设区域（= 本主体全部）

const countyOf = id => DB.load().counties.find(c => c.id === id);

/** 造出「湖州华数 → 湖州区 → 南太湖」这套层级 */
function seedHuzhou() {
  const d = DB.load();
  d.counties.push({ id: 'C-01', name: '湖州区', parentId: '', partnerId: 'PA-03' });
  d.counties.push({ id: 'C-02', name: '南太湖', parentId: 'C-01', partnerId: 'PA-03' });
  d.partners.push({
    id: 'PA-03', name: '湖州华数', countyId: 'C-01', countyIds: ['C-01'],
    status: '合作中', contact: '湖州华数联系人'
  });
  d.users.push({
    id: U_HZ_STAFF, name: '黄振华', phone: '13900000001', role: 'partner_staff',
    partnerId: 'PA-03', countyIds: ['C-02'], stationIds: [], status: '启用'
  });
  d.users.push({
    id: U_HZ_ADMIN, name: '湖州管理员', phone: '13900000002', role: 'partner_admin',
    partnerId: 'PA-03', countyIds: [], stationIds: [], status: '启用'
  });
  DB.save();
}

let seq = 0;
/** 一份能通过全部必填校验的上报体（三类照片 + 施工规格 + 供电坐标） */
function body(countyId, extra) {
  seq += 1;
  return Object.assign({
    name: '子区域上报测试点' + seq,
    address: '湖州市南太湖新区测试路 ' + seq + ' 号',
    countyId,
    lng: 120.0894 + seq / 10000,
    lat: 30.8703 + seq / 10000,
    acc: 8,
    cable: '6方',
    cableLen: 30,
    cabinetCount: 2,
    baseCount: 2,
    powerLng: 120.0895 + seq / 10000,
    powerLat: 30.8704 + seq / 10000,
    photos: [
      { cat: 'site', url: '/api/photos/PIC-9001?k=t' },
      { cat: 'around', url: '/api/photos/PIC-9002?k=t' },
      { cat: 'power', url: '/api/photos/PIC-9003?k=t' }
    ]
  }, extra || {});
}

const tests = [];
const test = (n, f) => tests.push({ name: n, fn: f });

/* ================= 1. 事故场景：子区域可上报 ================= */

test('湖州华数现场人员在南太湖（C-02 子区域）上报成功', async () => {
  const r = await call('POST', '/api/points', body('C-02'), U_HZ_STAFF);
  ok(r.status === 200 && r.json.ok, '南太湖上报成功：' + r.status + ' ' + r.json.message);
  const p = r.json.data && r.json.data.point;
  ok(p && p.countyId === 'C-02', '点位落在南太湖：' + (p && p.countyId));
  ok(p && p.partnerId === 'PA-03', '归属湖州华数：' + (p && p.partnerId));
});

test('合作方管理员（未设区域）在南太湖上报同样成功', async () => {
  const r = await call('POST', '/api/points', body('C-02'), U_HZ_ADMIN);
  ok(r.status === 200 && r.json.ok, '管理员上报南太湖成功：' + r.status + ' ' + r.json.message);
});

test('上级区域（C-01 湖州区）仍然可以上报', async () => {
  const r = await call('POST', '/api/points', body('C-01'), U_HZ_STAFF);
  ok(r.status === 200 && r.json.ok, '湖州区上报成功：' + r.status + ' ' + r.json.message);
});

/* ================= 2. 越界必须拦住 ================= */

test('别家主体的区域（余杭区 C-YH）拒绝', async () => {
  const r = await call('POST', '/api/points', body('C-YH'), U_HZ_STAFF);
  ok(r.status === 403, '余杭区 403：' + r.status + ' ' + r.json.message);
  ok(/管辖区域/.test(r.json.message || ''), '文案点明管辖区域：' + r.json.message);
});

test('别家主体的区域（萧山区 C-XS）拒绝', async () => {
  const r = await call('POST', '/api/points', body('C-XS'), U_HZ_STAFF);
  ok(r.status === 403, '萧山区 403：' + r.status + ' ' + r.json.message);
});

test('上级区域下的子区域若已划给别家，仍然拒绝', async () => {
  // 造一条脏数据：C-09 挂在 C-01 下面，但 partnerId 指向 PA-02。
  // 现实中对应「资产划转」——层级还挂在湖州，合同主体已经是别家。
  const d = DB.load();
  d.counties.push({ id: 'C-09', name: '划转测试片区', parentId: 'C-01', partnerId: 'PA-02' });
  DB.save();

  const r = await call('POST', '/api/points', body('C-09'), U_HZ_STAFF);
  ok(r.status === 403, '划给别家的子区域 403：' + r.status + ' ' + r.json.message);

  const d2 = DB.load();
  d2.counties = d2.counties.filter(c => c.id !== 'C-09');
  DB.save();
});

/* ================= 3. 报错文案 ================= */

test('报错文案给区域名称，不给内部编码', async () => {
  const r = await call('POST', '/api/points', body('C-YH'), U_HZ_STAFF);
  const msg = r.json.message || '';
  ok(/湖州区/.test(msg), '含「湖州区」：' + msg);
  ok(/南太湖/.test(msg), '含「南太湖」（子区域也算管辖）：' + msg);
  ok(!/\bC-0\d\b/.test(msg), '不再出现 C-0x 裸编码：' + msg);
  ok(!/余杭区/.test(msg), '不把别家区域列进可选项：' + msg);
});

/* ================= 4. 纯函数口径 ================= */

test('countyOwnerId：南太湖向上继承到湖州华数', async () => {
  const d = DB.load();
  ok(R.countyOwnerId(d, 'C-02') === 'PA-03', 'C-02 → PA-03：' + R.countyOwnerId(d, 'C-02'));
  ok(R.countyOwnerId(d, 'C-01') === 'PA-03', 'C-01 → PA-03：' + R.countyOwnerId(d, 'C-01'));
});

test('partnerCountyIds 仍只含直接登记区域（区域配置口径不变）', async () => {
  const d = DB.load();
  const pa = d.partners.find(p => p.id === 'PA-03');
  const ids = R.partnerCountyIds(pa);
  ok(ids.length === 1 && ids[0] === 'C-01', '只登记 C-01：' + JSON.stringify(ids));
  ok(R.partnerScopeCountyIds(d, pa).indexOf('C-02') > -1, '范围含南太湖：' + JSON.stringify(R.partnerScopeCountyIds(d, pa)));
});

/* ---------------- 运行 ---------------- */
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port;
  DB.reset();
  seedHuzhou();

  for (const tc of tests) {
    try { await tc.fn(); }
    catch (e) { fail++; console.log('  ✗ ' + tc.name + '  :: ' + e.message); }
  }
  console.log('\n────────────────────────────────────');
  console.log('子区域上报：' + pass + ' 通过 / ' + fail + ' 失败 / 共 ' + tests.length + ' 项');

  DB.reset();
  server.close();
  process.exit(fail ? 1 : 0);
})();
