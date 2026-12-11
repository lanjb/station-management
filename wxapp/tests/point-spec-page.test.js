'use strict';
/**
 * 小程序「施工规格 + 供电接入点定位」页面自检（静态 + 纯逻辑，无需微信环境）
 * 运行：node tests/point-spec-page.test.js
 *
 * 查什么：
 *   ① 上报表单在「点位地址」与「现场备注」之间，多出线材 / 长度 / 柜体 / 基座四项；
 *   ② 线材是二选一（6 方 / 10 方），数字项只收整数或一位小数；
 *   ③ 供电照片组内有一条「供电接入点定位」，可采集、可重新采集；
 *   ④ 前端校验与服务端同口径（必填 + 范围），不能前端放过、服务端退回；
 *   ⑤ 编辑模式回填四项与供电坐标，保存时原样带上；
 *   ⑥ 数据层三处都带上字段（api 白名单 / 本地兜底 / bootstrap 回灌），否则「填了看不到」。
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

const reportWxml = read('pages/report/report.wxml');
const reportJs = read('pages/report/report.js');
const reportWxss = read('pages/report/report.wxss');
const pickerJs = read('components/photo-picker/photo-picker.js');
const pickerWxml = read('components/photo-picker/photo-picker.wxml');
const pickerWxss = read('components/photo-picker/photo-picker.wxss');
const detailWxml = read('pages/point-detail/point-detail.wxml');
const apiJs = read('services/api.js');
const storeJs = read('utils/store.js');
const serverStore = fs.readFileSync(path.resolve(ROOT, '../../../server/lib/store.js'), 'utf8');
const serverSchema = fs.readFileSync(path.resolve(ROOT, '../../../server/lib/schema.js'), 'utf8');
const pcHtml = fs.readFileSync(path.resolve(ROOT, '../../../PC端/index.html'), 'utf8');

/* ---------------- 纯逻辑：把页面配置加载出来，直接跑校验函数 ---------------- */
let pageCfg = null;
global.Page = c => { pageCfg = c; };
global.Component = () => {};
global.getApp = () => ({ globalData: {} });
try {
  require(path.join(ROOT, 'pages/report/report.js'));
} catch (e) {
  // require 失败不阻断静态检查，逻辑项会各自报红
}
const mkPage = data => ({
  data: Object.assign({}, pageCfg && pageCfg.data, data),
  setData(o) { Object.assign(this.data, o); }
});

console.log('\n[1] 表单位置与字段');
const atAddress = reportWxml.indexOf('点位地址');
const atCable = reportWxml.indexOf('线材规格');
const atRemark = reportWxml.indexOf('现场备注');
check('线材规格在「点位地址」之后', atAddress > -1 && atCable > atAddress, 'address=' + atAddress + ' cable=' + atCable);
check('线材规格在「现场备注」之前', atCable > -1 && atRemark > atCable, 'cable=' + atCable + ' remark=' + atRemark);
check('四个字段都在上报表单里', ['线材规格', '线路长度', '柜体数量', '混凝土基座']
  .every(t => reportWxml.indexOf(t) > -1));
check('线材只有 6 方 / 10 方两个选项', reportWxml.indexOf('data-v="6方"') > -1 && reportWxml.indexOf('data-v="10方"') > -1);
check('数字项带单位（米 / 个）', reportWxml.indexOf('>米<') > -1 && reportWxml.indexOf('>个<') > -1);
check('长度用 digit 键盘（允许小数）', /type="digit"[\s\S]{0,120}cableLen/.test(reportWxml));
check('柜体与基座用 number 键盘（只收整数）', /type="number"[\s\S]{0,140}cabinetCount/.test(reportWxml) &&
  /type="number"[\s\S]{0,140}baseCount/.test(reportWxml));
