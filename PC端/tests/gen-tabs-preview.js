'use strict';
/**
 * 生成「顶部多页签」版式预览（跳过登录门禁 + 预置多个已打开页签）
 * 运行：node tests/gen-tabs-preview.js
 * 产物：PC端/预览-多页签.html
 */
const fs = require('fs');
const path = require('path');

const FILE = path.resolve(__dirname, '../index.html');
const OUT = path.resolve(__dirname, '../预览-多页签.html');
let html = fs.readFileSync(FILE, 'utf8');

const gate = "  if (!API.token) { showLogin(''); return; }";
if (html.indexOf(gate) === -1) {
  console.error('未找到登录门禁代码，页面结构可能已变，请检查后再生成预览');
  process.exit(1);
}
html = html.replace(gate, '  return; /* 预览版：跳过登录门禁，直接用内置数据渲染 */');

// 预置 5 个页签，当前停在「建设与验收」，用来展示「左侧点一下就多一个页签」的效果
html = html.replace('</body>', '<script>' +
  '/* 预览：headless 截图不推进 transition，先关掉动画 */' +
  'var st=document.createElement("style");' +
  'st.textContent="*{transition:none!important;animation:none!important}";' +
  'document.head.appendChild(st);' +
  'setTimeout(function(){' +
  '  hideLogin();' +
  '  S.pages=[{route:"dash",scroll:0},{route:"plan",scroll:0},{route:"scheme",scroll:0},{route:"build",scroll:0}];' +
  '  S.route="build";' +
  '  var pt=POINTS.filter(function(p){return p.stage==="验收";})[0]||POINTS[0]||{};' +
  '  if(pt.id)S.selPoint=pt.id;' +
  '  render();' +
  '  var zm=location.search.match(/tabs=(\\d+)/);' +
  '  if(zm){var all=["dash","plan","scheme","build","bill","intake","ops"];' +
  '    S.pages=all.slice(0,Math.min(all.length,+zm[1])).map(function(r){return {route:r,scroll:0};});render();}' +
  '},260);' +
  '</script></body>');

fs.writeFileSync(OUT, html, 'utf8');
console.log('已生成 ' + path.relative(process.cwd(), OUT));
