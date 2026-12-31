'use strict';
// 自动化测试用「直传 userId」通道：线上默认关闭，只认登录令牌
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 调整站点柜位数量（落柜数 N）：增减柜位并同步柜位明细
 * 运行：node tests/station-cabinets.test.js
 *
 * 守住这条链路，是因为柜位总数（N）建站后现场加装 / 撤柜都要能改：
 * 改 N 不能只改数字，柜位明细得有对应记录，否则台账、空置成本、租赁合同各算各的；
 * 同时已租 / 在租约中的柜位不能被移除，否则合同挂到不存在的柜位上。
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

function adminId() {
  const d = DB.load();
  const u = d.users.find(x => (x.caps || (x.role === 'admin' ? ['*'] : [])).indexOf('*') > -1 && x.status !== '停用');
  return u ? u.id : 'U11';
}
function staffId() {
  const d = DB.load();
  const u = d.users.find(x => x.role === 'partner_staff' && x.status !== '停用');
  return u ? u.id : 'U07';
}

let seq = 0;
/** 造一个已验收合格的点位（与 station-create.test.js 同口径） */
function mkPoint() {
  const d = DB.load();
  const base = d.points[0];
  if (!base) return null;
  seq += 1;
  const p = JSON.parse(JSON.stringify(base));
  p.id = 'PT9' + String(seq).padStart(2, '0');
  p.code = 'TEST-CB' + String(seq).padStart(2, '0');
  p.name = '调柜位测试点' + seq;
  p.address = '调柜路 ' + seq + ' 号';
  p.lng = 120.26;
  p.lat = 30.18;
  p.stage = '验收';
  p.planResult = '建设';
  p.received = true;
  p.stationId = '';
  p.logs = [];
  p.acceptedAt = DB.now();
  p.acceptedBy = 'Admin';
  p.acceptedRound = 1;
  d.points.push(p);
  (d.accepts || (d.accepts = [])).push({
    id: 'AC-' + p.id, pointId: p.id, round: 1, result: '合格',
    at: DB.now(), by: 'Admin', items: [], note: '联调'
  });
  DB.save();
  return p;
}

/** 建一个站点，返回 { point, station, cabinets } */
async function mkStation(N, activate) {
  const p = mkPoint();
  if (!p) return null;
  const r = await call('POST', '/api/points/' + p.id + '/station', { N: N, activate: activate !== false }, adminId());
  ok(r.json.ok, '建站失败：' + JSON.stringify(r.json));
  return { point: DB.load().points.find(x => x.id === p.id), station: r.json.data.station, cabinets: r.json.data.cabinets };
}

/** 给某个柜位签一份生效合同（把状态置为已租） */
async function rent(cabId, tenantId, start, end) {
  const r = await call('POST', '/api/contracts', {
    tenantId: tenantId || 'T01', cabinetId: cabId, start: start || '2026-01-01', end: end || '2026-12-31', cycle: '季'
  }, adminId());
  ok(r.json.ok, '签约失败：' + JSON.stringify(r.json));
  return r.json.data;
}

/* ---------------- 增加柜位 ---------------- */

test('柜位总数 2 → 4：补建 C3 / C4，落柜数与可租数同步', async () => {
  const m = await mkStation(2, true);
  if (!m) return;
  const st = m.station;
  const r = await call('POST', '/api/stations/' + st.id + '/cabinets', { N: 4 }, adminId());
  ok(r.json.ok, '调整失败：' + JSON.stringify(r.json));
  ok(r.json.data.added === 2 && r.json.data.removed === 0, '应新增 2 个：' + JSON.stringify({ added: r.json.data.added, removed: r.json.data.removed }));

  const d = DB.load();
  const st2 = d.stations.find(s => s.id === st.id);
  const cabs = d.cabinets.filter(c => c.stationId === st.id);
  ok(st2.N === 4, 'N 应为 4：' + st2.N);
  ok(st2.rentable === 4, '可租数应为 4：' + st2.rentable);
  ok(cabs.length === 4, '柜位明细应为 4 个：' + cabs.length);
  ok(cabs.map(c => c.code).sort().join(',') === [st.code + '-C1', st.code + '-C2', st.code + '-C3', st.code + '-C4'].sort().join(','),
    '柜位编码应续补 C3 / C4：' + cabs.map(c => c.code).join(','));
  ok(cabs.every(c => c.state === '可租赁'), '已启用站点补的柜位应可租赁：' + cabs.map(c => c.state).join('/'));
  ok(new Set(cabs.map(c => c.id)).size === 4, '柜位 id 不能重复：' + cabs.map(c => c.id).join(','));

  const p = d.points.find(x => x.id === st.pointId);
  ok((p.logs || []).some(l => String(l.text).indexOf('调整柜位数量') > -1 && String(l.text).indexOf('2 → 4') > -1),
    '点位轨迹要留一条调整记录');
  ok(d.logs.some(l => l.obj === st.id && String(l.action).indexOf('调整柜位数量') > -1), '操作日志要记录调整');
});

