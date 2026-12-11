'use strict';
// 自动化测试用「直传 userId」通道：线上默认关闭，只认登录令牌
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 站点建设：挂起 / 恢复 / 建设结果实测字段
 * 运行：node tests/build-hold.test.js
 *
 * 守住三件事：
 *   ① 现场条件不满足方案时能挂起，原因与说明必填，运营收到消息；
 *   ② 挂起中的站点不能再提交建设结果、也不能被验收，必须先恢复建设；
 *   ③ 提交建设结果要带电表首读与柜体信息，落库到 builds 与点位 buildInfo。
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

/** 现场人员账号：合作方现场人员才有 build.submit，且没有 scheme.issue */
function staffId() {
  const d = DB.load();
  const u = d.users.find(x => x.role === 'partner_staff' && x.status !== '停用');
  return u ? u.id : 'U01';
}

let seq = 0;
function mkPoint(opt) {
  const d = DB.load();
  // 基点必须与发起写操作的现场人员同主体：跨主体写现在会被归属闸门拦下
  const _staff = d.users.find(x => x.role === 'partner_staff' && x.status !== '停用') || {};
  const base = d.points.find(x => x.partnerId === _staff.partnerId) || d.points[0];
  if (!base) return null;
  seq += 1;
  const p = JSON.parse(JSON.stringify(base));
  p.id = 'PT9' + String(seq).padStart(2, '0');
  p.code = 'TEST-BH' + String(seq).padStart(2, '0');
  p.name = '联调挂起点位' + seq;
  p.stage = '建设';
  p.planResult = '建设';
  p.archive = '';
  p.received = true;
  p.judges = [{ who: 'Admin', at: DB.now(), result: '建设', archive: '', basis: '联调' }];
  p.logs = [];
  p.photos = [];
  delete p.hold;
  delete p.buildInfo;
  d.points.push(p);
  if (d.builds) delete d.builds[p.id];
  (d.tasks || []).push({
    id: 'TK-' + p.id, pointId: p.id, planVersion: 'V1.0', cabinetCount: 2,
    powerCondition: '容量 20kW', requirement: '按图施工', status: '施工中', files: []
  });
  DB.save();
  return opt && opt.plain ? JSON.parse(JSON.stringify(p)) : p;
}

/** 三类完工照片（服务端按标签判类别齐备） */
function buildPhotos() {
  return [
    { cat: 'build', label: '柜位照片', url: '/api/photos/PIC-0001?k=aaaaaaaa' },
    { cat: 'build', label: '供电照片', url: '/api/photos/PIC-0002?k=bbbbbbbb' },
    { cat: 'build', label: '现场照片', url: '/api/photos/PIC-0003?k=cccccccc' }
  ];
}

/* ---------------- 挂起 ---------------- */

test('现场条件不满足 → 挂起成功，原因/说明落库并通知我方', async () => {
  const p = mkPoint();
  if (!p) return;
  const r = await call('POST', '/api/points/' + p.id + '/hold', {
    reason: '供电容量不足', note: '现场只有单相 220V，方案要求 380V 60kW', source: '小程序'
  }, staffId());
  ok(r.status === 200 && r.json.ok, '挂起失败：' + JSON.stringify(r.json));
  ok(r.json.data.hold && r.json.data.hold.active === true, 'hold.active 应为 true');
  ok(r.json.data.hold.reason === '供电容量不足', '原因未落库');
  ok(r.json.data.hold.by, '要记录挂起人');

  const d = DB.load();
  const task = d.tasks.filter(t => t.pointId === p.id).pop();
  ok(task && task.status === '已挂起', '任务单状态应为已挂起：' + (task && task.status));
  const msg = d.messages.find(m => m.relId === p.id && m.type === '建设挂起');
  ok(msg, '应给我方运营推一条挂起消息');
  const log = d.logs.find(l => String(l.action).indexOf('挂起站点') > -1 && l.obj === p.id);
  ok(log, '操作日志要记录挂起');
});

test('挂起必须选原因、写说明（≥5 字）', async () => {
  const p = mkPoint();
  if (!p) return;
  const r1 = await call('POST', '/api/points/' + p.id + '/hold', { note: '现场没电' }, staffId());
  ok(!r1.json.ok && String(r1.json.message).indexOf('原因') > -1, '缺原因应被拒：' + JSON.stringify(r1.json));
  const r2 = await call('POST', '/api/points/' + p.id + '/hold', { reason: '场地未落实', note: '无' }, staffId());
  ok(!r2.json.ok && String(r2.json.message).indexOf('说明') > -1, '说明过短应被拒：' + JSON.stringify(r2.json));
});

