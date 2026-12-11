'use strict';
/**
 * 小程序登录（微信 openid + 手机号匹配）
 * 运行：node tests/wx-openid.test.js
 *
 * 背景：手机号快速验证要求小程序为非个人主体且已认证，未认证的小程序一点按钮
 * 就是 errno 102（jsapi has no permission）。wx.login 换 openid 不受限，所以：
 *   第一次打开 → 填一次管理员在 PC 端登记的手机号 → 与 users.phone 匹配上即登录，
 *   同时把这个微信记到账号上 → 以后打开即静默登录。
 * 不再有「6 位绑定码 + 管理员代绑」这一环。
 *
 * 覆盖：未绑定无手机号只回 needPhone / 掩码不下发完整 openid / 手机号格式 / 未开通号 /
 *      匹配成功即登录并绑定 / 绑定后静默登录 / 手机号被别的微信占用 / 停用即拒 /
 *      解绑后重新要手机号且能再绑回来 / 不串号 / bootstrap 不下发 openid / 诊断接口
 */
process.env.WX_OPENID_MOCK = '1';   // 本机造不出真实 code，用 mock:<openid> 直通

require('./_env');                  // 隔离测试库，避免 reset 把正式库抹成 seed
const { server } = require('../index');
const DB = require('../lib/store');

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
const get = (p, tk) => call('GET', p, null, tk);
const phoneOf = id => (DB.load().users.find(u => u.id === id) || {}).phone || '';

/** 用 openid 走小程序登录；body 里可带 phone */
async function wxLogin(openid, phone) {
  const body = { openid: openid };
  if (phone !== undefined) body.phone = phone;
  return call('POST', '/api/auth/wx-openid', body);
}

const tests = [];
const test = (n, f) => tests.push({ name: n, fn: f });
const ok = (c, m) => { if (!c) throw new Error(m); };

let adminToken = '';        // U01 我方管理员（user.manage）
const OPENID_A = 'oTestOpenidAAAA0001';
const OPENID_B = 'oTestOpenidBBBB0002';
const OPENID_C = 'oTestOpenidCCCC0003';

test('未绑定的微信且不带手机号：只回 needPhone，不签发令牌、不给绑定码', async () => {
  const r = await wxLogin(OPENID_A);
  ok(r.json.ok, '应成功返回：' + JSON.stringify(r.json));
  const d = r.json.data;
  ok(d.needPhone === true, '应 needPhone=true：' + JSON.stringify(d));
  ok(!d.token, '没匹配到账号前不应签发令牌');
  ok(!('bindCode' in d), '不应再出现绑定码：' + JSON.stringify(d));
  ok(!!d.hint, '应给出「请输入手机号」的说明');
});

test('返回的是 openid 掩码，不是完整值', async () => {
  const d = (await wxLogin(OPENID_A)).json.data;
  ok(d.openidMasked && d.openidMasked !== OPENID_A, '应返回掩码：' + d.openidMasked);
  ok(JSON.stringify(d).indexOf(OPENID_A) === -1, '响应里不应出现完整 openid');
});

test('手机号格式不对被拒（PHONE_INVALID）', async () => {
  const r = await wxLogin(OPENID_A, '12345');
  ok(r.json.ok === false && r.json.code === 'PHONE_INVALID',
    '应 400 PHONE_INVALID：' + r.status + ' ' + JSON.stringify(r.json));
  ok(r.status === 400, '状态码应为 400：' + r.status);
});

test('手机号没开通账号：拒绝且提示打码手机号', async () => {
  const r = await wxLogin(OPENID_A, '13900000001');
  ok(r.json.ok === false && r.json.code === 'NO_ACCOUNT',
    '应 NO_ACCOUNT：' + JSON.stringify(r.json));
  ok(r.status === 404, '状态码应为 404：' + r.status);
  ok(r.json.message.indexOf('139****0001') > -1, '提示里应出现打码手机号：' + r.json.message);
  ok(r.json.message.indexOf('13900000001') === -1, '不应回显完整手机号');
});

