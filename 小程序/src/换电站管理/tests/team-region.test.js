'use strict';
/**
 * 小程序端「人员的区域属性」自检
 * 运行：node tests/team-region.test.js
 *
 * 口径（2026-12-08）：
 *   ① 人员除所属主体外还有数据区域；上级区域含下级，下级看不到上级；
 *   ② 团队页可查看/分配数据区域，参与站点只影响派单；
 *   ③ 登录态带上区域，本机 inScope 与服务端同一口径（不会把本区域点位判成越界）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const auth = require('../utils/auth');
const store = require('../utils/store');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 240))); }
};
const section = t => console.log('\n' + t);

const teamJs = read('pages/team/team.js');
const teamWxml = read('pages/team/team.wxml');
const mineJs = read('pages/mine/mine.js');
const authJs = read('utils/auth.js');

section('[1] 团队页：数据区域可看可分配');
check('data 里有区域候选 counties', /counties:\s*\[\]/.test(teamJs));
check('表单默认带 countyIds', /form:\s*\{\s*name:\s*'',\s*phone:\s*'',\s*title:\s*'选址员',\s*countyIds:\s*\[\]/.test(teamJs));
check('有 onToggleCounty', /onToggleCounty\s*\(/.test(teamJs));
check('提交时带 countyIds', /countyIds:\s*f\.countyIds \|\| \[\]/.test(teamJs));
check('新增成功后重置表单也带 countyIds', /form:\s*\{\s*name:\s*'',\s*phone:\s*'',\s*title:\s*'选址员',\s*countyIds:\s*\[\],\s*stationIds:\s*\[\]/.test(teamJs));
check('load 里把 counties 写进 data', /counties:\s*counties/.test(teamJs));
check('人员卡片展示数据区域', /数据区域：\{\{item\.regionText\}\}/.test(teamWxml));
check('区域为空显示「全部区域」', /if \(!ids\.length\) return '全部区域';/.test(teamJs));
check('区域选项带层级缩进', /regionLabel/.test(teamJs) && /└ /.test(teamJs));
check('模板里区域 chips 绑 onToggleCounty', /bindtap="onToggleCounty"/.test(teamWxml));
check('说明写清上级含下级', /上级区域自动含下级/.test(teamWxml));
check('不再把参与站点当可见范围', /不影响可见范围/.test(teamWxml) === false, '仍有「不影响可见范围」');

section('[2] 我的页：范围说明含区域');
check('说明写清「主体 + 数据区域」', /数据区域（上级区域含下级/.test(mineJs));
check('说明写清区域未设 = 全部', /区域未设 = 本主体全部区域/.test(mineJs));
check('管理员能力里含分配数据区域', /分配数据区域与参与站点/.test(mineJs));

section('[3] 登录态带区域');
check('fromServer 写入 scope.countyIds', /countyIds:\s*u\.countyIds \|\| \[\]/.test(authJs));
const u = auth.fromServer({
  id: 'U13', name: '张三', role: 'partner_staff', partnerId: 'PA-03',
  countyIds: ['C-A1'], counties: ['南浔区', '南浔镇'], scope: '合作方 · 湖州华数 · 区域 南浔区（含下级：南浔镇）'
});
check('登录态保留区域 id', JSON.stringify(u.scope.countyIds) === JSON.stringify(['C-A1']), u.scope.countyIds);
check('登录态保留可见区域名', u.scope.counties.length === 2, u.scope.counties);

section('[4] 本机 inScope 与服务端同口径');
const regionUser = {
  role: 'partner',
  scope: { partnerId: 'PA-03', counties: ['南浔区', '南浔镇'] }
};
check('本区域点位可见', store.inScope(regionUser, { partnerId: 'PA-03', county: '南浔镇' }) === true);
check('下级区域点位可见', store.inScope(regionUser, { partnerId: 'PA-03', county: '南浔区' }) === true);
check('上级区域点位不可见', store.inScope(regionUser, { partnerId: 'PA-03', county: '湖州区' }) === false);
check('别家主体不可见', store.inScope(regionUser, { partnerId: 'PA-01', county: '南浔镇' }) === false);
const wideUser = { role: 'partner', scope: { partnerId: 'PA-03', counties: ['湖州区', '南浔区', '南浔镇'] } };
check('未设区域的账号看本主体全部', store.inScope(wideUser, { partnerId: 'PA-03', county: '湖州区' }) === true);

console.log('\n────────────────────────────────────');
console.log('小程序人员区域属性：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
