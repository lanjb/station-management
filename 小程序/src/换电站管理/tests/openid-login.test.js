'use strict';
/* 库文件隔离：本测试会 require 后端 store 并 DB.reset()。
   不指到临时文件，就会把 server/data/db.json 抹成 seed（2026-12-08 踩到）。 */
process.env.DATA_FILE = require('path').join(require('os').tmpdir(),
  'qs-wx-test-db-' + process.pid + '-' + Date.now().toString(36) + '.json');
/**
 * 小程序登录端到端（openid + 手机号匹配）
 * 运行：node tests/openid-login.test.js
 *
 * 为什么有这条路径：手机号快速验证要求小程序「非个人主体 + 已认证」，
 * 未认证的小程序点按钮直接报 errno 102，拿不到 code。openid 没有这个限制。
 *
 * 验证重点：
 *   1. 新微信首次打开：回 needPhone，不产生登录态、没有绑定码
 *   2. 填 PC 端登记过的手机号：直接登录，并把该微信记在账号上
 *   3. 重开同一微信：不用再填手机号，直接进（就是现场说的「打开即登录」）
 *   4. 换一个微信拿同一手机号：被拒，不会把原来的人顶掉
 *   5. 换一个微信用自己手机号：登进自己的账号，不串号
 *   6. 手机号没开通：明确提示「还没有开通账号」
 *   7. 解绑后：该微信要重新填手机号，填对了能再绑回来
 *   8. 账号停用：该微信登录被拒
 */
const path = require('path');

/* 本机造不出真实 wx.login code，用 mock:<openid> 直通；线上不设这个开关 */
process.env.WX_OPENID_MOCK = '1';

const storage = {};
let BASE = '';
/** 当前「这台手机上的微信」；真实环境由 wx.login 的 code 换回同一个 openid */
let CURRENT_OPENID = 'oMpTestAAAA0001';

global.wx = {
  request(opt) {
    const method = (opt.method || 'GET').toUpperCase();
    const init = { method, headers: opt.header || {} };
    if (method !== 'GET' && opt.data !== undefined) init.body = JSON.stringify(opt.data);
    fetch(opt.url, init)
      .then(r => r.json())
      .then(d => opt.success && opt.success({ data: d, statusCode: 200 }))
      .catch(e => opt.fail && opt.fail({ errMsg: String((e && e.message) || e) }));
  },
  /** wx.login：真实环境每次 code 不同但换回同一 openid；mock 直接把 openid 编进 code */
  login(opt) {
    setTimeout(() => opt.success && opt.success({ code: 'mock:' + CURRENT_OPENID }), 0);
  },
  getStorageSync: k => (storage[k] === undefined ? '' : storage[k]),
  setStorageSync: (k, v) => { storage[k] = v; },
  removeStorageSync: k => { delete storage[k]; },
  showToast() {},
  showModal() {},
  showActionSheet() {},
  reLaunch() {}
};

global.getApp = () => ({ globalData: {} });

const { server } = require(path.resolve(__dirname, '../../../../server/index'));
const DB = require(path.resolve(__dirname, '../../../../server/lib/store'));
const api = require('../services/api');
const auth = require('../utils/auth');
const CFG = require('../utils/config');

const PW = process.env.DEFAULT_PASSWORD || 'Qs@123456';

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else {
    fail++;
    failures.push(name + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra)));
    console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra)));
  }
}

/** 切到另一台手机的微信 */
async function asOpenid(openid) {
  CURRENT_OPENID = openid;
}