test('手机号与库里一致即登录，并就地记下这个微信', async () => {
  const r = await wxLogin(OPENID_A, phoneOf('U06'));
  ok(r.json.ok, '应登录成功：' + JSON.stringify(r.json));
  const d = r.json.data;
  ok(d.boundNow === true, '首次匹配应标记 boundNow：' + JSON.stringify(d));
  ok(typeof d.token === 'string' && d.token.length > 20, '应签发令牌');
  ok(d.userId === 'U06' && d.user.name === '张伟', '身份应为 U06 张伟：' + d.userId);
  ok(d.user.role === 'partner_staff', '角色应为现场人员：' + d.user.role);
  ok(d.user.phone === '138****1102', '身份摘要里手机号应打码：' + d.user.phone);

  const u = DB.load().users.find(x => x.id === 'U06');
  ok(u.wxOpenid === OPENID_A, '服务端应把 openid 记到账号上：' + u.wxOpenid);
  ok(!!u.wxOpenidAt, '应记录绑定时间');
});

test('登录留痕：轨迹里有「手机号匹配」记录', async () => {
  const logs = DB.load().logs.filter(l => String(l.action).indexOf('手机号匹配') > -1);
  ok(logs.length > 0, '应有手机号匹配的登录日志：' + JSON.stringify(DB.load().logs.slice(0, 3)));
});

test('绑定后同一微信再登录：不用再填手机号，直接给令牌', async () => {
  const r = await wxLogin(OPENID_A);
  ok(r.json.ok, '应登录成功：' + JSON.stringify(r.json));
  const d = r.json.data;
  ok(!d.needPhone, '不应再要手机号');
  ok(typeof d.token === 'string' && d.token.length > 20, '应签发令牌');
  ok(d.userId === 'U06', '身份应为 U06：' + d.userId);

  // 令牌可用：拿它读一次数据
  const me = await get('/api/bootstrap', d.token);
  ok(me.json.ok, '令牌应可用：' + JSON.stringify(me.json));
});

test('同一手机号已被另一个微信占用：409 WX_TAKEN，不顶掉原来的人', async () => {
  const r = await wxLogin(OPENID_B, phoneOf('U06'));
  ok(r.json.ok === false && r.json.code === 'WX_TAKEN',
    '应 WX_TAKEN：' + r.status + ' ' + JSON.stringify(r.json));
  ok(r.status === 409, '状态码应为 409：' + r.status);
  const u = DB.load().users.find(x => x.id === 'U06');
  ok(u.wxOpenid === OPENID_A, 'U06 仍应绑在 A 上：' + u.wxOpenid);
});

test('手机号匹配不会串号：U07 用自己号码登进来还是 U07', async () => {
  const r = await wxLogin(OPENID_B, phoneOf('U07'));
  ok(r.json.ok, '应登录成功：' + JSON.stringify(r.json));
  ok(r.json.data.userId === 'U07', '应为 U07：' + r.json.data.userId);
  ok(r.json.data.user.name === '李强', '应为李强：' + r.json.data.user.name);
  const u6 = DB.load().users.find(x => x.id === 'U06');
  ok(u6.wxOpenid === OPENID_A, 'U06 的绑定不应被改动：' + u6.wxOpenid);
});

test('账号停用后：已绑定的微信登录 403', async () => {
  adminToken = adminToken || await call('POST', '/api/auth/password-login',
    { phone: phoneOf('U01'), password: PW }).then(r => r.json.data.token);
  const off = await call('PUT', '/api/users/U06', { status: '停用' }, adminToken);
  ok(off.json.ok, '停用应成功：' + JSON.stringify(off.json));
  const r = await wxLogin(OPENID_A);
  ok(r.status === 403 && r.json.code === 'USER_DISABLED',
    '应 403 USER_DISABLED：' + r.status + ' ' + JSON.stringify(r.json));
  const back = await call('PUT', '/api/users/U06', { status: '启用' }, adminToken);
  ok(back.json.ok, '启用应成功');
});

test('停用的账号用手机号首次登录也被拒（不能绕过状态）', async () => {
  const off = await call('PUT', '/api/users/U08', { status: '停用' }, adminToken);
  ok(off.json.ok, '停用应成功');
  const r = await wxLogin(OPENID_C, phoneOf('U08'));
  ok(r.status === 403 && r.json.code === 'USER_DISABLED',
    '应 403 USER_DISABLED：' + r.status + ' ' + JSON.stringify(r.json));
  const u8 = DB.load().users.find(x => x.id === 'U08');
  ok(!u8.wxOpenid, '被拒时不应留下绑定：' + u8.wxOpenid);
  await call('PUT', '/api/users/U08', { status: '启用' }, adminToken);
});

