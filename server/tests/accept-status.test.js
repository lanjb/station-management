'use strict';
// 自动化测试用「直传 userId」通道：线上默认关闭，只认登录令牌
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 验收结论落点：合格后两端状态要同步
 * 运行：node tests/accept-status.test.js
 *
 * 守住四件事：
 *   ① 合格后写 acceptedAt / acceptedBy / acceptedRound，任务单转「已验收」；
 *   ② 合格是结案态，同一轮再判合格必须被拒（否则会堆出一串合格记录，谁也说不清按哪轮算）；
 *   ③ 判不合格要清空合格落点、任务单回「待施工」，现场重提后可判第 2 轮；
 *   ④ 点位接口要下发这几个字段，小程序与 PC 端才有依据显示「验收合格」。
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

/** 验收判定权限在 Admin（caps = *） */
function judgeId() {
  const d = DB.load();
  const u = d.users.find(x => x.id === 'U11') || d.users.find(x => x.role === 'admin');
  return u ? u.id : 'U11';
}

let seq = 0;

/** 造一个「待验收」点位：建设结果已提交，等判定 */
function mkAcceptedPoint() {
  const d = DB.load();
  // 基点必须与发起写操作的现场人员同主体：跨主体写现在会被归属闸门拦下
  const _staff = d.users.find(x => x.role === 'partner_staff' && x.status !== '停用') || {};
  const base = d.points.find(x => x.partnerId === _staff.partnerId) || d.points[0];
  if (!base) return null;
  seq += 1;
  const p = JSON.parse(JSON.stringify(base));
  p.id = 'PT8' + String(seq).padStart(2, '0');
  p.code = 'TEST-AC' + String(seq).padStart(2, '0');
  p.name = '联调验收点位' + seq;
  p.stage = '验收';
  p.planResult = '建设';
  p.archive = '';
  p.received = true;
  p.judges = [{ who: 'Admin', at: DB.now(), result: '建设', archive: '', basis: '联调' }];
  p.logs = [];
  p.photos = [
    { cat: 'build', label: '柜位照片', time: DB.now(), place: p.address, url: '' },
    { cat: 'build', label: '供电照片', time: DB.now(), place: p.address, url: '' },
    { cat: 'build', label: '现场照片', time: DB.now(), place: p.address, url: '' }
  ];
  delete p.hold;
  delete p.acceptedAt;
  delete p.acceptedBy;
  delete p.acceptedRound;
  p.buildInfo = { at: DB.now(), by: '张伟', meterReading: 128.6, meterNo: 'M-01', deviceCount: 2, deviceNos: 'G01、G02', note: '按图施工' };
  d.points.push(p);
  d.builds[p.id] = { pointId: p.id, finished: DB.now().slice(0, 10), submittedAt: DB.now(), photos: 3, powerOk: true, note: '按图施工', by: '张伟' };
  (d.tasks || []).push({
    id: 'TK-' + p.id, pointId: p.id, planVersion: 'V1.0', cabinetCount: 2,
    powerCondition: '容量 20kW', requirement: '按图施工', status: '待验收', files: []
  });
  DB.save();
  return p;
}

function taskOf(pointId) {
  const d = DB.load();
  return d.tasks.filter(t => t.pointId === pointId).pop();
}

/* ---------------- 合格落点 ---------------- */

test('判定合格 → 写入合格落点，任务单转已验收', async () => {
  const p = mkAcceptedPoint();
  if (!p) return;
  const r = await call('POST', '/api/points/' + p.id + '/accept', { result: '合格', items: '柜位安装/供电接入/接地/标识/现场清洁均通过' }, judgeId());
  ok(r.status === 200 && r.json.ok, '判定失败：' + JSON.stringify(r.json));
  ok(r.json.data.point.acceptedAt, 'acceptedAt 未落库');
  ok(r.json.data.point.acceptedBy, 'acceptedBy 未落库');
  ok(r.json.data.point.acceptedRound === 1, 'acceptedRound 应为 1：' + r.json.data.point.acceptedRound);

  const d = DB.load();
  const row = d.points.find(x => x.id === p.id);
  ok(row && row.acceptedAt, '库内 acceptedAt 为空');
  const task = taskOf(p.id);
  ok(task && task.status === '已验收', '任务单状态应为已验收：' + (task && task.status));
});

test('同一轮重复判定合格 → 拒绝（ALREADY）', async () => {
  const p = mkAcceptedPoint();
  if (!p) return;
  const first = await call('POST', '/api/points/' + p.id + '/accept', { result: '合格', items: '通过' }, judgeId());
  ok(first.json.ok, '首次判定应成功');
  const again = await call('POST', '/api/points/' + p.id + '/accept', { result: '合格', items: '再点一次' }, judgeId());
  ok(!again.json.ok, '重复判定应被拒：' + JSON.stringify(again.json));
  ok(again.json.code === 'ALREADY' || String(again.json.message).indexOf('已判定合格') > -1,
    '应给出已判定合格的提示：' + JSON.stringify(again.json));
  const d = DB.load();
  const accs = (d.accepts || []).filter(a => a.pointId === p.id);
  ok(accs.length === 1, '库里不应出现第二条合格记录，实际 ' + accs.length);
});

