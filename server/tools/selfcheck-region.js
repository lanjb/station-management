'use strict';
/**
 * 按「系统现有用户」自检：人员区域属性 / 上下级可见 / 区域锁定合作方 / 手机号免重填
 * 运行：cd server && node tools/selfcheck-region.js
 *
 * 与 tests/ 的区别：tests 用 seed.json 从零造数据；本脚本 **复制线上真实库**
 * （data/db.json，22 个账号 / 18 个点位）到临时目录，再在上面动刀，跑完即弃。
 * 目的是回答一个问题：这批已经在用的账号，改完之后行为有没有变。
 *
 * 绝不写 data/db.json —— 复制后只操作临时副本。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const SRC = path.join(__dirname, '..', 'data', 'db.json');
const TMP = path.join(os.tmpdir(), 'qs-selfcheck-region-' + process.pid + '.json');
if (!fs.existsSync(SRC)) {
  console.error('找不到 ' + SRC + '：先跑 node tools/sync-online.js pull');
  process.exit(2);
}
fs.copyFileSync(SRC, TMP);
process.env.DATA_FILE = TMP;
// 自检脚本直传 userId 调接口（与线上登录通道等价，只是省掉密码）
process.env.ALLOW_DEV_IDENTITY = '1';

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
const boot = async uid => (await call('GET', '/api/bootstrap', null, uid)).json.data;

let pass = 0, fail = 0;
const ok = (cond, msg, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra))); }
};
const section = t => console.log('\n' + t);

/* ============ 1. 历史账号：未设区域 = 本主体全部（不能被这次改动收紧） ============ */
async function checkLegacy() {
  section('1. 现有 ' + DB.load().users.length + ' 个账号的可见范围（未设区域 → 本主体全部）');
  const db = DB.load();
  const rows = [];
  for (const u of db.users) {
    const d = await boot(u.id);
    rows.push({
      id: u.id, name: u.name, role: u.role, partner: u.partnerId || '-',
      points: d.points.length, counties: d.counties.length, users: d.users.length,
      scope: d.viewer.scope
    });
  }
  rows.forEach(r => console.log('    ' + r.id.padEnd(4) + r.name.padEnd(14) +
    r.role.padEnd(14) + ('主体 ' + r.partner).padEnd(12) +
    ('点位 ' + String(r.points).padStart(2)).padEnd(8) +
    ('区域 ' + r.counties).padEnd(7) + '范围：' + r.scope));

  const by = id => rows.find(r => r.id === id);
  // 我方（admin / planner / finance）：全域 18 个点位
  ['U01', 'U02', 'U03', 'U11'].forEach(id =>
    ok(by(id).points === 18, id + ' 我方账号看到全域 18 个点位', by(id).points));
  // PA-03 湖州华数：C-01 下 16 个点位
  const pa3 = rows.filter(r => r.partner === 'PA-03');
  const nPa3 = DB.load().users.filter(u => u.partnerId === 'PA-03').length;
  ok(pa3.length === nPa3, 'PA-03 共 ' + nPa3 + ' 个账号', pa3.length);
  ok(pa3.every(r => r.points === 16), 'PA-03 每个账号都是 16 个点位（C-01）',
    pa3.map(r => r.id + ':' + r.points));
  ok(pa3.every(r => r.counties === 1), 'PA-03 每个账号可见 1 个区域', pa3.map(r => r.counties));
  // PA-01 巧储：C-XS 下 2 个点位
  const pa1 = rows.filter(r => r.partner === 'PA-01');
  ok(pa1.length === 4, 'PA-01 共 4 个账号', pa1.length);
  ok(pa1.every(r => r.points === 2), 'PA-01 每个账号都是 2 个点位（C-XS）',
    pa1.map(r => r.id + ':' + r.points));
  // PA-02 群力：C-YH 暂无点位
  const pa2 = rows.filter(r => r.partner === 'PA-02');
  ok(pa2.every(r => r.points === 0 && r.counties === 1), 'PA-02 账号 0 点位 / 1 区域',
    pa2.map(r => r.id + ':' + r.points + '/' + r.counties));
  // 租户：按柜位，当前无站点 → 0
  ok(by('U05').points === 0, 'U05 租户账号看不到点位（按柜位）', by('U05').points);
  // 人员名单：合作方只能看到本主体的人
  ok(pa3.every(r => r.users === nPa3), 'PA-03 账号的人员名单只有本主体 ' + nPa3 + ' 人',
    pa3.map(r => r.id + ':' + r.users));
  const nAll = DB.load().users.length;
  ok(by('U01').users === nAll, '我方管理员看到全部 ' + nAll + ' 人', by('U01').users);
}

