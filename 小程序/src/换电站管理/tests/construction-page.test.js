'use strict';
/**
 * 小程序「站点建设」页面自检（静态 + 字典，无需微信环境）
 * 运行：node tests/construction-page.test.js
 *
 * 查什么：
 *   ① 页面标题与入口都叫「站点建设」，不再是「上传完工资料」；
 *   ② 页面具备两条路：可以建设（采集资料提交验收）/ 无法建设（选原因挂起）；
 *   ③ 完工资料含电表照片与电表度数，缺一不可提交；
 *   ④ 挂起走 api.holdPoint，恢复只由平台做（页面不提供恢复入口）。
 */
const fs = require('fs');
const path = require('path');
const C = require('../utils/constants');

const ROOT = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 240))); }
};

const wxml = read('pages/construction/construction.wxml');
const js = read('pages/construction/construction.js');
const json = JSON.parse(read('pages/construction/construction.json'));
const tasksWxml = read('pages/tasks/tasks.wxml');
const tasksJson = JSON.parse(read('pages/tasks/tasks.json'));
const homeJs = read('pages/home/home.js');
const apiJs = read('services/api.js');
const storeJs = read('utils/store.js');

console.log('\n[1] 命名与入口');
check('页面标题是「站点建设」', json.navigationBarTitleText === '站点建设', json.navigationBarTitleText);
check('任务列表标题也是「站点建设」', tasksJson.navigationBarTitleText === '站点建设', tasksJson.navigationBarTitleText);
check('首页快捷入口叫「站点建设」', homeJs.indexOf("title: '站点建设'") > -1);
check('列表按钮是「建设 / 挂起」', tasksWxml.indexOf('建设 / 挂起') > -1);
check('不再出现「上传完工资料」按钮文案', wxml.indexOf('上传完工资料') === -1 && tasksWxml.indexOf('上传完工资料') === -1);

console.log('\n[2] 看建设方案');
check('展示方案版本与柜位数', wxml.indexOf('{{point.task.planVersion}}') > -1 && wxml.indexOf('{{point.task.cabinetCount}}') > -1);
check('展示供电条件与施工要求', wxml.indexOf('point.task.powerCondition') > -1 && wxml.indexOf('point.task.requirement') > -1);
check('附件列表可点开', wxml.indexOf('bindtap="onFile"') > -1);
check('未下达方案时明确「先不要动工」', wxml.indexOf('先不要动工') > -1);
check('图片走 previewImage、PDF 走 openDocument', js.indexOf('wx.previewImage') > -1 && js.indexOf('wx.openDocument') > -1);

console.log('\n[3] 两条路：可以建设 / 无法建设');
check('页面有「可以建设」入口', wxml.indexOf('可以建设') > -1 && wxml.indexOf('data-m="build"') > -1);
check('页面有「无法建设」入口', wxml.indexOf('无法建设') > -1 && wxml.indexOf('data-m="hold"') > -1);
check('挂起要选原因（picker）', wxml.indexOf('bindchange="onReason"') > -1);
check('挂起说明至少 5 字（页面校验）', js.indexOf('至少 5 个字') > -1);
check('挂起调用 api.holdPoint', js.indexOf('api.holdPoint') > -1 && apiJs.indexOf('/hold') > -1);
check('页面不提供自行恢复（恢复属平台）', wxml.indexOf('onResume') === -1 && js.indexOf('api.resume') === -1 && wxml.indexOf('平台恢复建设') > -1);

console.log('\n[4] 完工资料与电表');
check('照片分类含电表照片', C.PHOTO_CATEGORY.BUILD.some(c => c.key === 'meter' && c.label === '电表照片'));
check('照片分类含设备照片（选填）', C.PHOTO_CATEGORY.BUILD.some(c => c.key === 'device' && c.required === false));
check('必填类别为 4 类（柜位/供电/现场/电表）', C.PHOTO_CATEGORY.BUILD.filter(c => c.required).length === 4);
check('页面有电表度数输入', wxml.indexOf('电表度数（kWh）') > -1 && js.indexOf('onMeter') > -1);
check('页面有柜体数量与编号', wxml.indexOf('onDeviceCount') > -1 && wxml.indexOf('onDeviceNos') > -1);
check('提交前校验电表度数', js.indexOf('请照抄电表当前读数') > -1);
check('提交按钮叫「提交验收申请」', wxml.indexOf('提交验收申请') > -1);
check('挂起按钮叫「提交挂起申请」', wxml.indexOf('提交挂起申请') > -1);
check('提交带上电表与柜体字段', js.indexOf('meterReading') > -1 && js.indexOf('deviceNos') > -1);
check('电表度数标为选填', wxml.indexOf('opt-tag') > -1 && wxml.indexOf('电表度数（kWh）<text class="req-star">') === -1);
check('电表空值不拦截，仅拦非法值', js.indexOf('rawMeter') > -1 && js.indexOf('电表度数有误') > -1);
check('建设照片按 build 分组提交', js.indexOf('photos: { build: this.data.photos }') > -1);
check('扁平照片也会标成 build 并补类别名', apiJs.indexOf('BUILD_SLOT_LABEL') > -1 && apiJs.indexOf("'cabinet', 'power', 'site', 'meter', 'device'") > -1);

