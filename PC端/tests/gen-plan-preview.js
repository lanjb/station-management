'use strict';
/**
 * 生成「规划工作台」版式预览（跳过登录门禁，直接渲染 plan 页）
 * 运行：node tests/gen-plan-preview.js
 * 产物：PC端/预览-规划工作台.html
 */
const fs = require('fs');
const path = require('path');

const FILE = path.resolve(__dirname, '../index.html');
const OUT = path.resolve(__dirname, '../预览-规划工作台.html');
let html = fs.readFileSync(FILE, 'utf8');

const gate = "  if (!API.token) { showLogin(''); return; }";
if (html.indexOf(gate) === -1) {
  console.error('未找到登录门禁代码，页面结构可能已变，请检查后再生成预览');
  process.exit(1);
}
html = html.replace(gate, '  return; /* 预览版：跳过登录门禁，直接用内置数据渲染 */');

// ?fit=1 时自动点一次「复位」，方便截全景（看未选中点位的针形标记）
// ?zoom=15 时自动点 N 次放大，看选址常用级别的标记细节
html = html.replace('</body>', '<script>' +
  'if(location.search.indexOf("fit")>-1){' +
  'setTimeout(function(){var b=document.querySelector(\'[data-act="mapFit"]\');if(b)b.click();},900);}' +
  'var zm=location.search.match(/zoom=(\\d+)/);' +
  'if(zm){setTimeout(function(){var n=Math.max(0,(+zm[1])-13);' +
  'for(var i=0;i<n;i++){var b=document.querySelector(\'[data-act="mapZoom"][data-d="1"]\');if(b)b.click();}},900);}' +
  'if(location.search.indexOf("drop")>-1){setTimeout(function(){' +
  'S.f.planPickOpen=true;if(location.search.indexOf("kw")>-1)S.f.planKw="金城";render();},800);}' +
  '</script></body>');

fs.writeFileSync(OUT, html, 'utf8');
console.log('已生成 ' + path.relative(process.cwd(), OUT));
