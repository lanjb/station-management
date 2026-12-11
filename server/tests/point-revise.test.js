'use strict';
// 自动化测试用「直传 userId」通道：线上默认关闭，只认登录令牌
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 初选资料修订：规划开始前现场可改正名称/地址/备注/坐标并重拍三类照片
 * 运行：node tests/point-revise.test.js
 *
 * 守住四件事：
 *   ① 未接收的待规划点位可改，原地更新不新建记录、编号不变；
 *   ② 我方接收 / 出结论 / 下达方案后一律锁死（否则规划结论建立在另一份资料上）；
 *   ③ 三类照片仍须齐备，wxfile:// 临时路径不算有效图；
 *   ④ 被替换的旧照片解除点位归属，但记录保留，可追溯。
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

/** 现场人员账号：有 point.submit，没有 point.receive */
function staffId() {
  const d = DB.load();
  const u = d.users.find(x => x.role === 'partner_staff' && x.status !== '停用');
  return u ? u.id : 'U01';
}

let seq = 0;
/** 造一条「已上报、待接收」的初选点位，并挂上三张真实照片记录 */
function mkPendingPoint() {
  const d = DB.load();
  // 基点必须与发起写操作的现场人员同主体：跨主体写现在会被归属闸门拦下
  const _staff = d.users.find(x => x.role === 'partner_staff' && x.status !== '停用') || {};
  const base = d.points.find(x => x.partnerId === _staff.partnerId) || d.points[0];
  if (!base) return null;
  seq += 1;
  const p = JSON.parse(JSON.stringify(base));
  p.id = 'PT8' + String(seq).padStart(2, '0');
  p.code = 'TEST-RV' + String(seq).padStart(2, '0');
  p.name = '联调待规划点位' + seq;
  p.address = '测试路 1 号';
  p.remark = '初始备注';
  // 归属要对上：后续用 partner_staff 账号发起修订，跨主体会被 FORBIDDEN 挡掉
  const staff = d.users.find(x => x.id === staffId()) || {};
  p.partnerId = staff.partnerId || p.partnerId;
  p.reporterId = staff.id || p.reporterId;
  p.reporter = staff.name || p.reporter;
  p.stage = '初选';
  p.planResult = '';
  p.archive = '';
  p.received = false;
  p.judges = [];
  p.logs = [];
  p.revisedAt = '';
  p.revisedCount = 0;
  p.photos = [];

  // 三张在场照片：这条点位的原有初选资料
  const ids = ['PIC-9001', 'PIC-9002', 'PIC-9003'];
  const cats = ['site', 'around', 'power'];
  if (!Array.isArray(d.photos)) d.photos = [];
  ids.forEach((pid, i) => {
    if (!d.photos.some(x => x.id === pid)) {
      d.photos.push({ id: pid, key: 'k' + pid, mime: 'image/jpeg', size: 1024, pointId: p.id,
        cat: cats[i], label: '', at: DB.now(), data: '' });
    } else {
      d.photos.find(x => x.id === pid).pointId = p.id;
    }
    p.photos.push({ cat: cats[i], label: '', time: DB.now(), place: p.address,
      url: '/api/photos/' + pid + '?k=k' + pid });
  });

  d.points.push(p);
  DB.save();
  return p;
}

/** 三类初选照片（新版：全部走了服务端短地址） */
function selectPhotos() {
  return [
    { cat: 'site', label: '现场照片', url: '/api/photos/PIC-9001?k=kPIC-9001' },
    { cat: 'around', label: '周边照片', url: '/api/photos/PIC-9002?k=kPIC-9002' },
    { cat: 'power', label: '供电照片', url: '/api/photos/PIC-9003?k=kPIC-9003' }
  ];
}

const baseBody = extra => Object.assign({
  name: '修订后的点位名称',
  address: '修订路 88 号（天桥下）',
  remark: '现场重新核对：北侧有配电箱',
  lng: 120.2161,
  lat: 30.3507,
  cable: '6方',
  cableLen: 35.5,
  cabinetCount: 2,
  baseCount: 1,
  powerLng: 120.2172,
  powerLat: 30.3512,
  photos: selectPhotos()
}, extra || {});

/* ---------------- 可改场景 ---------------- */