test('合格后点位接口下发 acceptedAt（小程序/PC 靠它显示已验收）', async () => {
  const p = mkAcceptedPoint();
  if (!p) return;
  await call('POST', '/api/points/' + p.id + '/accept', { result: '合格', items: '通过' }, judgeId());
  const r = await call('GET', '/api/points/' + p.id, null, judgeId());
  ok(r.json.ok, '取点位失败：' + JSON.stringify(r.json));
  ok(r.json.data.point.acceptedAt, '点位详情缺 acceptedAt');
  ok(r.json.data.point.acceptedRound === 1, '点位详情缺 acceptedRound');
});

test('已合格仍可判不合格（验收员点错要有回头路）', async () => {
  const p = mkAcceptedPoint();
  if (!p) return;
  await call('POST', '/api/points/' + p.id + '/accept', { result: '合格', items: '误判为合格' }, judgeId());
  const bad = await call('POST', '/api/points/' + p.id + '/accept', { result: '不合格', items: '复核发现接地不达标' }, judgeId());
  ok(bad.json.ok, '判不合格应放行：' + JSON.stringify(bad.json));
  ok(!bad.json.data.point.acceptedAt, '撤销后合格落点必须清空');
  ok(bad.json.data.point.stage === '建设', '撤销后回建设态：' + bad.json.data.point.stage);
});

/* ---------------- 不合格回退 ---------------- */

test('判定不合格 → 清空合格落点，点位回建设态、任务单回待施工', async () => {
  const p = mkAcceptedPoint();
  if (!p) return;
  const r = await call('POST', '/api/points/' + p.id + '/accept', { result: '不合格', items: '接地电阻不达标，柜体未固定' }, judgeId());
  ok(r.json.ok, '判定失败：' + JSON.stringify(r.json));
  ok(!r.json.data.point.acceptedAt, '不合格后 acceptedAt 必须清空');
  ok(r.json.data.point.stage === '建设', '不合格应回到建设态：' + r.json.data.point.stage);
  const task = taskOf(p.id);
  ok(task && task.status === '待施工', '任务单应回待施工：' + (task && task.status));
});

test('不合格 → 现场重提 → 复验合格记第 2 轮', async () => {
  const p = mkAcceptedPoint();
  if (!p) return;
  await call('POST', '/api/points/' + p.id + '/accept', { result: '不合格', items: '柜体未固定' }, judgeId());
  const staff = DB.load().users.find(u => u.role === 'partner_staff') || DB.load().users.find(u => u.role === 'our_staff');
  const re = await call('POST', '/api/points/' + p.id + '/construction', {
    note: '已加固柜体并复测接地',
    photos: [
      { cat: 'build', label: '柜位照片', url: '' },
      { cat: 'build', label: '供电照片', url: '' },
      { cat: 'build', label: '现场照片', url: '' }
    ],
    meterReading: 130.2
  }, staff ? staff.id : judgeId());
  ok(re.json.ok, '重提建设结果失败：' + JSON.stringify(re.json));
  const second = await call('POST', '/api/points/' + p.id + '/accept', { result: '合格', items: '复测通过' }, judgeId());
  ok(second.json.ok, '复验判定失败：' + JSON.stringify(second.json));
  ok(second.json.data.round === 2, '应为第 2 轮：' + second.json.data.round);
  ok(second.json.data.point.acceptedRound === 2, 'acceptedRound 应为 2：' + second.json.data.point.acceptedRound);
});

test('不合格后立刻再判合格也要能判（不是被 ALREADY 卡住）', async () => {
  const p = mkAcceptedPoint();
  if (!p) return;
  await call('POST', '/api/points/' + p.id + '/accept', { result: '不合格', items: '照片不清晰' }, judgeId());
  const d = DB.load();
  const row = d.points.find(x => x.id === p.id);
  ok(!row.acceptedAt, '不合格后不应残留 acceptedAt');
  row.stage = '验收';
  DB.save();
  const r = await call('POST', '/api/points/' + p.id + '/accept', { result: '合格', items: '补拍后通过' }, judgeId());
  ok(r.json.ok, '应可再次判定：' + JSON.stringify(r.json));
});

/* ---------------- 越权 ---------------- */

test('无验收权限的身份不能判定', async () => {
  const p = mkAcceptedPoint();
  if (!p) return;
  const d = DB.load();
  const staff = d.users.find(u => u.role === 'partner_staff');
  if (!staff) return;
  const r = await call('POST', '/api/points/' + p.id + '/accept', { result: '合格', items: '自己给自己判' }, staff.id);
  ok(!r.json.ok && (r.status === 403 || r.json.code === 'FORBIDDEN'), '现场人员应被拒：' + JSON.stringify(r.json));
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
  console.log('\n验收结论落点测试：' + pass + ' 通过 / ' + fails.length + ' 失败（共 ' + tests.length + '）');
  srv.close();
  process.exit(fails.length ? 1 : 0);
})();
