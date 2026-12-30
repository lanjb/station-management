'use strict';
require('./_env');
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 账号删除（软删除）—— 开口径测试
 * 运行：node tests/user-delete.test.js
 *
 * 业务口径（2026-12-30）：
 *   ① 删除 = 打 deleted 标识 + 状态改「已删除」；账号记录、密码、微信、区域配置、历史业务数据全部保留；
 *   ② 删除后：登录（密码 / 微信手机号 / openid / 验证码）、令牌调接口、编辑、启停、重置密码、解绑微信全部被拒；
 *   ③ 权限：仅平台管理员（user.manage）可删；不能删自己；不能删最后一个启用的平台管理员；合作方管理员不可删；
 *   ④ 恢复：取消删除标识，状态先置「停用」，再手动启用后才能登录；手机号删除期间仍保留占用；
 *   ⑤ 平台最高方主体的数据区域校验放行全部区域，账号上不保留区域配置（自动全域）。
 */
const { server } = require('../index');
const DB = require('../lib/store');
const R = require('../lib/rules');

let BASE = '';
async function call(method, p, body, uid, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (uid) headers['x-user-id'] = uid;
  if (token) headers.authorization = 'Bearer ' + token;
  const res = await fetch(BASE + p, {
    method, headers,
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, json: await res.json().catch(() => ({ ok: false, message: 'no json' })) };
}

let pass = 0, fail = 0;
const ok = (cond, msg, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra))); }
};
const section = t => console.log('\n' + t);

const U_ADMIN = 'U01';       // 沈立群 · 平台管理员（*）
const U_PLANNER = 'U02';     // 周颖 · 规划评审（无 user.manage）
const U_PA1_ADMIN = 'U04';   // 巧储 · 平台最高方管理员
const U_PA2_ADMIN = 'U08';   // 群力资产 · 普通合作方管理员
const U_TARGET = 'U07';      // 李强 · 巧储现场人员
const U_OTHER_ADMIN = 'U11'; // Admin · 平台管理员

const tests = [];
const test = (n, f) => tests.push({ name: n, fn: f });

/* ================= 1. 权限闸门 ================= */

test('未登录不能删除账号', async () => {
  const r = await call('DELETE', '/api/users/' + U_TARGET);
  ok(r.status === 401, '未登录 401：' + r.status);
  ok(DB.load().users.find(u => u.id === U_TARGET).deleted !== true, '库里未打删除标识');
});

test('非平台管理员不能删除：规划评审 / 合作方管理员都 403', async () => {
  const r1 = await call('DELETE', '/api/users/' + U_TARGET, null, U_PLANNER);
  ok(r1.status === 403, '规划评审 403：' + r1.status + ' ' + JSON.stringify(r1.json.message || ''));
  const r2 = await call('DELETE', '/api/users/' + U_TARGET, null, U_PA1_ADMIN);
  ok(r2.status === 403, '合作方管理员（哪怕平台最高方）403：' + r2.status);
  const r3 = await call('DELETE', '/api/users/' + 'U09', null, U_PA2_ADMIN);
  ok(r3.status === 403, '普通合作方管理员 403：' + r3.status);
  const r4 = await call('DELETE', '/api/users/' + 'U09', null, U_ADMIN);
  ok(r4.status === 200, '平台管理员可删任意账号（含别家合作方人员）：' + r4.status);
  ok(DB.load().users.find(u => u.id === 'U09').deleted === true, 'U09 已打删除标识');
});

test('不能删除自己的账号', async () => {
  const r = await call('DELETE', '/api/users/' + U_ADMIN, null, U_ADMIN);
  ok(r.status === 403, '删自己 403：' + r.status);
  ok(/不能删除自己/.test(r.json.message || ''), '文案说清原因：' + (r.json.message || ''));
  ok(DB.load().users.find(u => u.id === U_ADMIN).deleted !== true, '自己未被标记删除');
});

/* ================= 2. 删除效果：打标识 + 改状态 + 数据保留 ================= */