test('非建设中的点位不能挂起', async () => {
  const p = mkPoint();
  if (!p) return;
  p.stage = '规划';
  DB.save();
  const r = await call('POST', '/api/points/' + p.id + '/hold', { reason: '其他', note: '条件不具备' }, staffId());
  ok(!r.json.ok, '非建设态应被拒：' + JSON.stringify(r.json));
});

test('已提交建设结果不能挂起', async () => {
  const p = mkPoint();
  if (!p) return;
  const d = DB.load();
  d.builds[p.id] = { pointId: p.id, photos: 3, submittedAt: DB.now() };
  DB.save();
  const r = await call('POST', '/api/points/' + p.id + '/hold', { reason: '其他', note: '条件不具备' }, staffId());
  ok(!r.json.ok && String(r.json.message).indexOf('不能再挂起') > -1, '应被拒：' + JSON.stringify(r.json));
});

test('重复挂起被拒', async () => {
  const p = mkPoint();
  if (!p) return;
  await call('POST', '/api/points/' + p.id + '/hold', { reason: '业主不同意', note: '业主临时反悔' }, staffId());
  const r = await call('POST', '/api/points/' + p.id + '/hold', { reason: '业主不同意', note: '业主临时反悔' }, staffId());
  ok(!r.json.ok && String(r.json.message).indexOf('已处于挂起') > -1, '重复挂起应被拒：' + JSON.stringify(r.json));
});

/* ---------------- 挂起期间的限制 ---------------- */

test('挂起中提交建设结果 → 拒绝，提示先恢复建设', async () => {
  const p = mkPoint();
  if (!p) return;
  await call('POST', '/api/points/' + p.id + '/hold', { reason: '承重或消防不满足', note: '楼板承重不足 800kg' }, staffId());
  const r = await call('POST', '/api/points/' + p.id + '/construction', {
    photos: buildPhotos(), meterReading: 12.5, note: '已完工'
  }, staffId());
  ok(!r.json.ok && r.json.code === 'ON_HOLD', '应回 ON_HOLD：' + JSON.stringify(r.json));
  ok(String(r.json.message).indexOf('恢复建设') > -1, '提示应指向恢复建设：' + r.json.message);
});

test('挂起中不能判定验收', async () => {
  const p = mkPoint();
  if (!p) return;
  await call('POST', '/api/points/' + p.id + '/hold', { reason: '其他', note: '条件暂不具备' }, staffId());
  const r = await call('POST', '/api/points/' + p.id + '/accept', { result: '合格', items: '全部合格' }, 'U01');
  ok(!r.json.ok && r.json.code === 'ON_HOLD', '应回 ON_HOLD：' + JSON.stringify(r.json));
});

/* ---------------- 恢复 ---------------- */

test('平台恢复建设：挂起关闭、任务单回到施工中、通知现场', async () => {
  const p = mkPoint();
  if (!p) return;
  await call('POST', '/api/points/' + p.id + '/hold', { reason: '供电容量不足', note: '变压器容量不够' }, staffId());
  const r = await call('POST', '/api/points/' + p.id + '/resume', { note: '已协调增容到 80kW' }, 'U01');
  ok(r.json.ok, '恢复失败：' + JSON.stringify(r.json));
  ok(r.json.data.hold.active === false, '挂起应关闭');
  ok(r.json.data.hold.resumeNote === '已协调增容到 80kW', '恢复说明未落库');
  const d = DB.load();
  const task = d.tasks.filter(t => t.pointId === p.id).pop();
  ok(task && task.status === '施工中', '任务单应回到施工中：' + (task && task.status));
  const msg = d.messages.find(m => m.relId === p.id && m.type === '建设恢复');
  ok(msg, '应通知现场恢复建设');
});

test('现场人员无恢复权限（恢复是平台侧动作）', async () => {
  const p = mkPoint();
  if (!p) return;
  await call('POST', '/api/points/' + p.id + '/hold', { reason: '其他', note: '条件暂不具备' }, staffId());
  const r = await call('POST', '/api/points/' + p.id + '/resume', {}, staffId());
  ok(r.status === 403 || r.json.code === 'FORBIDDEN', '现场人员恢复应被拒：' + r.status + ' ' + JSON.stringify(r.json));
});

test('未挂起的站点恢复 → 拒绝', async () => {
  const p = mkPoint();
  if (!p) return;
  const r = await call('POST', '/api/points/' + p.id + '/resume', {}, 'U01');
  ok(!r.json.ok && String(r.json.message).indexOf('不在挂起') > -1, '应被拒：' + JSON.stringify(r.json));
});

