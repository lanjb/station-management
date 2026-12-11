'use strict';
/**
 * 令牌过期自动续期自检
 * 运行：node tests/session-renew.test.js
 *
 * 线上真实事故：令牌 7 天到期后没有任何续期机制。
 *   读接口失败 → 静默回落到本机缓存 → 界面照常能翻，看着完全正常；
 *   写接口失败 → 提交时才蹦一句「登录已过期，请重新登录」。
 * 而登录页只要「有会话」就弹回首页，用户点回去也登不上，只能一遍遍重试。
 *
 * 本文件用假 wx 把这条链路跑通，验证四件事：
 *   1) 服务端判令牌失效 → 自动静默续期 → 原请求重放一次 → 成功，用户无感
 *   2) 续期也拿不到（微信没匹配账号）→ 才踢回登录页，且清掉坏令牌
 *   3) 并发多个请求同时撞上失效，只续一次（wx.login 的 code 是一次性的）
 *   4) 本来就没令牌（NO_TOKEN）不触发续期，避免无意义的重登
 */

const storage = {};
const calls = [];
const relaunched = [];
let loginCount = 0;
let badOnce = 0;         // 前 N 次写/读被服务端判令牌失效
let renewWorks = true;   // /auth/wx-openid 能否给出新令牌
let disabled = false;    // 账号被停用（USER_DISABLED）
let noToken = false;     // 服务端完全收不到令牌（NO_TOKEN）

global.wx = {
  request(opt) {
    const url = String(opt.url || '');
    calls.push((opt.method || 'GET').toUpperCase() + ' ' + url.replace(/\?.*$/, '') +
      (/(\?|&)token=/.test(url) ? ' token=' + decodeURIComponent(url.split('token=')[1].split('&')[0]) : ''));
    const respond = (obj, status) => opt.success && opt.success({ data: obj, statusCode: status || 200 });

    if (url.indexOf('/auth/wx-openid') > -1) {
      if (!renewWorks) return respond({ ok: true, data: { needPhone: true } });
      return respond({ ok: true, data: { token: 'v1.U06.' + (Date.now() + 604800000) + '.NEWSIG', exp: Date.now() + 604800000 } });
    }
    if (disabled) return respond({ ok: false, code: 'USER_DISABLED', message: '账号已停用' }, 403);
    if (noToken) return respond({ ok: false, code: 'NO_TOKEN', message: '未登录：请先登录后再操作' }, 401);
    if (badOnce > 0) {
      badOnce--;
      return respond({ ok: false, code: 'BAD_TOKEN', message: '登录已过期，请重新登录' }, 401);
    }
    return respond({ ok: true, data: { id: 'PA-01', name: '杭州巧储', staff: [] } });
  },
  login(opt) {
    loginCount++;
    opt.success && opt.success({ code: 'CODE-' + loginCount });
  },
  getStorageSync: k => (k in storage ? storage[k] : ''),
  setStorageSync: (k, v) => { storage[k] = v; },
  removeStorageSync: k => { delete storage[k]; },
  reLaunch: o => relaunched.push(o.url),
  showToast() {},
  showModal() {},
  getApp: () => ({ globalData: {} })
};
global.getApp = () => ({ globalData: {} });

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra).slice(0, 260))); }
}
function reset() {
  calls.length = 0; relaunched.length = 0; loginCount = 0; badOnce = 0;
  renewWorks = true; disabled = false; noToken = false;
  Object.keys(storage).forEach(k => delete storage[k]);
}

/** markSessionFatal 里的 toast + reLaunch 放在 60ms 定时器里，等它跑完再断言 */
const settle = () => new Promise(r => setTimeout(r, 120));

const api = require('../services/api');
const auth = require('../utils/auth');
const user = auth.DEMO_USERS.find(u => u.uid === 'U06');

/** 一个不需要回灌整库的读接口：直接走 wxReq，最适合验请求层行为 */
const probe = () => api.partnerDetail(user, 'PA-01');