/* ============ 2. 区域树：下级不能改合作方 ============ */
let topC01 = null, subTown = null;
async function checkRegionTree() {
  section('2. 下级区域的合作方锁定');
  const db = DB.load();
  topC01 = db.counties.find(c => c.id === 'C-01');
  ok(!!topC01, '线上存在 C-01 湖州区（PA-03）', topC01 && topC01.partnerId);

  // 2.1 下级指定别家合作方 → 409
  const bad = await call('POST', '/api/regions', {
    name: '南浔镇', city: '湖州市', parentId: 'C-01', partnerId: 'PA-01'
  }, 'U11');
  ok(bad.status === 409 && bad.json.code === 'PARENT_PARTNER_LOCKED',
    '在 C-01 下建子区域并指定 PA-01 → 409 PARENT_PARTNER_LOCKED',
    bad.status + ' ' + (bad.json.code || bad.json.message));

  // 2.2 不传合作方 → 跟随上级
  const good = await call('POST', '/api/regions', {
    name: '南浔镇', city: '湖州市', parentId: 'C-01'
  }, 'U11');
  subTown = good.json.data && good.json.data.region;
  ok(good.status === 200 && subTown && subTown.partnerId === 'PA-03',
    '不传合作方时自动跟随上级 → PA-03', subTown && subTown.partnerId);

  // 2.3 下级区域不进合作方管辖名单（归属由上级继承）
  const p3 = DB.load().partners.find(p => p.id === 'PA-03');
  ok((p3.countyIds || []).indexOf(subTown.id) === -1,
    '子区域不写进 partner.countyIds（由上级继承）', p3.countyIds);
  ok(R.partnerScopeCountyIds(DB.load(), p3).indexOf(subTown.id) > -1,
    '但 partnerScopeCountyIds 里含子区域（下发下拉要用）');

  // 2.4 改已有子区域的合作方 → 409
  const bad2 = await call('PUT', '/api/regions/' + subTown.id,
    { partnerId: 'PA-02' }, 'U11');
  ok(bad2.status === 409, '编辑子区域改合作方 → 409', bad2.status + ' ' + (bad2.json.code || ''));
}

