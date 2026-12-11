'use strict';
/**
 * 登录页静态检查：手机号匹配登录（不再有绑定码）
 * 运行：node tests/login-page.test.js
 *
 * 现场口径：新用户第一次打开小程序，填一次手机号就能进；系统记住这个微信，
 * 以后打开直接进。页面里不该再出现「6 位绑定码」「发给管理员」这类说法。
 */
const fs = require('fs');
const path = require('path');

const dir = path.resolve(__dirname, '../pages/login');
const js = fs.readFileSync(path.join(dir, 'login.js'), 'utf8');
const wxml = fs.readFileSync(path.join(dir, 'login.wxml'), 'utf8');
const api = fs.readFileSync(path.resolve(__dirname, '../services/api.js'), 'utf8');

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

console.log('\n[1] 页面里不再有绑定码');
check('页面文案不提绑定码', wxml.indexOf('绑定码') === -1);
check('不再显示 bindCode', wxml.indexOf('bindCode') === -1 && js.indexOf('bindCode') === -1);
check('不再有「我已绑定」按钮', wxml.indexOf('onRetryBind') === -1 && js.indexOf('onRetryBind') === -1);
check('不再有复制绑定码', js.indexOf('onCopyBind') === -1);

console.log('\n[2] 手机号是主入口');
check('有手机号输入框', /type="number"[^>]*bindinput="onPhone"/.test(wxml));
check('有进入系统按钮', wxml.indexOf('onManualLogin') > -1 && wxml.indexOf('进入系统') > -1);
check('手机号按 11 位校验', /PHONE_RE\s*=\s*\/\^1\[3-9\]\\d\{9\}\$\//.test(js));
check('首次登录有「需要手机号」状态', /needPhone:\s*false/.test(js) && js.indexOf('needPhone: true') > -1);
check('文案说明「匹配上就直接进」', wxml.indexOf('手机号一致就直接进入') > -1);

console.log('\n[3] 打开即静默登录');
check('onLoad 会试一次自动登录', /onLoad\(\)[\s\S]*?this\.tryAuto\(\)/.test(js));
check('静默登录不弹错误（只给提示）', /tryAuto\(auto\)[\s\S]*?if \(auto\)/.test(js));
check('已登录过的微信给「直接进入」按钮', wxml.indexOf('onWxLogin') > -1 && wxml.indexOf('直接进入') > -1);

console.log('\n[4] 两条通道各自走对接口');
check('手机号走 openid 登录（服务端按手机号匹配并记微信）',
  /openidLogin\(payload\)/.test(js) || /api\.openidLogin\(payload\)/.test(js));
check('微信手机号授权走 wxLogin（换号接口）', /api\.wxLogin\(payload\)/.test(js));
check('openidLogin 支持带 phone', /openidLogin:\s*payload[\s\S]*?if \(p\.phone\) body\.phone = p\.phone/.test(api));
check('服务端要手机号时前端识别 needPhone', /needPhone:\s*true/.test(api));

console.log('\n[5] 失败说得清楚');
check('保留登录诊断入口', js.indexOf('showDiag') > -1 && wxml.indexOf('登录诊断') > -1);
check('提示「未开通账号」要去 PC 端注册', wxml.indexOf('还没有开通账号') > -1);
check('提示换手机要管理员解绑', wxml.indexOf('解绑微信') > -1);

console.log('\n────────────────────────────────────');
console.log('登录页（手机号匹配）：' + pass + ' 通过 / ' + fail + ' 失败');
if (fail) failures.forEach(f => console.log('   ✗ ' + f));
process.exit(fail ? 1 : 0);