test('删除账号：打 deleted 标识、状态改「已删除」，记录与历史资料完整保留', async () => {
  const before = DB.load();
  const src = JSON.parse(JSON.stringify(before.users.find(u => u.id === U_TARGET)));
  const nPts = before.points.length, nSts = before.stations.length, nLogs = before.logs.length;

  const r = await call('DELETE', '/api/users/' + U_TARGET, null, U_ADMIN);
  ok(r.status === 200 && r.json.ok, '删除成功：' + r.status + ' ' + JSON.stringify(r.json.message || ''));

  const d = DB.load();
  const u = d.users.find(x => x.id === U_TARGET);
  ok(!!u, '记录仍在库里（不是物理删除）');
  ok(u.deleted === true, '打上 deleted 标识');
  ok(u.status === '已删除', '状态改为「已删除」：' + u.status);
  ok(!!u.deletedAt && u.deletedBy === U_ADMIN, '留下删除时间与操作人：' + u.deletedAt + ' / ' + u.deletedBy);
  // 登录凭据、区域配置、负责站点全部保留（恢复时按原样回来）
  ok(u.phone === src.phone && u.passwordHash === src.passwordHash, '手机号与密码散列保留');
  ok(JSON.stringify(u.countyIds || []) === JSON.stringify(src.countyIds || []), '数据区域配置保留');
  ok(JSON.stringify(u.stationIds || []) === JSON.stringify(src.stationIds || []), '参与站点配置保留');
  ok(u.name === src.name && u.role === src.role && u.partnerId === src.partnerId, '姓名 / 角色 / 主体不变');
  // 业务数据不受影响
  ok(d.points.length === nPts && d.stations.length === nSts, '点位 / 站点条数不变');
  ok(d.logs.length >= nLogs + 1 && d.logs.some(l => /删除账号/.test(l.action) && /数据保留/.test(l.action)),
    '操作日志记下「删除账号 · 数据保留」');
  ok(R.isUserDeleted(u) === true && R.isUserActive(u) === false, '规则层：已删除不算在岗');

  // 管理端列表仍能看到这条记录（带标识），便于查看/恢复
  const list = await call('GET', '/api/bootstrap', null, U_ADMIN);
  const seen = list.json.data.users.find(x => x.id === U_TARGET);
  ok(!!seen && seen.deleted === true && seen.status === '已删除', 'bootstrap 列表仍返回该账号并带 deleted 标识');
  ok(!!seen.deletedAt && seen.deletedBy === U_ADMIN, '下发布删除时间 / 操作人');

  const again = await call('DELETE', '/api/users/' + U_TARGET, null, U_ADMIN);
  ok(again.status === 400 && again.json.code === 'ALREADY_DELETED', '重复删除被拒：' + again.status + ' ' + again.json.code);
});

test('删除后登录与令牌全部失效', async () => {
  const d = DB.load();
  const u = d.users.find(x => x.id === U_TARGET);

  // 密码登录
  const pw = await call('POST', '/api/auth/password-login', { account: u.phone, password: 'Qs@123456' });
  ok(pw.status === 403 && pw.json.code === 'USER_DELETED', 'PC 密码登录被拒：' + pw.status + ' ' + pw.json.code);

  // 小程序微信手机号 / openid
  let e1 = null, e2 = null, e3 = null;
  try { DB.loginByWxPhone(u.phone, '小程序'); } catch (e) { e1 = e; }
  ok(!!e1 && e1.code === 'USER_DELETED', '微信手机号登录被拒：' + (e1 && e1.code));
  try { DB.loginByOpenid('openid-x', u.phone, '小程序'); } catch (e) { e2 = e; }
  ok(!!e2 && e2.code === 'USER_DELETED', '小程序手机号匹配登录被拒：' + (e2 && e2.code));
  try { DB.requestLoginCode(u.phone); } catch (e) { e3 = e; }
  ok(!!e3 && e3.code === 'USER_DELETED', '申请验证码被拒：' + (e3 && e3.code));

  // 已绑定微信的账号：openid 直登也要拒
  u.wxOpenid = 'openid-bound-' + U_TARGET;
  DB.save();
  let e4 = null;
  try { DB.loginByOpenid(u.wxOpenid, '', '小程序'); } catch (e) { e4 = e; }
  ok(!!e4 && e4.code === 'USER_DELETED', 'openid 静默登录被拒：' + (e4 && e4.code));
});