test('未启用站点补的柜位停在「未启用」，可租数仍为 0', async () => {
  const m = await mkStation(2, false);
  if (!m) return;
  const st = m.station;
  const r = await call('POST', '/api/stations/' + st.id + '/cabinets', { N: 3 }, adminId());
  ok(r.json.ok, '调整失败：' + JSON.stringify(r.json));
  const d = DB.load();
  const st2 = d.stations.find(s => s.id === st.id);
  const cabs = d.cabinets.filter(c => c.stationId === st.id);
  ok(cabs.length === 3, '柜位应为 3 个：' + cabs.length);
  ok(cabs.every(c => c.state === '未启用'), '未启用站点新增柜位应为未启用：' + cabs.map(c => c.state).join('/'));
  ok(st2.N === 3 && st2.rentable === 0, 'N=3 / 可租=0：' + st2.N + ' / ' + st2.rentable);
});

/* ---------------- 减少柜位 ---------------- */

test('柜位总数 4 → 2：从序号大的空闲柜位开始移除，C1 / C2 保留', async () => {
  const m = await mkStation(4, true);
  if (!m) return;
  const st = m.station;
  const r = await call('POST', '/api/stations/' + st.id + '/cabinets', { N: 2 }, adminId());
  ok(r.json.ok, '调整失败：' + JSON.stringify(r.json));
  ok(r.json.data.added === 0 && r.json.data.removed === 2, '应移除 2 个：' + JSON.stringify({ added: r.json.data.added, removed: r.json.data.removed }));

  const d = DB.load();
  const st2 = d.stations.find(s => s.id === st.id);
  const cabs = d.cabinets.filter(c => c.stationId === st.id);
  ok(st2.N === 2 && st2.rentable === 2, 'N=2 / 可租=2：' + st2.N + ' / ' + st2.rentable);
  ok(cabs.length === 2, '柜位应为 2 个：' + cabs.length);
  ok(cabs.map(c => c.code).sort().join(',') === [st.code + '-C1', st.code + '-C2'].sort().join(','), '应保留 C1 / C2：' + cabs.map(c => c.code).join(','));
});

test('减了再增：编码不重复，复用空出的最大序号', async () => {
  const m = await mkStation(2, true);
  if (!m) return;
  const st = m.station;
  let r = await call('POST', '/api/stations/' + st.id + '/cabinets', { N: 3 }, adminId());
  ok(r.json.ok, '2→3 失败：' + JSON.stringify(r.json));
  r = await call('POST', '/api/stations/' + st.id + '/cabinets', { N: 2 }, adminId());
  ok(r.json.ok, '3→2 失败：' + JSON.stringify(r.json));
  r = await call('POST', '/api/stations/' + st.id + '/cabinets', { N: 3 }, adminId());
  ok(r.json.ok, '2→3 再次失败：' + JSON.stringify(r.json));

  const d = DB.load();
  const cabs = d.cabinets.filter(c => c.stationId === st.id);
  ok(cabs.length === 3, '柜位应为 3 个：' + cabs.length);
  const codes = cabs.map(c => c.code).sort();
  ok(codes.join(',') === [st.code + '-C1', st.code + '-C2', st.code + '-C3'].sort().join(','), '编码应为 C1 / C2 / C3：' + codes.join(','));
  ok(new Set(d.cabinets.map(c => c.code)).size === d.cabinets.length, '全库柜位编码不能重复');
});

/* ---------------- 已租柜位保护 ---------------- */

test('已租柜位不可移除：3 个里 C3 已租，减到 2 只移除空闲的 C2', async () => {
  const m = await mkStation(3, true);
  if (!m) return;
  const st = m.station;
  const c3 = m.cabinets.find(c => /-C3$/.test(c.code));
  await rent(c3.id, 'T01');

  const r = await call('POST', '/api/stations/' + st.id + '/cabinets', { N: 2 }, adminId());
  ok(r.json.ok, '3→2 应允许：' + JSON.stringify(r.json));
  const d = DB.load();
  const cabs = d.cabinets.filter(c => c.stationId === st.id);
  ok(cabs.length === 2, '柜位应为 2 个：' + cabs.length);
  ok(cabs.some(c => c.code === c3.code && c.state === '已租'), '已租的 C3 必须保留');
  ok(!cabs.some(c => /-C2$/.test(c.code)), '应移除序号最大的空闲柜位 C2');
  const st2 = d.stations.find(s => s.id === st.id);
  ok(st2.N === 2, 'N 应为 2：' + st2.N);
});

test('减到低于在租数被拒（IN_USE），数据不动', async () => {
  const m = await mkStation(2, true);
  if (!m) return;
  const st = m.station;
  for (const c of m.cabinets) await rent(c.id, 'T01');

  const r = await call('POST', '/api/stations/' + st.id + '/cabinets', { N: 1 }, adminId());
  ok(!r.json.ok && r.json.code === 'IN_USE', '应拒绝 IN_USE：' + JSON.stringify(r.json));
  const d = DB.load();
  const st2 = d.stations.find(s => s.id === st.id);
  const cabs = d.cabinets.filter(c => c.stationId === st.id);
  ok(st2.N === 2 && cabs.length === 2, '拒绝时不能改动数据：' + st2.N + ' / ' + cabs.length);
  ok(cabs.every(c => c.state === '已租'), '柜位状态不能被改动');
});

