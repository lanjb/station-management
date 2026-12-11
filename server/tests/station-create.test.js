'use strict';
// 自动化测试用「直传 userId」通道：线上默认关闭，只认登录令牌
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 建站：点位验收合格 → 建站点 + N 个柜位（可一步启用）
 * 运行：node tests/station-create.test.js
 *
 * 守住这条链路，是因为线上真出过「验收合格了、点去启用、启用页一条数据都没有」：
 * 站点表是空的，而前端只会列站点表。所以建站必须是服务端一个事务，
 * 且必须校验「已验收合格」「一对一」「不许跳过验收」。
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
/** 造一个点位：accepted=true 时写成「已验收合格」 */
function mkPoint(accepted) {
  const d = DB.load();
  const base = d.points[0];
  if (!base) return null;
  seq += 1;
  const p = JSON.parse(JSON.stringify(base));
  p.id = 'PT8' + String(seq).padStart(2, '0');
  p.code = 'TEST-ST' + String(seq).padStart(2, '0');
  p.name = '联调建站点位' + seq;
  p.address = '测试路 ' + seq + ' 号';
  p.lng = 120.26;
  p.lat = 30.18;
  p.stage = accepted ? '验收' : '建设';
  p.planResult = '建设';
  p.received = true;
  p.stationId = '';
  p.logs = [];
  if (accepted) {
    p.acceptedAt = DB.now();
    p.acceptedBy = 'Admin';
    p.acceptedRound = 1;
  } else {
    delete p.acceptedAt; delete p.acceptedBy; delete p.acceptedRound;
  }
  d.points.push(p);
  if (accepted) {
    const rounds = (d.accepts || []).filter(a => a.pointId === p.id).length;
    (d.accepts || (d.accepts = [])).push({
      id: 'AC-' + p.id, pointId: p.id, round: rounds + 1, result: '合格',
      at: DB.now(), by: 'Admin', items: [], note: '联调'
    });
  }
  DB.save();
  return p;
}

/* ---------------- 建站并启用 ---------------- */

test('验收合格点位 → 建站并启用，柜位转可租赁', async () => {
  const p = mkPoint(true);
  if (!p) return;
  const before = DB.load().stations.length;
  const r = await call('POST', '/api/points/' + p.id + '/station', { N: 2, activate: true }, adminId());
  ok(r.status === 200 && r.json.ok, '建站失败：' + JSON.stringify(r.json));

  const d = DB.load();
  ok(d.stations.length === before + 1, '站点应新增 1 个，实际 ' + d.stations.length);
  const st = d.stations.find(s => s.pointId === p.id);
  ok(st, '站点必须挂在点位上');
  ok(st.state === '已启用', '应直接启用：' + st.state);
  ok(!!st.openedAt, '启用时间要落库');
  ok(st.name === p.name, '站点名沿用点位名');
  ok(st.address === p.address && st.lng === p.lng, '地址与坐标要从点位继承');
  ok(st.countyId === p.countyId && st.partnerId === p.partnerId, '区县与合作方要从点位继承');

  const cabs = d.cabinets.filter(c => c.stationId === st.id);
  ok(cabs.length === 2, '柜位数应为 2，实际 ' + cabs.length);
  ok(cabs.every(c => c.state === '可租赁'), '启用后柜位应为可租赁：' + cabs.map(c => c.state).join('/'));
  ok(cabs.every(c => c.code.indexOf(st.code) === 0), '柜位编码要以站点编码开头');

  const after = d.points.find(x => x.id === p.id);
  ok(after.stage === '启用', '点位阶段应进入启用：' + after.stage);
  ok(after.stationId === st.id, '点位要回写 stationId');
  ok((after.logs || []).some(l => String(l.text).indexOf('建成站点') > -1), '点位轨迹要留一条建站记录');
  ok(d.logs.some(l => l.obj === st.id && String(l.action).indexOf('建站并启用') > -1), '操作日志要记录建站');
});

test('建站后 bootstrap 能看到站点（启用页不再空）', async () => {
  const p = mkPoint(true);
  if (!p) return;
  await call('POST', '/api/points/' + p.id + '/station', { N: 2, activate: true }, adminId());
  const b = await call('GET', '/api/bootstrap', null, adminId());
  ok(b.json.ok, 'bootstrap 失败');
  const st = (b.json.data.stations || []).find(s => s.pointId === p.id);
  ok(st, 'bootstrap.stations 里应有这个站点的点位');
  ok((b.json.data.cabinets || []).filter(c => c.stationId === st.id).length === 2, 'bootstrap 要带出柜位');
});

test('只要建站不要启用 → 站点与柜位都停在未启用，点位阶段不动', async () => {
  const p = mkPoint(true);
  if (!p) return;
  const r = await call('POST', '/api/points/' + p.id + '/station', { N: 2 }, adminId());
  ok(r.json.ok, '建站失败：' + JSON.stringify(r.json));
  const d = DB.load();
  const st = d.stations.find(s => s.pointId === p.id);
  ok(st.state === '未启用', '应为未启用：' + st.state);
  ok(!st.openedAt, '未启用不该有启用时间');
  ok(d.cabinets.filter(c => c.stationId === st.id).every(c => c.state === '未启用'), '柜位应未启用');
  ok(d.points.find(x => x.id === p.id).stage === '验收', '点位阶段应停在验收');
});

