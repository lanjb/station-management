'use strict';
/**
 * 生成「合作方与人员」模块静态预览页（无需浏览器）
 * 运行：node tests/gen-partner-preview.js
 * 产物：PC端/预览-合作方模块.html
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

const code = scriptCode +
  '\n;globalThis.__T = { S, page_partner, showPartnerPanel, PARTNERS, USERS };';
vm.runInThisContext(code, { filename: 'pc-inline.js' });
const T = globalThis.__T;

// 三个 tab 各取一份渲染结果
T.S.tabs.partner = 'list';
const tabList = T.page_partner();
T.S.tabs.partner = 'staff';
const tabStaff = T.page_partner();
T.S.tabs.partner = 'rule';
const tabRule = T.page_partner();
T.S.tabs.partner = 'list';

// 合作方详情面板
T.showPartnerPanel('PA-01');
const root = cache['#drawerRoot'];
const panelHtml = root.children.length ? root.children[root.children.length - 1].innerHTML : '';

const page = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>合作方与人员 · 版式预览</title>
${styleBlock}
<style>
  body.pv { background: #EEF2F7; height: 100vh; overflow: hidden; }
  .pv-wrap { padding: 18px 22px; height: 100vh; overflow-y: auto; }
  .pv-bar { display: flex; align-items: center; gap: 8px; margin-bottom: 14px; }
  .pv-bar .t { font-size: 15px; font-weight: 600; margin-right: 8px; }
  .pv-bar button {
    border: 1px solid var(--line); background: #fff; border-radius: 8px; padding: 6px 14px;
    font-size: 13px; cursor: pointer; color: var(--ink-2); font-family: inherit;
  }
  .pv-bar button.on { background: var(--pri); border-color: var(--pri); color: #fff; }
  .pv-note { margin: 10px 0 16px; font-size: 12.5px; color: var(--ink-3); }
  #view .page-hd, #view .grid, #view .card { pointer-events: none; }
  #panelStage .panel { position: static; transform: none; width: 100%; max-width: none; height: auto; min-height: 520px; box-shadow: 0 8px 28px rgba(12,30,50,.14); border-radius: 14px; overflow: hidden; }
  #panelStage { margin-top: 18px; }
  .pv-sub { font-size: 13px; font-weight: 600; margin: 22px 0 8px; color: var(--ink-2); }
</style>
</head>
<body class="pv">
  <div class="pv-wrap">
    <div class="pv-bar">
      <span class="t">合作方与人员</span>
      <button class="on" data-k="list">合作方</button>
      <button data-k="staff">人员</button>
      <button data-k="rule">范围规则</button>
    </div>
    <div class="pv-note">按真实页面渲染的静态快照：顶部为统计卡与页签内容，下方为「合作方详情」侧滑面板（系统内点击「详情」从右侧滑出）。</div>
    <div id="view"></div>
    <div class="pv-sub">合作方详情面板（侧滑）</div>
    <div id="panelStage"></div>
  </div>
<script>
  var TABS = { list: ${JSON.stringify(tabList)}, staff: ${JSON.stringify(tabStaff)}, rule: ${JSON.stringify(tabRule)} };
  var view = document.getElementById('view');
  function show(k) {
    view.innerHTML = TABS[k];
    document.querySelectorAll('.pv-bar button').forEach(function (b) {
      b.classList.toggle('on', b.dataset.k === k);
    });
  }
  document.querySelectorAll('.pv-bar button').forEach(function (b) {
    b.onclick = function () { show(b.dataset.k); };
  });
  show('list');
  document.getElementById('panelStage').innerHTML = '<div class="panel on">' + ${JSON.stringify(panelHtml)} + '</div>';
</script>
</body>
</html>`;

const out = path.resolve(__dirname, '../预览-合作方模块.html');
fs.writeFileSync(out, page, 'utf8');
console.log('已生成预览：' + out + '（' + Math.round(page.length / 1024) + ' KB）');
