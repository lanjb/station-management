'use strict';
/**
 * PC 端「坐标点开地图」自检（无需浏览器 / 无需 jsdom）
 * 运行：node tests/point-map-link.test.js
 *
 * 查什么：
 *   ① 点位详情里「供电接入点」「现场坐标」都带地图入口，站点详情同样有，且都带点位 id；
 *   ② 点「地图」打开页面内弹层：无论点的是现场坐标还是供电接入点，
 *      现场与供电两个坐标同时标注，图标不同（蓝水滴+房屋 / 橙水滴+闪电），并标直线距离；
 *   ③ 没有供电接入点的点位只标现场，不画重复标记；
 *   ④ 高德导航入口保留（弹层底部），coordinate=gaode 不做纠偏；坐标非法时不打开、只提示；
 *   ⑤ 两点直线距离计算正确（选线长度先看这个数）。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = path.resolve(__dirname, '../index.html');
const html = fs.readFileSync(FILE, 'utf8');
const m = html.match(/<script>([\s\S]*?)<\/script>/);
if (!m) { console.error('未找到 script'); process.exit(1); }
let code = m[1].replace(/\/\* 启动 \*\/[\s\S]*$/, '');

function makeEl() {
  // 每个元素自带子节点缓存：弹层渲染后还要能从 mask 一路查到 .map-svg 看真正画了什么
  const subs = {};
  return {
    innerHTML: '', textContent: '', value: '', scrollTop: 0, style: {}, dataset: {}, children: [], onclick: null,
    clientWidth: 900, clientHeight: 460, parentNode: null,
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    appendChild(n) { this.children.push(n); }, remove() {}, setAttribute() {}, focus() {},
    querySelector(sel) { return subs[sel] || (subs[sel] = makeEl()); }, querySelectorAll() { return []; },
    addEventListener() {}, closest() { return null; }
  };
}
const elCache = {};
const cachedEl = sel => (elCache[sel] = elCache[sel] || makeEl());
const appended = [];
global.document = {
  querySelector: sel => cachedEl(sel),
  getElementById: id => cachedEl('#' + id),
  createElement: () => makeEl(),
  addEventListener() {},
  removeEventListener() {},
  body: { dataset: {}, appendChild(n) { appended.push(n); } },
  hidden: false
};

let openedUrl = null;
global.window = {
  addEventListener() {},
  scrollTo() {},
  open(url) { openedUrl = url; return { focus() {} }; }
};
global.location = { hash: '', protocol: 'http:', search: '', href: 'http://x/' };
try { Object.defineProperty(global, 'navigator', { value: { userAgent: 'node' }, configurable: true }); } catch (e) {}
global.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve({ ok: false }) });
global.setTimeout = fn => { try { fn && fn(); } catch (e) {} return 0; };

code += '\n;globalThis.__T = { POINTS, STATIONS, pointDetail, stationDetail, ACTIONS, siteMapCtx, siteMapHTML, ' +
  'coordDistance, fmtDistance, amapUrl, siteMapPin };';
try {
  vm.runInThisContext(code, { filename: 'pc-inline.js' });
} catch (e) {
  console.error('脚本执行失败：', e.message);
  process.exit(1);
}
const T = globalThis.__T;

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 300))); }
};

const openModal = d => {
  appended.length = 0;
  T.ACTIONS.openMap(d);
  return appended.filter(n => n.className === 'sitemap-mask')[0] || null;
};
// 弹层外壳在 mask.innerHTML，真正画出来的标记在 .map-svg 里
const svgOf = mask => {
  const map = mask.querySelector('.sitemap-map');
  return (map.querySelector('.map-svg') || {}).innerHTML || '';
};

console.log('\n[1] 详情里的地图入口');
// 种子点位不带供电坐标，测试里直接给「库里那个点位」补上，弹层按 pid 取另一处坐标才取得到
const live = T.POINTS[0];
live.powerLng = 120.142097; live.powerLat = 30.318974; live.powerAcc = 12; live.powerAt = '2026-12-03 14:54';
const p = live;
const pd = T.pointDetail(p);
check('供电接入点行有地图按钮', pd.main.indexOf('data-act="openMap"') > -1);
check('供电接入点按钮带供电坐标', pd.main.indexOf('data-lng="120.142097"') > -1 && pd.main.indexOf('data-lat="30.318974"') > -1);
check('现场坐标行也有地图按钮', (pd.main.match(/data-act="openMap"/g) || []).length >= 2);
check('两个地图按钮都带点位 id（弹层据此取另一处坐标）', (pd.main.match(/data-act="openMap" data-pid="/g) || []).length >= 2);
check('无 undefined 泄漏', pd.main.indexOf('undefined') === -1);

const s = T.STATIONS[0];
const sd = T.stationDetail(s);
check('站点详情有地图按钮', sd.main.indexOf('data-act="openMap"') > -1);
check('站点按钮带站点坐标', sd.main.indexOf('data-lng="' + Number(s.lng).toFixed(6) + '"') > -1);
check('站点按钮也带点位 id 字段', sd.main.indexOf('data-act="openMap" data-pid="') > -1);

console.log('\n[2] 点现场坐标：两个坐标同图');
let mask = openModal({ pid: p.id, lng: p.lng.toFixed(6), lat: p.lat.toFixed(6), name: p.name });
check('打开页面内地图弹层', !!mask);
const mh = mask ? mask.innerHTML : '';
const sv = mask ? svgOf(mask) : '';
check('弹层底部给出两条坐标都给出', mh.indexOf(Number(p.lng).toFixed(6)) > -1 && mh.indexOf('120.142097') > -1);
check('底部保留高德导航入口', mh.indexOf('data-sm="amap"') > -1 && mh.indexOf('在高德地图打开') > -1);
check('图例含现场坐标', mh.indexOf('现场坐标</div>') > -1 || mh.indexOf('现场坐标') > -1);
check('图例含供电接入点', mh.indexOf('供电接入点</div>') > -1);
check('现场标记用蓝色', sv.indexOf('#1565C0') > -1);
check('供电标记用橙色', sv.indexOf('#E0872B') > -1);
check('图上两个水滴标记（sm-pin × 2）', (sv.match(/class="sm-pin"/g) || []).length === 2, sv.slice(0, 160));
check('两种图标不同（房屋 vs 闪电）', /M-5\.2 -0\.3 L0 -5/.test(sv) && /M1\.4 -3\.6|M1\.4 -5\.6/.test(sv));
check('图上直接标出「现场」「供电接入点」', sv.indexOf('>现场<') > -1 && sv.indexOf('>供电接入点<') > -1);
check('两点之间有虚线连线', sv.indexOf('stroke-dasharray="5 4"') > -1);
check('标了直线距离', /直线约 [\d.]+ (米|公里)/.test(sv), sv.match(/直线约[^<]*/) || '');

