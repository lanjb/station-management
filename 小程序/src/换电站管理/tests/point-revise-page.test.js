'use strict';
/**
 * 小程序「初选资料修订」页面自检（静态检查，无需微信环境）
 * 运行：node tests/point-revise-page.test.js
 *
 * 查什么：
 *   ① 点位详情在「待规划、未接收」时给编辑入口，其余状态只读；
 *   ② 编辑页复用上报表单，回填原点位资料、不自动改坐标；
 *   ③ 保存走 api.revisePoint（POST /points/:id/basic），成功后返回详情；
 *   ④ 锁定口径与服务端一致：已接收 / 已出结论 / 已下达方案都不可改。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 240))); }
};

const detailWxml = read('pages/point-detail/point-detail.wxml');
const detailJs = read('pages/point-detail/point-detail.js');
const reportWxml = read('pages/report/report.wxml');
const reportJs = read('pages/report/report.js');
const apiJs = read('services/api.js');
const storeJs = read('utils/store.js');
const serverRoute = fs.readFileSync(path.resolve(ROOT, '../../../server/index.js'), 'utf8');
const serverStore = fs.readFileSync(path.resolve(ROOT, '../../../server/lib/store.js'), 'utf8');

console.log('\n[1] 详情页入口与状态闸门');
check('详情页有「编辑并重新拍照」入口', detailWxml.indexOf('编辑并重新拍照') > -1 && detailWxml.indexOf('bindtap="goEdit"') > -1);
check('入口只在可编辑时出现', detailWxml.indexOf('wx:if="{{canRevise}}"') > -1);
check('不可编辑时标「三类照片 · 只读」', detailWxml.indexOf('三类照片 · 只读') > -1);
check('canRevise 要求阶段为初选', detailJs.indexOf("point.stage === '初选'") > -1);
check('canRevise 排除已接收', detailJs.indexOf('!point.received') > -1);
check('canRevise 排除已出结论', detailJs.indexOf('!point.planResult') > -1);
check('canRevise 限定现场与我方', detailJs.indexOf("user.role === 'partner' || user.role === 'our'") > -1);
check('详情页展示修订痕迹', detailWxml.indexOf('point.revisedCount') > -1 && detailWxml.indexOf('point.revisedAtText') > -1);
check('底部操作条也给了编辑按钮', detailWxml.indexOf('canRevise') > -1 && detailWxml.indexOf('编辑资料') > -1);

console.log('\n[2] 编辑页（复用上报表单）');
check('进入编辑模式会改页面标题', reportJs.indexOf("wx.setNavigationBarTitle({ title: '编辑初选资料' })") > -1);
check('编辑模式按 id 拉原点位', reportJs.indexOf('loadForEdit') > -1 && reportJs.indexOf('api.getPoint(user, id)') > -1);
check('编辑模式不自动定位（避免一进页面改掉坐标）', /if \(editId\) \{[\s\S]*?return;[\s\S]*?\n\s*this\.locate\(true\);/.test(reportJs));
check('回填名称/地址/备注', reportJs.indexOf('name: p.name') > -1 && reportJs.indexOf('address: p.address') > -1 && reportJs.indexOf('remark: p.remark') > -1);
check('回填三类照片', reportJs.indexOf("site: pick('site').filter(alive)") > -1);
check('死链旧照片不带入编辑页', reportJs.indexOf('deadPhotos') > -1 && reportWxml.indexOf('deadPhotos') > -1);
check('区县编辑时锁定', reportJs.indexOf('countyLocked: true') > -1 && reportJs.indexOf('区县决定归属，编辑时不可改') > -1);
check('页面标题区显示编号与修订次数', reportWxml.indexOf('已修订') > -1 && reportWxml.indexOf('editCode') > -1);
check('按钮文案区分「保存修改」', reportWxml.indexOf('保存修改') > -1);
check('提示「原地更新，不生成新点位」', reportWxml.indexOf('不生成新点位') > -1);
check('提示 PC 接收后锁定', reportWxml.indexOf('立即锁定') > -1);

console.log('\n[3] 保存链路');
check('保存调用 api.revisePoint', reportJs.indexOf('api.revisePoint') > -1);
check('保存带 pointId 与坐标', reportJs.indexOf('pointId: this.data.editId') > -1 && reportJs.indexOf('location: this.data.location') > -1);
check('保存成功后返回详情页', reportJs.indexOf('wx.navigateBack()') > -1);
check('LOCKED 时提示并退回', reportJs.indexOf("res.code === 'LOCKED'") > -1);
check('接口走 POST /points/:id/basic', apiJs.indexOf("'/points/' + payload.pointId + '/basic'") > -1);
check('本地层有 revisePoint 兜底', storeJs.indexOf('function revisePoint') > -1);

console.log('\n[4] 服务端同口径');
check('路由已注册 /api/points/:id/basic', /\/\^\\\/api\\\/points\\\/\(\[\^\/\]\+\)\\\/basic\$/.test(serverRoute) || serverRoute.indexOf('\\/basic$') > -1);
check('服务端校验已接收不可改', serverStore.indexOf('初选资料不可再修改') > -1);
check('服务端要求三类照片齐备', serverStore.indexOf('初选资料不齐备') > -1);
check('服务端过滤 wxfile 临时路径', serverStore.indexOf('const alive = u =>') > -1);
check('服务端记录修订痕迹', serverStore.indexOf('p.revisedAt = now()') > -1 && serverStore.indexOf('p.revisedCount') > -1);

console.log('\n----------------------------------------');
console.log(`通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
