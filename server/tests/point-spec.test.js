'use strict';
// 自动化测试用「直传 userId」通道：线上默认关闭，只认登录令牌
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 施工规格与供电接入点坐标（2026-12-03 现场反馈新增）
 * 运行：node tests/point-spec.test.js
 *
 * 守住五件事：
 *   ① 线材（6方/10方）、线路长度、柜体数量、混凝土基座四个数必填，范围卡住；
 *   ② 供电照片必须配一个供电接入点坐标（后续按坐标找配电箱），缺了不收；
 *   ③ 落库值可信：长度保留一位小数、基座允许 0（挂墙/既有基座）；
 *   ④ 修订能改这四个数与供电坐标，并在轨迹里留痕；
 *   ⑤ 老点位（加字段前上报的）重报一次即可补上，且已有值不被覆盖。
 */
require('./_env');
const { server } = require('../index');
const DB = require('../lib/store');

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

/** 有 point.submit 的现场账号，取其所属合作方管辖的第一个区县（上报必须落在管辖内） */
function staff() {
  const d = DB.load();
  const u = d.users.find(x => x.role === 'partner_staff' && x.status !== '待启用') ||
    d.users.find(x => x.role === 'partner_admin');
  const p = d.partners.find(x => x.id === (u && u.partnerId)) || {};
  const countyId = (p.countyIds && p.countyIds[0]) || p.countyId || (d.counties[0] || {}).id;
  return { id: (u && u.id) || 'U01', partnerId: (u && u.partnerId) || '', countyId };
}

function photos() {
  return [
    { cat: 'site', label: '现场照片', url: '/api/photos/PIC-9101?k=k9101' },
    { cat: 'around', label: '周边照片', url: '/api/photos/PIC-9102?k=k9102' },
    { cat: 'power', label: '供电照片', url: '/api/photos/PIC-9103?k=k9103' }
  ];
}

let seq = 0;
function body(extra) {
  const s = staff();
  seq += 1;
  return Object.assign({
    userId: s.id,
    name: '规格测试点位' + seq,
    address: '萧山区规格路 ' + seq + ' 号',
    countyId: s.countyId,
    lng: 120.51 + seq * 0.001, lat: 30.31 + seq * 0.001,
    cable: '10方', cableLen: 36.5, cabinetCount: 2, baseCount: 1,
    powerLng: 120.5129, powerLat: 30.3116, powerAcc: 7,
    photos: photos()
  }, extra || {});
}

let firstId = '';

/* ---------------- 上报校验 ---------------- */

test('四项齐全 + 供电坐标 → 上报成功并原样落库', async () => {
  const r = await call('POST', '/api/points', body());
  ok(r.json.ok, '应上报成功：' + JSON.stringify(r.json).slice(0, 200));
  const p = r.json.data.point;
  firstId = p.id;
  ok(p.cable === '10方', '线材未落库：' + p.cable);
  ok(p.cableLen === 36.5, '长度未落库：' + p.cableLen);
  ok(p.cabinetCount === 2, '柜体数量未落库：' + p.cabinetCount);
  ok(p.baseCount === 1, '基座数量未落库：' + p.baseCount);
  ok(Math.abs(p.powerLng - 120.5129) < 1e-9 && Math.abs(p.powerLat - 30.3116) < 1e-9,
    '供电坐标未落库：' + p.powerLng + ',' + p.powerLat);
  ok(p.powerAcc === 7, '供电精度未落库：' + p.powerAcc);
  ok(!!p.powerAt, '供电坐标缺采集时间');
});

test('混凝土基座允许 0（挂墙或利用既有基座）', async () => {
  const r = await call('POST', '/api/points', body({ baseCount: 0 }));
  ok(r.json.ok, '基座 0 应被接受：' + JSON.stringify(r.json).slice(0, 160));
  ok(r.json.data.point.baseCount === 0, '基座 0 未正确落库');
});