console.log('\n[3] 点供电接入点：同样两个都标，不因点的是供电而只剩供电');
const mp = openModal({ pid: p.id, lng: '120.142097', lat: '30.318974', name: p.name + ' 供电接入点' });
const svp = mp ? svgOf(mp) : '';
check('弹层同样打开且画两个标记', !!mp && (svp.match(/class="sm-pin"/g) || []).length === 2, svp.slice(0, 160));
check('ctx 里现场=点位坐标、供电=供电坐标',
  (() => { const c = T.siteMapCtx({ pid: p.id, lng: '120.142097', lat: '30.318974' });
    return Math.abs(c.site.lng - p.lng) < 1e-9 && Math.abs(c.site.lat - p.lat) < 1e-9 &&
      Math.abs(c.power.lng - 120.142097) < 1e-9 && Math.abs(c.power.lat - 30.318974) < 1e-9; })());

console.log('\n[4] 没有供电接入点时只标现场');
const pNoPower = T.POINTS[1];
const cNo = T.siteMapCtx({ pid: pNoPower.id, lng: pNoPower.lng.toFixed(6), lat: pNoPower.lat.toFixed(6) });
check('ctx.power 为空', cNo.power === null);
const mNo = openModal({ pid: pNoPower.id, lng: pNoPower.lng.toFixed(6), lat: pNoPower.lat.toFixed(6), name: pNoPower.name });
const mNoH = mNo ? mNo.innerHTML : '';
const svNo = mNo ? svgOf(mNo) : '';
check('说明未采集供电接入点', mNoH.indexOf('未采集供电接入点') > -1);
check('只画一个现场标记', (svNo.match(/class="sm-pin"/g) || []).length === 1);
check('不画虚线连线', svNo.indexOf('stroke-dasharray="5 4"') === -1);

console.log('\n[5] 坐标非法与高德入口');
appended.length = 0;
const toastBox = cachedEl('#toasts');
const before = toastBox.children.length;
T.ACTIONS.openMap({ lng: '0', lat: '0', name: 'x' });
const said = toastBox.children.slice(before).map(n => n.textContent || '').join(' | ');
check('坐标非法时不打开弹层', appended.filter(n => n.className === 'sitemap-mask').length === 0);
check('坐标非法时给出提示', said.indexOf('坐标无效') > -1, said);

openedUrl = null;
T.ACTIONS.openAmap({ lng: '120.142097', lat: '30.318974', name: '测试站 供电接入点' });
check('openAmap 打开高德 URI', !!openedUrl && openedUrl.indexOf('https://uri.amap.com/marker') === 0, openedUrl);
check('坐标按 GCJ-02 直接传（coordinate=gaode）', !!openedUrl && openedUrl.indexOf('coordinate=gaode') > -1);
check('position 顺序是 经度,纬度', !!openedUrl && openedUrl.indexOf('position=120.142097,30.318974') > -1);
check('名称做了 URL 编码', !!openedUrl && openedUrl.indexOf(encodeURIComponent('测试站 供电接入点')) > -1);

console.log('\n[6] 两点直线距离');
const d14 = T.coordDistance(120.264204, 30.860763, 120.264365, 30.860763);
check('14 米量级的点算出来在 12~18 米之间', d14 > 12 && d14 < 18, d14);
check('同一点距离为 0', T.coordDistance(120.26, 30.86, 120.26, 30.86) === 0);
check('短的用米、长的用公里', T.fmtDistance(14.2) === '14 米' && T.fmtDistance(1520) === '1.52 公里');

console.log('\n[7] 口径说明');
check('代码里写明不做纠偏', /同基准，不做纠偏/.test(html));
check('弹层里写明现场/供电用图标区分', /房屋图标/.test(html));

console.log('\nPC 端坐标点开地图自检：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
