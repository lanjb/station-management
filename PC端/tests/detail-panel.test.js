'use strict';
/**
 * 详情面板渲染自检（无需浏览器 / 无需 jsdom）
 * 运行：node tests/detail-panel.test.js
 *
 * 做法：抽出 PC 端 <script>，注入最小 DOM stub，跳过 boot，
 * 然后直接调用 pointDetail / stationDetail 检查产出 HTML 是否完整可渲染。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = path.resolve(__dirname, '../index.html');
const html = fs.readFileSync(FILE, 'utf8');
const m = html.match(/<script>([\s\S]*?)<\/script>/);
if (!m) { console.error('未找到 script'); process.exit(1); }
let code = m[1].replace(/\/\* 启动 \*\/[\s\S]*$/, '');

/* ---------------- 最小 DOM stub ---------------- */
function makeEl() {
  const e = {
    innerHTML: '', textContent: '', value: '', scrollTop: 0, style: {}, dataset: {}, children: [], onclick: null,
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    appendChild(n) { this.children.push(n); }, remove() {}, setAttribute() {}, focus() {},
    querySelector() { return makeEl(); }, querySelectorAll() { return []; },
    addEventListener() {}, closest() { return null; }
  };
  return e;
}
const elCache = {};
const cachedEl = sel => (elCache[sel] = elCache[sel] || makeEl());
global.document = {
  querySelector: sel => cachedEl(sel),
  getElementById: id => cachedEl('#' + id),
  createElement: () => makeEl(),
  addEventListener() {},
  body: { dataset: {} },
  hidden: false
};
global.window = { addEventListener() {}, scrollTo() {} };
global.location = { hash: '', protocol: 'http:', search: '', href: 'http://x/' };
try { Object.defineProperty(global, 'navigator', { value: { userAgent: 'node' }, configurable: true }); } catch (e) {}
global.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve({ ok: false }) });
global.setTimeout = (fn) => { try { fn && fn(); } catch (e) {} return 0; };

code += '\n;globalThis.__T = { POINTS, STATIONS, SCHEMES, ORDERS, USERS, pointDetail, stationDetail, openPanel, showPointPanel, showStationPanel, closePanel };';

try {
  vm.runInThisContext(code, { filename: 'pc-inline.js' });
} catch (e) {
  console.error('脚本执行失败：', e.message);
  process.exit(1);
}

const T = globalThis.__T;
let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? ' :: ' + String(extra).slice(0, 300) : '')); }
};

console.log('\n[1] 点位详情内容');
const p = T.POINTS[0];
const pd = T.pointDetail(p);
check('返回 main/side/chip', !!(pd.main && pd.side && pd.chip));
check('main 含照片区与现场信息', pd.main.indexOf('照片与现场信息') > -1 && pd.main.indexOf('现场坐标') > -1);
check('side 含接收与推进、资料链', pd.side.indexOf('接收与推进') > -1 && pd.side.indexOf('资料链') > -1);
check('无 undefined 泄漏', (pd.main + pd.side + pd.chip).indexOf('undefined') === -1,
  (pd.main + pd.side).match(/.{0,40}undefined.{0,40}/));
check('照片数量与数据一致', (pd.main.match(/class="photo"/g) || []).length === p.photos.length,
  { html: (pd.main.match(/class="photo"/g) || []).length, data: p.photos.length });

// 缺照片的点位
const lack = T.POINTS.find(x => x.incomplete && x.incomplete.length);
if (lack) {
  const ld = T.pointDetail(lack);
  check('缺照片时按钮禁用', ld.side.indexOf('disabled') > -1);
  check('缺照片时提示缺项', ld.side.indexOf('缺 ') > -1);
}

console.log('\n[2] 站点详情内容');
const s = T.STATIONS[0];
const sd = T.stationDetail(s);
check('返回 main/side/chip', !!(sd.main && sd.side && sd.chip));
check('main 含站点概况与柜位明细', sd.main.indexOf('站点概况') > -1 && sd.main.indexOf('柜位明细') > -1);
check('side 含租赁与计费、关联资料', sd.side.indexOf('租赁与计费') > -1 && sd.side.indexOf('关联资料') > -1);
check('无 undefined 泄漏', (sd.main + sd.side + sd.chip).indexOf('undefined') === -1,
  (sd.main + sd.side).match(/.{0,40}undefined.{0,40}/));
check('柜位行数与数据一致', (sd.main.match(/<tr/g) || []).length >= s.rentable, {
  rows: (sd.main.match(/<tr/g) || []).length, cabinets: s.N
});

console.log('\n[3] 空置成本口径');
check('空置成本按可租−已租 单列', sd.side.indexOf('空置成本') > -1);

console.log('\n[4] 面板结构（openPanel）');
T.showPointPanel(p.id);
const root = elCache['#drawerRoot'];
const node = root && root.children[root.children.length - 1];
check('已挂载面板节点', !!node, root && root.children.length);
const ph = node && node.innerHTML || '';
check('含标题栏 / 主体 / 侧栏', ph.indexOf('panel-hd') > -1 && ph.indexOf('panel-bd') > -1 &&
  ph.indexOf('panel-col') > -1 && ph.indexOf('panel-side') > -1, ph.slice(0, 200));
