'use strict';
/**
 * 小程序「坐标点开地图」自检（静态 + 纯逻辑，无需微信环境）
 * 运行：node tests/point-map-link.test.js
 *
 * 查什么：
 *   ① 点位坐标行本身可点，点了走 wx.openLocation，不用先复制再粘到别处；
 *   ② 供电接入点是独立入口，用供电坐标（powerLng/powerLat），不能错开点位坐标；
 *   ③ 没有坐标时不静默失败，要明确提示现场重新取点；
 *   ④ 坐标系不做纠偏：现场取点与微信内置地图都是 GCJ-02。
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

const wxml = read('pages/point-detail/point-detail.wxml');
const wxss = read('pages/point-detail/point-detail.wxss');
const js = read('pages/point-detail/point-detail.js');

console.log('\n[1] 页面入口');
check('坐标行绑定 onOpenMap', /class="field field-tap"[^>]*bindtap="onOpenMap"/.test(wxml) ||
  (wxml.indexOf('bindtap="onOpenMap"') > -1 && wxml.indexOf('{{point.coordText}}') > -1));
check('供电接入点行绑定 onOpenPowerMap', /bindtap="onOpenPowerMap"/.test(wxml));
check('供电接入点用独立坐标文本', wxml.indexOf('{{point.powerCoordText}}') > -1);
check('可点行给了「地图 ›」提示', (wxml.match(/class="map-go">地图 ›/g) || []).length >= 2);
check('坐标行有按压反馈样式', wxss.indexOf('.field-hover') > -1 && wxml.indexOf('hover-class="field-hover"') > -1);
check('底部按钮文案说明是点位', wxml.indexOf('在地图中打开点位') > -1);

console.log('\n[2] 逻辑：两个入口各开各的点');
let pageCfg = null;
const toasts = [];
let opened = null;
global.wx = {
  openLocation: o => { opened = o; },
  showToast: o => { toasts.push(o && o.title); },
  setClipboardData: () => {},
  showModal: () => {},
  showLoading: () => {},
  hideLoading: () => {}
};
global.Page = c => { pageCfg = c; };
try {
  require(path.join(ROOT, 'pages/point-detail/point-detail.js'));
} catch (e) {
  console.log('  ! 页面脚本未能 require：' + e.message);
}

const mk = data => Object.assign(Object.create(pageCfg || {}), {
  data: Object.assign({}, pageCfg && pageCfg.data, data),
  setData(o) { Object.assign(this.data, o); }
});

check('页面有 onOpenMap', !!(pageCfg && typeof pageCfg.onOpenMap === 'function'));
check('页面有 onOpenPowerMap', !!(pageCfg && typeof pageCfg.onOpenPowerMap === 'function'));

if (pageCfg) {
  const p = {
    name: '杭州市拱墅区人民政府',
    address: '浙江省杭州市拱墅区台州路1号',
    lng: 120.141506, lat: 30.319167,
    powerLng: 120.142097, powerLat: 30.318974
  };

  opened = null;
  mk({ point: p }).onOpenMap();
  check('点位坐标开地图用点位经纬度', !!opened && opened.longitude === 120.141506 && opened.latitude === 30.319167,
    opened && (opened.longitude + ',' + opened.latitude));
  check('点位地图带点位名称与地址', !!opened && opened.name === p.name && opened.address === p.address);
  check('点位地图缩放到街道级', !!opened && opened.scale >= 16);

  opened = null;
  mk({ point: p }).onOpenPowerMap();
  check('供电接入点开地图用供电经纬度',
    !!opened && opened.longitude === 120.142097 && opened.latitude === 30.318974,
    opened && (opened.longitude + ',' + opened.latitude));
  check('供电接入点标题写明「供电接入点」', !!opened && /供电接入点/.test(opened.name));
  check('供电接入点缩放更近（找配电箱）', !!opened && opened.scale >= 18);

  // 无坐标：不能静默
  opened = null;
  toasts.length = 0;
  mk({ point: Object.assign({}, p, { lng: 0, lat: 0 }) }).onOpenMap();
  check('点位无坐标时不打开地图', opened === null);
  check('点位无坐标时给出提示', toasts.length > 0);

  opened = null;
  toasts.length = 0;
  mk({ point: Object.assign({}, p, { powerLng: '', powerLat: '' }) }).onOpenPowerMap();
  check('供电坐标缺失时不打开地图', opened === null);
  check('供电坐标缺失时给出提示', toasts.length > 0);

  // 失败兜底：openLocation 失败要提示，而不是白屏
  const failing = mk({ point: p });
  global.wx.openLocation = o => { if (o.fail) o.fail(); };
  toasts.length = 0;
  failing.onOpenMap();
  check('openLocation 失败时有兜底提示', toasts.length > 0);
}

console.log('\n[3] 坐标系口径');
check('代码说明不纠偏（GCJ-02 直用）', /GCJ-02/.test(js) && !/wgs|gcj02\(|transform/i.test(js));

console.log('\n坐标点开地图自检：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
