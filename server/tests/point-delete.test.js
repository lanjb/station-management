'use strict';
// 自动化测试用「直传 userId」通道：线上默认关闭，只认登录令牌
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 删除初选点位：规划开始前，现场可以把自己报错的点撤掉
 * 运行：node tests/point-delete.test.js
 *
 * 守住六件事：
 *   ① 未接收的初选点位能删，删完列表与待办里就没有它了；
 *   ② 删完同一位置能重新上报，不会被「重复点位」回填到老记录上；
 *   ③ 照片/附件只解除归属、记录留档（现场取证资料不销毁）；
 *   ④ 关联消息标记失效，点开不会跳进「点位不存在」；
 *   ⑤ 已接收 / 已出规划结论 / 已有下游数据一律不能删（否则规划依据被抽走）；
 *   ⑥ 数据范围照旧：跨主体、非上报人、无 point.submit 的身份都删不了。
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
function mkPendingPoint(extra) {
  const d = DB.load();
  const staff = d.users.find(x => x.id === staffId()) || {};
  const partner = (d.partners || []).find(x => x.id === staff.partnerId) || {};
  const allow = (Array.isArray(partner.countyIds) && partner.countyIds.length
    ? partner.countyIds : [partner.countyId]).filter(Boolean);
  // 模板点位必须落在该现场账号的管辖范围内，否则「删完重新上报」那条会先被区县校验挡掉
  const base = d.points.find(x => !allow.length || allow.indexOf(x.countyId) > -1) || d.points[0];
  if (!base) return null;
  seq += 1;
  const p = JSON.parse(JSON.stringify(base));
  p.id = 'PT9' + String(seq).padStart(2, '0');
  p.code = 'TEST-DEL' + String(seq).padStart(2, '0');
  p.name = '联调待删点位' + seq;
  p.address = '待删路 ' + seq + ' 号';
  p.remark = '这条是测试造的';
  p.partnerId = staff.partnerId || p.partnerId;
  p.reporterId = staff.id || p.reporterId;
  p.reporter = staff.name || p.reporter;
  p.stage = '初选';
  p.planResult = '';
  p.archive = '';
  p.received = false;
  p.stationId = '';
  p.judges = [];
  p.logs = [];
  p.revisedAt = '';
  p.revisedCount = 0;
  p.photos = [];
  Object.assign(p, extra || {});

  const ids = ['PIC-9101', 'PIC-9102', 'PIC-9103'];
  const cats = ['site', 'around', 'power'];
  if (!Array.isArray(d.photos)) d.photos = [];
  ids.forEach((pid, i) => {
    const rec = d.photos.find(x => x.id === pid);
    if (!rec) {
      d.photos.push({ id: pid, key: 'k' + pid, mime: 'image/jpeg', size: 1024,
        pointId: p.id, cat: cats[i], label: '', at: DB.now(), data: '' });
    } else {
      rec.pointId = p.id;
    }
    p.photos.push({ cat: cats[i], label: '', time: DB.now(), place: p.address,
      url: '/api/photos/' + pid + '?k=k' + pid });
  });

  d.points.push(p);
  DB.save();
  return p;
}

function selectPhotos() {
  return [
    { cat: 'site', label: '现场照片', url: '/api/photos/PIC-9101?k=kPIC-9101' },
    { cat: 'around', label: '周边照片', url: '/api/photos/PIC-9102?k=kPIC-9102' },
    { cat: 'power', label: '供电照片', url: '/api/photos/PIC-9103?k=kPIC-9103' }
  ];
}

/* ---------------- 能删 ---------------- */

test('待规划点位可删除：列表里消失，返回编码与名称', async () => {
  const p = mkPendingPoint();
  if (!p) return;
  const id = p.id, code = p.code, name = p.name;

  const r = await call('POST', '/api/points/' + id + '/delete', {}, staffId());
  ok(r.status === 200 && r.json.ok, '删除失败：' + JSON.stringify(r.json));
  ok(r.json.data && r.json.data.deleted === true, '应回 deleted:true');
  ok(r.json.data.code === code, '应回原编码：' + JSON.stringify(r.json.data));
  ok(r.json.data.name === name, '应回原名称');

  const d = DB.load();
  ok(!d.points.some(x => x.id === id), '点位应已从库里移除');
});

