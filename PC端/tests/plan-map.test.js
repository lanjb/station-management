'use strict';
/**
 * 规划工作台：真实底图地图 + 现场照片展开（无需浏览器）
 * 运行：node tests/plan-map.test.js
 *
 * 查什么：
 *   1. 墨卡托投影可逆（画错基准，点位会整体飘几百米且很难看出来）
 *   2. 缩放级别越大像素越远，fit 后的视野真能装下全部点位
 *   3. 地图容器带齐瓦片层 / 标记层 / 缩放控件 / 图层勾选 / 底图切换
 *   4. 地图数据里点位与标注按图层开关裁剪，且不含 undefined
 *   5. 现场照片展开条：有图出 img、死链标「未上传」、缺类标「未上报」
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
    clientWidth: 900, clientHeight: 460,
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

const expose = ['mapWorld', 'mapLngLat', 'mapFitView', 'mapHTML', 'planPhotoStrip', 'marWorldDummy',
  'mapRender', 'planPicker', 'planPickRows', 'stageColor'];
const runnable = code + '\n;globalThis.__T = {' +
  expose.filter(n => n !== 'marWorldDummy').join(', ') +
  ', POINTS, MARKS, S, STAGE, esc, API };';

vm.runInThisContext(runnable, { filename: FILE });

let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; }
  else { fail++; console.log('  ✗ ' + msg + (extra ? ' → ' + String(extra).slice(0, 220) : '')); }
}

/* ---------------- 1. 投影 ---------------- */
console.log('[1] 墨卡托投影（GCJ-02 坐标直接用，不做二次纠偏）');
const T = globalThis.__T;
[
  [120.264, 30.183, 13],
  [121.4737, 31.2304, 16],
  [116.397, 39.908, 11]
].forEach(([lng, lat, z]) => {
  const w = T.mapWorld(lng, lat, z);
  const back = T.mapLngLat(w.x, w.y, z);
  ok(Math.abs(back.lng - lng) < 1e-9 && Math.abs(back.lat - lat) < 1e-9,
    '投影应可逆 ' + lng + ',' + lat + '@' + z, JSON.stringify(back));
});

const a13 = T.mapWorld(120.264, 30.183, 13);
const a14 = T.mapWorld(120.264, 30.183, 14);
ok(Math.abs(a14.x - a13.x * 2) < 1e-6, '每加一级世界坐标应翻倍', a14.x + ' vs ' + a13.x);
// 比例尺校验：z=14 时 1 经度应占 256*2^14/360 ≈ 11650 像素，换算到 30°N 地面约 96 km
const p1 = T.mapWorld(120.0, 30.18, 14), p2 = T.mapWorld(121.0, 30.18, 14);
const pxPerDeg = p2.x - p1.x;
ok(Math.abs(pxPerDeg - 256 * Math.pow(2, 14) / 360) < 1, 'z=14 时 1 经度应约 11650 像素', pxPerDeg.toFixed(1));
const mPerPx = 156543.03392 * Math.cos(30.18 * Math.PI / 180) / Math.pow(2, 14);
const kmPerDeg = pxPerDeg * mPerPx / 1000;
ok(Math.abs(kmPerDeg - 96) < 3, '1 经度在 30°N 应约 96 km（投影比例没搞错）', kmPerDeg.toFixed(1));

/* ---------------- 2. 视野 ---------------- */
console.log('[2] 初始视野');
const pts = T.POINTS.map(p => ({ lng: p.lng, lat: p.lat }));
const fit = T.mapFitView(900, 460, pts);
ok(fit.z >= 3 && fit.z <= 17, '缩放级别应在 3–17 之间', fit.z);
{
  // 用 fit 出来的视图重算，所有点都应落在画布内
  const w = 900, h = 460;
  const c = T.mapWorld(fit.lng, fit.lat, fit.z);
  const left = c.x - w / 2, top = c.y - h / 2;
  const out = pts.filter(p => {
    const q = T.mapWorld(p.lng, p.lat, fit.z);
    return q.x - left < 0 || q.x - left > w || q.y - top < 0 || q.y - top > h;
  });
  ok(out.length === 0, 'fit 之后所有点位都应落在画布内，越界 ' + out.length + ' 个', JSON.stringify(out.slice(0, 2)));
}
{
  const one = T.mapFitView(900, 460, [{ lng: 120.264, lat: 30.183 }]);
  ok(one.z <= 15, '只有一个点位时不该怼到 17 级（看不到周边路网）', one.z);
  ok(Math.abs(one.lng - 120.264) < 1e-9 && Math.abs(one.lat - 30.183) < 1e-9, '单点时应居中在该点上', JSON.stringify(one));
}
ok(T.mapFitView(900, 460, []).z <= 13, '没有点位时给到城市级视野', T.mapFitView(900, 460, []).z);