test('待规划点位可改名称/地址/备注/坐标，原地更新且编号不变', async () => {
  const p = mkPendingPoint();
  if (!p) return;
  const code = p.code;
  const r = await call('POST', '/api/points/' + p.id + '/basic', baseBody(), staffId());
  ok(r.status === 200 && r.json.ok, '修订失败：' + JSON.stringify(r.json));

  const d = DB.load();
  const pt = d.points.find(x => x.id === p.id);
  ok(pt.name === '修订后的点位名称', '名称未更新：' + pt.name);
  ok(pt.address === '修订路 88 号（天桥下）', '地址未更新：' + pt.address);
  ok(pt.remark === '现场重新核对：北侧有配电箱', '备注未更新：' + pt.remark);
  ok(Math.abs(pt.lng - 120.2161) < 1e-6, '经度未更新');
  ok(pt.code === code, '编号不可变：' + pt.code);
  ok(d.points.filter(x => x.code === code).length === 1, '不应新建第二条点位');
  ok(pt.stage === '初选' && pt.received === false, '修订不应改变阶段与接收状态');
});

test('修订落痕：revisedAt / revisedBy / revisedCount + 轨迹与操作日志', async () => {
  const p = mkPendingPoint();
  if (!p) return;
  const staff = staffId();
  await call('POST', '/api/points/' + p.id + '/basic', baseBody(), staff);
  await call('POST', '/api/points/' + p.id + '/basic', baseBody({ name: '再改一次名称' }), staff);

  const d = DB.load();
  const pt = d.points.find(x => x.id === p.id);
  ok(pt.revisedAt, '应记录修订时间');
  ok(pt.revisedBy, '应记录修订人');
  ok(pt.revisedCount === 2, '修订次数应为 2：' + pt.revisedCount);
  const logText = (pt.logs || []).map(l => l.text).join(' / ');
  ok(logText.indexOf('修订初选资料') > -1, '点位轨迹要有修订记录：' + logText);
  ok(logText.indexOf('第 2 次') > -1, '轨迹要标第几次修订：' + logText);
  const op = d.logs.find(l => String(l.action).indexOf('修订初选资料') > -1 && l.obj === p.id);
  ok(op, '操作日志要留痕');
});

test('替换照片：新图回挂本点位，旧图解除归属但记录保留', async () => {
  const p = mkPendingPoint();
  if (!p) return;
  const d0 = DB.load();
  // 重新拍一张现场照片替换 PIC-9001
  d0.photos.push({ id: 'PIC-9011', key: 'k9011', mime: 'image/jpeg', size: 1024,
    pointId: '', cat: 'site', label: '现场照片', at: DB.now(), data: '' });
  DB.save();

  const r = await call('POST', '/api/points/' + p.id + '/basic', baseBody({
    photos: [
      { cat: 'site', label: '现场照片', url: '/api/photos/PIC-9011?k=k9011' },
      { cat: 'around', label: '周边照片', url: '/api/photos/PIC-9002?k=kPIC-9002' },
      { cat: 'power', label: '供电照片', url: '/api/photos/PIC-9003?k=kPIC-9003' }
    ]
  }), staffId());
  ok(r.json.ok, '修订失败：' + JSON.stringify(r.json));

  const d = DB.load();
  const fresh = d.photos.find(x => x.id === 'PIC-9011');
  const old = d.photos.find(x => x.id === 'PIC-9001');
  ok(fresh && fresh.pointId === p.id, '新照片应回挂该点位');
  ok(old && old.pointId === '', '被替换的旧照片应解除归属：' + (old && old.pointId));
  ok(old && old.data === '', '旧照片记录本身要保留（可追溯）');
  const pt = d.points.find(x => x.id === p.id);
  ok(pt.photos.some(x => String(x.url).indexOf('PIC-9011') > -1), '点位应引用新照片');
  ok(!pt.photos.some(x => String(x.url).indexOf('PIC-9001') > -1), '点位不应再引用旧照片');
});

/* ---------------- 拒绝场景 ---------------- */

test('已接收（进入规划）后不可再改', async () => {
  const p = mkPendingPoint();
  if (!p) return;
  const d = DB.load();
  const pt = d.points.find(x => x.id === p.id);
  pt.received = true;
  pt.stage = '规划';
  DB.save();
  const r = await call('POST', '/api/points/' + p.id + '/basic', baseBody(), staffId());
  ok(!r.json.ok && r.json.code === 'LOCKED', '应回 LOCKED：' + JSON.stringify(r.json));
  ok(String(r.json.message).indexOf('规划') > -1, '提示应说明已进入规划：' + r.json.message);
});

test('已出规划结论后不可再改', async () => {
  const p = mkPendingPoint();
  if (!p) return;
  const d = DB.load();
  const pt = d.points.find(x => x.id === p.id);
  pt.planResult = '建设';
  DB.save();
  const r = await call('POST', '/api/points/' + p.id + '/basic', baseBody(), staffId());
  ok(!r.json.ok && r.json.code === 'LOCKED', '应回 LOCKED：' + JSON.stringify(r.json));
});

