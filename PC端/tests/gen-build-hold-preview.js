'use strict';
/**
 * 生成「站点已挂起」版式预览（跳过登录门禁 + 给首个建设点位挂起）
 * 运行：node tests/gen-build-hold-preview.js
 * 产物：PC端/预览-站点挂起.html
 */
const fs = require('fs');
const path = require('path');

const FILE = path.resolve(__dirname, '../index.html');
const OUT = path.resolve(__dirname, '../预览-站点挂起.html');
let html = fs.readFileSync(FILE, 'utf8');

const gate = "  if (!API.token) { showLogin(''); return; }";
if (html.indexOf(gate) === -1) {
  console.error('未找到登录门禁代码，页面结构可能已变，请检查后再生成预览');
  process.exit(1);
}
html = html.replace(gate, '  return; /* 预览版：跳过登录门禁，直接用内置数据渲染 */');

html = html.replace('</body>', '<script>' +
  'var st=document.createElement("style");' +
  'st.textContent="*{transition:none!important;animation:none!important}";' +
  'document.head.appendChild(st);' +
  'setTimeout(function(){' +
  '  hideLogin();' +
  '  var base=POINTS[0]; if(!base) return;' +
  '  var p=JSON.parse(JSON.stringify(base));' +
  '  p.id="PT-HOLD"; p.code="XJ-2026-0005"; p.name="上城区丁桥春华公园（建塘路东）";' +
  '  p.address="上城区丁桥春华公园东门"; p.stage="建设"; p.plan="建设"; p.archive="";' +
  '  p.received=true; p.photos=[]; p.logs=[];' +
  '  p.judges=[{who:"Admin",at:"2026-11-29 10:00",result:"建设",archive:"",basis:"联调预览"}];' +
  '  p.hold={active:true,reason:"供电容量不足",note:"现场只有单相 220V，方案要求 380V 60kW，需先向供电所申请增容",at:"2026-11-30T16:20:00",by:"张伟"};' +
  '  POINTS.push(p);' +
  '  SCHEMES.push({id:"SC-HOLD",pointId:p.id,ver:"V1.0",cabinets:2,power:"380V 60kW",spec:"按图施工，柜位抬高 20cm",issuedAt:"2026-11-29 11:00",files:[]});' +
  '  Object.keys(BUILDS).forEach(function(k){delete BUILDS[k];});' +
  '  ACCEPT.length=0;' +
  '  S.f.buildSel=p.id;' +
  '  S.route="build";' +
  '  S.pages=[{route:"dash",scroll:0},{route:"build",scroll:0}];' +
  '  render();' +
  '},260);' +
  '</script></body>');

fs.writeFileSync(OUT, html, 'utf8');
console.log('已生成 ' + path.relative(process.cwd(), OUT));