test('删完同一位置还能重新上报，不会被回填到老记录', async () => {
  const p = mkPendingPoint();
  if (!p) return;
  const lng = p.lng, lat = p.lat, name = p.name, address = p.address;
  const countyId = p.countyId;

  const del = await call('POST', '/api/points/' + p.id + '/delete', {}, staffId());
  ok(del.json.ok, '删除失败：' + JSON.stringify(del.json));

  const re = await call('POST', '/api/points', {
    name, address, countyId, lng, lat, remark: '重新上报一次',
    cable: '10方', cableLen: 30, cabinetCount: 2, baseCount: 2,
    powerLng: lng + 0.0007, powerLat: lat + 0.0005,
    photos: selectPhotos()
  }, staffId());
  ok(re.json.ok, '重新上报应成功：' + JSON.stringify(re.json));
  const fresh = re.json.data && (re.json.data.point || re.json.data);
  ok(fresh && fresh.id !== p.id, '应是一条新点位，而不是老记录');
  ok(!re.json.duplicated, '不该被判成重复上报');
  ok(!re.json.photosRefilled, '不该走照片回填分支');

  const d = DB.load();
  ok(d.points.filter(x => x.name === name).length === 1, '同名点位应只有一条');
});

test('照片记录留档：只解除归属，图片本体不删', async () => {
  const p = mkPendingPoint();
  if (!p) return;
  const r = await call('POST', '/api/points/' + p.id + '/delete', {}, staffId());
  ok(r.json.ok, '删除失败');
  ok(r.json.data.photos === 3, '应回带走的照片张数：' + r.json.data.photos);

  const d = DB.load();
  const rec = d.photos.find(x => x.id === 'PIC-9101');
  ok(rec, '照片记录不能删（现场取证资料）');
  ok(rec.pointId === '', '应解除点位归属：' + (rec && rec.pointId));
  ok(rec.key, '照片访问钥匙要留着：' + (rec && rec.key));
});

test('审计日志留痕：编码、名称、照片张数都在', async () => {
  const p = mkPendingPoint();
  if (!p) return;
  const code = p.code, name = p.name;
  await call('POST', '/api/points/' + p.id + '/delete', { reason: '定位飘到马路对面' }, staffId());

  const d = DB.load();
  const op = d.logs.find(l => String(l.action).indexOf('删除初选点位') > -1 && l.obj === p.id);
  ok(op, '操作日志要留痕');
  ok(String(op.action).indexOf(code) > -1, '日志要带编码：' + op.action);
  ok(String(op.action).indexOf(name) > -1, '日志要带名称：' + op.action);
  ok(String(op.action).indexOf('定位飘到马路对面') > -1, '日志要带删除原因：' + op.action);
  ok(String(op.action).indexOf('3 张') > -1, '日志要带照片张数：' + op.action);
});

test('关联消息标失效，点开不会跳进「点位不存在」', async () => {
  const p = mkPendingPoint();
  if (!p) return;
  const d0 = DB.load();
  if (!Array.isArray(d0.messages)) d0.messages = [];
  d0.messages.push({
    id: 'M9001', type: '初选上报', title: '新初选点位待接收：' + p.name,
    to: '我方规划岗', at: DB.now(), status: '已发送',
    relType: 'point', relId: p.id, body: ''
  });
  DB.save();

  const r = await call('POST', '/api/points/' + p.id + '/delete', {}, staffId());
  ok(r.json.ok, '删除失败：' + JSON.stringify(r.json));

  const m = DB.load().messages.find(x => x.id === 'M9001');
  ok(m, '消息本身别删，历史要留着');
  ok(m.relId === '', 'relId 应清空：' + m.relId);
  ok(m.status === '已失效', '状态应标已失效：' + m.status);
  ok(String(m.title).indexOf('点位已删除') > -1, '标题要标出来：' + m.title);
});

/* ---------------- 不能删 ---------------- */

