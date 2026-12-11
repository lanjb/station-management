'use strict';
// 自动化测试用「直传 userId」通道：线上默认关闭，只认登录令牌
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 完工实际用料（线材 / 长度 / 基座）与完工备注
 * 运行：node tests/build-spec.test.js
 *
 * 守住五件事：
 *   ① 现场提交建设结果时，实际用料落库到 point.buildInfo 与 builds 两处；
 *   ② 三项缺省不阻断（老客户端兼容），填了就必须合法；
 *   ③ 基座 0 合法（挂墙 / 利用既有基座），0 与「没填」要分得开；
 *   ④ 长度按一位小数入库，别把浮点尾巴带进去；
 *   ⑤ 实际值不覆盖上报的计划值（点位上的 cable/baseCount 是备料依据）。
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

function staffId() {
  const d = DB.load();
  const u = d.users.find(x => x.role === 'partner_staff' && x.status !== '停用');
  return u ? u.id : 'U01';
}

let seq = 0;
/** 造一个「建设中」的点位：带上报计划值，等现场提交完工 */
function mkPoint(plan) {
  const d = DB.load();
  // 基点必须与发起写操作的现场人员同主体：跨主体写现在会被归属闸门拦下
  const _staff = d.users.find(x => x.role === 'partner_staff' && x.status !== '停用') || {};
  const base = d.points.find(x => x.partnerId === _staff.partnerId) || d.points[0];
  if (!base) return null;
  seq += 1;
  const p = JSON.parse(JSON.stringify(base));
  p.id = 'PTB' + String(seq).padStart(2, '0');
  p.code = 'TEST-BS' + String(seq).padStart(2, '0');
  p.name = '完工用料点' + seq;
  p.stage = '建设';
  p.planResult = '建设';
  p.archive = '';
  p.received = true;
  p.judges = [{ who: 'Admin', at: DB.now(), result: '建设', archive: '', basis: '联调' }];
  p.logs = [];
  p.photos = [];
  // 上报计划值（备料依据）
  p.cable = (plan && plan.cable) || '6方';
  p.cableLen = (plan && plan.cableLen) || 30;
  p.cabinetCount = 3;
  p.baseCount = 3;
  delete p.hold;
  delete p.buildInfo;
  d.points.push(p);
  if (d.builds) delete d.builds[p.id];
  (d.tasks || []).push({
    id: 'TK-' + p.id, pointId: p.id, planVersion: 'V1.0', cabinetCount: 2,
    powerCondition: '容量 20kW', requirement: '按图施工', status: '施工中', files: []
  });
  DB.save();
  return p;
}

function buildPhotos() {
  return [
    { cat: 'build', label: '柜位照片', url: '/api/photos/PIC-0001?k=aaaaaaaa' },
    { cat: 'build', label: '供电照片', url: '/api/photos/PIC-0002?k=bbbbbbbb' },
    { cat: 'build', label: '现场照片', url: '/api/photos/PIC-0003?k=cccccccc' }
  ];
}

function submit(p, extra) {
  return call('POST', '/api/points/' + p.id + '/construction', Object.assign({
    photos: buildPhotos(), meterReading: 12, note: '按图施工，无遗留'
  }, extra || {}), staffId());
}

/* ---------------- 落库 ---------------- */

test('实际用料三项落库到 buildInfo 与 builds', async () => {
  const p = mkPoint();
  if (!p) return;
  const r = await submit(p, { cable: '10方', cableLen: 36.5, baseCount: 2 });
  ok(r.json.ok, '提交应成功：' + JSON.stringify(r.json));
  const d = DB.load();
  const got = d.points.find(x => x.id === p.id);
  ok(got.buildInfo.cable === '10方', 'buildInfo.cable 未落库：' + got.buildInfo.cable);
  ok(got.buildInfo.cableLen === 36.5, 'buildInfo.cableLen 未落库：' + got.buildInfo.cableLen);
  ok(got.buildInfo.baseCount === 2, 'buildInfo.baseCount 未落库：' + got.buildInfo.baseCount);
  const b = d.builds[p.id];
  ok(!!b, 'builds 记录缺失');
  ok(b.cable === '10方' && b.cableLen === 36.5 && b.baseCount === 2, 'builds 未同步：' + JSON.stringify(b));
});

test('完工备注落库（buildInfo.note 与 builds.note）', async () => {
  const p = mkPoint();
  if (!p) return;
  const r = await submit(p, { cable: '6方', cableLen: 20, baseCount: 3, note: '柜体位置右移 1 米' });
  ok(r.json.ok, '提交应成功：' + JSON.stringify(r.json));
  const d = DB.load();
  ok(d.points.find(x => x.id === p.id).buildInfo.note === '柜体位置右移 1 米', 'note 未落库');
  ok(d.builds[p.id].note === '柜体位置右移 1 米', 'builds.note 未同步');
});