test('已下达建设方案后不可再改', async () => {
  const p = mkPendingPoint();
  if (!p) return;
  const d = DB.load();
  (d.tasks || []).push({ id: 'TK-' + p.id, pointId: p.id, planVersion: 'V1.0', cabinetCount: 2,
    powerCondition: '20kW', requirement: '按图施工', status: '待施工', files: [] });
  DB.save();
  const r = await call('POST', '/api/points/' + p.id + '/basic', baseBody(), staffId());
  ok(!r.json.ok && r.json.code === 'LOCKED', '应回 LOCKED：' + JSON.stringify(r.json));
});

test('缺任一类照片 → 拒绝并指出缺哪类', async () => {
  const p = mkPendingPoint();
  if (!p) return;
  const r = await call('POST', '/api/points/' + p.id + '/basic', baseBody({
    photos: selectPhotos().filter(x => x.cat !== 'around')
  }), staffId());
  ok(!r.json.ok && r.json.code === 'MATERIAL_INCOMPLETE', '应回 MATERIAL_INCOMPLETE：' + JSON.stringify(r.json));
  ok(String(r.json.message).indexOf('周边') > -1, '应指出缺周边：' + r.json.message);
});

test('照片仍是 wxfile:// 临时路径 → 不算有效图', async () => {
  const p = mkPendingPoint();
  if (!p) return;
  const r = await call('POST', '/api/points/' + p.id + '/basic', baseBody({
    photos: [
      { cat: 'site', label: '现场照片', url: 'wxfile://tmp_abc.jpg' },
      { cat: 'around', label: '周边照片', url: '/api/photos/PIC-9002?k=kPIC-9002' },
      { cat: 'power', label: '供电照片', url: '/api/photos/PIC-9003?k=kPIC-9003' }
    ]
  }), staffId());
  ok(!r.json.ok && r.json.code === 'MATERIAL_INCOMPLETE', '临时路径应被拒：' + JSON.stringify(r.json));
  ok(String(r.json.message).indexOf('现场') > -1, '应指出缺现场照片：' + r.json.message);
});

test('名称/地址为空、坐标非法 → 拒绝', async () => {
  const p1 = mkPendingPoint();
  if (!p1) return;
  const r1 = await call('POST', '/api/points/' + p1.id + '/basic', baseBody({ name: '   ' }), staffId());
  ok(!r1.json.ok && String(r1.json.message).indexOf('名称') > -1, '空名称应被拒：' + JSON.stringify(r1.json));

  const p2 = mkPendingPoint();
  const r2 = await call('POST', '/api/points/' + p2.id + '/basic', baseBody({ address: '' }), staffId());
  ok(!r2.json.ok && String(r2.json.message).indexOf('地址') > -1, '空地址应被拒：' + JSON.stringify(r2.json));

  const p3 = mkPendingPoint();
  const r3 = await call('POST', '/api/points/' + p3.id + '/basic', baseBody({ lng: 0, lat: 0 }), staffId());
  ok(!r3.json.ok && r3.json.code === 'NO_LOCATION', '非法坐标应被拒：' + JSON.stringify(r3.json));
});

/* ---------------- 权限 ---------------- */

test('租户不能修订点位', async () => {
  const p = mkPendingPoint();
  if (!p) return;
  const d = DB.load();
  const tenant = d.users.find(u => u.role === 'tenant');
  if (!tenant) return;
  const r = await call('POST', '/api/points/' + p.id + '/basic', baseBody(), tenant.id);
  ok(!r.json.ok && (r.status === 403 || r.json.code === 'FORBIDDEN'), '租户应被拒：' + JSON.stringify(r.json));
});

test('合作方不能改别家的点位', async () => {
  const p = mkPendingPoint();
  if (!p) return;
  const d = DB.load();
  const other = d.users.find(u => u.role === 'partner_admin' && u.partnerId && u.partnerId !== p.partnerId);
  if (!other) return;
  const r = await call('POST', '/api/points/' + p.id + '/basic', baseBody(), other.id);
  ok(!r.json.ok && (r.status === 403 || r.json.code === 'FORBIDDEN'), '跨主体应被拒：' + JSON.stringify(r.json));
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
  console.log('\n初选资料修订测试：' + pass + ' 通过 / ' + fails.length + ' 失败（共 ' + tests.length + '）');
  srv.close();
  process.exit(fails.length ? 1 : 0);
})();