test('长度小数保留一位，不把浮点尾巴带进库', async () => {
  const r = await call('POST', '/api/points', body({ cableLen: 35.449 }));
  ok(r.json.ok, '应接受：' + JSON.stringify(r.json).slice(0, 160));
  ok(r.json.data.point.cableLen === 35.4, '应四舍到 35.4，实际 ' + r.json.data.point.cableLen);
});

test('不选线材 → 拒绝并点名线材', async () => {
  const r = await call('POST', '/api/points', body({ cable: '' }));
  ok(!r.json.ok, '缺线材应被拒');
  ok(/线材/.test(r.json.message), '提示应点名线材：' + r.json.message);
});

test('线材传非法值（8方）→ 拒绝', async () => {
  const r = await call('POST', '/api/points', body({ cable: '8方' }));
  ok(!r.json.ok, '非法线材应被拒：' + JSON.stringify(r.json).slice(0, 160));
});

test('长度为 0 → 拒绝', async () => {
  const r = await call('POST', '/api/points', body({ cableLen: 0 }));
  ok(!r.json.ok, '长度 0 应被拒：' + JSON.stringify(r.json).slice(0, 160));
  ok(/长度/.test(r.json.message), '提示应点名长度：' + r.json.message);
});

test('柜体数量为 0 → 拒绝', async () => {
  const r = await call('POST', '/api/points', body({ cabinetCount: 0 }));
  ok(!r.json.ok, '柜体 0 应被拒：' + JSON.stringify(r.json).slice(0, 160));
  ok(/柜体/.test(r.json.message), '提示应点名柜体：' + r.json.message);
});

test('柜体数量超 20 → 拒绝', async () => {
  const r = await call('POST', '/api/points', body({ cabinetCount: 21 }));
  ok(!r.json.ok, '柜体 21 应被拒：' + JSON.stringify(r.json).slice(0, 160));
});

test('缺供电坐标 → 拒绝，并说明要按坐标找配电箱', async () => {
  const r = await call('POST', '/api/points', body({ powerLng: '', powerLat: '' }));
  ok(!r.json.ok, '缺供电坐标应被拒');
  ok(r.json.code === 'NO_POWER_LOCATION', '错误码应为 NO_POWER_LOCATION，实际 ' + r.json.code);
  ok(/供电/.test(r.json.message), '提示应点名供电：' + r.json.message);
});

/* ---------------- 修订 ---------------- */

test('修订可改四项与供电坐标，并记录改了什么', async () => {
  const p = DB.load().points.find(x => x.id === firstId);
  ok(!!p, '前面上报的点位应存在');
  const r = await call('POST', '/api/points/' + firstId + '/basic', {
    name: p.name,
    address: p.address,
    remark: '现场复核：线材按 6 方改，长度实测 28 米',
    lng: p.lng, lat: p.lat,
    cable: '6方', cableLen: 28, cabinetCount: 3, baseCount: 2,
    powerLng: 120.5155, powerLat: 30.3122, powerAcc: 9,
    photos: (p.photos || []).map(x => ({ cat: x.cat, label: x.label, url: x.url }))
  }, staff().id);
  ok(r.json.ok, '修订应成功：' + JSON.stringify(r.json).slice(0, 200));

  const after = DB.load().points.find(x => x.id === firstId);
  ok(after.cable === '6方', '线材未更新：' + after.cable);
  ok(after.cableLen === 28, '长度未更新：' + after.cableLen);
  ok(after.cabinetCount === 3, '柜体未更新：' + after.cabinetCount);
  ok(after.baseCount === 2, '基座未更新：' + after.baseCount);
  ok(Math.abs(after.powerLng - 120.5155) < 1e-9, '供电坐标未更新：' + after.powerLng);
  ok(after.revisedCount === 1, '修订次数应为 1，实际 ' + after.revisedCount);
  const log = (after.logs || []).map(l => l.text).join(' | ');
  ok(/线材/.test(log) && /供电坐标/.test(log), '轨迹应记下改了线材与供电坐标：' + log.slice(-120));
});

