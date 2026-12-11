'use strict';
/**
 * 登录与账号测试（PC 手机号+密码 / 小程序微信手机号）
 * 运行：node tests/auth.test.js
 *
 * 覆盖：
 *   密码登录（格式、错密、锁定、未开通、停用、未设密码、成功）、令牌通道（无/伪/过期/停用）、
 *   小程序微信手机号登录（未开通、停用、缺 code、格式非法、成功）、
 *   建号带初始密码、重置密码三档权限、本人改密需旧密码、接口不下发完整手机号与密码散列
 *
 * 注意：本文件**不**开启 ALLOW_DEV_IDENTITY —— 这样「没有令牌就被拒」才是真被验证到的。
 */
/* 本机没有小程序端、也造不出真实 code，测试里允许直接提交手机号模拟「微信已返回手机号」。
   线上不设这个开关，此时只认 code —— 见下方「配置微信能力后拒绝手工手机号」用例。 */
process.env.WX_PHONE_MOCK = '1';

require('./_env');                  // 隔离测试库，避免 reset 把正式库抹成 seed
const { server } = require('../index');
const DB = require('../lib/store');
const R = require('../lib/rules');
const AUTH = require('../lib/auth');

const PW = process.env.DEFAULT_PASSWORD || 'Qs@123456';

let BASE = '';
async function call(method, p, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + p, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, json: await res.json().catch(() => ({ ok: false, message: 'no json' })) };
}
const get = (p, token) => call('GET', p, null, token);
const phoneOf = id => (DB.load().users.find(u => u.id === id) || {}).phone || '';

async function loginPw(phone, pw, token) {
  return call('POST', '/api/auth/password-login', { phone: phone, password: pw === undefined ? PW : pw }, token);
}
async function tokenOf(id) {
  const r = await loginPw(phoneOf(id));
  if (!r.json.ok) throw new Error('登录失败（' + id + '）：' + JSON.stringify(r.json));
  return r.json.data.token;
}

const tests = [];
const test = (n, f) => tests.push({ name: n, fn: f });
const ok = (c, m) => { if (!c) throw new Error(m); };

/* ============================ PC 端：手机号 + 密码 ============================ */

test('手机号格式不对直接拒绝', async () => {
  const r = await loginPw('12345');
  ok(r.status === 400 && r.json.code === 'INVALID', '应 400 INVALID：' + JSON.stringify(r.json));
});

test('用户名不存在与密码错误同一句提示', async () => {
  const r = await loginPw('NoSuchUser', 'whatever');
  ok(r.status === 401 && r.json.code === 'BAD_PASSWORD', '应 401 BAD_PASSWORD：' + JSON.stringify(r.json));
  ok(/密码不正确/.test(r.json.message), '不应透露账号是否存在：' + r.json.message);
});

test('用户名登录：Admin / Admin 可用，大小写不敏感', async () => {
  const a = await loginPw('Admin', 'Admin');
  ok(a.status === 200 && a.json.ok && !!a.json.data.token, 'Admin 应能登录：' + JSON.stringify(a.json).slice(0, 160));
  const u = a.json.data.user || {};
  ok(u.name === 'Admin' && u.role === 'admin', '身份应为我方管理员：' + JSON.stringify(u).slice(0, 140));
  ok(u.username === 'Admin', '应回带用户名：' + u.username);

  const b = await loginPw('admin', 'Admin');
  ok(b.status === 200 && b.json.ok, '小写用户名也应能登录');
  ok(b.json.data.userId === a.json.data.userId, '大小写不同应指向同一账号');
});

test('用户名不合法（纯数字非 11 位）给格式错误', async () => {
  const r = await loginPw('12345', 'whatever');
  ok(r.status === 400 && r.json.code === 'INVALID', '应 400 INVALID：' + JSON.stringify(r.json));
});