/* ---------------- 建设结果实测字段 ---------------- */

test('提交建设结果带电表首读与柜体信息 → 落库到 builds 与点位', async () => {
  const p = mkPoint();
  if (!p) return;
  const r = await call('POST', '/api/points/' + p.id + '/construction', {
    photos: buildPhotos(),
    meterReading: '1234.5', meterNo: 'DD-8899',
    deviceCount: '2', deviceNos: 'GB-001、GB-002',
    note: '按方案施工完成', source: '小程序'
  }, staffId());
  ok(r.status === 200 && r.json.ok, '提交失败：' + JSON.stringify(r.json));
  ok(r.json.data.stage === '验收', '应转入待验收：' + r.json.data.stage);

  const d = DB.load();
  const b = d.builds[p.id];
  ok(b && b.meterReading === 1234.5, '电表读数未落库：' + JSON.stringify(b && b.meterReading));
  ok(b && b.meterNo === 'DD-8899', '电表编号未落库');
  ok(b && b.deviceCount === 2, '柜体数量未落库');
  ok(b && b.deviceNos === 'GB-001、GB-002', '柜体编号未落库');

  const pt = d.points.find(x => x.id === p.id);
  ok(pt.buildInfo && pt.buildInfo.meterReading === 1234.5, 'buildInfo 未同步');
  ok(pt.buildInfo.by, 'buildInfo 要记录提交人');
  const msg = d.messages.find(m => m.relId === p.id && m.type === '验收提醒');
  ok(msg && String(msg.body).indexOf('1234.5') > -1, '验收提醒要带电表首读：' + (msg && msg.body));
});

test('电表度数非法（负数 / 非数字）→ 拒绝', async () => {
  const p1 = mkPoint();
  if (!p1) return;
  const r1 = await call('POST', '/api/points/' + p1.id + '/construction', {
    photos: buildPhotos(), meterReading: -5
  }, staffId());
  ok(!r1.json.ok && String(r1.json.message).indexOf('电表') > -1, '负数应被拒：' + JSON.stringify(r1.json));

  const p2 = mkPoint();
  const r2 = await call('POST', '/api/points/' + p2.id + '/construction', {
    photos: buildPhotos(), meterReading: 'abc'
  }, staffId());
  ok(!r2.json.ok, '非数字应被拒：' + JSON.stringify(r2.json));
});

test('不传电表度数仍可提交（兼容旧版客户端）', async () => {
  const p = mkPoint();
  if (!p) return;
  const r = await call('POST', '/api/points/' + p.id + '/construction', { photos: buildPhotos() }, staffId());
  ok(r.json.ok, '应可提交：' + JSON.stringify(r.json));
  const b = DB.load().builds[p.id];
  ok(b && b.meterReading === null, '未填时读数应为 null：' + JSON.stringify(b && b.meterReading));
});

test('恢复后可以正常提交建设结果', async () => {
  const p = mkPoint();
  if (!p) return;
  await call('POST', '/api/points/' + p.id + '/hold', { reason: '场地未落实', note: '场地租赁未谈成' }, staffId());
  await call('POST', '/api/points/' + p.id + '/resume', {}, 'U01');
  const r = await call('POST', '/api/points/' + p.id + '/construction', {
    photos: buildPhotos(), meterReading: 88
  }, staffId());
  ok(r.json.ok, '恢复后应可提交：' + JSON.stringify(r.json));
  ok(DB.load().builds[p.id].meterReading === 88, '读数未落库');
});

/* ---------------- 待建设 → 建设中（2026-12-08 阶段拆分） ---------------- */

/* ---------------- 权限 ---------------- */

test('租户不能挂起点位', async () => {
  const p = mkPoint();
  if (!p) return;
  const d = DB.load();
  const tenant = d.users.find(u => u.role === 'tenant');
  if (!tenant) return;
  const r = await call('POST', '/api/points/' + p.id + '/hold', { reason: '其他', note: '条件不具备' }, tenant.id);
  ok(!r.json.ok && (r.status === 403 || r.json.code === 'FORBIDDEN'), '租户应被拒：' + JSON.stringify(r.json));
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
  console.log('\n站点建设（挂起/恢复/实测）测试：' + pass + ' 通过 / ' + fails.length + ' 失败（共 ' + tests.length + '）');
  srv.close();
  process.exit(fails.length ? 1 : 0);
})();