console.log('\n[5] 状态与回灌');
check('存在「已挂起」状态字典', C.STATUS_DICT.HOLD && C.STATUS_DICT.HOLD.label === '已挂起');
check('挂起原因字典足够选', Array.isArray(C.HOLD_REASONS) && C.HOLD_REASONS.length >= 5);
check('点位状态优先判挂起', storeJs.indexOf("if (point.hold && point.hold.active)") > -1);
check('回灌带上 hold 与 buildInfo', storeJs.indexOf('hold: p.hold || null') > -1 && storeJs.indexOf('buildInfo: p.buildInfo || null') > -1);
check('挂起中禁止提交建设结果', storeJs.indexOf("'ON_HOLD'") > -1);
check('电表照片回灌进独立分组', storeJs.indexOf('g.build.meter') > -1);

console.log('\n[6] 入口可达性');
const homeWxml = read('pages/home/home.wxml');
check('我方首页也有「站点建设」入口', (homeJs.match(/title: '站点建设'/g) || []).length >= 2);
check('首页待办提示指向「站点建设」', homeWxml.indexOf('可在「站点建设」中处理') > -1 && homeWxml.indexOf('「建设任务」') === -1);
check('待办提示可直接跳到站点建设', homeWxml.indexOf('bindtap="goBuild"') > -1 && homeJs.indexOf('goBuild()') > -1);

console.log('\n[7] 列表分组与详情顺序');
const tasksJs = read('pages/tasks/tasks.js');
const detailWxml = read('pages/point-detail/point-detail.wxml');
check('列表按待建设 / 待验收分组', tasksJs.indexOf("title: '待建设'") > -1 && tasksJs.indexOf("title: '待验收'") > -1);
check('分组带条数', tasksWxml.indexOf('{{group.items.length}}') > -1);
check('建设入口不再只给合作方', tasksWxml.indexOf("user.role === 'partner'") === -1);
check('待验收卡片有「查看建设结果」入口', tasksWxml.indexOf('查看建设结果') > -1);
check('详情页有四段资料', ['初选资料', '建设任务', '完工资料', '验收记录'].every(t => detailWxml.indexOf(t) > -1));
const i1 = detailWxml.indexOf('初选资料'), i2 = detailWxml.indexOf('建设任务');
const i3 = detailWxml.indexOf('完工资料'), i4 = detailWxml.indexOf('验收记录');
check('顺序：初选资料 → 建设任务 → 完工资料 → 验收记录', i1 < i2 && i2 < i3 && i3 < i4, [i1, i2, i3, i4].join('<'));
check('完工资料含电表编号与柜体编号', detailWxml.indexOf('电表编号') > -1 && detailWxml.indexOf('柜体编号') > -1);
check('建设页有「请确认现场情况」引导', wxml.indexOf('请确认现场情况') > -1);

console.log('\n[8] 验收合格后的状态同步');
check('存在「验收合格」状态字典', C.STATUS_DICT.PASSED && C.STATUS_DICT.PASSED.label === '验收合格');
check('验收阶段按合格结论分流', storeJs.indexOf("acceptPassedOf(point)") > -1 && storeJs.indexOf("key: 'PASSED'") > -1);
check('取最后一轮验收结论', storeJs.indexOf('function lastAcceptOf') > -1 && storeJs.indexOf('arr[arr.length - 1]') > -1);
check('回灌带上 acceptedAt', storeJs.indexOf('acceptedAt: p.acceptedAt') > -1);
check('列表分出「已验收」组', tasksJs.indexOf("title: '已验收'") > -1);
check('已验收不再落在待验收组', tasksJs.indexOf("x.stage === '验收' && !x.acceptPassed") > -1);
check('已验收卡片给只读入口', tasksWxml.indexOf('查看验收结果') > -1 && tasksWxml.indexOf('item.acceptPassed') > -1);
check('卡片展示验收轮次与判定人', tasksWxml.indexOf('item.acceptedInfo.round') > -1 && tasksWxml.indexOf('item.acceptedInfo.by') > -1);
check('详情页验收记录有合格说明', detailWxml.indexOf('notice-ok') > -1 && detailWxml.indexOf('point.acceptPassed') > -1);
check('建设页只读区区分已通过验收', wxml.indexOf('已通过验收') > -1 && wxml.indexOf('point.acceptPassed') > -1);
check('验收记录最新在前', read('pages/point-detail/point-detail.js').indexOf('.slice().reverse()') > -1);
check('已合格不再给「验收配合」', read('pages/point-detail/point-detail.js').indexOf('!point.acceptPassed') > -1);

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