async function main() {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port;
  CFG.apiBase = BASE + '/api';
  CFG.sharecode = '';
  DB.reset();

  const phoneOf = id => DB.load().users.find(u => u.id === id).phone;
  const userOf = id => DB.load().users.find(u => u.id === id);

  async function pcTokenOf(id) {
    const r = await fetch(BASE + '/api/auth/password-login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: phoneOf(id), password: PW })
    }).then(x => x.json());
    if (!r.ok) throw new Error('PC 登录失败：' + JSON.stringify(r));
    return r.data.token;
  }
  const admin = await pcTokenOf('U01');

  /* ---------- 1. 新微信首次打开 ---------- */
  console.log('\n[1] 新微信首次打开');
  await asOpenid('oMpTestAAAA0001');
  api.setToken('');
  api.clearSessionFatal();
  const first = await api.openidLogin();
  check('返回需要手机号', first.ok === true && first.needPhone === true, first);
  check('没有绑定码这一环', !(first.data && first.data.bindCode), first.data);
  check('未登录时不产生登录态', !api.getToken());

  /* ---------- 2. 填手机号即登录 ---------- */
  console.log('\n[2] 填 PC 端登记的手机号');
  const wrong = await api.openidLogin({ phone: '13900000009' });
  check('没开通的手机号被明确拒绝', wrong.ok === false && /还没有开通账号/.test(wrong.message || ''), wrong.message);

  const okLogin = await api.openidLogin({ phone: phoneOf('U06') });
  check('手机号匹配即登录', okLogin.ok === true && !!api.getToken(), okLogin.message);
  check('身份是 PC 端同一个账号（张伟）',
    okLogin.data && okLogin.data.user && okLogin.data.user.name === '张伟',
    okLogin.data && okLogin.data.user && okLogin.data.user.name);
  check('服务端记下了这个微信', userOf('U06').wxOpenid === 'oMpTestAAAA0001', userOf('U06').wxOpenid);

  const user = auth.fromServer(okLogin.data.user);
  await api.refresh(user, true);
  const pts = await api.listPoints(user, {});
  const rows = Array.isArray(pts && pts.data) ? pts.data : [];
  check('登录后读得到统一库点位', pts && pts.ok === true, pts && pts.code);
  check('可见范围按服务端裁剪', rows.length <= 22, rows.length);

  /* ---------- 3. 重开同一微信：不用再填 ---------- */
  console.log('\n[3] 同一个微信重新打开');
  api.setToken('');
  api.clearSessionFatal();
  const again = await api.openidLogin();
  check('不用手机号直接登录', again.ok === true && !!api.getToken(), again.message);
  check('还是同一个账号', again.data && again.data.userId === 'U06', again.data && again.data.userId);

  /* ---------- 4. 另一个微信抢同一手机号 ---------- */
  console.log('\n[4] 另一个微信用同一手机号');
  api.setToken('');
  api.clearSessionFatal();
  await asOpenid('oMpTestBBBB0002');
  const stolen = await api.openidLogin({ phone: phoneOf('U06') });
  check('被拒（该手机号已绑另一个微信）', stolen.ok === false && /已绑定另一个微信/.test(stolen.message || ''),
    stolen.message);
  check('原来的绑定没被改掉', userOf('U06').wxOpenid === 'oMpTestAAAA0001', userOf('U06').wxOpenid);
  check('没拿到令牌', !api.getToken());

  /* ---------- 5. 各登各的：不串号 ---------- */
  console.log('\n[5] 另一个微信用自己的手机号');
  const own = await api.openidLogin({ phone: phoneOf('U07') });
  check('登进自己的账号（李强）', own.ok === true && own.data.userId === 'U07', own.message);
  check('U06 仍是原来的微信', userOf('U06').wxOpenid === 'oMpTestAAAA0001', userOf('U06').wxOpenid);

  /* ---------- 6. 解绑 → 重新填手机号 → 能再绑回来 ---------- */
  console.log('\n[6] 解绑后重新登录');
  await asOpenid('oMpTestAAAA0001');
  const un = await fetch(BASE + '/api/users/U06/openid?token=' + encodeURIComponent(admin), {
    method: 'DELETE'
  }).then(x => x.json());
  check('PC 端解绑成功', un.ok === true && un.data.wxBound === false, un);

  api.setToken('');
  api.clearSessionFatal();
  const afterUnbind = await api.openidLogin();
  check('解绑后该微信要重新填手机号', afterUnbind.ok === true && afterUnbind.needPhone === true, afterUnbind);

  const rebind = await api.openidLogin({ phone: phoneOf('U06') });
  check('填对手机号又能进来', rebind.ok === true && rebind.data.userId === 'U06', rebind.message);
  check('微信被重新记上', userOf('U06').wxOpenid === 'oMpTestAAAA0001', userOf('U06').wxOpenid);

  /* ---------- 7. 账号停用 ---------- */
  console.log('\n[7] 账号停用');
  await fetch(BASE + '/api/users/U06?token=' + encodeURIComponent(admin), {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: '停用' })
  });
  api.setToken('');
  api.clearSessionFatal();
  const denied = await api.openidLogin();
  check('停用后该微信登录被拒', denied.ok === false && /停用/.test(denied.message || ''), denied.message);

  console.log('\n────────────────────────────────────');
  console.log('小程序登录（openid + 手机号匹配）：' + pass + ' 通过 / ' + fail + ' 失败');
  if (fail) failures.forEach(f => console.log('   ✗ ' + f));

  DB.reset();
  server.close();
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error(e); server.close(); process.exit(1); });
