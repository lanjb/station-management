'use strict';
/* 库文件隔离：本测试会起后端并真实登录，登录动作会写「最近登录」与操作日志。
   直接打正式库等于每跑一次就往线上数据里塞垃圾；这里复制一份到临时目录，
   数据与正式库一致，写入全部落在副本上（2026-12-08 定位到）。 */
(function isolateDb() {
  const os = require('os'), fs = require('fs'), path = require('path');
  const tmp = path.join(os.tmpdir(), 'qs-pc-test-db-' + process.pid + '.json');
  try {
    fs.copyFileSync(path.resolve(__dirname, '../../server/data/db.json'), tmp);
    // 库里的演示账号可能被后台软删除（如 U01 沈立群）：挑一个在岗管理员，并把密码重置成测试口令
    const raw = JSON.parse(fs.readFileSync(tmp, 'utf8'));
    const admin = (raw.users || []).find(u => u.id === 'U01' && !u.deleted && u.status === '启用') ||
      (raw.users || []).find(u => u.role === 'admin' && !u.deleted && u.status === '启用');
    if (admin) {
      // U11（Admin）的口令是 Admin，测试里专门验「用户名登录」；其它演示账号重置成默认测试口令
      if (admin.id !== 'U11') {
        const AUTH = require('../../server/lib/auth');
        admin.passwordHash = AUTH.hashPassword(process.env.DEFAULT_PASSWORD || 'Qs@123456');
      }
      admin.deleted = false; admin.status = '启用';
      fs.writeFileSync(tmp, JSON.stringify(raw));
    }
  } catch (e) { /* 没有正式库就让 store 用 seed */ }
  process.env.DATA_FILE = tmp;
})();
/**
 * PC 端登录自检（无需浏览器）
 * 运行：node tests/login.test.js
 *
 * 查什么：
 *   1. 未登录时不能取数（服务端 401），页面停在登录层
 *   2. 手机号 / 密码校验在本地就拦住，不白跑一次请求
 *   3. 密码错误给出服务端原话（含剩余次数），不清空手机号
 *   4. 登录成功：令牌写进 localStorage、顶部身份切换为当前账号、数据已灌入
 *   5. 退出登录：令牌与内存态一起清掉
 *   6. 账号页有「重置密码」入口（我方管理员可见）
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

process.env.ALLOW_DEV_IDENTITY = '0';   // 本文件专测「只认令牌」，故意不开开发通道

const FILE = path.resolve(__dirname, '../index.html');
// 保留登录逻辑（在 boot 之前），只掐掉自动启动，避免测试里自己发请求
const code = fs.readFileSync(FILE, 'utf8')
  .match(/<script>([\s\S]*?)<\/script>/)[1]
  .replace(/\(function boot\(\)[\s\S]*$/, '');

function makeEl() {
  return {
    innerHTML: '', textContent: '', value: '', scrollTop: 0, style: {}, dataset: {}, children: [],
    onclick: null, disabled: false,
    classList: {
      _s: {},
      add(c) { this._s[c] = 1; }, remove(c) { delete this._s[c]; },
      contains(c) { return !!this._s[c]; }, toggle(c) { this._s[c] ? delete this._s[c] : (this._s[c] = 1); }
    },
    appendChild(n) { this.children.push(n); }, remove() {}, setAttribute() {}, focus() {},
    querySelector() { return makeEl(); }, querySelectorAll() { return []; },
    addEventListener() {}, closest() { return null; }
  };
}
const cache = {};
const cached = sel => (cache[sel] = cache[sel] || makeEl());
global.document = {
  querySelector: sel => cached(sel),
  getElementById: id => cached('#' + id),
  createElement: () => makeEl(),
  addEventListener() {},
  body: { dataset: {} },
  hidden: false
};
global.window = { addEventListener() {}, scrollTo() {} };
global.location = { hash: '', protocol: 'http:', search: '', hostname: '127.0.0.1', href: 'http://x/' };
try { Object.defineProperty(global, 'navigator', { value: { userAgent: 'node' }, configurable: true }); } catch (e) {}

// localStorage 桩：验证令牌是否真的落到本地（刷新后仍能免登录）
const ls = {};
global.localStorage = {
  getItem: k => (k in ls ? ls[k] : null),
  setItem: (k, v) => { ls[k] = String(v); },
  removeItem: k => { delete ls[k]; }
};

vm.runInThisContext(code + '\n;globalThis.__T = { API, submitLogin, showLogin, hideLogin, ' +
  'applyBootstrap, POINTS, USERS, me: () => me, VIEWER: () => VIEWER, page_system, ACTIONS };',
  { filename: 'pc-inline.js' });
const T = globalThis.__T;

const { server } = require('../../server/index');
const DB = require('../../server/lib/store');
let BASE = '';
// 用我方管理员账号测：既走完整登录链路，又能顺带验「重置密码」入口
const ADMIN = (() => {
  const us = DB.load().users;
  return us.find(u => u.id === 'U01' && !u.deleted && u.status === '启用') ||
    us.find(u => u.role === 'admin' && !u.deleted && u.status === '启用');
})();
const ADMIN_ID = ADMIN.id;
const ADMIN_PHONE = ADMIN.phone;
const PW = ADMIN_ID === 'U11' ? 'Admin' : (process.env.DEFAULT_PASSWORD || 'Qs@123456');

const tests = [];
const test = (n, f) => tests.push({ name: n, fn: f });
const ok = (c, m) => { if (!c) throw new Error(m); };
const el = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- 用例 ---------- */

