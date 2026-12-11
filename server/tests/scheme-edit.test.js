'use strict';
// 自动化测试用「直传 userId」通道：线上默认关闭，只认登录令牌
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 建设方案「修改」测试
 * 运行：node tests/scheme-edit.test.js
 *
 * 为什么要锁窗口：施工方一旦按旧方案动工，再改就等于让现场按两套图纸干活。
 * 这里守住四条：
 *   ① 建设中、未提交建设结果、未验收 → 可改，且任务单同步；
 *   ② 已提交建设结果 / 已验收 / 点位不在建设态 → 一律锁定；
 *   ③ 只改最新版本，历史版本留档不动；
 *   ④ files 不传 = 保持原样（不能把「没动附件」当成「删光附件」）。
 */
require('./_env');
const { server } = require('../index');
const DB = require('../lib/store');

let BASE = '';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n').toString('base64');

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

/** 造一个干净的「建设中」点位：种子数据里的点位可能已有验收/完工记录，会干扰锁定判断 */
let seq = 0;
function mkPoint() {
  const d = DB.load();
  const base = d.points[0];
  if (!base) return null;
  seq += 1;
  const p = JSON.parse(JSON.stringify(base));
  p.id = 'PT8' + String(seq).padStart(2, '0');
  p.code = 'TEST-ED' + String(seq).padStart(2, '0');
  p.name = '联调方案编辑点位' + seq;
  p.stage = '建设';
  p.planResult = '建设';
  p.archive = '';
  p.received = true;
  p.judges = [{ who: 'Admin', at: DB.now(), result: '建设', archive: '', basis: '联调' }];
  p.logs = [];
  p.photos = [];
  d.points.push(p);
  if (d.builds) delete d.builds[p.id];
  DB.save();
  return p;
}

/** 造点位并下达一版方案 */
async function setupScheme(ver) {
  const p = mkPoint();
  if (!p) return null;
  const r = await call('POST', '/api/points/' + p.id + '/scheme', {
    ver: ver || 'V1.0', cabinets: 2, power: '容量20kw', spec: '按下面要求', files: []
  }, 'U01');
  if (!r.json.ok) throw new Error('下达失败：' + JSON.stringify(r.json));
  return { point: p, scheme: r.json.data.scheme };
}

/* ---------------- 可改窗口 ---------------- */

test('建设中且未提交建设结果 → 可以修改，字段落库并同步任务单', async () => {
  const ctx = await setupScheme('V1.0');
  if (!ctx) return;
  const up = await call('POST', '/api/attachments', { name: '新布局.pdf', mime: 'application/pdf', data: PDF }, 'U01');
  ok(up.json.ok, '附件上传失败');

  const r = await call('PUT', '/api/schemes/' + ctx.scheme.id, {
    ver: 'V1.1', cabinets: 3, power: '增容 60kW', spec: '抬高基础 20cm',
    files: [{ id: up.json.data.id }]
  }, 'U01');
  ok(r.status === 200 && r.json.ok, '修改失败：' + JSON.stringify(r.json));

  const s = r.json.data.scheme;
  ok(s.ver === 'V1.1' && s.cabinets === 3, '版本与柜位数应更新：' + s.ver + '/' + s.cabinets);
  ok(s.power === '增容 60kW' && s.spec === '抬高基础 20cm', '供电条件/施工要求应更新');
  ok(s.files.length === 1 && s.files[0].name === '新布局.pdf', '附件应换成新的：' + JSON.stringify(s.files));
  ok(s.editedAt && s.editedBy, '要记录修改人与时间');

  const d = DB.load();
  const task = d.tasks.filter(t => t.pointId === ctx.point.id).pop();
  ok(task && task.planVersion === 'V1.1', '任务单版本未同步：' + (task && task.planVersion));
  ok(task && task.cabinetCount === 3, '任务单柜位数未同步：' + (task && task.cabinetCount));
  ok(task && task.requirement === '抬高基础 20cm', '任务单施工要求未同步');
  ok(task && task.files.length === 1, '任务单附件未同步');
});

