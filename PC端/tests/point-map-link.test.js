'use strict';
/**
 * PC 端「坐标点开地图」自检（无需浏览器 / 无需 jsdom）
 * 运行：node tests/point-map-link.test.js
 *
 * 查什么：
 *   ① 点位详情里「供电接入点」「现场坐标」都带地图入口，站点详情同样有；
 *   ② 点了打开的是高德 URI，coordinate=gaode（GCJ-02 同基准，不加纠偏）；
 *   ③ 名称带进 URL 要 encode，坐标非法时不打开、只提示。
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
  return {
    innerHTML: '', textContent: '', value: '', scrollTop: 0, style: {}, dataset: {}, children: [], onclick: null,
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    appendChild(n) { this.children.push(n); }, remove() {}, setAttribute() {}, focus() {},
    querySelector() { return makeEl(); }, querySelectorAll() { return []; },
    addEventListener() {}, closest() { return null; }
  };
}
const elCache = {};
const cachedEl = sel => (elCache[sel] = elCache[sel] || makeEl());
global.document = {
  querySelector: sel => cachedEl(sel),
  getElementById: id => cachedEl('#' + id),
  createElement: () => makeEl(),
  addEventListener() {},
  body: { dataset: {}, appendChild() {} },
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

code += '\n;globalThis.__T = { POINTS, STATIONS, pointDetail, stationDetail, ACTIONS };';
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

console.log('\n[1] 详情里的地图入口');
const base = T.POINTS[0];
const p = Object.assign({}, base, {
  powerLng: 120.142097, powerLat: 30.318974, powerAcc: 12, powerAt: '2026-12-03 14:54'
});
const pd = T.pointDetail(p);
check('供电接入点行有地图按钮', pd.main.indexOf('data-act="openMap"') > -1);
check('供电接入点按钮带供电坐标', pd.main.indexOf('data-lng="120.142097"') > -1 && pd.main.indexOf('data-lat="30.318974"') > -1);
check('现场坐标行也有地图按钮', (pd.main.match(/data-act="openMap"/g) || []).length >= 2);
check('无 undefined 泄漏', pd.main.indexOf('undefined') === -1);

const s = T.STATIONS[0];
const sd = T.stationDetail(s);
check('站点详情有地图按钮', sd.main.indexOf('data-act="openMap"') > -1);
check('站点按钮带站点坐标', sd.main.indexOf('data-lng="' + Number(s.lng).toFixed(6) + '"') > -1);

console.log('\n[2] 点击后的行为');
check('ACTIONS 里有 openMap', typeof T.ACTIONS.openMap === 'function');

openedUrl = null;
T.ACTIONS.openMap({ lng: '120.142097', lat: '30.318974', name: '测试站 供电接入点' });
check('打开高德 URI', !!openedUrl && openedUrl.indexOf('https://uri.amap.com/marker') === 0, openedUrl);
check('坐标按 GCJ-02 直接传（coordinate=gaode）', !!openedUrl && openedUrl.indexOf('coordinate=gaode') > -1);
check('position 顺序是 经度,纬度', !!openedUrl && openedUrl.indexOf('position=120.142097,30.318974') > -1);
check('名称做了 URL 编码', !!openedUrl && openedUrl.indexOf(encodeURIComponent('测试站 供电接入点')) > -1);

openedUrl = null;
// toast 写进 #toasts 的子节点，这里直接看新增的那几条文案
const toastBox = cachedEl('#toasts');
const before = toastBox.children.length;
T.ACTIONS.openMap({ lng: '0', lat: '0', name: 'x' });
const said = toastBox.children.slice(before).map(n => n.textContent || '').join(' | ');
check('坐标非法时不打开地图', openedUrl === null);
check('坐标非法时给出提示', said.indexOf('坐标无效') > -1, said);

console.log('\n[3] 口径说明');
check('代码里写明不做纠偏', /同基准，不做纠偏/.test(html));

console.log('\nPC 端坐标点开地图自检：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
