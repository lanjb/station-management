'use strict';
/**
 * 生成「验收合格 · 待启用」版式预览（跳过登录门禁 + 造一个已判定合格的点位）
 * 运行：node tests/gen-accept-status-preview.js
 * 产物：PC端/预览-验收合格.html
 */
const fs = require('fs');
const path = require('path');

const FILE = path.resolve(__dirname, '../index.html');
const OUT = path.resolve(__dirname, '../预览-验收合格.html');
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
  '  p.id="PT-PASS"; p.code="XJ-2026-0005"; p.name="上城区丁桥春华公园（建塘路东）";' +
  '  p.address="上城区丁桥春华公园东门"; p.stage="验收"; p.plan="建设"; p.archive="";' +
  '  p.received=true; p.logs=[]; p.hold=null;' +
  '  p.judges=[{who:"Admin",at:"2026-11-29 10:00",result:"建设",archive:"",basis:"预览"}];' +
  '  p.photos=[{cat:"site",label:"点位全景",time:"2026-11-26 10:12",place:p.address,tint:"",url:""},' +
  '    {cat:"build",label:"柜位照片",time:"2026-11-30 16:20",place:p.address,tint:"",url:""},' +
  '    {cat:"build",label:"供电照片",time:"2026-11-30 16:21",place:p.address,tint:"",url:""},' +
  '    {cat:"build",label:"现场照片",time:"2026-11-30 16:22",place:p.address,tint:"",url:""}];' +
  '  p.buildInfo={at:"2026-11-30 16:20",by:"张伟",meterReading:128.6,meterNo:"M-2026-0517",deviceCount:2,deviceNos:"G01、G02",note:"按图施工，柜位抬高 20cm"};' +
  '  p.acceptedAt="2026-11-30 18:21"; p.acceptedBy="Admin"; p.acceptedRound=1;' +
  '  POINTS.push(p);' +
  '  SCHEMES.push({id:"SC-PASS",pointId:p.id,ver:"V1.0",cabinets:2,power:"380V 60kW",spec:"按图施工，柜位抬高 20cm",issuedAt:"2026-11-29 11:00",files:[]});' +
  '  Object.keys(BUILDS).forEach(function(k){delete BUILDS[k];});' +
  '  BUILDS[p.id]={pointId:p.id,started:"2026-11-28",finished:"2026-11-30",submittedAt:"2026-11-30 16:22",photos:3,powerOk:true,note:"按图施工，柜位抬高 20cm",meterReading:128.6,meterNo:"M-2026-0517",deviceCount:2,deviceNos:"G01、G02"};' +
  '  ACCEPT.length=0;' +
  '  ACCEPT.push({id:"AC01",pointId:p.id,who:"Admin",at:"2026-11-30 18:21",result:"合格",items:"柜位安装 / 供电接入 / 接地 / 标识 / 现场清洁均符合要求",round:1});' +
  '  S.f.buildSel=p.id;' +
  '  S.route="build";' +
  '  S.pages=[{route:"dash",scroll:0},{route:"build",scroll:0}];' +
  '  render();' +
  '},260);' +
  '</script></body>');

fs.writeFileSync(OUT, html, 'utf8');
console.log('已生成 ' + path.relative(process.cwd(), OUT));