test('解绑后该微信要重新填手机号，填对了能再绑回来', async () => {
  const un = await call('DELETE', '/api/users/U06/openid', null, adminToken);
  ok(un.json.ok && un.json.data.wxBound === false, '解绑应成功：' + JSON.stringify(un.json));

  const r1 = await wxLogin(OPENID_A);
  ok(r1.json.ok && r1.json.data.needPhone === true,
    '解绑后应重新要手机号：' + JSON.stringify(r1.json));

  const r2 = await wxLogin(OPENID_A, phoneOf('U06'));
  ok(r2.json.ok && r2.json.data.userId === 'U06', '再绑回来应成功：' + JSON.stringify(r2.json));
  ok(DB.load().users.find(x => x.id === 'U06').wxOpenid === OPENID_A, '应重新记下 openid');
});

test('未登录也能取手机号登录（不需要管理员先绑）', async () => {
  // U09 从未绑定过任何微信
  const u9 = DB.load().users.find(x => x.id === 'U09');
  ok(!u9.wxOpenid, '前提：U09 未绑定');
  const r = await wxLogin('oTestOpenidDDDD0004', u9.phone);
  ok(r.json.ok && r.json.data.userId === 'U09', '应直接登录：' + JSON.stringify(r.json));
});

test('bootstrap 不下发完整 openid', async () => {
  const r = await get('/api/bootstrap', adminToken);
  ok(r.json.ok, 'bootstrap 应成功');
  const u = r.json.data.users.find(x => x.id === 'U06');
  ok(u.wxBound === true, 'U06 应显示已绑定');
  ok(!!u.wxOpenidMasked, '应下发掩码');
  ok(!('wxOpenid' in u), '不应下发完整 openid 字段');
  ok(JSON.stringify(r.json.data.users).indexOf(OPENID_A) === -1, '整份数据里不应出现完整 openid');
});

test('登录诊断接口免登录可读，且不含 secret 与完整 openid', async () => {
  const r = await get('/api/auth/diag');
  ok(r.status === 200 && r.json.ok, '诊断接口应免登录可用：' + JSON.stringify(r.json));
  const d = r.json.data;
  ok(typeof d.configured === 'boolean', '应说明微信能力是否配置');
  ok(typeof d.tokenOk === 'boolean', '应说明能否取到 access_token');
  ok(typeof d.tries === 'number', '应统计收到的登录请求数');
  ok(!!d.hint, '应给出人类可读的结论');
  const raw = JSON.stringify(d);
  ok(!/secret/i.test(raw), '诊断结果不能带 secret 字段：' + raw.slice(0, 200));
  ok(!/o[A-Za-z0-9_-]{20,}/.test(raw), '诊断结果不能带完整 openid');
});

test('诊断会记录最近一次登录尝试：mock 登录后 tries 递增且标记成功', async () => {
  const before = (await get('/api/auth/diag')).json.data.tries;
  await wxLogin(OPENID_A);
  const d = (await get('/api/auth/diag')).json.data;
  ok(d.tries === before + 1, 'tries 应递增：' + before + ' → ' + d.tries);
  ok(d.lastTry && d.lastTry.ok === true, '最近一次应为成功：' + JSON.stringify(d.lastTry));
  ok(d.lastTry.mock === true, 'mock 直通应被标记');
});

test('诊断记录微信拒绝的原始错误码（真机排查靠它）', async () => {
  // mock 模式下非 mock: 前缀的 code 会真打微信接口，本机不一定通网，
  // 这里只验证「失败也会留痕」这条路径，不依赖微信返回什么。
  await call('POST', '/api/auth/wx-openid', { code: 'probe_invalid_code' });
  const d = (await get('/api/auth/diag')).json.data;
  ok(d.lastTry && d.lastTry.ok === false, '失败的尝试应被记录：' + JSON.stringify(d.lastTry));
  ok(!!d.lastTry.errcode, '应记录错误码：' + JSON.stringify(d.lastTry));
});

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
  console.log('小程序登录（openid + 手机号匹配）：' + pass + ' 通过 / ' + fail + ' 失败 / 共 ' + tests.length + ' 项');
  if (fail) fails.forEach(f => console.log('   ✗ ' + f.name + ' — ' + f.msg));

  DB.reset();
  server.close();
  process.exit(fail ? 1 : 0);
})();