/* ---------------- 3. 地图容器 ---------------- */
console.log('[3] 地图容器结构');
const mapHtml = T.mapHTML(T.POINTS, { points: true, marks: true });
ok(mapHtml.indexOf('data-map=') > -1, '容器应带 data-map 数据属性');
ok(mapHtml.indexOf('map-tiles') > -1, '应有瓦片层');
ok(mapHtml.indexOf('map-svg') > -1, '应有标记层（SVG）');
ok(mapHtml.indexOf('data-act="mapZoom"') > -1, '应有 +/− 缩放按钮');
ok(mapHtml.indexOf('data-act="mapFit"') > -1, '应有复位按钮');
ok(mapHtml.indexOf('data-act="mapBase"') > -1 && mapHtml.indexOf('data-v="sat"') > -1, '应有标准 / 卫星底图切换');
ok(mapHtml.indexOf('data-layer="points"') > -1 && mapHtml.indexOf('data-layer="marks"') > -1, '应保留图层勾选');
ok(mapHtml.indexOf('map-legend') > -1, '应有图例');
ok(mapHtml.indexOf('undefined') === -1, '结构里不该出现 undefined', mapHtml.slice(0, 200));
ok(mapHtml.indexOf('GCJ-02') > -1, '要标明坐标系（与点位一致才不飘）');

// 数据属性必须能被 JSON.parse 还原（esc 转义后 dataset 会自动解码）
const raw = mapHtml.match(/data-map="([^"]*)"/)[1]
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const data = JSON.parse(raw);
ok(data.pts.length === T.POINTS.length, '点位应全部进地图', data.pts.length + '/' + T.POINTS.length);
ok(data.mks.length === T.MARKS.length, '标注应全部进地图', data.mks.length);
ok(data.pts.every(p => p.id && p.n && isFinite(p.lng) && isFinite(p.lat)), '每个点位都要有 id/名称/经纬度');
ok(typeof data.sel === 'string' && data.sel.length > 0, '要带上当前选中的点位');

const onlyPoints = JSON.parse(T.mapHTML(T.POINTS, { points: true, marks: false }).match(/data-map="([^"]*)"/)[1]
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
ok(onlyPoints.mks.length === 0, '关掉标注图层后数据里不该还有标注', onlyPoints.mks.length);
ok(onlyPoints.pts.length === T.POINTS.length, '关掉标注不该影响点位');

const noPoints = JSON.parse(T.mapHTML(T.POINTS, { points: false, marks: true }).match(/data-map="([^"]*)"/)[1]
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
ok(noPoints.pts.length === 0, '关掉点位图层后数据里不该还有点位', noPoints.pts.length);

/* ---------------- 3b. 标记图形：水滴针 / 选中红旗 ---------------- */
console.log('[3b] 标记图形');
function mapEl(data) {
  const svg = makeEl(), tiles = makeEl(), zl = makeEl(), fail = makeEl();
  svg.setAttribute = function (k, v) { this['attr_' + k] = v; };
  return {
    dataset: { map: JSON.stringify(data) },
    clientWidth: 1000, clientHeight: 700,
    _svg: svg, _tiles: tiles,
    querySelector(sel) {
      if (sel === '.map-svg') return svg;
      if (sel === '.map-tiles') return tiles;
      if (sel === '.zl') return zl;
      if (sel === '.map-fail') return fail;
      return makeEl();
    },
    querySelectorAll() { return []; }
  };
}
{
  const sel = T.POINTS[1].id;
  T.S.f.mapView = null;
  T.S.selPoint = sel;
  const el = mapEl({
    pts: T.POINTS.map(p => ({ id: p.id, n: p.name, lng: p.lng, lat: p.lat, s: p.stage })),
    mks: T.MARKS.map(m => ({ id: m.id, n: m.name, lng: m.lng, lat: m.lat, t: m.type })),
    sel: sel
  });
  T.mapRender(el);
  const svgHtml = el._svg.innerHTML;
  ok(svgHtml.indexOf('class="mk-flag"') > -1, '选中的点位应是小旗子（mk-flag）', svgHtml.slice(0, 160));
  ok(svgHtml.indexOf('#E23B3B') > -1, '旗面要用醒目的红（#E23B3B）');
  ok((svgHtml.match(/class="mk-pin"/g) || []).length > 0, '视口内其余点位要用水滴针（mk-pin）',
    (svgHtml.match(/class="mk-pin"/g) || []).length);
  ok(svgHtml.indexOf('translate(') > -1, '水滴针以 translate 定位到点位坐标');
  // 每个绘制出来的标记（点位针 / 旗子 / 标注）都必须带透明命中区，否则小图标很难点中
  const drawn = (svgHtml.match(/class="mk-pin"/g) || []).length + (svgHtml.match(/class="mk-flag"/g) || []).length;
  const hits = (svgHtml.match(/class="mk-hit"/g) || []).length;
  ok(hits === drawn, '每个标记都要有透明命中区', hits + ' vs ' + drawn);
  ok(svgHtml.indexOf('mk-flag-lab') > -1, '选中点位名称要出深色气泡，而不是贴着点的小字');
  const flagIdx = svgHtml.indexOf('class="mk-flag"');
  const lastPin = svgHtml.lastIndexOf('class="mk-pin"');
  ok(lastPin < flagIdx, '选中的旗子要最后绘制（压在最上层，不被其他点盖住）', lastPin + ' vs ' + flagIdx);
  ok(el._svg.attr_viewBox === '0 0 1000 700', 'viewBox 应与画布尺寸一致', el._svg.attr_viewBox);
  ok(el._tiles.innerHTML.indexOf('is.autonavi.com') > -1, '瓦片层应加载高德底图');
}