check('基座提示「挂墙或利用既有基座填 0」', reportWxml.indexOf('挂墙或利用既有基座填 0') > -1);
check('四项都标了必填', (reportWxml.match(/form-label required">(线材规格|线路长度|柜体数量|混凝土基座)/g) || []).length === 4);
check('选中态有样式', reportWxss.indexOf('.spec-i.on') > -1);

console.log('\n[2] 供电接入点定位');
check('照片组件支持分组内附加定位条', pickerJs.indexOf('locSlot:') > -1);
check('定位条只渲染在指定分组里', pickerWxml.indexOf('locSlot.key === item.key') > -1);
check('点定位条抛事件给页面', pickerJs.indexOf("this.triggerEvent('locslot'") > -1);
check('上报表单把 power 挂进定位条', reportWxml.indexOf('loc-slot="{{powerSlot}}"') > -1);
check('上报表单监听 locslot', reportWxml.indexOf('bind:locslot="onPowerLocate"') > -1);
check('页面持有供电坐标状态', reportJs.indexOf('powerLoc: null') > -1 && reportJs.indexOf('onPowerLocate()') > -1);
check('采集失败给权限引导', reportJs.indexOf('供电坐标必须现场采集') > -1);
check('提供「用现场坐标」兜底', reportWxml.indexOf('用现场坐标') > -1 && reportJs.indexOf('onPowerSameAsSite()') > -1);
check('定位条有样式（与表单卡片区分）', pickerWxss.indexOf('.pp-loc') > -1);
check('坐标文案走统一格式化', reportJs.indexOf('F.coord(powerLoc.lng, powerLoc.lat)') > -1);

console.log('\n[3] 校验口径（前端跑真函数）');
const baseGood = {
  cable: '10方', cableLen: '36.5', cabinetCount: '2', baseCount: '1',
  powerLoc: { lng: 120.51, lat: 30.31 }
};
if (pageCfg && typeof pageCfg.specError === 'function') {
  const err = d => pageCfg.specError.call(mkPage(d));
  check('齐全时无报错', err(baseGood) === '', err(baseGood));
  check('缺线材被拦', /线材/.test(err(Object.assign({}, baseGood, { cable: '' }))));
  check('长度为空被拦', /长度/.test(err(Object.assign({}, baseGood, { cableLen: '' }))));
  check('长度为 0 被拦', /长度/.test(err(Object.assign({}, baseGood, { cableLen: '0' }))));
  check('长度超 500 米被拦', /长度/.test(err(Object.assign({}, baseGood, { cableLen: '600' }))));
  check('柜体为空被拦', /柜体/.test(err(Object.assign({}, baseGood, { cabinetCount: '' }))));
  check('柜体为 0 被拦', /柜体/.test(err(Object.assign({}, baseGood, { cabinetCount: '0' }))));
  check('柜体小数被拦', /柜体/.test(err(Object.assign({}, baseGood, { cabinetCount: '2.5' }))));
  check('基座为空被拦（0 合法但空不等于 0）', /基座/.test(err(Object.assign({}, baseGood, { baseCount: '' }))));
  check('基座为 0 通过', err(Object.assign({}, baseGood, { baseCount: '0' })) === '');
  check('缺供电坐标被拦并点名供电', /供电/.test(err(Object.assign({}, baseGood, { powerLoc: null }))));

  // 线材二选一：点哪个就是哪个
  const p1 = mkPage({ cable: '' });
  pageCfg.onPickCable.call(p1, { currentTarget: { dataset: { v: '10方' } } });
  check('点「10 方」写入 cable', p1.data.cable === '10方', p1.data.cable);
  const p2 = mkPage({ cable: '10方' });
  pageCfg.onPickCable.call(p2, { currentTarget: { dataset: { v: '6方' } } });
  check('可改回「6 方」（二选一可切换）', p2.data.cable === '6方', p2.data.cable);
} else {
  check('report 页可加载并暴露 specError', false, 'Page 配置未加载');
}

console.log('\n[3b] 默认值与线材联动');
check('默认长度按线材区分（6 方 30 / 10 方 20）',
  /CABLE_DEFAULT_LEN\s*=\s*\{\s*'6方':\s*30,\s*'10方':\s*20\s*\}/.test(reportJs));
check('柜体默认 3 个', /DEFAULT_CABINET\s*=\s*'3'/.test(reportJs));
check('基座默认 3 个', /DEFAULT_BASE\s*=\s*'3'/.test(reportJs));
check('默认值收在一处（specDefaults）', /function specDefaults\(\)/.test(reportJs) &&
  /cable:\s*'6方'/.test(reportJs));
check('新建上报带入默认值', /this\.setData\(Object\.assign\(\{[\s\S]{0,400}\}, specDefaults\(\)\)\)/.test(reportJs));

if (pageCfg && typeof pageCfg.onPickCable === 'function') {
  // 6 方默认 30 米：切到 10 方 → 长度跟着变 20
  const a = mkPage({ cable: '6方', cableLen: '30' });
  pageCfg.onPickCable.call(a, { currentTarget: { dataset: { v: '10方' } } });
  check('6 方 30 米切 10 方 → 20 米', a.data.cable === '10方' && a.data.cableLen === '20',
    a.data.cable + '/' + a.data.cableLen);

  // 再切回 6 方 → 长度回到 30
  pageCfg.onPickCable.call(a, { currentTarget: { dataset: { v: '6方' } } });
  check('10 方 20 米切回 6 方 → 30 米', a.data.cable === '6方' && a.data.cableLen === '30',
    a.data.cable + '/' + a.data.cableLen);

  // 现场量过、手动改成长度 45：切线材不覆盖实测值
  const b = mkPage({ cable: '6方', cableLen: '45' });
  pageCfg.onPickCable.call(b, { currentTarget: { dataset: { v: '10方' } } });
  check('手填的长度不被默认值覆盖', b.data.cable === '10方' && b.data.cableLen === '45',
    b.data.cable + '/' + b.data.cableLen);

  // 长度空着（老数据或清空）→ 切哪个线材就用哪档默认
  const c = mkPage({ cable: '', cableLen: '' });
  pageCfg.onPickCable.call(c, { currentTarget: { dataset: { v: '10方' } } });
  check('长度为空时切 10 方补 20 米', c.data.cableLen === '20', c.data.cableLen);

  const dz = mkPage({ cable: '6方', cableLen: '30' });
  pageCfg.onPickCable.call(dz, { currentTarget: { dataset: { v: '' } } });
  check('空值点击不改任何字段', dz.data.cable === '6方' && dz.data.cableLen === '30');
}

console.log('\n[4] 提交与回填');
check('提交带四项与供电坐标', reportJs.indexOf('cable: this.data.cable') > -1 &&
  reportJs.indexOf('cableLen: Number(this.data.cableLen)') > -1 &&
  reportJs.indexOf('cabinetCount: Number(this.data.cabinetCount)') > -1 &&
  reportJs.indexOf('baseCount: Number(this.data.baseCount)') > -1 &&
  reportJs.indexOf('powerLng: this.data.powerLoc.lng') > -1);
check('提交前跑规格校验（不靠服务端兜）', reportJs.indexOf('const specErr = this.specError()') > -1);
check('规格缺失给具体出路（不是只说必填）', reportJs.indexOf('warnSpec') > -1 && reportJs.indexOf('走到配电箱旁') > -1);
check('编辑模式回填四项', reportJs.indexOf('cable: p.cable ||') > -1 && reportJs.indexOf('cableLen: p.cableLen') > -1 &&
  reportJs.indexOf('cabinetCount: p.cabinetCount') > -1 && reportJs.indexOf('baseCount:') > -1);
check('编辑模式回填供电坐标', reportJs.indexOf('p.powerLng') > -1 && reportJs.indexOf('p.powerLat') > -1);
check('保存修改同样带四项', /api\.revisePoint\(user, \{[\s\S]{0,600}cable: this\.data\.cable/.test(reportJs));
check('连续上报回到默认值（不沿用上一条的实测值）',
  /onContinue\(\)[\s\S]{0,1200}specDefaults\(\)/.test(reportJs) &&
  !/onContinue\(\)[\s\S]{0,1200}cable: ''/.test(reportJs));

console.log('\n[5] 数据层三处同步');
check('api 白名单带四项与供电坐标', ['cable:', 'cableLen:', 'cabinetCount:', 'baseCount:', 'powerLng:', 'powerLat:']
  .every(k => apiJs.indexOf(k) > -1));
check('本地兜底带四项与供电坐标', storeJs.indexOf('cable: p.cable ||') > -1 && storeJs.indexOf('powerLng: Number(p.powerLng)') > -1);
check('bootstrap 回灌带四项与供电坐标', /cable: p\.cable \|\| ''[\s\S]{0,400}powerLng/.test(storeJs));
check('详情页展示施工规格与供电接入点', detailWxml.indexOf('point.specText') > -1 && detailWxml.indexOf('point.powerCoordText') > -1);
check('详情页规格拼成一句（不拆四行）', storeJs.indexOf('specText:') > -1 && storeJs.indexOf('线路 ') > -1);

console.log('\n[6] 服务端与 PC 端同口径');
check('schema 有四个数与供电坐标字段', ['cable:', 'cableLen:', 'cabinetCount:', 'baseCount:', 'powerLng:', 'powerLat:', 'powerAt:']
  .every(k => serverSchema.indexOf(k) > -1));
check('服务端校验线材二选一', serverStore.indexOf("const CABLE_SPECS = ['6方', '10方']") > -1);
check('服务端校验供电坐标必填', serverStore.indexOf('NO_POWER_LOCATION') > -1);
check('服务端长度保留一位小数', serverStore.indexOf('Math.round(len * 10) / 10') > -1);
check('PC 端映射带四项与供电坐标', /cable: p\.cable \|\| ''[\s\S]{0,500}powerAt/.test(pcHtml));
check('PC 端详情展示施工规格', pcHtml.indexOf('施工规格') > -1 && pcHtml.indexOf('混凝土基座 ') > -1);
check('PC 端展示供电接入点并可复制坐标', pcHtml.indexOf('供电接入点') > -1 && pcHtml.indexOf('data-act="copyCoord"') > -1);

console.log('\n----------------------------------------');
console.log(`通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