test('已接收进入规划 → 拒绝，且点位仍在', async () => {
  const p = mkPendingPoint({ received: true, stage: '规划' });
  if (!p) return;
  const r = await call('POST', '/api/points/' + p.id + '/delete', {}, staffId());
  ok(!r.json.ok && r.json.code === 'LOCKED', '应回 LOCKED：' + JSON.stringify(r.json));
  ok(String(r.json.message).indexOf('规划') > -1, '提示应说明已进入规划：' + r.json.message);
  ok(String(r.json.message).indexOf('不建设') > -1, '应给出正确做法：' + r.json.message);
  ok(DB.load().points.some(x => x.id === p.id), '被拒时点位不能消失');
});

test('已出规划结论 → 拒绝', async () => {
  const p = mkPendingPoint({ planResult: '不建设', archive: '无效' });
  if (!p) return;
  const r = await call('POST', '/api/points/' + p.id + '/delete', {}, staffId());
  ok(!r.json.ok && r.json.code === 'LOCKED', '应回 LOCKED：' + JSON.stringify(r.json));
  ok(DB.load().points.some(x => x.id === p.id), '归档点位不能删（要能解释为什么不建）');
});

test('已有建设任务 → 拒绝并说明有哪类下游数据', async () => {
  const p = mkPendingPoint();
  if (!p) return;
  const d = DB.load();
  (d.tasks || []).push({ id: 'TK-' + p.id, pointId: p.id, planVersion: 'V1.0', cabinetCount: 2,
    powerCondition: '20kW', requirement: '按图施工', status: '待施工', files: [] });
  DB.save();
  const r = await call('POST', '/api/points/' + p.id + '/delete', {}, staffId());
  ok(!r.json.ok, '有下游数据应被拒：' + JSON.stringify(r.json));
  ok(r.json.code === 'HAS_DOWNSTREAM' || r.json.code === 'LOCKED', '错误码应为 HAS_DOWNSTREAM/LOCKED：' + r.json.code);
  ok(DB.load().points.some(x => x.id === p.id), '点位不能被删');
});

test('点位不存在 → NO_POINT', async () => {
  const r = await call('POST', '/api/points/PT-NOT-EXIST/delete', {}, staffId());
  ok(!r.json.ok && r.json.code === 'NO_POINT', '应回 NO_POINT：' + JSON.stringify(r.json));
});

/* ---------------- 权限 ---------------- */

test('租户不能删点位', async () => {
  const p = mkPendingPoint();
  if (!p) return;
  const tenant = DB.load().users.find(u => u.role === 'tenant');
  if (!tenant) return;
  const r = await call('POST', '/api/points/' + p.id + '/delete', {}, tenant.id);
  ok(!r.json.ok && (r.status === 403 || r.json.code === 'FORBIDDEN'), '租户应被拒：' + JSON.stringify(r.json));
  ok(DB.load().points.some(x => x.id === p.id), '点位不能被删');
});

test('合作方不能删别家的点位', async () => {
  const p = mkPendingPoint();
  if (!p) return;
  const other = DB.load().users.find(u => u.role === 'partner_admin' && u.partnerId && u.partnerId !== p.partnerId);
  if (!other) return;
  const r = await call('POST', '/api/points/' + p.id + '/delete', {}, other.id);
  ok(!r.json.ok && (r.status === 403 || r.json.code === 'FORBIDDEN'), '跨主体应被拒：' + JSON.stringify(r.json));
  ok(DB.load().points.some(x => x.id === p.id), '点位不能被删');
});

test('现场人员不能删别人上报的点位', async () => {
  const p = mkPendingPoint({ reporterId: 'U-OTHER-REPORTER', reporter: '另一位同事' });
  if (!p) return;
  const r = await call('POST', '/api/points/' + p.id + '/delete', {}, staffId());
  ok(!r.json.ok && (r.status === 403 || r.json.code === 'FORBIDDEN'), '非上报人应被拒：' + JSON.stringify(r.json));
  ok(String(r.json.message).indexOf('上报人') > -1, '提示要点明只有上报人可删：' + r.json.message);
  ok(DB.load().points.some(x => x.id === p.id), '点位不能被删');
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
  console.log('\n删除初选点位测试：' + pass + ' 通过 / ' + fails.length + ' 失败（共 ' + tests.length + '）');
  srv.close();
  process.exit(fails.length ? 1 : 0);
})();