test('空密码直接拒绝', async () => {
  const r = await loginPw(phoneOf('U01'), '');
  ok(r.status === 400 && r.json.code === 'INVALID', '应 400 INVALID：' + JSON.stringify(r.json));
});

test('密码错误返回 401，且提示剩余次数', async () => {
  const r = await loginPw(phoneOf('U01'), 'wrong-pw');
  ok(r.status === 401 && r.json.code === 'BAD_PASSWORD', '应 401 BAD_PASSWORD：' + JSON.stringify(r.json));
  ok(/还可尝试/.test(r.json.message), '应提示剩余次数：' + r.json.message);
});

test('未开通的手机号与密码错误提示一致（不泄露账号是否存在）', async () => {
  const r = await loginPw('13700000000', 'whatever');
  ok(r.status === 401 && r.json.code === 'BAD_PASSWORD', '应 401 BAD_PASSWORD：' + JSON.stringify(r.json));
  ok(/密码不正确/.test(r.json.message), '提示应模糊：' + r.json.message);
});

test('连续错 5 次锁定 10 分钟', async () => {
  const phone = phoneOf('U03');
  let last;
  for (let i = 0; i < 5; i++) last = await loginPw(phone, 'bad-pw-' + i);
  // 第 5 次当场就是「已锁定」提示，之后的请求才走 429 短路
  ok(/锁定/.test(last.json.message), '第 5 次应提示已锁定：' + JSON.stringify(last.json));
  const blocked = await loginPw(phone, PW);
  ok(blocked.status === 429 && blocked.json.code === 'LOCKED', '锁定期间应 429 LOCKED：' + JSON.stringify(blocked.json));
});

test('正确密码登录返回令牌与身份摘要', async () => {
  const r = await loginPw(phoneOf('U01'));
  ok(r.json.ok, '登录失败：' + JSON.stringify(r.json));
  const d = r.json.data;
  ok(typeof d.token === 'string' && d.token.split('.').length === 4, '令牌格式不对：' + d.token);
  ok(d.userId === 'U01' && d.user && d.user.name, '身份摘要缺字段');
  ok(Array.isArray(d.user.caps) && d.user.caps.length > 0, '应带能力项');
  ok(!('passwordHash' in d.user), '登录响应不应含密码散列');
  ok(/^\d{3}\*{4}\d{4}$/.test(d.user.phone), '手机号应打码：' + d.user.phone);
});

test('停用账号不能用密码登录', async () => {
  await call('PUT', '/api/users/U10', { userId: 'U01', status: '停用' }, await tokenOf('U01'));
  const r = await loginPw(phoneOf('U10'));
  ok(r.status === 403 && r.json.code === 'USER_DISABLED', '应 403 USER_DISABLED：' + JSON.stringify(r.json));
  await call('PUT', '/api/users/U10', { userId: 'U01', status: '启用' }, await tokenOf('U01'));
});

test('未设置密码的账号给出明确提示，而不是「密码错误」', async () => {
  const u = DB.load().users.find(x => x.id === 'U10');
  const backup = u.passwordHash;
  u.passwordHash = '';
  const r = await loginPw(phoneOf('U10'));
  ok(r.status === 403 && r.json.code === 'NO_PASSWORD', '应 403 NO_PASSWORD：' + JSON.stringify(r.json));
  u.passwordHash = backup;
});

/* ============================ 令牌通道 ============================ */

test('不带令牌读 bootstrap 被拒（401）', async () => {
  const r = await get('/api/bootstrap');
  ok(r.status === 401 && r.json.code === 'NO_TOKEN', '应 401 NO_TOKEN：' + JSON.stringify(r.json));
});

test('伪造令牌被拒（401）', async () => {
  const r = await get('/api/bootstrap?token=v1.U01.9999999999999.forged');
  ok(r.status === 401 && r.json.code === 'BAD_TOKEN', '应 401 BAD_TOKEN：' + JSON.stringify(r.json));
});

