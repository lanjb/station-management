'use strict';
/**
 * 生成「建设方案详情（含附件）」版式预览（跳过登录门禁）
 * 运行：node tests/gen-scheme-preview.js
 * 产物：PC端/预览-方案附件.html
 *
 * 用内联 SVG 当示例图纸，不依赖网络；PDF 用站内地址占位（离线点不开，截图只看版式）。
 */
const fs = require('fs');
const path = require('path');

const FILE = path.resolve(__dirname, '../index.html');
const OUT = path.resolve(__dirname, '../预览-方案附件.html');
let html = fs.readFileSync(FILE, 'utf8');

const gate = "  if (!API.token) { showLogin(''); return; }";
if (html.indexOf(gate) === -1) {
  console.error('未找到登录门禁代码，页面结构可能已变，请检查后再生成预览');
  process.exit(1);
}
html = html.replace(gate, '  return; /* 预览版：跳过登录门禁，直接用内置数据渲染 */');

/** 图纸示意：柜位布置平面（两张不同角度，让「图片展示」看得出来） */
function planSvg(title, sub, bars) {
  const s = '<svg xmlns="http://www.w3.org/2000/svg" width="560" height="400">' +
    '<rect width="560" height="400" fill="#F7FAFD"/>' +
    '<rect x="40" y="40" width="480" height="300" fill="#fff" stroke="#B9CEE6" stroke-width="2"/>' +
    '<text x="56" y="72" font-family="Microsoft YaHei,sans-serif" font-size="16" fill="#12283C">' + title + '</text>' +
    '<text x="56" y="94" font-family="Microsoft YaHei,sans-serif" font-size="11" fill="#7A8FA5">' + sub + '</text>' +
    bars + '</svg>';
  return 'data:image/svg+xml;base64,' + Buffer.from(s).toString('base64');
}

const bar = (x, y, w, h, fill, label) =>
  '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" fill="' + fill + '" stroke="#8FB7D9"/>' +
  '<text x="' + (x + w / 2) + '" y="' + (y + h / 2 + 4) + '" text-anchor="middle" ' +
  'font-family="Microsoft YaHei,sans-serif" font-size="11" fill="#12283C">' + label + '</text>';

const draw1 = planSvg('柜位布置平面图（俯视）', '双柜并列 · 靠墙安装 · 预留 1 柜扩展位',
  bar(90, 130, 150, 70, '#DCEEFF', '换电柜 A') +
  bar(260, 130, 150, 70, '#DCEEFF', '换电柜 B') +
  bar(430, 130, 70, 70, '#EFF5FB', '预留') +
  bar(90, 230, 410, 44, '#F3F8FD', '雨棚投影线（宽 5.2m）') +
  bar(90, 292, 120, 32, '#FDF3E3', '配电箱'));

const draw2 = planSvg('站点外观效果图', '落地双柜 + 防雨棚 · 夜间照明',
  '<rect x="90" y="150" width="380" height="150" fill="#EAF3FB" stroke="#8FB7D9"/>' +
  '<rect x="120" y="175" width="140" height="100" fill="#1565C0" opacity=".85"/>' +
  '<rect x="290" y="175" width="140" height="100" fill="#1565C0" opacity=".85"/>' +
  '<text x="190" y="230" text-anchor="middle" font-family="Microsoft YaHei,sans-serif" font-size="12" fill="#fff">换电柜</text>' +
  '<text x="360" y="230" text-anchor="middle" font-family="Microsoft YaHei,sans-serif" font-size="12" fill="#fff">换电柜</text>' +
  '<path d="M80 150 L480 150 L460 128 L100 128 Z" fill="#DDE9F5" stroke="#8FB7D9"/>');

const demo = JSON.stringify([
  { name: '柜位布置平面图.png', mime: 'image/png', size: 286 * 1024, url: draw1 },
  { name: '站点外观效果图.png', mime: 'image/png', size: 412 * 1024, url: draw2 },
  { name: '文新站建设方案V1.0.pdf', mime: 'application/pdf', size: 2411520, url: '/api/attachments/ATT-0001?k=000000000000000000000000' }
]);

html = html.replace('</body>', '<script>' +
  'setTimeout(function(){' +
  '  if (location.search.indexOf("form") > -1) {' +
  // 造一个「已判建设但没方案」的点位，让抽屉能打开（内置数据里通常都已下达）
  '    POINTS.push({id:"PT_PREVIEW", code:"XJ-2026-0099", name:"文新街道·古墩路口", county:"西湖区",' +
  '      address:"古墩路与文新路交叉口", lng:120.1180, lat:30.2900, plan:"建设", stage:"规划",' +
  '      photos:[], judges:[], logs:[], remark:""});' +
  '    ACTIONS.newScheme();' +
  '    return;' +
  '  }' +
  '  var s = SCHEMES[0]; if (!s) return;' +
  '  s.files = ' + demo + ';' +
  '  ACTIONS.openScheme({id: s.id});' +
  '}, 800);' +
  '</script></body>');

fs.writeFileSync(OUT, html, 'utf8');
console.log('已生成 ' + path.relative(process.cwd(), OUT));
