'use strict';
/**
 * 生成「详情面板」静态预览页（无需浏览器即可产出，用来看版式）
 * 运行：node tests/gen-preview.js
 * 产物：PC端/预览-详情面板.html
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = path.resolve(__dirname, '../index.html');
const html = fs.readFileSync(FILE, 'utf8');
const styleBlock = html.match(/<style>[\s\S]*?<\/style>/)[0];
const scriptCode = html.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/\/\* 启动 \*\/[\s\S]*$/, '');

function makeEl() {
  return {
    innerHTML: '', textContent: '', value: '', scrollTop: 0, style: {}, dataset: {}, children: [], onclick: null,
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

const code = scriptCode + '\n;globalThis.__T = { POINTS, STATIONS, openPanel, showPointPanel, showStationPanel };';
vm.runInThisContext(code, { filename: 'pc-inline.js' });
const T = globalThis.__T;

function grab(fn, arg) {
  fn(arg);
  const root = cache['#drawerRoot'];
  const node = root.children[root.children.length - 1];
  return node ? node.innerHTML : '';
}

// 选一个资料齐备的点位 + 一个已启用站点，展示最完整的形态
const point = T.POINTS.find(p => !(p.incomplete && p.incomplete.length) && p.photos.length >= 3) || T.POINTS[0];
const station = T.STATIONS.find(s => s.state === '已启用') || T.STATIONS[0];
const panels = {
  point: grab(T.showPointPanel, point.id),
  station: grab(T.showStationPanel, station.id)
};

const bgRows = [
  ['XJ-2026-0018', '萧山区建国路南路 18 号', '萧山区', '杭州巧储', '三类齐备', '已接收'],
  ['XJ-2026-0019', '新塘街道塘绍路口', '萧山区', '杭州巧储', '三类齐备', '已接收'],
  ['XJ-2026-0020', '新塘街道金汇中心', '萧山区', '杭州巧储', '三类齐备', '待接收'],
  ['XJ-2026-0021', '瓜沥镇政府北门停车区', '萧山区', '杭州巧储', '三类齐备', '已接收'],
  ['YH-2026-0022', '未来科技城海创园南门', '余杭区', '杭州巧储', '三类齐备', '待接收']
].map(r => '<tr>' + r.map((c, i) => '<td' + (i === 0 ? ' class="num b"' : '') + '>' + c + '</td>').join('') +
  '<td><span class="link-btn">详情</span></td></tr>').join('');

const page = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>详情侧滑面板 · 版式预览</title>
${styleBlock}
<style>
  body.pv { background: #EEF2F7; overflow: hidden; height: 100vh; }
  .pv-wrap { padding: 18px 22px; }
  .pv-bar { display: flex; align-items: center; gap: 8px; margin-bottom: 14px; }
  .pv-bar .t { font-size: 15px; font-weight: 600; margin-right: 8px; }
  .pv-bar button {
    border: 1px solid var(--line); background: #fff; border-radius: 8px; padding: 6px 14px;
    font-size: 13px; cursor: pointer; color: var(--ink-2);
  }
  .pv-bar button.on { background: var(--pri); border-color: var(--pri); color: #fff; }
  .pv-table { background: #fff; border-radius: 12px; overflow: hidden; box-shadow: 0 1px 2px rgba(16,36,60,.06); }
  .pv-table table { width: 100%; border-collapse: collapse; font-size: 13px; }
  .pv-table th { text-align: left; padding: 10px 14px; background: #F7F9FC; color: var(--ink-3); font-weight: 500; font-size: 12.5px; border-bottom: 1px solid var(--line); }
  .pv-table td { padding: 11px 14px; border-bottom: 1px solid var(--line-2); }
  .pv-note { margin-top: 12px; font-size: 12.5px; color: var(--ink-3); }
  #stage .panel { transform: none; }
</style>
</head>
<body class="pv">
  <div class="pv-wrap">
    <div class="pv-bar">
      <span class="t">详情侧滑面板</span>
      <button class="on" data-k="point">点位详情</button>
      <button data-k="station">站点详情</button>
    </div>
    <div class="pv-table"><table>
      <thead><tr><th>点位编号</th><th>点位名称 / 地址</th><th>区县</th><th>合作方</th><th>资料</th><th>接收</th><th>操作</th></tr></thead>
      <tbody>${bgRows}</tbody>
    </table></div>
    <div class="pv-note">底色为列表页示意；点击「点位详情 / 站点详情」切换面板内容，版式与系统内点击「详情」后从右侧滑出的一致。</div>
  </div>
  <div class="mask on"></div>
  <div id="stage"></div>
<script>
  var PANELS = ${JSON.stringify(panels)};
  var stage = document.getElementById('stage');
  function show(k) {
    stage.innerHTML = '<div class="panel on">' + PANELS[k] + '</div>';
    document.querySelectorAll('.pv-bar button').forEach(function (b) {
      b.classList.toggle('on', b.dataset.k === k);
    });
  }
  document.querySelectorAll('.pv-bar button').forEach(function (b) {
    b.onclick = function () { show(b.dataset.k); };
  });
  show('point');
</script>
</body>
</html>`;

const out = path.resolve(__dirname, '../预览-详情面板.html');
fs.writeFileSync(out, page, 'utf8');
console.log('已生成预览：' + out + '（' + Math.round(page.length / 1024) + ' KB）');
