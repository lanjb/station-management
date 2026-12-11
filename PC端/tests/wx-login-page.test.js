'use strict';
/**
 * PC 端「账号 → 小程序登录说明」自检（无需浏览器）
 * 运行：node tests/wx-login-page.test.js
 *
 * 背景：小程序改成「填手机号即登录，登录时自动记住微信」，PC 端不该再让人填 6 位绑定码。
 * 查什么：
 *   1. 页面上不再出现绑定码相关的说法与接口
 *   2. 账号表：未绑定时是「登录说明」，已绑定时是「解绑微信」
 *   3. 说明面板讲清「填手机号 → 自动记住微信 → 以后直接进」，并把本账号手机号写出来
 *   4. 解绑动作仍在，且解绑后提示对方用手机号重新登录
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = path.resolve(__dirname, '../index.html');
const html = fs.readFileSync(FILE, 'utf8');
const code = html.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/\/\* 启动 \*\/[\s\S]*$/, '');

function makeEl() {
  return {
    innerHTML: '', textContent: '', value: '', scrollTop: 0, style: {}, dataset: {}, children: [], onclick: null,
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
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
global.location = { hash: '', protocol: 'http:', search: '', href: 'http://x/' };
try { Object.defineProperty(global, 'navigator', { value: { userAgent: 'node' }, configurable: true }); } catch (e) {}
global.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve({ ok: false }) });
global.setTimeout = fn => { try { fn && fn(); } catch (e) {} return 0; };

const runnable = code + '\n;globalThis.__T = { PAGES, ACTIONS, S, USERS, page_system, setIdentity, can };';
vm.runInThisContext(runnable, { filename: 'pc-inline.js' });
const T = globalThis.__T;

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 400))); }
};

console.log('\n[1] 页面里不再有绑定码');
check('源码不含「6 位绑定码」', html.indexOf('6 位绑定码') === -1);
check('不再往 /openid 发 POST（绑定码那条路）',
  !/API\.req\('POST',\s*'\/api\/users\/' \+ u\.id \+ '\/openid'/.test(code));
check('不再有 bindCode 字段', code.indexOf('bindCode') === -1);

console.log('\n[2] 账号表的按钮');
T.setIdentity('U01');
T.S.tabs = T.S.tabs || {};
T.S.tabs.system = 'user';
T.USERS.forEach(u => { u.wxBound = false; });
let out = T.page_system();
check('未绑定时是「登录说明」', out.indexOf('登录说明') > -1);
check('未绑定时不出现「绑定微信」', out.indexOf('>绑定微信<') === -1);
T.USERS[0].wxBound = true;
T.USERS[0].wxOpenidMasked = 'oAbc****wxyz';
out = T.page_system();
check('已绑定时是「解绑微信」', out.indexOf('解绑微信') > -1);

console.log('\n[3] 说明面板');
const target = T.USERS.find(u => !u.wxBound) || T.USERS[1];
/* openPanel 会 createElement 出面板再塞进 #drawerRoot，这里把所有新建元素的 HTML 拼起来看 */
const made = [];
global.document.createElement = () => { const el = makeEl(); made.push(el); return el; };
T.ACTIONS.bindWx({ id: target.id });
const opened = made.map(e => String(e.innerHTML || '')).join('');
check('面板打开了', opened.length > 0, opened.slice(0, 80));
check('讲清「填手机号」', opened.indexOf('手机号') > -1);
check('讲清「自动记住微信」', opened.indexOf('记在这个账号上') > -1 || opened.indexOf('自动记住') > -1);
check('写明本账号手机号', opened.indexOf(String(target.phone).slice(-4)) > -1);
check('提醒换手机先解绑', opened.indexOf('解绑微信') > -1);
check('不再提绑定码', opened.indexOf('绑定码') === -1, opened.slice(0, 200));

console.log('\n[4] 解绑动作还在');
check('unbindWx 已注册', typeof T.ACTIONS.unbindWx === 'function');
check('解绑走 DELETE /openid', /DELETE',\s*'\/api\/users\/' \+ u\.id \+ '\/openid'/.test(code));

console.log('\n────────────────────────────────────');
console.log('账号页 · 小程序登录说明：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
