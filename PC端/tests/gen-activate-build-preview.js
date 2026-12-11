'use strict';
/**
 * 生成「启用与租赁 · 待建站」版式预览
 * 运行：node tests/gen-activate-build-preview.js
 * 产物：PC端/预览-建站并启用.html
 *
 * 复现线上真实状态：点位已验收合格（acceptedAt 有值），但站点表是空的——
 * 修复前这里就是一整屏「暂无数据」，修复后应出现「待建站」区块与「建站并启用」。
 */
const fs = require('fs');
const path = require('path');

const FILE = path.resolve(__dirname, '../index.html');
const OUT = path.resolve(__dirname, '../预览-建站并启用.html');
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
  '  p.id="PT007"; p.code="XJ-2026-0007"; p.name="上城区彭埠街道云峰家园 2 号";' +
  '  p.address="上城区彭埠街道云峰家园 2 号东侧"; p.county="上城区";' +
  '  p.stage="验收"; p.plan="建设"; p.received=true;' +
  '  p.acceptedAt="2026-12-02 11:40"; p.acceptedBy="Admin"; p.acceptedRound=1; p.stationId="";' +
  '  p.logs=[];' +
  '  POINTS.length=0; POINTS.push(p);' +
  // 第二个已合格点位：这条是「已建档站点」的对照，从待建站里消失
  '  var q=JSON.parse(JSON.stringify(p));' +
  '  q.id="PT004"; q.code="XJ-2026-0004"; q.name="余杭区仓前街道文一西路站点";' +
  '  q.county="余杭区"; q.acceptedAt="2026-11-30 18:21"; q.stationId="ST01"; POINTS.push(q);' +
  '  STATIONS.length=0; CABINETS.length=0;' +
  '  STATIONS.push({id:"ST01",code:"ST-YH-001",name:q.name,county:"余杭区",partnerId:q.partnerId,' +
  '    address:q.address,lng:q.lng,lat:q.lat,N:2,state:"已启用",opened:"2026-11-30",pointId:q.id,rentable:2,rented:1});' +
  '  CABINETS.push({id:"CB01",code:"ST-YH-001-C1",stationId:"ST01",state:"已租",tenantId:"",tenant:"极兔速递",contract:"HT-2026-011"});' +
  '  CABINETS.push({id:"CB02",code:"ST-YH-001-C2",stationId:"ST01",state:"可租赁",tenantId:"",tenant:"",contract:""});' +
  '  ACCEPT.length=0;' +
  '  ACCEPT.push({id:"AC-1",pointId:p.id,who:"Admin",at:"2026-12-02 11:40",result:"合格",items:"柜位/供电/现场三项齐备",round:1});' +
  '  S.f.actSel=p.id;' +
  '  S.route="activate"; S.tabs.activate="station";' +
  '  S.pages=[{route:"build",scroll:0},{route:"activate",scroll:0}];' +
  '  render();' +
  '},900);' +
  '</script></body>');

fs.writeFileSync(OUT, html, 'utf8');
console.log('已生成 ' + path.relative(process.cwd(), OUT));
