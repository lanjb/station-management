'use strict';
/**
 * 小程序端「范围只看所属主体」自检
 * 运行：node tests/team-scope.test.js
 *
 * 口径（2026-12-08）：合作方三种角色的可见范围一致，都只看所属主体；
 * 角色只决定能不能改。小程序端数据由服务端 bootstrap 裁剪，本测试守两件事：
 *   ① 页面不再把「负责站点」当成可见范围开关（名单与团队入口对全员开放）；
 *   ② 写权限没有被一起放大：管人仍然只有合作方管理员能做。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const auth = require('../utils/auth');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 240))); }
};
const section = t => console.log('\n' + t);

const teamJs = read('pages/team/team.js');
const teamWxml = read('pages/team/team.wxml');
const mineJs = read('pages/mine/mine.js');
const mineWxml = read('pages/mine/mine.wxml');

section('[1] 团队页：名单全员可见，管理仍限管理员');
check('onShow 用 isPartner 放行（不再是 isPartnerAdmin）',
  /if \(!auth\.isPartner\(user\)\)/.test(teamJs) && !/onShow\(\)[\s\S]{0,400}isPartnerAdmin\(user\)\)\s*\{\s*wx\.redirectTo/.test(teamJs));
check('data 里有 canManage 开关', /canManage:\s*false/.test(teamJs));
check('onShow 写入 canManage = isPartnerAdmin(user)', /canManage:\s*auth\.isPartnerAdmin\(user\)/.test(teamJs));
check('「停用账号」按钮受 canManage 控制',
  /staff-actions" wx:if="\{\{canManage && item\.id !== user\.uid\}\}"/.test(teamWxml));
check('「新增人员」入口受 canManage 控制',
  /class="card" wx:if="\{\{canManage && !formOpen\}\}"/.test(teamWxml));
check('新增表单本身也受 canManage 控制',
  /class="card" wx:if="\{\{canManage && formOpen\}\}"/.test(teamWxml));

section('[2] 文案：参与站点，且说明不影响可见范围');
check('已无「负责站点」', teamWxml.indexOf('负责站点') < 0, teamWxml.match(/.{0,20}负责站点.{0,20}/));
check('已改为「参与站点」', teamWxml.indexOf('参与站点') > -1);
check('说明参与站点只影响派单',
  teamWxml.indexOf('只影响派单') > -1 || teamWxml.indexOf('不影响可见范围') > -1);
check('顶部说明写明「主体 + 数据区域」', teamWxml.indexOf('数据区域') > -1 && teamWxml.indexOf('所属主体') > -1, teamWxml.slice(0, 200));
check('顶部说明写明上级含下级、下级看不到上级', teamWxml.indexOf('上级区域含下级') > -1 && teamWxml.indexOf('下级看不到上级') > -1);
check('人员卡片的字段名是「参与站点」', teamWxml.indexOf('参与站点：{{item.scopeText}}') > -1);
check('scopeText 空值给「全部站点」', /if \(!ids\.length\) return '全部站点';/.test(teamJs));

section('[3] 我的页：团队入口对合作方全员开放');
check('data 里有 showTeam', /showTeam:\s*false/.test(mineJs));
check('showTeam = isPartner(user)', /showTeam:\s*auth\.isPartner\(user\)/.test(mineJs));
check('入口按 showTeam 显示', /class="card" wx:if="\{\{showTeam\}\}"/.test(mineWxml));
check('卡片角标区分管理员/只读', mineWxml.indexOf("canManageTeam ? '管理员可管理' : '只读'") > -1);
check('我的页不再写「负责站点」', mineWxml.indexOf('负责站点') < 0);
check('权限说明写明「主体 + 数据区域」', mineJs.indexOf('数据区域（上级区域含下级') > -1, mineJs.slice(0, 600));
check('权限说明写明区域未设 = 全部', mineJs.indexOf('区域未设 = 本主体全部区域') > -1);

section('[4] 写权限没被一起放大');
const admin = { role: 'partner', partnerRole: 'admin', partnerId: 'PA-03' };
const staff = { role: 'partner', partnerRole: 'staff', partnerId: 'PA-03' };
const readonlyUser = { role: 'partner', partnerRole: '', partnerId: 'PA-03' };
check('管理员可管人', auth.can(admin, 'staff:manage') === true);
check('现场人员不可管人', auth.can(staff, 'staff:manage') === false);
check('只读对账不可管人', auth.can(readonlyUser, 'staff:manage') === false);
check('isPartnerAdmin 只认管理员', auth.isPartnerAdmin(staff) === false && auth.isPartnerAdmin(admin) === true);

section('[5] 测试自身不碰正式库（此前会把 db.json 抹成 seed）');
['tests/login-flow.test.js', 'tests/openid-login.test.js', 'tests/remote-link.test.js'].forEach(f => {
  const s = read(f);
  check(f + ' 指定了临时 DATA_FILE',
    /process\.env\.DATA_FILE\s*=\s*require\('path'\)\.join\(require\('os'\)\.tmpdir\(\)/.test(s));
});

console.log('\n────────────────────────────────────');
console.log('小程序范围按归属主体：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