test('删除后用旧令牌调接口被拒（403）', async () => {
  // 先拿一个有效令牌：恢复 → 启用 → 登录
  await call('POST', '/api/users/' + U_TARGET + '/restore', {}, U_ADMIN);
  await call('PUT', '/api/users/' + U_TARGET, { status: '启用' }, U_ADMIN);
  const d0 = DB.load();
  const phone = d0.users.find(x => x.id === U_TARGET).phone;
  const lg = await call('POST', '/api/auth/password-login', { account: phone, password: 'Qs@123456' });
  ok(lg.status === 200 && !!lg.json.data.token, '恢复启用后可正常登录：' + lg.status);
  const token = lg.json.data.token;
  const meOk = await call('GET', '/api/bootstrap', null, null, token);
  ok(meOk.status === 200, '旧令牌删除前可用：' + meOk.status);

  await call('DELETE', '/api/users/' + U_TARGET, null, U_ADMIN);
  const meAfter = await call('GET', '/api/bootstrap', null, null, token);
  ok(meAfter.status === 403 && meAfter.json.code === 'USER_DELETED', '删除后同一令牌立即 403：' + meAfter.status + ' ' + meAfter.json.code);
});

test('删除后不能再编辑 / 启停 / 重置密码 / 解绑微信', async () => {
  const r1 = await call('PUT', '/api/users/' + U_TARGET, { name: '改个名' }, U_ADMIN);
  ok(r1.status === 403 && /已删除/.test(r1.json.message || ''), '编辑被拒：' + r1.status + ' ' + (r1.json.message || ''));
  const r2 = await call('POST', '/api/users/' + U_TARGET + '/status', { status: '启用' }, U_ADMIN);
  ok(r2.status === 403, '直接改状态被拒：' + r2.status);
  const r3 = await call('POST', '/api/users/' + U_TARGET + '/password', { newPassword: 'Abcd@1234' }, U_ADMIN);
  ok(r3.status === 403, '重置密码被拒：' + r3.status);
  const r4 = await call('DELETE', '/api/users/' + U_TARGET + '/openid', null, U_ADMIN);
  ok(r4.status === 403, '解绑微信被拒：' + r4.status);
  const u = DB.load().users.find(x => x.id === U_TARGET);
  ok(u.name !== '改个名' && u.status === '已删除' && !!u.wxOpenid, '库里数据未被上述请求改动');
});

/* ================= 3. 手机号占用与恢复 ================= */

test('删除期间手机号仍保留占用：不能用同一手机号重新注册', async () => {
  const u = DB.load().users.find(x => x.id === U_TARGET);
  const r = await call('POST', '/api/users', {
    name: '顶号测试', phone: u.phone, role: 'partner_staff', partnerId: 'PA-01', password: 'Qs@123456'
  }, U_ADMIN);
  ok(r.status === 400 && /已被其他账号使用/.test(r.json.message || ''), '同号注册被拒：' + r.status + ' ' + (r.json.message || ''));
});

test('恢复账号：取消删除标识、状态先置「停用」，手动启用后才能登录', async () => {
  const r = await call('POST', '/api/users/' + U_TARGET + '/restore', {}, U_ADMIN);
  ok(r.status === 200 && r.json.ok, '恢复成功：' + r.status + ' ' + JSON.stringify(r.json.message || ''));
  const u = DB.load().users.find(x => x.id === U_TARGET);
  ok(u.deleted === false && !u.deletedAt && !u.deletedBy, '删除标识与删除时间/操作人已清除');
  ok(u.status === '停用', '恢复后状态为「停用」（不会一恢复就能登录）：' + u.status);

  const u2 = DB.load().users.find(x => x.id === U_TARGET);
  const lg1 = await call('POST', '/api/auth/password-login', { account: u2.phone, password: 'Qs@123456' });
  ok(lg1.status === 403 && lg1.json.code === 'USER_DISABLED', '恢复后未启用仍不能登录：' + lg1.status + ' ' + lg1.json.code);

  const e = await call('PUT', '/api/users/' + U_TARGET, { status: '启用' }, U_ADMIN);
  ok(e.status === 200, '手动启用成功：' + e.status);
  const lg2 = await call('POST', '/api/auth/password-login', { account: u2.phone, password: 'Qs@123456' });
  ok(lg2.status === 200, '启用后恢复正常登录：' + lg2.status);

  const again = await call('POST', '/api/users/' + U_TARGET + '/restore', {}, U_ADMIN);
  ok(again.status === 400 && again.json.code === 'NOT_DELETED', '未删除账号不能重复恢复：' + again.status + ' ' + again.json.code);
});