check('标题含点位名称与编号', ph.indexOf(T.POINTS[0].name) > -1, ph.slice(0, 160));
check('含关闭按钮', ph.indexOf('data-close') > -1);

T.showStationPanel(T.STATIONS[0].id);
const node2 = root.children[root.children.length - 1];
check('站点面板可打开', !!node2 && node2.innerHTML.indexOf('站点概况') > -1);
T.closePanel();

console.log('\n[5] 现场照片渲染');
// 服务端存下来的图：必须是真 <img>，且可点开看原图
const ph1 = JSON.parse(JSON.stringify(T.POINTS[0]));
ph1.photos = [{ cat: 'site', label: '现场', time: '2026-11-27 16:00', place: '拱墅区杭玻街', url: '/api/photos/PIC-0001' }];
const d1 = T.pointDetail(ph1).main;
check('服务端照片渲染为 <img>', d1.indexOf('<img') > -1 && d1.indexOf('/api/photos/PIC-0001') > -1, d1.slice(0, 160));
check('照片可点开看原图', d1.indexOf('data-act="zoomPhoto"') > -1);
check('照片不再标「示意」', d1.indexOf('>示意<') === -1);

// 小程序本机临时路径：取不到图，必须老实标「未上传」而不是假装有图
const ph2 = JSON.parse(JSON.stringify(T.POINTS[0]));
ph2.photos = [{ cat: 'site', label: '现场', time: '2026-11-27 16:00', place: '拱墅区杭玻街', url: 'wxfile://tmp_abc.jpg' }];
const d2 = T.pointDetail(ph2).main;
check('本机临时路径不冒充图片', d2.indexOf('<img') === -1 && d2.indexOf('未上传') > -1, d2.slice(0, 160));
// 光说「未上传」现场无从下手，必须给出「重拍后重报会回填到本点位」这条路
check('死链照片给出补救路径', d2.indexOf('回填到本点位') > -1, '缺少补救提示');

// 完全没有图（老数据 / 演示数据）：保持占位色块
const ph3 = JSON.parse(JSON.stringify(T.POINTS[0]));
ph3.photos = [{ cat: 'site', label: '现场', time: '2026-11-27 16:00', place: '拱墅区杭玻街' }];
const d3 = T.pointDetail(ph3).main;
check('无图时标「示意」', d3.indexOf('>示意<') > -1);

// 拍照时间为空也不能把渲染搞崩（老数据可能缺字段）
const ph4 = JSON.parse(JSON.stringify(T.POINTS[0]));
ph4.photos = [{ cat: 'site', label: '现场' }];
let crash = '';
try { T.pointDetail(ph4); } catch (e) { crash = e.message; }
check('缺时间字段不抛异常', crash === '', crash);

console.log('\n[6] 现场备注');
// 现场人员在小程序写的那句话，接收前必须看得到
const n1 = JSON.parse(JSON.stringify(T.POINTS[0]));
n1.remark = '配电箱在左侧 15 米\n门卫口头同意，需补书面确认';
const r1 = T.pointDetail(n1).main;
check('详情展示现场备注', r1.indexOf('现场备注') > -1, r1.slice(0, 200));
check('备注内容原样保留', r1.indexOf('配电箱在左侧 15 米') > -1 && r1.indexOf('门卫口头同意') > -1);
check('备注换行不被压成一行', r1.indexOf('15 米<br />门卫') > -1, '换行应转成 <br />');
// 备注是现场手填的，必须转义，不能当 HTML 执行
const n2 = JSON.parse(JSON.stringify(T.POINTS[0]));
n2.remark = '<img src=x onerror=alert(1)>点位在墙角';
const r2 = T.pointDetail(n2).main;
check('备注里的尖括号被转义', r2.indexOf('<img src=x') === -1 && r2.indexOf('&lt;img') > -1, r2.slice(0, 200));
// 没填备注：明确写「现场未填写」，不要留空白让人以为漏渲染
const n3 = JSON.parse(JSON.stringify(T.POINTS[0]));
n3.remark = '';
check('未填备注时明确标注', T.pointDetail(n3).main.indexOf('现场未填写') > -1);

console.log('\n[7] 现场修订痕迹');
// 规划开始前现场可改资料并重拍照片：PC 端要看得出「手里这份是改过的」
const v1 = JSON.parse(JSON.stringify(T.POINTS[0]));
v1.revisedCount = 2;
v1.revisedBy = '张伟';
v1.revisedAt = '2026-12-02 09:40';
const vd1 = T.pointDetail(v1).main;
check('详情展示「现场修订」', vd1.indexOf('现场修订') > -1);
check('标注第几次、谁改的、什么时候', vd1.indexOf('第 2 次') > -1 && vd1.indexOf('张伟') > -1 &&
  vd1.indexOf('2026-12-02 09:40') > -1, vd1.slice(0, 240));
// 没改过的点位不出现这一行，避免误以为被现场动过
const v2 = JSON.parse(JSON.stringify(T.POINTS[0]));
v2.revisedCount = 0;
check('未修订的点位不显示该行', T.pointDetail(v2).main.indexOf('现场修订') === -1);

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail === 0 ? 0 : 1);