test('files 不传时保留原附件（不能把「没动附件」当成「删光」）', async () => {
  const ctx = await setupScheme('V2.0');
  if (!ctx) return;
  const up = await call('POST', '/api/attachments', { name: '原图.png', mime: 'image/png', data: PDF }, 'U01');
  await call('PUT', '/api/schemes/' + ctx.scheme.id, { files: [{ id: up.json.data.id }] }, 'U01');

  const r = await call('PUT', '/api/schemes/' + ctx.scheme.id, { cabinets: 4 }, 'U01');
  ok(r.json.ok, '再改失败：' + JSON.stringify(r.json));
  ok(r.json.data.scheme.files.length === 1, '不传 files 应保留原附件：' + JSON.stringify(r.json.data.scheme.files));
  ok(r.json.data.scheme.cabinets === 4, '柜位数应更新');
});

test('柜位数必须是正整数', async () => {
  const ctx = await setupScheme('V3.0');
  if (!ctx) return;
  const r1 = await call('PUT', '/api/schemes/' + ctx.scheme.id, { cabinets: 0 }, 'U01');
  ok(!r1.json.ok, '0 应被拒');
  const r2 = await call('PUT', '/api/schemes/' + ctx.scheme.id, { cabinets: 'abc' }, 'U01');
  ok(!r2.json.ok, '非数字应被拒');
});

test('方案不存在 → 404', async () => {
  const r = await call('PUT', '/api/schemes/SC-9999', { cabinets: 2 }, 'U01');
  ok(r.status === 404, '应回 404，实际 ' + r.status);
});

/* ---------------- 锁定 ---------------- */

test('已提交建设结果 → 锁定不可改', async () => {
  const ctx = await setupScheme('V4.0');
  if (!ctx) return;
  const d = DB.load();
  d.builds[ctx.point.id] = { pointId: ctx.point.id, photos: 3, submittedAt: DB.now() };
  DB.save();

  const r = await call('PUT', '/api/schemes/' + ctx.scheme.id, { cabinets: 5 }, 'U01');
  ok(!r.json.ok && r.status === 400, '应被拒：' + JSON.stringify(r.json));
  ok(String(r.json.message).indexOf('锁定') > -1, '提示应说明锁定：' + r.json.message);
});

test('已进入验收 → 锁定不可改', async () => {
  const ctx = await setupScheme('V5.0');
  if (!ctx) return;
  const d = DB.load();
  d.accepts.push({ id: 'AC-TEST', pointId: ctx.point.id, who: 'Admin', at: DB.now(), result: '不合格', items: '柜位', round: 1 });
  DB.save();
  const r = await call('PUT', '/api/schemes/' + ctx.scheme.id, { cabinets: 2 }, 'U01');
  ok(!r.json.ok, '验收后应锁定：' + JSON.stringify(r.json));
  ok(String(r.json.message).indexOf('验收') > -1, '提示应说明验收锁定：' + r.json.message);
});

test('点位不在建设阶段 → 锁定不可改', async () => {
  const ctx = await setupScheme('V6.0');
  if (!ctx) return;
  const d = DB.load();
  d.points.find(x => x.id === ctx.point.id).stage = '规划';
  DB.save();
  const r = await call('PUT', '/api/schemes/' + ctx.scheme.id, { cabinets: 2 }, 'U01');
  ok(!r.json.ok && String(r.json.message).indexOf('锁定') > -1, '非建设态应锁定：' + JSON.stringify(r.json));
});

test('只改最新一版，历史版本不可改', async () => {
  const ctx = await setupScheme('V7.0');
  if (!ctx) return;
  const r2 = await call('POST', '/api/points/' + ctx.point.id + '/scheme', { ver: 'V7.1', cabinets: 2, power: 'x' }, 'U01');
  ok(r2.json.ok, '下达新版本失败：' + JSON.stringify(r2.json));

  const r = await call('PUT', '/api/schemes/' + ctx.scheme.id, { cabinets: 6 }, 'U01');
  ok(!r.json.ok && String(r.json.message).indexOf('新版本') > -1, '历史版本应被拒：' + JSON.stringify(r.json));

  // 新版本自己可以改
  const r3 = await call('PUT', '/api/schemes/' + r2.json.data.scheme.id, { cabinets: 6 }, 'U01');
  ok(r3.json.ok, '最新版本应可改：' + JSON.stringify(r3.json));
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
  console.log('\n方案修改测试：' + pass + ' 通过 / ' + fails.length + ' 失败（共 ' + tests.length + '）');
  srv.close();
  process.exit(fails.length ? 1 : 0);
})();