test('修订时缺线材 → 拒绝（规划岗手里的备料数不能空）', async () => {
  const p = DB.load().points.find(x => x.id === firstId);
  const r = await call('POST', '/api/points/' + firstId + '/basic', {
    name: p.name, address: p.address, lng: p.lng, lat: p.lat,
    cable: '', cableLen: 28, cabinetCount: 3, baseCount: 2,
    powerLng: 120.5155, powerLat: 30.3122,
    photos: (p.photos || []).map(x => ({ cat: x.cat, label: x.label, url: x.url }))
  }, staff().id);
  ok(!r.json.ok, '缺线材应被拒：' + JSON.stringify(r.json).slice(0, 160));
  ok(/线材/.test(r.json.message), '提示应点名线材：' + r.json.message);
});

/* ---------------- 老点位重报补齐 ---------------- */

test('老点位没有施工规格 → 重报一次自动补上', async () => {
  // 造一条「加字段前上报」的老点位：删掉四个数与供电坐标，模拟线上历史数据
  const r1 = await call('POST', '/api/points', body({ name: '老点位补规格' + seq }));
  ok(r1.json.ok, '先造一条点位：' + JSON.stringify(r1.json).slice(0, 160));
  const id = r1.json.data.point.id;

  const d = DB.load();
  const old = d.points.find(x => x.id === id);
  ['cable', 'cableLen', 'cabinetCount', 'baseCount', 'powerLng', 'powerLat', 'powerAcc', 'powerAt']
    .forEach(k => { delete old[k]; });

  // 同名 + 同坐标重报：走「重复上报回填」分支
  const r2 = await call('POST', '/api/points', body({
    name: old.name, address: old.address, countyId: old.countyId,
    lng: old.lng, lat: old.lat,
    cable: '6方', cableLen: 18, cabinetCount: 1, baseCount: 0,
    powerLng: 120.5201, powerLat: 30.3201
  }));
  ok(r2.json.ok && r2.json.data.duplicated, '应判为重复上报：' + JSON.stringify(r2.json).slice(0, 200));
  ok(r2.json.data.specFilled === true, '应标记为补齐了施工规格');

  const after = DB.load().points.find(x => x.id === id);
  ok(after.cable === '6方' && after.cableLen === 18, '规格应已补上：' + after.cable + '/' + after.cableLen);
  ok(after.powerLng === 120.5201, '供电坐标应已补上：' + after.powerLng);
});

test('已有施工规格 → 重报不覆盖（规划岗可能已按旧值备料）', async () => {
  const r1 = await call('POST', '/api/points', body({ name: '已有规格不覆盖' + seq }));
  ok(r1.json.ok, '先造点位：' + JSON.stringify(r1.json).slice(0, 160));
  const p0 = r1.json.data.point;

  const r2 = await call('POST', '/api/points', body({
    name: p0.name, address: p0.address, countyId: p0.countyId,
    lng: p0.lng, lat: p0.lat,
    cable: '6方', cableLen: 9, cabinetCount: 1, baseCount: 0,
    powerLng: 120.5301, powerLat: 30.3301
  }));
  ok(r2.json.ok && r2.json.data.duplicated, '应判为重复上报');
  const after = DB.load().points.find(x => x.id === p0.id);
  ok(after.cable === '10方', '原有线材不应被覆盖：' + after.cable);
  ok(after.cableLen === 36.5, '原有长度不应被覆盖：' + after.cableLen);
});

(async () => {
  const srv = server.listen(0);
  await new Promise(r => srv.once('listening', r));
  BASE = 'http://127.0.0.1:' + srv.address().port;
  let pass = 0; const fails = [];
  for (const t of tests) {
    try { await t.fn(); pass++; console.log('  ✓ ' + t.name); }
    catch (e) { fails.push(t.name + ' → ' + e.message); console.log('  ✗ ' + t.name + '\n      ' + e.message); }
  }
  console.log('\n施工规格与供电坐标测试：' + pass + ' 通过 / ' + fails.length + ' 失败（共 ' + tests.length + '）');
  srv.close();
  process.exit(fails.length ? 1 : 0);
})();