test('过期令牌被拒（401）', async () => {
  const t = AUTH.sign('U01', -1000).token;
  const r = await get('/api/bootstrap?token=' + encodeURIComponent(t));
  ok(r.status === 401 && r.json.code === 'BAD_TOKEN', '应 401 BAD_TOKEN：' + JSON.stringify(r.json));
});

test('过期与签名错误分开说（排障靠这个区分）', async () => {
  const expired = AUTH.sign('U01', -1000).token;
  const forged = 'v1.U01.9999999999999.forged';

  const r1 = await get('/api/bootstrap?token=' + encodeURIComponent(expired));
  ok(/登录已过期/.test(r1.json.message), '过期应提示「登录已过期」：' + r1.json.message);

  const r2 = await get('/api/bootstrap?token=' + encodeURIComponent(forged));
  ok(/无效/.test(r2.json.message), '签名不对应提示「登录凭证无效」：' + r2.json.message);

  ok(AUTH.explain(AUTH.sign('U01').token).reason === 'ok', '有效令牌 reason=ok');
  ok(AUTH.explain(expired).reason === 'expired', '过期令牌 reason=expired');
  ok(AUTH.explain(forged).reason === 'signature', '伪造令牌 reason=signature');
  ok(AUTH.verify(AUTH.sign('U01').token) === 'U01', 'verify 仍按 userId 返回');
});

test('直接传 userId 不再被当作身份', async () => {
  const r = await get('/api/bootstrap?userId=U01');
  ok(r.status === 401, '带 userId 但不带 token 应 401，实际 ' + r.status + ' ' + JSON.stringify(r.json));
});

test('带令牌读 bootstrap，viewer 与裁剪范围正确', async () => {
  const t = await tokenOf('U01');
  const r = await get('/api/bootstrap', t);
  ok(r.json.ok, '读取失败：' + JSON.stringify(r.json));
  ok(r.json.data.viewer.id === 'U01', 'viewer 不对：' + r.json.data.viewer.id);
  ok(r.json.data.points.length > 0 && r.json.data.users.length > 0, '数据为空');
});

test('带令牌可写（服务端以令牌身份落库）', async () => {
  const t = await tokenOf('U01');
  // 挑一个不需要现场照片的写动作：改本人密码，落库后再改回来
  const r = await call('POST', '/api/users/U01/password', { newPassword: 'Token@2026' }, t);
  ok(r.json.ok, '写入失败：' + JSON.stringify(r.json));
  const u = DB.load().users.find(x => x.id === 'U01');
  ok(u.passwordAt, '应写入 passwordAt 时间戳');
  const back = await call('POST', '/api/users/U01/password', { newPassword: PW }, t);
  ok(back.json.ok, '还原密码失败：' + JSON.stringify(back.json));
});

test('账号被停用后，原有令牌立即失效（403）', async () => {
  const t = await tokenOf('U10');
  await call('PUT', '/api/users/U10', { userId: 'U01', status: '停用' }, await tokenOf('U01'));
  const r = await get('/api/bootstrap', t);
  ok(r.status === 403 && r.json.code === 'USER_DISABLED', '应 403 USER_DISABLED：' + JSON.stringify(r.json));
  await call('PUT', '/api/users/U10', { userId: 'U01', status: '启用' }, await tokenOf('U01'));
});

/* ============================ 小程序：微信手机号 ============================ */

test('微信登录接口能力探测可用', async () => {
  const r = await get('/api/auth/methods');
  ok(r.json.ok && r.json.data.password === true && r.json.data.wxPhone === true, '能力探测字段不全');
});

test('既无 code 也无手机号时拒绝', async () => {
  const r = await call('POST', '/api/auth/wx-phone', {});
  ok(r.status === 400 && r.json.code === 'NO_WX_CODE', '应 400 NO_WX_CODE：' + JSON.stringify(r.json));
});