async function main() {
  console.log('\n[1] 令牌失效 → 静默续期 → 原请求重放一次');
  reset();
  api.setToken('v1.U06.OLD.SIG');
  badOnce = 1;
  const r1 = await probe();
  check('重试后业务成功（用户无感）', r1 && r1.ok === true, r1);
  check('确实换上了新令牌', api.getToken().indexOf('NEWSIG') > -1, api.getToken());
  check('新令牌落盘（重启仍有效）', String(storage['qs.token'] || '').indexOf('NEWSIG') > -1, storage['qs.token']);
  check('只续期一次', loginCount === 1, loginCount);
  check('没有被踢回登录页', relaunched.length === 0, relaunched);
  check('续期走的是 openid 通道', calls.some(c => c.indexOf('/auth/wx-openid') > -1), calls);
  check('重放的请求带的是新令牌', calls[calls.length - 1].indexOf('NEWSIG') > -1, calls[calls.length - 1]);

  console.log('\n[2] 续期也拿不到（微信没匹配到账号）→ 才踢回登录页');
  reset();
  api.setToken('v1.U06.OLD.SIG');
  api.clearSessionFatal();
  badOnce = 1;
  renewWorks = false;
  const r2 = await probe();
  await settle();
  check('返回失败并标记登录态失效', r2 && r2.ok === false && /BAD_TOKEN/.test(String(r2.code)), r2);
  check('提示语说明要重新登录', /重新登录/.test(String(r2 && r2.message || '')), r2 && r2.message);
  check('坏令牌已清掉', !api.getToken() && !storage['qs.token'], api.getToken());
  check('跳到登录页', relaunched.indexOf('/pages/login/login') > -1, relaunched);

  console.log('\n[3] 并发撞上失效：只续一次');
  reset();
  api.setToken('v1.U06.OLD.SIG');
  api.clearSessionFatal();
  badOnce = 3;   // 三个请求的首轮都被判失效，续期后的重放应当通过
  const rs = await Promise.all([probe(), probe(), probe()]);
  check('三个请求最终都成功', rs.every(x => x && x.ok === true), rs.map(x => x && x.ok));
  check('并发只触发一次 wx.login', loginCount === 1, loginCount);

  console.log('\n[4] 本来就没有令牌：不触发续期');
  reset();
  api.setToken('');
  api.clearSessionFatal();
  noToken = true;
  const r4 = await probe();
  check('无令牌时不空转续期', loginCount === 0, loginCount);
  check('把未登录原因原样上抛', r4 && r4.ok === false, r4);

  console.log('\n[5] 账号被停用：直接踢回，不做续期重试');
  reset();
  api.setToken('v1.U06.OLD.SIG');
  api.clearSessionFatal();
  disabled = true;
  const r5 = await probe();
  await settle();
  check('判定为登录态失效', r5 && r5.ok === false, r5);
  check('不浪费一次续期', loginCount === 0, loginCount);
  check('跳到登录页', relaunched.indexOf('/pages/login/login') > -1, relaunched);

  console.log('\n[6] 启动续期入口');
  reset();
  api.setToken('');
  const okRenew = await api.renewSession();
  check('renewSession 成功返回 true', okRenew === true, okRenew);
  renewWorks = false;
  api.setToken('');
  const badRenew = await api.renewSession();
  check('续不到时返回 false 且不抛错', badRenew === false, badRenew);

  console.log('\n[7] 登录页：有会话时启动就续一次');
  const fs = require('fs');
  const path = require('path');
  const loginJs = fs.readFileSync(path.join(__dirname, '../pages/login/login.js'), 'utf8');
  check('onLoad 里有 renewSession 调用', /onLoad\(\)[\s\S]{0,900}renewSession\(\)/.test(loginJs));
  check('续期不阻塞进入（先续后跳）', /renewSession\(\)[\s\S]{0,120}redirect\(/.test(loginJs));

  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败\n');
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