/* ============ 3. 上下级可见 + 区域外写入被拒 ============ */
async function checkHierarchy() {
  section('3. 上级看得到下级，下级看不到上级');
  // 把 C-01 的 16 个点位一分为二：8 个留 C-01（上级），8 个划到南浔镇（下级）
  const db = DB.load();
  const pts = db.points.filter(p => p.countyId === 'C-01');
  const moved = pts.slice(0, 8);
  moved.forEach(p => { p.countyId = subTown.id; });
  DB.save();
  const topN = pts.length - moved.length;   // 8
  console.log('    调整后：C-01 上级区域 ' + topN + ' 个点位 / 南浔镇下级区域 ' + moved.length + ' 个点位');

  // 3.1 建两个区域受限账号（真实主体 PA-03，走真实新增人员接口）
  const mkStaff = async (name, phone, countyIds) => {
    const r = await call('POST', '/api/partners/PA-03/staff', {
      name, phone, title: '选址员', countyIds
    }, 'U11');
    return r;
  };
  const a = await mkStaff('自检-上级区域', '19900000001', ['C-01']);
  const b = await mkStaff('自检-下级区域', '19900000002', [subTown.id]);
  ok(a.status === 200 && b.status === 200, '新增两个区域受限人员账号成功',
    a.status + '/' + b.status + ' ' + (a.json.message || '') + (b.json.message || ''));
  const uidA = a.json.data && a.json.data.id;
  const uidB = b.json.data && b.json.data.id;

  const da = await boot(uidA), dbb = await boot(uidB);
  ok(da.points.length === 16, '上级区域账号看到 16 个点位（本级 8 + 下级 8）', da.points.length);
  ok(dbb.points.length === 8, '下级区域账号只看到 8 个点位', dbb.points.length);
  ok(da.counties.length === 2, '上级区域账号可见区域 2 个（C-01 + 南浔镇）', da.counties.length);
  ok(dbb.counties.length === 1, '下级区域账号可见区域 1 个（南浔镇）', dbb.counties.length);
  ok(da.viewer.countyIds.length === 1 && da.viewer.countyIds[0] === 'C-01',
    '上级账号登记区域仍是 C-01（下发的是登记值，不是展开值）', da.viewer.countyIds);
  ok(/含下级/.test(da.viewer.scope), '上级账号范围文案标明「含下级」', da.viewer.scope);
  ok(!/湖州区/.test(dbb.viewer.scope) || /南浔镇/.test(dbb.viewer.scope),
    '下级账号范围文案只写自己', dbb.viewer.scope);

  // 3.2 下级账号挂起上级区域里的点位 → 403（写操作闸门，不只看列表裁剪）
  const tops = DB.load().points.filter(p => p.countyId === 'C-01');
  const lows = DB.load().points.filter(p => p.countyId === subTown.id);
  const hold = (pid, uid) => call('POST', '/api/points/' + pid + '/hold',
    { reason: '现场无法进场', note: '自检脚本模拟的现场情况说明' }, uid);

  const w = await hold(tops[0].id, uidB);
  ok(w.status === 403 && /数据区域/.test(w.json.message || ''),
    '下级账号挂起上级区域点位 → 403 并说明数据区域',
    w.status + ' ' + (w.json.message || ''));

  // 3.3 上级账号挂起下级区域里的点位 → 允许
  const w2 = await hold(lows[0].id, uidA);
  ok(w2.status === 200, '上级账号挂起下级区域点位 → 允许', w2.status + ' ' + (w2.json.message || ''));

  // 3.4 区域外主体（PA-01 账号）动 PA-03 点位 → 403（主体级拦截，原就有的）
  const w3 = await hold(lows[1].id, 'U06');
  ok(w3.status === 403, '跨主体挂起点位 → 403', w3.status + ' ' + (w3.json.message || ''));

  // 3.5 主体级账号（未设区域）仍能写全部本主体数据
  const w4 = await hold(tops[1].id, 'U12');
  ok(w4.status === 200, '未设区域的老账号（U12）仍可写本主体全部点位',
    w4.status + ' ' + (w4.json.message || ''));
}