test('配置微信能力后不接受手工手机号（防止绕过微信换号）', async () => {
  const old = process.env.WX_PHONE_MOCK;
  process.env.WX_PHONE_MOCK = '0';   // 线上口径
  try {
    const r = await call('POST', '/api/auth/wx-phone', { phone: phoneOf('U06') });
    ok(r.status === 400 && r.json.code === 'NO_WX_CODE',
      '线上应只认 code，手工手机号被拒：' + JSON.stringify(r.json));
  } finally {
    process.env.WX_PHONE_MOCK = old;
  }
});

test('微信手机号未开通账号时，明确提示去平台注册', async () => {
  const r = await call('POST', '/api/auth/wx-phone', { phone: '13700000000' });
  ok(r.status === 404 && r.json.code === 'NO_ACCOUNT', '应 404 NO_ACCOUNT：' + JSON.stringify(r.json));
  ok(/尚未开通/.test(r.json.message), '提示应说明未开通：' + r.json.message);
});

test('微信手机号登录成功并拿到令牌', async () => {
  const r = await call('POST', '/api/auth/wx-phone', { phone: phoneOf('U06') });
  ok(r.json.ok, '登录失败：' + JSON.stringify(r.json));
  const d = r.json.data;
  ok(d.userId === 'U06' && typeof d.token === 'string', '返回不完整');
  ok(d.user.role === 'partner_staff' && d.user.partnerRole === 'staff', '身份映射不对：' + JSON.stringify(d.user));
});

test('停用账号不能微信手机号登录', async () => {
  await call('PUT', '/api/users/U10', { userId: 'U01', status: '停用' }, await tokenOf('U01'));
  const r = await call('POST', '/api/auth/wx-phone', { phone: phoneOf('U10') });
  ok(r.status === 403 && r.json.code === 'USER_DISABLED', '应 403 USER_DISABLED：' + JSON.stringify(r.json));
  await call('PUT', '/api/users/U10', { userId: 'U01', status: '启用' }, await tokenOf('U01'));
});

test('微信手机号登录后范围与 PC 端一致（现场人员只看负责站点）', async () => {
  const wx = await call('POST', '/api/auth/wx-phone', { phone: phoneOf('U06') });
  const pc = await loginPw(phoneOf('U06'));
  const a = await get('/api/bootstrap', wx.json.data.token);
  const b = await get('/api/bootstrap', pc.json.data.token);
  ok(a.json.data.points.length === b.json.data.points.length, '两端点位数量不一致');
  ok(a.json.data.stations.length === b.json.data.stations.length, '两端站点数量不一致');
  ok(a.json.data.users.length === b.json.data.users.length, '两端可见人员数量不一致');
});

/* ============================ 建号与密码 ============================ */

test('建号必须给合规初始密码（弱口令拒绝）', async () => {
  const t = await tokenOf('U01');
  const r = await call('POST', '/api/users', {
    name: '弱口令测试', phone: '13711110001', role: 'planner', password: '123456'
  }, t);
  ok(r.status === 400 && r.json.code === 'INVALID', '应 400 INVALID：' + JSON.stringify(r.json));
  ok(/过于简单/.test(r.json.message), '提示应说明口令过弱：' + r.json.message);
});

test('建号带初始密码，可直接用它登录 PC 端', async () => {
  const t = await tokenOf('U01');
  const r = await call('POST', '/api/users', {
    name: '新同事', phone: '13711110002', role: 'planner', password: 'Init@2026'
  }, t);
  ok(r.json.ok, '建号失败：' + JSON.stringify(r.json));
  ok(!('passwordHash' in r.json.data), '建号响应不应含密码散列');
  const lg = await loginPw('13711110002', 'Init@2026');
  ok(lg.json.ok && lg.json.data.user.name === '新同事', '新账号登录失败：' + JSON.stringify(lg.json));
});