/* ---------------- 3c. 站点搜索下拉 ---------------- */
console.log('[3c] 站点搜索 + 下拉');
{
  const html2 = T.planPicker(T.POINTS);
  ok(html2.indexOf('id="planKw"') > -1, '顶部要有站点搜索框');
  ok(html2.indexOf('data-act="planPickToggle"') > -1, '要有下拉开关');
  ok(html2.indexOf('pp-drop') > -1, '要有候选列表容器');
  ok(html2.indexOf('undefined') === -1, '选择器里不该出现 undefined');
}
{
  const all = T.planPickRows('');
  ok((all.match(/class="pp-i/g) || []).length === T.POINTS.length, '空关键词应列出全部点位',
    (all.match(/class="pp-i/g) || []).length + '/' + T.POINTS.length);
  const hit = T.planPickRows('金城');
  ok(hit.indexOf('pp-i') > -1 && hit.indexOf('金城') > -1, '按名称关键词能搜到点位', hit.slice(0, 160));
  ok((hit.match(/class="pp-i/g) || []).length < T.POINTS.length, '关键词应真的过滤掉不匹配项');
  const byCode = T.planPickRows(T.POINTS[0].code);
  ok(byCode.indexOf(T.POINTS[0].name) > -1, '按编号也能搜到');
  const none = T.planPickRows('不存在的站点XYZ');
  ok(none.indexOf('pp-empty') > -1 && none.indexOf('没有匹配') > -1, '搜不到要给空态提示', none.slice(0, 120));
  const evil = T.planPickRows('<img src=x onerror=alert(1)>');
  ok(evil.indexOf('<img src=x') === -1, '搜索关键词必须转义后再回显', evil.slice(0, 160));
  const cur = T.planPickRows('');
  ok(cur.indexOf('<em>当前</em>') > -1, '当前评估的站点要标出来');
}
{
  // 阶段筛选要同步收敛候选池
  T.S.f.planStage = '启用';
  const en = T.planPickRows('');
  const want = T.POINTS.filter(p => p.stage === '启用').length;
  ok((en.match(/class="pp-i/g) || []).length === want, '候选池应跟随阶段筛选', (en.match(/class="pp-i/g) || []).length + '/' + want);
  T.S.f.planStage = '全部';
}

/* ---------------- 4. 现场照片展开条 ---------------- */
console.log('[4] 现场照片展开条');
const base = { id: 'PT1', code: 'XJ-1', name: '测试点', photos: [] };
const withPic = Object.assign({}, base, {
  photos: [
    { cat: 'site', label: '现场', time: '2026-11-27 10:00', place: '萧山' , url: '/api/photos/PIC-0001' },
    { cat: 'around', label: '周边', time: '2026-11-27 10:01', place: '萧山', url: 'wxfile://tmp_a.jpg' },
    { cat: 'power', label: '供电', time: '2026-11-27 10:02', place: '萧山', url: '' }
  ]
});
const strip = T.planPhotoStrip(withPic);
ok(strip.indexOf('plan-photos') > -1, '应产出照片条容器');
ok(strip.indexOf('<img') > -1 && strip.indexOf('/api/photos/PIC-0001') > -1, '已上传的照片要出真实 img', strip.slice(0, 160));
ok(strip.indexOf('data-act="zoomPhoto"') > -1, '照片要能点开看原图');
ok(strip.indexOf('未上传') > -1, '本机临时路径要标「未上传」而不是空着', strip.slice(0, 300));
ok((strip.match(/class="pp miss"/g) || []).length === 2, '死链与空图都应是占位块（共 2 个）', strip);

const emptyStrip = T.planPhotoStrip(base);
ok((emptyStrip.match(/class="pp miss"/g) || []).length === 3, '一张都没有时三类全占位', emptyStrip);
ok(emptyStrip.indexOf('<img') === -1, '没有图就不该出现 img');
ok(emptyStrip.indexOf('未上报') > -1, '缺类应写「未上报」', emptyStrip);

const crashFree = (() => { try { T.planPhotoStrip({ id: 'x' }); T.planPhotoStrip({ photos: null }); return ''; } catch (e) { return e.message; } })();
ok(crashFree === '', '缺 photos 字段不应抛异常', crashFree);

/* ---------------- 5. 数据安全 ---------------- */
console.log('[5] 渲染安全');
const evil = Object.assign({}, base, {
  photos: [{ cat: 'site', label: '<img src=x onerror=alert(1)>', time: '2026-11-27', place: '"><script>x', url: '/api/photos/PIC-0002' }]
});
const evilHtml = T.planPhotoStrip(evil);
ok(evilHtml.indexOf('<script>') === -1 && evilHtml.indexOf('onerror=alert') === -1, '照片标题与地名必须转义', evilHtml.slice(0, 200));

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail === 0 ? 0 : 1);
