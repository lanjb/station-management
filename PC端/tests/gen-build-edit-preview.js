'use strict';
/**
 * 生成三处修订的版式预览（跳过登录门禁）
 * 运行：node tests/gen-build-edit-preview.js
 * 产物：PC端/预览-三处修订.html
 *
 * 用法：打开 ?view=plan | scheme | build
 *   plan   → 规划工作台：已下发建设的点位，结论与依据回填
 *   scheme → 建设方案列表：操作列有「编辑」
 *   build  → 建设与验收：资料链角标可点开照片与方案
 */
const fs = require('fs');
const path = require('path');

const FILE = path.resolve(__dirname, '../index.html');
const OUT = path.resolve(__dirname, '../预览-三处修订.html');
let html = fs.readFileSync(FILE, 'utf8');

const gate = "  if (!API.token) { showLogin(''); return; }";
if (html.indexOf(gate) === -1) {
  console.error('未找到登录门禁代码，页面结构可能已变，请检查后再生成预览');
  process.exit(1);
}
// 门禁换成直接 return：boot() 里的 render() 已经把页面画出来了，
// 继续往下走会去 API.pull()，那就变成「登录已过期」的错误页
html = html.replace(gate, '  return; /* 预览版：跳过登录门禁，直接用内置数据渲染 */');

/** 照片示意：三类现场照各一张，纯内联 SVG，不依赖网络 */
function shot(title, sub, tint) {
  const s = '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360">' +
    '<rect width="480" height="360" fill="' + tint + '"/>' +
    '<rect x="40" y="70" width="180" height="220" fill="#1565C0" opacity=".8"/>' +
    '<rect x="250" y="110" width="180" height="180" fill="#B9CEE6"/>' +
    '<text x="40" y="52" font-family="Microsoft YaHei,sans-serif" font-size="18" fill="#12283C">' + title + '</text>' +
    '<text x="40" y="320" font-family="Microsoft YaHei,sans-serif" font-size="12" fill="#42566B">' + sub + '</text></svg>';
  return 'data:image/svg+xml;base64,' + Buffer.from(s).toString('base64');
}

const P1 = shot('现场照片 · 待建位置', '建塘路东 · 2026-11-30 14:12', '#EAF3FB');
const P2 = shot('周边环境 · 沿街商铺', '丁桥春华公园东侧 · 2026-11-30 14:14', '#F3F7EC');
const P3 = shot('供电条件 · 配电房', '既有 380V 配电箱 · 距点位 28m', '#FDF3E3');

const seed = `
  var pt = POINTS.filter(function(x){ return x.plan === '建设'; })[0] || POINTS[0];
  pt.plan = '建设'; pt.stage = '建设'; pt.received = true;
  pt.judges = [{ who:'Admin', at:'2026-11-30 15:51', result:'建设', archive:'', basis:'两公里内无同类换电点位，外卖骑手密度高，沿街商业连续性强' }];
  pt.photos = [
    { cat:'site',   label:'现场照片', time:'2026-11-30 14:12', place:'建塘路东', url:${JSON.stringify(P1)} },
    { cat:'around', label:'周边环境', time:'2026-11-30 14:14', place:'春华公园东侧', url:${JSON.stringify(P2)} },
    { cat:'power',  label:'供电条件', time:'2026-11-30 14:16', place:'配电房', url:${JSON.stringify(P3)} }
  ];
  S.selPoint = pt.id;
  S.f.buildSel = pt.id;
  S.f.planDraft = null;
  // 保证该点位有一版方案，附件带实体（可回填到编辑抽屉）
  var demoFiles = [{ id:'ATT-0001', name:'柜位布置平面图.png', size:286208, mime:'image/png', url:${JSON.stringify(P1)} },
                   { id:'ATT-0002', name:'文新站建设方案V1.0.pdf', size:2411520, mime:'application/pdf', url:'/api/attachments/ATT-0002?k=000000000000000000000000' }];
  var mine0 = SCHEMES.filter(function(s){ return s.pointId === pt.id; }).pop();
  if (!mine0) {
    SCHEMES.push({ id:'SC09', pointId: pt.id, ver:'V1.0', cabinets:2, power:'容量 20kW',
      spec:'落地双柜，防雨棚 5.2m，独立接地', issuedAt:'2026-11-30 14:41', issuedBy:'Admin', files: demoFiles });
  } else {
    mine0.files = demoFiles;
  }
  var v = (location.search.match(/view=([a-z]+)/) || [])[1] || 'plan';
  // 让这个点位处于「可编辑窗口」：建设中、没提交建设结果、没验收
  pt.stage = '建设';
  delete BUILDS[pt.id];
  for (var i = ACCEPT.length - 1; i >= 0; i--) { if (ACCEPT[i].pointId === pt.id) ACCEPT.splice(i, 1); }
  go(v);
  // ?open=photos 自动点开照片墙 / ?open=scheme 点开方案详情（用于核对点击后的面板）
  if (/open=photos/.test(location.search)) {
    setTimeout(function(){ ACTIONS.showLinkPhotos({ id: pt.id, cat: 'site' }); }, 300);
  }
  if (/open=scheme/.test(location.search)) {
    var mine = SCHEMES.filter(function(s){ return s.pointId === pt.id; }).pop();
    if (mine) setTimeout(function(){ ACTIONS.openScheme({ id: mine.id }); }, 300);
  }
  if (/open=edit/.test(location.search)) {
    var mr = SCHEMES.filter(function(s){ return s.pointId === pt.id; }).pop();
    if (mr) setTimeout(function(){ ACTIONS.editScheme({ id: mr.id }); }, 300);
  }
`;

// headless 截图不会推进 CSS 过渡，面板会停在滑入起点；预览版直接关掉动画
html = html.replace('</head>', '<style>.panel,.drawer,.lightbox{transition:none!important;animation:none!important}</style></head>');

html = html.replace('</body>', '<script>setTimeout(function(){' + seed + '}, 400);</script></body>');

fs.writeFileSync(OUT, html, 'utf8');
console.log('已生成 ' + path.relative(process.cwd(), OUT));