test('日志写清实际用料，便于追溯', async () => {
  const p = mkPoint();
  if (!p) return;
  await submit(p, { cable: '10方', cableLen: 45, baseCount: 0 });
  const got = DB.load().points.find(x => x.id === p.id);
  const last = got.logs[got.logs.length - 1].text;
  ok(/10方/.test(last) && /45 米/.test(last) && /基座 0 个/.test(last), '日志未写实际用料：' + last);
});

/* ---------------- 兼容与边界 ---------------- */

test('三项缺省不阻断（老客户端还能提交验收）', async () => {
  const p = mkPoint();
  if (!p) return;
  const r = await submit(p);
  ok(r.json.ok, '不传三项应仍可提交：' + JSON.stringify(r.json));
  const bi = DB.load().points.find(x => x.id === p.id).buildInfo;
  ok(bi.cable === '', '缺省应为空串，不能凭空写成 6方：' + bi.cable);
  ok(bi.cableLen === null && bi.baseCount === null, '缺省应为 null');
});

test('基座 0 合法，且与「没填」区分开', async () => {
  const p = mkPoint();
  if (!p) return;
  const r = await submit(p, { cable: '6方', cableLen: 30, baseCount: 0 });
  ok(r.json.ok, '基座 0 应通过：' + JSON.stringify(r.json));
  const bi = DB.load().points.find(x => x.id === p.id).buildInfo;
  ok(bi.baseCount === 0, '基座 0 未落库：' + bi.baseCount);
});

test('长度一位小数入库（浮点尾巴不带进去）', async () => {
  const p = mkPoint();
  if (!p) return;
  const r = await submit(p, { cable: '6方', cableLen: 35.44999, baseCount: 1 });
  ok(r.json.ok, '提交应成功：' + JSON.stringify(r.json));
  const bi = DB.load().points.find(x => x.id === p.id).buildInfo;
  ok(bi.cableLen === 35.4, '长度应四舍到一位小数：' + bi.cableLen);
});

test('非法线材被拒', async () => {
  const p = mkPoint();
  if (!p) return;
  const r = await submit(p, { cable: '8方', cableLen: 30, baseCount: 3 });
  ok(!r.json.ok, '8方 应被拒');
  ok(r.json.code === 'INVALID' || r.status === 400, '错误码不对：' + JSON.stringify(r.json));
  ok(DB.load().points.find(x => x.id === p.id).stage === '建设', '被拒后不得改状态');
});

test('长度 0 / 超 500 被拒', async () => {
  const p = mkPoint();
  if (!p) return;
  const zero = await submit(p, { cable: '6方', cableLen: 0, baseCount: 3 });
  ok(!zero.json.ok, '长度 0 应被拒');
  const big = await submit(p, { cable: '6方', cableLen: 600, baseCount: 3 });
  ok(!big.json.ok, '长度 600 应被拒');
});

test('基座负数 / 小数被拒', async () => {
  const p = mkPoint();
  if (!p) return;
  const neg = await submit(p, { cable: '6方', cableLen: 30, baseCount: -1 });
  ok(!neg.json.ok, '基座 -1 应被拒');
  const dec = await submit(p, { cable: '6方', cableLen: 30, baseCount: 2.5 });
  ok(!dec.json.ok, '基座 2.5 应被拒');
});

/* ---------------- 不覆盖计划值 ---------------- */

test('实际值不覆盖上报计划值（备料依据要留着）', async () => {
  const p = mkPoint({ cable: '6方', cableLen: 30 });
  if (!p) return;
  const r = await submit(p, { cable: '10方', cableLen: 45, baseCount: 1 });
  ok(r.json.ok, '提交应成功：' + JSON.stringify(r.json));
  const got = DB.load().points.find(x => x.id === p.id);
  ok(got.cable === '6方' && got.cableLen === 30 && got.baseCount === 3,
    '计划值被覆盖了：' + [got.cable, got.cableLen, got.baseCount].join('/'));
  ok(got.buildInfo.cable === '10方' && got.buildInfo.cableLen === 45,
    '实际值没单独存：' + JSON.stringify(got.buildInfo));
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
  console.log('\n完工实际用料测试：' + pass + ' 通过 / ' + fails.length + ' 失败（共 ' + tests.length + '）');
  srv.close();
  process.exit(fails.length ? 1 : 0);
})();