test('至少保留一个启用的平台管理员：删掉最后一个管理员被拒', async () => {
  // 先把另一个管理员 U11 删掉，此时 U11 记录仍在（已删除），U01 是唯一启用的管理员
  await call('DELETE', '/api/users/' + U_OTHER_ADMIN, null, U_ADMIN);
  const d = DB.load();
  const ghost = d.users.find(u => u.id === U_OTHER_ADMIN);
  let err = null;
  try { DB.deleteUser(ghost, U_ADMIN); } catch (e) { err = e; }   // 拿已删除操作人只是绕过接口身份，仍走同一规则
  ok(!!err && err.code === 'FORBIDDEN' && /至少保留一个启用的平台管理员/.test(err.message),
    '删最后一个管理员被拒：' + (err && err.message));
  ok(DB.load().users.find(u => u.id === U_ADMIN).deleted !== true, '唯一管理员未被标记删除');
  // 收尾：把 U11 恢复回来
  await call('POST', '/api/users/' + U_OTHER_ADMIN + '/restore', {}, U_ADMIN);
});

/* ================= 4. 平台最高方：数据区域校验放行全部区域 ================= */

test('平台最高方账号可选全部区域（入库时自动归零 = 自动全域）；普通合作方仍受本主体限制', async () => {
  // 种子库不带平台标记（线上库才有），这里先把 PA-01 设为平台最高方
  const set = await call('PUT', '/api/partners/PA-01', { isPlatform: true }, U_ADMIN);
  ok(set.status === 200 && set.json.ok, 'PA-01 设为平台最高方：' + set.status);
  const r1 = await call('POST', '/api/users', {
    name: '巧储全域测试', phone: '13800009901', role: 'partner_staff', partnerId: 'PA-01',
    password: 'Qs@123456', countyIds: ['C-XS', 'C-YH', 'C-01', 'C-02']
  }, U_ADMIN);
  ok(r1.status === 200 && r1.json.ok, '平台最高方账号选全部区域可创建：' + r1.status + ' ' + JSON.stringify(r1.json.message || ''));
  const nu = r1.json.data;
  ok(Array.isArray(nu.countyIds) && nu.countyIds.length === 0, '入库时区域配置归零（主体自动全域）：' + JSON.stringify(nu.countyIds));

  const r2 = await call('POST', '/api/users', {
    name: '群力越界测试', phone: '13800009902', role: 'partner_staff', partnerId: 'PA-02',
    password: 'Qs@123456', countyIds: ['C-XS']
  }, U_ADMIN);
  ok(r2.status === 400 && /数据区域不属于该合作方/.test(r2.json.message || ''), '普通合作方选别家区域仍被拒：' + r2.status + ' ' + (r2.json.message || ''));

  // 规则层：平台方合作方的 badUserCounties 放行全部
  const d = DB.load();
  ok(R.badUserCounties(d, 'PA-01', ['C-XS', 'C-YH', 'C-01']).length === 0, '平台方合作方区域校验全放行');
  ok(R.badUserCounties(d, 'PA-02', ['C-XS']).length === 1, '普通合作方仍拦截别家区域');
});

/* ---------------- 运行 ---------------- */
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port;
  DB.reset();

  for (const tc of tests) {
    try { await tc.fn(); }
    catch (e) { fail++; console.log('  ✗ ' + tc.name + '  :: ' + e.message); }
  }
  console.log('\n────────────────────────────────────');
  console.log('账号软删除：' + pass + ' 通过 / ' + fail + ' 失败 / 共 ' + tests.length + ' 项');

  DB.reset();
  server.close();
  process.exit(fail ? 1 : 0);
})();