test('部分已租时减到在租数可以，再减一个就拒绝', async () => {
  const m = await mkStation(3, true);
  if (!m) return;
  const st = m.station;
  const c2 = m.cabinets.find(c => /-C2$/.test(c.code));
  await rent(c2.id, 'T02');

  let r = await call('POST', '/api/stations/' + st.id + '/cabinets', { N: 1 }, adminId());
  ok(r.json.ok, '3→1（仅 1 个已租）应允许：' + JSON.stringify(r.json));
  let d = DB.load();
  let cabs = d.cabinets.filter(c => c.stationId === st.id);
  ok(cabs.length === 1 && cabs[0].id === c2.id && cabs[0].state === '已租', '应只保留已租的 C2：' + cabs.map(c => c.code + ':' + c.state).join(','));

  r = await call('POST', '/api/stations/' + st.id + '/cabinets', { N: 2 }, adminId());
  ok(r.json.ok, '1→2 应可补一个柜位：' + JSON.stringify(r.json));
  d = DB.load();
  cabs = d.cabinets.filter(c => c.stationId === st.id);
  ok(cabs.length === 2, '应补到 2 个：' + cabs.length);
  const added = cabs.find(c => c.id !== c2.id);
  ok(added.state === '可租赁' && /-C3$/.test(added.code), '补的柜位应为可租赁且接在最大序号后：' + added.code + ':' + added.state);
});

/* ---------------- 校验与权限 ---------------- */

test('数量不合法（0 / 21 / 小数 / 非数字）→ INVALID', async () => {
  const m = await mkStation(2, true);
  if (!m) return;
  for (const bad of [0, 21, 1.5, 'abc', null]) {
    const r = await call('POST', '/api/stations/' + m.station.id + '/cabinets', { N: bad }, adminId());
    ok(!r.json.ok && r.json.code === 'INVALID', 'N=' + bad + ' 应拒绝 INVALID：' + JSON.stringify(r.json));
  }
  const d = DB.load();
  ok(d.cabinets.filter(c => c.stationId === m.station.id).length === 2, '非法请求不能改柜位');
});

test('数量没变化 → changed=false，不新增不删除', async () => {
  const m = await mkStation(2, true);
  if (!m) return;
  const r = await call('POST', '/api/stations/' + m.station.id + '/cabinets', { N: 2 }, adminId());
  ok(r.json.ok && r.json.data.changed === false, '应返回 changed=false：' + JSON.stringify(r.json));
  const d = DB.load();
  ok(d.cabinets.filter(c => c.stationId === m.station.id).length === 2, '柜位不应变化');
});

test('现场人员无调整权限（FORBIDDEN），不能改数据', async () => {
  const m = await mkStation(2, true);
  if (!m) return;
  const r = await call('POST', '/api/stations/' + m.station.id + '/cabinets', { N: 4 }, staffId());
  ok(!r.json.ok && r.status === 403, '应拒绝 403：' + JSON.stringify(r.json));
  const d = DB.load();
  ok(d.stations.find(s => s.id === m.station.id).N === 2, 'N 不能变');
  ok(d.cabinets.filter(c => c.stationId === m.station.id).length === 2, '柜位不能变');
});

test('站点不存在 → NO_STATION', async () => {
  const r = await call('POST', '/api/stations/ST-NOT-EXIST/cabinets', { N: 3 }, adminId());
  ok(!r.json.ok && r.json.code === 'NO_STATION', '应报 NO_STATION：' + JSON.stringify(r.json));
});

test('调整后 bootstrap 里的站点 N 与柜位明细一致', async () => {
  const m = await mkStation(2, true);
  if (!m) return;
  const r = await call('POST', '/api/stations/' + m.station.id + '/cabinets', { N: 5 }, adminId());
  ok(r.json.ok, '调整失败：' + JSON.stringify(r.json));
  const b = await call('GET', '/api/bootstrap', null, adminId());
  ok(b.json.ok, 'bootstrap 失败');
  const st = (b.json.data.stations || []).find(s => s.id === m.station.id);
  const cabs = (b.json.data.cabinets || []).filter(c => c.stationId === m.station.id);
  ok(st && st.N === 5, 'bootstrap.stations 的 N 应为 5：' + (st && st.N));
  ok(cabs.length === 5, 'bootstrap 要带出 5 个柜位：' + cabs.length);
});

(async () => {
  DB.reset();
  const srv = server.listen(0);
  await new Promise(r => srv.once('listening', r));
  BASE = 'http://127.0.0.1:' + srv.address().port;
  let pass = 0; const fails = [];
  for (const t of tests) {
    try { await t.fn(); pass++; console.log('  ✓ ' + t.name); }
    catch (e) { fails.push(t.name + ' → ' + e.message); console.log('  ✗ ' + t.name + '\n      ' + e.message); }
  }
  console.log('\n调整柜位数量测试：' + pass + ' 通过 / ' + fails.length + ' 失败（共 ' + tests.length + '）');
  srv.close();
  process.exit(fails.length ? 1 : 0);
})();