test('落柜数 N 可指定，柜位随之生成', async () => {
  const p = mkPoint(true);
  if (!p) return;
  await call('POST', '/api/points/' + p.id + '/station', { N: 3, activate: true }, adminId());
  const d = DB.load();
  const st = d.stations.find(s => s.pointId === p.id);
  ok(st.N === 3, 'N 应为 3：' + st.N);
  ok(d.cabinets.filter(c => c.stationId === st.id).length === 3, '应生成 3 个柜位');
  ok(st.rentable === 3, '可租数应为 3：' + st.rentable);
});

test('站点编码在同区县内递增，不顶别人的号', async () => {
  const p1 = mkPoint(true);
  const p2 = mkPoint(true);
  if (!p1 || !p2) return;
  await call('POST', '/api/points/' + p1.id + '/station', { N: 2 }, adminId());
  await call('POST', '/api/points/' + p2.id + '/station', { N: 2 }, adminId());
  const d = DB.load();
  const a = d.stations.find(s => s.pointId === p1.id);
  const b = d.stations.find(s => s.pointId === p2.id);
  ok(a.code !== b.code, '两条站点编码不能相同：' + a.code + ' / ' + b.code);
  ok(a.code.indexOf('ST-') === 0 && /-C\d+$/.test(d.cabinets.find(c => c.stationId === a.id).code), '编码格式应为 ST-XX-NNN / ST-XX-NNN-C1');
});

/* ---------------- 拒绝场景 ---------------- */

test('未验收合格的点位不能建站（NOT_ACCEPTED）', async () => {
  const p = mkPoint(false);
  if (!p) return;
  const r = await call('POST', '/api/points/' + p.id + '/station', { N: 2, activate: true }, adminId());
  ok(!r.json.ok && r.json.code === 'NOT_ACCEPTED', '应拒绝：' + JSON.stringify(r.json));
  const d = DB.load();
  ok(!d.stations.some(s => s.pointId === p.id), '失败时不能留下站点');
});

test('同一点位只能建一个站（ALREADY）', async () => {
  const p = mkPoint(true);
  if (!p) return;
  const r1 = await call('POST', '/api/points/' + p.id + '/station', { N: 2 }, adminId());
  ok(r1.json.ok, '第一次应成功');
  const r2 = await call('POST', '/api/points/' + p.id + '/station', { N: 2 }, adminId());
  ok(!r2.json.ok && r2.json.code === 'ALREADY', '第二次应拒绝：' + JSON.stringify(r2.json));
  const d = DB.load();
  ok(d.stations.filter(s => s.pointId === p.id).length === 1, '不能建出两个站点');
});

test('现场人员无建站权限（FORBIDDEN）', async () => {
  const p = mkPoint(true);
  if (!p) return;
  const r = await call('POST', '/api/points/' + p.id + '/station', { N: 2 }, staffId());
  ok(!r.json.ok, '现场人员不该能建站');
  ok(!DB.load().stations.some(s => s.pointId === p.id), '拒绝时不能落库');
});

test('点位不存在 → 明确报错', async () => {
  const r = await call('POST', '/api/points/PT-NOT-EXIST/station', { N: 2 }, adminId());
  ok(!r.json.ok && r.json.code === 'NO_POINT', '应报 NO_POINT：' + JSON.stringify(r.json));
});

/* ---------------- 启用：验收口径 ---------------- */

test('只有点位 acceptedAt 落点（accepts 缺失）也能启用', async () => {
  const p = mkPoint(true);
  if (!p) return;
  const d0 = DB.load();
  d0.accepts = (d0.accepts || []).filter(a => a.pointId !== p.id);
  DB.save();
  const r = await call('POST', '/api/points/' + p.id + '/station', { N: 2, activate: true }, adminId());
  ok(r.json.ok, '仅凭 acceptedAt 应视为已合格：' + JSON.stringify(r.json));
  ok(DB.load().stations.find(s => s.pointId === p.id).state === '已启用', '应已启用');
});

test('重复启用同一站点被拒（ALREADY）', async () => {
  const p = mkPoint(true);
  if (!p) return;
  const r1 = await call('POST', '/api/points/' + p.id + '/station', { N: 2, activate: true }, adminId());
  const stId = r1.json.data.station.id;
  const r2 = await call('POST', '/api/stations/' + stId + '/activate', {}, adminId());
  ok(!r2.json.ok && r2.json.code === 'ALREADY', '重复启用应被拒：' + JSON.stringify(r2.json));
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
  console.log('\n建站与启用测试：' + pass + ' 通过 / ' + fails.length + ' 失败（共 ' + tests.length + '）');
  srv.close();
  process.exit(fails.length ? 1 : 0);
})();
