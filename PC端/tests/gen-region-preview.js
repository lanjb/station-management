'use strict';
/**
 * 生成「区域管理」静态预览
 * 运行：node tests/gen-region-preview.js
 *
 * 做法：抽出 index.html 的 <style>，在 vm 里执行页面脚本拿到 page_region() 的真实 HTML，
 * 再套上应用同款外壳（侧栏导航 + 内容区）。不连后端，因此数据是内置演示数据。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.resolve(__dirname, '../index.html');
const OUT = path.resolve(__dirname, '../预览-区域管理.html');
const html = fs.readFileSync(SRC, 'utf8');
const style = (html.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || '';
const code = html.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/\/\* 启动 \*\/[\s\S]*$/, '');

/* ---- 极简 DOM 桩：只为让页面函数能跑起来 ---- */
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
  querySelector: s => cached(s), getElementById: id => cached('#' + id),
  createElement: () => makeEl(), addEventListener() {}, body: { dataset: {} }, hidden: false
};
global.window = { addEventListener() {}, scrollTo() {} };
global.location = { hash: '', protocol: 'http:', search: '', href: 'http://x/' };
try { Object.defineProperty(global, 'navigator', { value: { userAgent: 'node' }, configurable: true }); } catch (e) {}
global.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve({ ok: false }) });
global.setTimeout = fn => { try { fn && fn(); } catch (e) {} return 0; };

vm.runInThisContext(code + '\n;globalThis.__T = { page_region, PAGES, COUNTIES, setIdentity };', { filename: 'pc-inline.js' });
const T = globalThis.__T;

T.setIdentity('U01');
const body = T.page_region();

const navHtml = T.PAGES.map(g => {
  const items = g.items.map(i => {
    const on = i.id === 'region' ? ' on' : '';
    const badge = i.id === 'region' ? '<span class="badge">' + T.COUNTIES.filter(c => !c.partnerId).length + '</span>' : '';
    return '<div class="nav-item' + on + '"><span>' + i.t + '</span>' + badge + '</div>';
  }).join('');
  return '<div class="nav-group">' + g.group + '</div>' + items;
}).join('');

const out = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>区域管理 · 预览</title>
<style>${style}
/* 预览用：静态页面里去掉交互依赖，只保留视觉 */
body{overflow:auto}
.nav-item{cursor:default}
.pv-tip{position:fixed;right:18px;top:18px;z-index:50;max-width:300px;background:#fff;border:1px solid #E6EDF6;
  border-radius:12px;padding:12px 14px;font-size:12px;color:#5A6779;line-height:1.85;box-shadow:0 10px 30px rgba(21,101,192,.12)}
.pv-tip b{color:#16233A}
</style>
</head>
<body>
<div class="app">
  <aside class="side">
    <div class="brand">
      <div class="brand-mark">换</div>
      <div>
        <div class="brand-t">换电站管理平台</div>
        <div class="brand-s">PC 端 · 运营与结算</div>
      </div>
    </div>
    <nav class="nav">${navHtml}</nav>
    <div class="side-foot">静态预览 · 内置演示数据<br />未连接统一数据库</div>
  </aside>
  <div class="main">
    <div class="top"><div class="crumb">换电站管理 <span class="dim">/</span> <b>区域管理</b></div></div>
    <div class="view">${body}</div>
  </div>
</div>
<div class="pv-tip">
  <b>这是静态预览</b><br />
  数据为内置演示数据（3 个区县），按钮不可点击。<br />
  真实交互（新增 / 划转 / 删除）请在平台上用管理员账号操作。
</div>
</body>
</html>
`;

fs.writeFileSync(OUT, out, 'utf8');
console.log('已生成 ' + OUT + '（' + Math.round(out.length / 1024) + ' KB）');
