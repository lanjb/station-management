'use strict';
/**
 * 生成「资料核对（同屏对照）」版式预览
 * 运行：node tests/gen-build-compare-preview.js
 * 产物：PC端/预览-资料核对.html
 *
 * 预览数据照抄线上 XJ-2026-0007 的真实形态：方案 V1.0（2 柜位 / 容量20kw / 不要做基座）、
 * 现场 3 张、完工 4 张、电表首读 10 kWh、柜体 01。
 * 照片用内联 SVG 占位，避免预览时去线上取图（无 token 会 403）。
 */
const fs = require('fs');
const path = require('path');

const FILE = path.resolve(__dirname, '../index.html');
const OUT = path.resolve(__dirname, '../预览-资料核对.html');
let html = fs.readFileSync(FILE, 'utf8');

const gate = "  if (!API.token) { showLogin(''); return; }";
if (html.indexOf(gate) === -1) {
  console.error('未找到登录门禁代码，页面结构可能已变，请检查后再生成预览');
  process.exit(1);
}
html = html.replace(gate, '  return; /* 预览版：跳过登录门禁，直接用内置数据渲染 */');

/** 占位图：不同底色区分现场/完工，带一行说明字 */
function ph(text, bg) {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240">' +
    '<rect width="320" height="240" fill="' + bg + '"/>' +
    '<text x="160" y="128" font-size="22" fill="#ffffff" text-anchor="middle" font-family="sans-serif">' + text + '</text></svg>';
  return 'data:image/svg+xml;base64,' + Buffer.from(svg, 'utf8').toString('base64');
}
const SITE = i => ph('现场照片 ' + i, '#7FA3C4');
const DONE = i => ph('完工照片 ' + i, '#5E9C7E');

html = html.replace('</body>', '<script>' +
  'var st=document.createElement("style");' +
  'st.textContent="*{transition:none!important;animation:none!important}";' +
  'document.head.appendChild(st);' +
  'setTimeout(function(){' +
  '  hideLogin();' +
  '  var base=POINTS[0]; if(!base) return;' +
  '  var p=JSON.parse(JSON.stringify(base));' +
  '  p.id="PT-CMP"; p.code="XJ-2026-0007"; p.name="上城区九堡镇格畈家园(聚源动力北)";' +
  '  p.address="上城区九堡镇格畈家园北门"; p.stage="验收"; p.plan="建设"; p.archive="";' +
  '  p.received=true; p.logs=[];' +
  '  p.judges=[{who:"Admin",at:"2026-12-02 10:40",result:"建设",archive:"",basis:"现场人流与供电条件满足"}];' +
  '  p.photos=[' +
  '    {cat:"site",label:"现场照片",time:"2026-12-02 09:12",place:"格畈家园北门",url:"' + SITE(1) + '"},' +
  '    {cat:"around",label:"周边照片",time:"2026-12-02 09:13",place:"格畈家园北门",url:"' + SITE(2) + '"},' +
  '    {cat:"power",label:"供电照片",time:"2026-12-02 09:14",place:"配电间",url:"' + SITE(3) + '"},' +
  '    {cat:"build",label:"柜位照片",time:"2026-12-02 11:05",place:"现场",url:"' + DONE(1) + '"},' +
  '    {cat:"build",label:"供电照片",time:"2026-12-02 11:06",place:"现场",url:"' + DONE(2) + '"},' +
  '    {cat:"build",label:"现场照片",time:"2026-12-02 11:07",place:"现场",url:"' + DONE(3) + '"},' +
  '    {cat:"build",label:"电表照片",time:"2026-12-02 11:08",place:"现场",url:"' + DONE(4) + '"}];' +
  '  POINTS.push(p);' +
  '  SCHEMES.push({id:"SC-CMP",pointId:p.id,ver:"V1.0",cabinets:2,power:"容量20kw",' +
  '    spec:"不要做基座，柜体直接落地固定",issuedAt:"2026-12-02 11:06",issuedBy:"Admin",' +
  '    files:[{id:"ATT-P",name:"柜位布置图.png",mime:"image/png",size:47409,url:"' + DONE('布置图') + '"}]});' +
  '  Object.keys(BUILDS).forEach(function(k){delete BUILDS[k];});' +
  '  BUILDS[p.id]={pointId:p.id,started:"2026-12-02",finished:"2026-12-02",submittedAt:"2026-12-02 11:10",' +
  '    photos:4,powerOk:true,note:"很好",meterReading:10,meterNo:"0001",deviceCount:2,deviceNos:"01",by:"Admin"};' +
  '  ACCEPT.length=0;' +
  '  ACCEPT.push({id:"AC-CMP",pointId:p.id,who:"—",at:"2026-12-02 11:12",result:"待判定",items:"资料已收，待平台判定",round:1});' +
  '  S.f.buildSel=p.id;' +
  '  S.route="build";' +
  '  S.pages=[{route:"dash",scroll:0},{route:"build",scroll:0}];' +
  '  render();' +
  '},900);' +
  '</script></body>');

fs.writeFileSync(OUT, html, 'utf8');
console.log('已生成 ' + path.relative(process.cwd(), OUT));