test('我方管理员可重置任意账号密码', async () => {
  const t = await tokenOf('U01');
  const r = await call('POST', '/api/users/U02/password', { newPassword: 'Reset@2026' }, t);
  ok(r.json.ok, '重置失败：' + JSON.stringify(r.json));
  const bad = await loginPw(phoneOf('U02'), PW);
  ok(bad.status === 401, '旧密码应失效，实际 ' + bad.status);
  const good = await loginPw(phoneOf('U02'), 'Reset@2026');
  ok(good.json.ok, '新密码应可登录：' + JSON.stringify(good.json));
  // 还原，避免影响后续用例
  await call('POST', '/api/users/U02/password', { newPassword: PW }, t);
});

test('合作方管理员不能重置他人密码（403）', async () => {
  const t = await tokenOf('U04');
  const r = await call('POST', '/api/users/U06/password', { newPassword: 'Hack@2026' }, t);
  ok(r.status === 403 && r.json.code === 'FORBIDDEN', '应 403 FORBIDDEN：' + JSON.stringify(r.json));
});

test('本人改密必须提供原密码', async () => {
  const t = await tokenOf('U06');
  const r = await call('POST', '/api/users/U06/password', { newPassword: 'Mine@2026' }, t);
  ok(r.status === 401 && r.json.code === 'BAD_PASSWORD', '应 401 BAD_PASSWORD：' + JSON.stringify(r.json));
});

test('本人带原密码改密成功，且旧密码作废', async () => {
  const t = await tokenOf('U06');
  const r = await call('POST', '/api/users/U06/password', { oldPassword: PW, newPassword: 'Mine@2026' }, t);
  ok(r.json.ok, '改密失败：' + JSON.stringify(r.json));
  const old = await loginPw(phoneOf('U06'), PW);
  ok(old.status === 401, '旧密码应失效');
  const neo = await loginPw(phoneOf('U06'), 'Mine@2026');
  ok(neo.json.ok, '新密码应可登录');
  await call('POST', '/api/users/U06/password', { oldPassword: 'Mine@2026', newPassword: PW }, t);
});

/* ============================ 数据出口 ============================ */

test('bootstrap 不下发完整手机号，也不下发密码散列', async () => {
  const t = await tokenOf('U01');
  const r = await get('/api/bootstrap', t);
  const users = r.json.data.users || [];
  ok(users.length > 0, '人员列表不应为空');
  ok(users.every(u => /^\d{3}\*{4}\d{4}$/.test(u.phone || '')), '存在未打码手机号');
  ok(users.every(u => !('passwordHash' in u)), '存在密码散列字段');
  ok(users.every(u => u.hasPassword === true), '应标明是否已设密码');
});

test('合作方详情接口同样剔除了密码散列', async () => {
  const t = await tokenOf('U04');
  const r = await get('/api/partners/PA-01', t);
  ok(r.json.ok, '读取失败：' + JSON.stringify(r.json));
  ok((r.json.data.staff || []).every(u => !('passwordHash' in u)), '合作方详情里出现密码散列');
});

/* ============================ 执行 ============================ */
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port;
  DB.reset();

  let pass = 0, fail = 0;
  const fails = [];
  for (const tc of tests) {
    try {
      await tc.fn();
      pass++;
      console.log('  PASS  ' + tc.name);
    } catch (e) {
      fail++;
      fails.push({ name: tc.name, msg: e.message });
      console.log('  FAIL  ' + tc.name + '  :: ' + e.message);
    }
  }
  console.log('\n────────────────────────────────────');
  console.log('登录与账号（密码 / 微信手机号 / 令牌）：' + pass + ' 通过 / ' + fail + ' 失败 / 共 ' + tests.length + ' 项');
  if (fail) fails.forEach(f => console.log('   ✗ ' + f.name + ' — ' + f.msg));

  DB.reset();
  server.close();
  process.exit(fail ? 1 : 0);
})();