/* ============ 4. 手机号：留空不变 / 脱敏不回显 ============ */
async function checkPhone() {
  section('4. 手机号脱敏与免重填');
  const before = DB.load().users.find(u => u.id === 'U13');
  const hashBefore = before.passwordHash || before.pwdHash || '';

  // 4.1 列表下发的是掩码，不是完整号
  const list = await boot('U12');
  const row = list.users.find(u => u.id === 'U13');
  ok(!!row, 'PA-03 管理员能拿到 U13 这条人员记录');
  ok(row && /\*/.test(row.phone || ''), '下发的手机号是掩码', row && row.phone);
  ok(row && row.phone.indexOf('18969170669') === -1, '掩码里不含完整号码', row && row.phone);
  ok(row && !row.passwordHash && !row.pwdHash, '密码散列永不下发');

  // 4.2 不传 phone 保存 → 号码不变
  const r1 = await call('PUT', '/api/users/U13', { name: '张三' }, 'U12');
  const after1 = DB.load().users.find(u => u.id === 'U13');
  ok(r1.status === 200, '编辑账号不传手机号 → 200', r1.status + ' ' + (r1.json.message || ''));
  ok(after1.phone === before.phone, '手机号保持不变', after1.phone);
  ok((after1.passwordHash || after1.pwdHash || '') === hashBefore, '密码散列不变');

  // 4.3 传空串 / 空手机号也不应把号码清掉
  const r2 = await call('PUT', '/api/users/U13', { name: '张三', phone: '' }, 'U12');
  const after2 = DB.load().users.find(u => u.id === 'U13');
  ok(r2.status === 200 && after2.phone === before.phone,
    '手机号传空串 → 200 且号码不变', r2.status + ' ' + (r2.json.message || '') + ' / ' + after2.phone);

  // 4.4 传新号 → 改成功
  const r3 = await call('PUT', '/api/users/U13', { phone: '18969170668' }, 'U12');
  const after3 = DB.load().users.find(u => u.id === 'U13');
  ok(r3.status === 200 && after3.phone === '18969170668', '传新手机号 → 改成功', after3.phone);

  // 4.5 重号要拦
  const r4 = await call('PUT', '/api/users/U13', { phone: '18657220917' }, 'U12');
  ok(r4.status === 400 && /已被其他账号使用/.test(r4.json.message || ''),
    '改成别人的手机号 → 拦下并说明', r4.status + ' ' + (r4.json.message || ''));

  // 4.6 自己不能改自己的区域
  const r5 = await call('PUT', '/api/users/U12', { countyIds: [subTown.id] }, 'U12');
  ok(r5.status === 403, '自己改自己的数据区域 → 403', r5.status + ' ' + (r5.json.message || ''));

  // 4.7 区域归属校验：给 PA-03 的人设别家区域 → 400
  const r6 = await call('PUT', '/api/users/U13', { countyIds: ['C-XS'] }, 'U12');
  ok(r6.status === 400 && /数据区域|区域/.test(r6.json.message || ''),
    '给 PA-03 人员设 C-XS（PA-01 的区域）→ 400', r6.status + ' ' + (r6.json.message || ''));
}

/* ============ 5. 换主体清区域 / 非合作方角色清区域 ============ */
async function checkCleanup() {
  section('5. 主体与角色变更时的区域清理');
  const r1 = await call('PUT', '/api/users/U13', { role: 'planner' }, 'U11');
  const u1 = DB.load().users.find(u => u.id === 'U13');
  ok(r1.status === 200 && (u1.countyIds || []).length === 0,
    '角色改成非合作方角色 → 区域清空', JSON.stringify(u1.countyIds));

  const r2 = await call('PUT', '/api/users/U13', { role: 'partner_staff', partnerId: 'PA-01' }, 'U11');
  const u2 = DB.load().users.find(u => u.id === 'U13');
  ok(r2.status === 200 && u2.partnerId === 'PA-01' && (u2.countyIds || []).length === 0,
    '换主体 → 区域清空（不跟着串到别家）', u2.partnerId + ' ' + JSON.stringify(u2.countyIds));
}

/* ---------------- 运行 ---------------- */
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port;

  const db = DB.load();
  console.log('自检库：' + TMP);
  console.log('规模：账号 ' + db.users.length + ' / 点位 ' + db.points.length +
    ' / 站点 ' + db.stations.length + ' / 区域 ' + db.counties.length);

  for (const fn of [checkLegacy, checkRegionTree, checkHierarchy, checkPhone, checkCleanup]) {
    try { await fn(); }
    catch (e) { fail++; console.log('  ✗ ' + fn.name + ' 中断 :: ' + e.message); }
  }

  console.log('\n────────────────────────────────────');
  console.log('现有用户自检：' + pass + ' 通过 / ' + fail + ' 失败');

  server.close();
  try { fs.unlinkSync(TMP); } catch (e) {}
  process.exit(fail ? 1 : 0);
})();
