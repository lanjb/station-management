'use strict';
/**
 * 生成「现场备注」版式预览（列表摘要 + 详情面板），用来看效果，不参与断言
 * 运行：node tests/gen-remark-preview.js
 * 产物：PC端/预览-现场备注.html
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

const code = scriptCode + '\n;globalThis.__T = { POINTS, showPointPanel, pointDetail, page_intake };';
vm.runInThisContext(code, { filename: 'pc-inline.js' });
const T = globalThis.__T;

const withNote = T.POINTS.filter(p => p.remark);
const point = withNote[0] || T.POINTS[0];

const intakeHTML = T.page_intake();
T.showPointPanel(point.id);
const root = cache['#drawerRoot'];
const node = root.children[root.children.length - 1];
const panelHTML = node ? node.innerHTML : '';

const page = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>现场备注 · 版式预览</title>
${styleBlock}
<style>
  body.pv { background: #EEF2F7; }
  .pv-wrap { padding: 18px 22px 40px; }
  .pv-t { font-size: 14px; font-weight: 600; color: var(--ink); margin: 22px 0 10px; }
  .pv-t:first-child { margin-top: 0; }
  .pv-tip { font-size: 12.5px; color: var(--ink-3); margin-bottom: 10px; }
  .pv-frame { background: #fff; border-radius: 12px; box-shadow: 0 1px 2px rgba(16,36,60,.06); padding: 16px 18px; }
  .pv-panel .panel { position: static; transform: none; margin: 0 auto; width: 100%; max-width: 1080px; box-shadow: none; }
  .pv-panel .panel-bd { padding-top: 0; }
</style>
</head>
<body class="pv">
  <div class="pv-wrap">
    <div class="pv-t">① 初选点位接收 · 列表</div>
    <div class="pv-tip">地址下方多一行「现场备注：…」，单行省略；鼠标悬停看全文。点「详情」进右侧面板。</div>
    <div class="pv-frame">${intakeHTML}</div>

    <div class="pv-t">② 点位详情 · 现场备注</div>
    <div class="pv-tip">「点位地址」下方新增一行，按现场写的分行原样展示；没填则显示「现场未填写」，不留空白。</div>
    <div class="pv-frame pv-panel">${panelHTML}</div>
  </div>
</body>
</html>`;

const out = path.resolve(__dirname, '../预览-现场备注.html');
fs.writeFileSync(out, page);
console.log('已生成预览：' + out + '（' + Math.round(page.length / 1024) + ' KB，备注点位 ' + withNote.length + ' 条）');