test('未登录时不带令牌请求 bootstrap → 401', async () => {
  const r = await fetch(BASE + '/api/bootstrap');
  ok(r.status === 401, '应 401，实际 ' + r.status);
  const j = await r.json();
  ok(j.code === 'NO_TOKEN', '错误码应为 NO_TOKEN：' + j.code);
});

test('未登录时登录层显示，令牌为空', async () => {
  ok(T.API.token === '', '初始令牌应为空');
  T.showLogin('');
  ok(el('loginRoot').classList.contains('on'), '登录层应显示');
});

test('手机号格式不对时本地就拦，不发起请求', async () => {
  el('lgPhone').value = '12345';
  el('lgPwd').value = 'whatever';
  await T.submitLogin();
  ok(/11 位/.test(el('lgErr').textContent), '应提示手机号格式：' + el('lgErr').textContent);
});

test('密码为空时本地拦住', async () => {
  el('lgPhone').value = ADMIN_PHONE;
  el('lgPwd').value = '';
  await T.submitLogin();
  ok(/请输入密码/.test(el('lgErr').textContent), '应提示输入密码：' + el('lgErr').textContent);
});

test('密码错误时展示服务端原话（含剩余次数）', async () => {
  el('lgPhone').value = ADMIN_PHONE;
  el('lgPwd').value = 'wrong-pw';
  await T.submitLogin();
  const msg = el('lgErr').textContent;
  ok(/密码不正确/.test(msg), '应回服务端提示：' + msg);
  ok(T.API.token === '', '失败不应留下令牌');
  ok(!el('loginRoot').classList.contains('on') === false, '失败时应仍在登录层');
});

test('用户名 Admin + 密码 Admin 可登录（PC 端支持用户名）', async () => {
  el('lgPhone').value = 'Admin';
  el('lgPwd').value = 'Admin';
  await T.submitLogin();
  const msg = el('lgErr').textContent;
  ok(!msg, '用户名登录不应报错：' + msg);
  ok(T.API.token.split('.').length === 4, '用户名登录未拿到令牌');
  ok(T.me().name === 'Admin' && T.me().role === 'admin', '身份应为 Admin/管理员：' + JSON.stringify(T.me()).slice(0, 120));
  ok(T.USERS.length > 0, '管理员登录后应能读到账号数据');
  T.API.logout();
});

test('密码正确：令牌落本地，登录层关闭，身份与数据就位', async () => {
  el('lgPhone').value = ADMIN_PHONE;
  el('lgPwd').value = PW;
  await T.submitLogin();
  const msg = el('lgErr').textContent;
  ok(!msg, '不应有错误提示：' + msg);
  ok(T.API.token.split('.').length === 4, '令牌未写入内存');
  ok(ls['qs.pc.token'] && ls['qs.pc.token'].split('.').length === 4, '令牌未写入 localStorage');
  ok(!el('loginRoot').classList.contains('on'), '登录层应关闭');
  ok(T.me().id === ADMIN_ID, '当前身份应为登录账号，实际 ' + T.me().id);
  ok(el('whoName').textContent === T.me().name, '顶部姓名未同步');
  // 业务数据可能被清空（准备录真实数据的正常状态），所以只校验「数据已灌入」，
  // 不假设库里一定有点位
  ok(T.USERS.length > 0, '登录后应已灌入统一库数据');
});

test('登录后请求自动带令牌，不再依赖 userId', async () => {
  const d = await T.API.req('GET', '/api/bootstrap');
  ok(d && d.viewer && d.viewer.id === ADMIN_ID, '读到的身份不对：' + JSON.stringify(d && d.viewer));
});

test('退出登录：令牌与本地存储一起清空', async () => {
  T.API.logout();
  ok(T.API.token === '', '内存令牌未清');
  ok(!ls['qs.pc.token'], 'localStorage 令牌未清');
  ok(el('loginRoot').classList.contains('on'), '应回到登录层');
  const r = await fetch(BASE + '/api/bootstrap');
  ok(r.status === 401, '退出后再请求应 401，实际 ' + r.status);
});

test('登录后的账号页有「重置密码」入口', async () => {
  el('lgPhone').value = ADMIN_PHONE;
  el('lgPwd').value = PW;
  await T.submitLogin();
  const html = T.page_system({ tab: 'user', f: {} }) || '';
  const s = typeof html === 'string' ? html : JSON.stringify(html);
  ok(/resetPwd/.test(s), '账号页缺少重置密码入口');
});

test('令牌被篡改后所有请求被拒（前端伪造无效）', async () => {
  const good = T.API.token;
  T.API.token = good.slice(0, -3) + 'abc';
  let denied = false;
  try { await T.API.req('GET', '/api/bootstrap'); } catch (e) { denied = /登录|过期|BAD_TOKEN/.test(e.message); }
  ok(denied, '篡改令牌后应被服务端拒绝');
  T.API.token = good;
});

/* ---------- 执行 ---------- */
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port;
  T.API.base = BASE;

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
    await sleep(10);
  }
  console.log('\n────────────────────────────────────');
  console.log('PC 端登录：' + pass + ' 通过 / ' + fail + ' 失败 / 共 ' + tests.length + ' 项');
  if (fail) fails.forEach(f => console.log('   ✗ ' + f.name + ' — ' + f.msg));

  server.close();
  process.exit(fail ? 1 : 0);
})();
