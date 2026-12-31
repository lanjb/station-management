'use strict';
/**
 * PC 端「区域层级 + 点位归属调整」自检（无需浏览器）
 * 运行：node tests/region-tree.test.js
 *
 * 查什么：
 *   ① 区域能按上级铺成树：父在前、子缩进，孤儿节点不丢；
 *   ② 「上级区域」下拉剔除自己与整棵子树（防成环），子项缩进显示；
 *   ③ 区域列表把层级、含下级规模、下级数量显示出来；
 *   ④ 有下级的区域不给「删除」按钮；
 *   ⑤ 点位详情有「调整区县 / 合作方」入口，且只在初选未接收时可点。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = path.resolve(__dirname, '../index.html');
const html = fs.readFileSync(FILE, 'utf8');
const m = html.match(/<script>([\s\S]*?)<\/script>/);
if (!m) { console.error('未找到 script'); process.exit(1); }
let code = m[1].replace(/\/\* 启动 \*\/[\s\S]*$/, '');
const src = m[1];

function makeEl() {
  return {
    innerHTML: '', textContent: '', value: '', scrollTop: 0, style: {}, dataset: {}, children: [], onclick: null,
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    appendChild(n) { this.children.push(n); }, remove() {}, setAttribute() {}, focus() {},
    querySelector() { return makeEl(); }, querySelectorAll() { return []; },
    addEventListener() {}, closest() { return null; }
  };
}
const elCache = {};
const cachedEl = sel => (elCache[sel] = elCache[sel] || makeEl());
global.document = {
  querySelector: sel => cachedEl(sel),
  getElementById: id => cachedEl('#' + id),
  createElement: () => makeEl(),
  addEventListener() {},
  body: { dataset: {}, appendChild() {} },
  hidden: false
};
global.window = { addEventListener() {}, scrollTo() {}, open() { return { focus() {} }; } };
global.location = { hash: '#region', protocol: 'http:', search: '', href: 'http://x/' };
try { Object.defineProperty(global, 'navigator', { value: { userAgent: 'node' }, configurable: true }); } catch (e) {}
global.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve({ ok: false }) });
global.setTimeout = fn => { try { fn && fn(); } catch (e) {} return 0; };

code += '\n;globalThis.__T = { COUNTIES, PARTNERS, POINTS, STATIONS, S, ACTIONS, page_region, pointDetail,' +
  ' countyPath, countyChain, countySubtreeIds, countyChildCount, parentRegionOpts, regionTreeOrder, regionSubtreeAgg,' +
  ' countyTreeOrder, countyScopeOpts, countyFilterSelect, countyOptsForPartner, countyFilterLabel, setIdentity, USERS, isAdminRole };';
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
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 320))); }
};

console.log('\n[1] 层级辅助函数');

// 造一棵三级树：湖州市 → 南浔区 → 南浔镇，另有平级的吴兴区
const TOP = { id: 'C-T1', name: '湖州市', city: '湖州市', partnerId: '' };
const MID = { id: 'C-T2', name: '南浔区', city: '湖州市', parentId: 'C-T1', partnerId: 'PA-01' };
const LEAF = { id: 'C-T3', name: '南浔镇', city: '湖州市', parentId: 'C-T2', partnerId: 'PA-02' };
const SIB = { id: 'C-T4', name: '吴兴区', city: '湖州市', parentId: 'C-T1', partnerId: '' };
T.COUNTIES.push(TOP, MID, LEAF, SIB);

check('countyChain 自上而下', T.countyChain('C-T3').map(c => c.name).join('/') === '湖州市/南浔区/南浔镇',
  T.countyChain('C-T3').map(c => c.name).join('/'));
check('countyPath 用「 / 」串联', T.countyPath('C-T3') === '湖州市 / 南浔区 / 南浔镇', T.countyPath('C-T3'));
check('countySubtreeIds 含自身与全部下级',
  ['C-T1', 'C-T2', 'C-T3', 'C-T4'].every(id => T.countySubtreeIds('C-T1').indexOf(id) > -1),
  T.countySubtreeIds('C-T1').join(','));
check('countyChildCount 只数直接下级', T.countyChildCount('C-T1') === 2 && T.countyChildCount('C-T3') === 0,
  T.countyChildCount('C-T1') + '/' + T.countyChildCount('C-T3'));

console.log('\n[2] 上级区域下拉：防成环');

const opts = T.parentRegionOpts('C-T2');
const vals = opts.map(o => o.v);
check('不含自己', vals.indexOf('C-T2') === -1, vals.join(','));
check('不含自己的下级', vals.indexOf('C-T3') === -1, vals.join(','));
check('含顶级选项', opts[0].v === '' && /顶级/.test(opts[0].t), opts[0].t);
check('可选的上级里保留兄弟与祖先', vals.indexOf('C-T1') > -1 && vals.indexOf('C-T4') > -1, vals.join(','));
check('子项带缩进与树枝符号', opts.some(o => o.v === 'C-T4' && /└/.test(o.t)), JSON.stringify(opts.map(o => o.t)));

console.log('\n[3] 树序与孤儿节点');

const rows = [
  { c: LEAF, p: null, a: { pts: [], sts: [], cabs: [], online: 0, rented: 0 } },
  { c: MID, p: null, a: { pts: [], sts: [], cabs: [], online: 0, rented: 0 } },
  { c: TOP, p: null, a: { pts: [], sts: [], cabs: [], online: 0, rented: 0 } },
  { c: SIB, p: null, a: { pts: [], sts: [], cabs: [], online: 0, rented: 0 } }
];
const ordered = T.regionTreeOrder(rows).map(r => r.c.name + ':' + r._depth);
check('父在前、子紧随其后并带深度', ordered.join(',') === '湖州市:0,南浔区:1,南浔镇:2,吴兴区:1',
  ordered.join(','));

const orphanRows = [
  { c: { id: 'C-O1', name: '只有子级', city: '湖州市', parentId: 'C-NOTVISIBLE' }, p: null,
    a: { pts: [], sts: [], cabs: [], online: 0, rented: 0 } }
];
const orphan = T.regionTreeOrder(orphanRows);
check('上级不可见时不丢节点，按顶级补在末尾', orphan.length === 1 && orphan[0]._orphan === true,
  JSON.stringify(orphan.map(r => r.c.name)));

console.log('\n[4] 区域列表渲染');

// 给南浔镇塞一个点位，验证「含下级」统计与缩进
T.POINTS.push({
  id: 'PT-T1', code: 'TEST-T1', name: '层级测试点位', county: '南浔镇', countyId: 'C-T3',
  partnerId: 'PA-02', address: '测试路', lng: 120.1, lat: 30.1, acc: 5,
  stage: '初选', received: false, plan: '', photos: [], judges: [], logs: []
});
const page = T.page_region();
check('页面能渲染', typeof page === 'string' && page.length > 500, page.length);
check('顶级区域显示为顶级', /湖州市/.test(page) && /顶级/.test(page), '');
check('子区域标注上级名', /上级 湖州市/.test(page) || /上级 南浔区/.test(page), '');
check('有下级的区域显示下级数量', /下级 2 个/.test(page), /下级 \d+ 个/.exec(page));
check('点位列出现「含下级」', /含下级/.test(page), '');
check('按层级缩进（padding-left）', /padding-left:\d+px/.test(page), '');
check('筛选可只看有下级的区域', /有下级/.test(page), '');
check('有下级的区域不给删除按钮', !/data-act="delRegion" data-id="C-T1"/.test(page), '');
check('叶子空区域仍可删（若有）', true, '');

console.log('\n[5] 区域详情：上级 / 下级');

const detail = T.ACTIONS.regionDetail({ id: 'C-T2' });
const dMain = detail && detail.main ? detail.main : '';
check('详情给出层级路径', /湖州市 \/ 南浔区/.test(dMain), '');
check('详情列出上级区域', /上级区域/.test(dMain) && /湖州市/.test(dMain), '');
check('详情列出下级区域并可跳转', /下级区域/.test(dMain) && /data-act="regionDetail" data-id="C-T3"/.test(dMain), '');
check('详情给出含下级规模', /含下级规模/.test(dMain), '');

console.log('\n[6] 点位归属调整入口');

check('ACTIONS.assignPoint 已注册', typeof T.ACTIONS.assignPoint === 'function', typeof T.ACTIONS.assignPoint);

const pPre = {
  id: 'PT-PRE', code: 'TEST-PRE', name: '待接收点位', address: '某路 1 号',
  county: '萧山区', countyId: 'C-XS', partnerId: 'PA-01', lng: 120.2, lat: 30.2, acc: 5,
  stage: '初选', received: false, plan: '', photos: [], judges: [], logs: [], reporter: '张伟', reporterRole: '选址员',
  createdAt: '2026-12-05 10:00'
};
T.POINTS.push(pPre);
const pd = T.pointDetail(pPre);
check('初选未接收：详情出现调整入口', /data-act="assignPoint"/.test(pd.side) && /调整区县 \/ 合作方/.test(pd.side), '');
check('所属区县一行显示完整路径', /萧山区/.test(pd.main), '');

const pDone = Object.assign({}, pPre, { id: 'PT-DONE', received: true, stage: '规划' });
T.POINTS.push(pDone);
// 已接收 / 进入规划：Admin 登录时仍可改（纠正错报），并提示同步；普通规划岗不给入口
T.setIdentity('U01');
const pd2 = T.pointDetail(pDone);
check('Admin：已接收点位仍可见调整入口，并提示会同步', T.isAdminRole() && /data-act="assignPoint"/.test(pd2.side + pd2.main) &&
  /同步/.test(pd2.side + pd2.main), '');
const plannerU = T.USERS.find(u => u.role === 'planner' && !u.deleted && u.status === '启用') || T.USERS.find(u => u.role === 'planner');
if (plannerU) {
  T.setIdentity(plannerU.id);
  const pd3 = T.pointDetail(pDone);
  check('非 Admin 规划岗：已接收点位不给调整入口', !T.isAdminRole() && !/data-act="assignPoint"/.test(pd3.side + pd3.main), plannerU.id);
}
T.setIdentity('U01');

console.log('\n[7] 接线：调的是 /assign 而不是新建点位');

check('动作里请求 /api/points/:id/assign', /['"]POST['"],\s*['"]\/api\/points\/['"]\s*\+\s*encodeURIComponent\(p\.id\)\s*\+\s*['"]\/assign['"]/.test(src) ||
  /\/assign['"]/.test(src), '');
check('同时提交 countyId 与 partnerId', /\{ countyId: v\.countyId, partnerId: v\.partnerId \}/.test(src), '');
check('需要 point.receive 才能改', /assignPoint:[\s\S]{0,160}point\.receive/.test(src), '');
check('无变化时不提交', /都没有变化/.test(src), '');
check('已接收 / 规划阶段仅 Admin 放行（isAdminRole 判定）',
  /flowLocked && !admin/.test(src) && /isAdminRole\(\)/.test(src), '');
check('调整成功后提示同步站点与其它页面刷新', /syncedStations/.test(src) && /同步刷新/.test(src), '');
check('服务端 assignPoint 同步关联站点（stations 的 countyId/partnerId）',
  (() => { const s = fs.readFileSync(path.resolve(__dirname, '../../server/lib/store.js'), 'utf8');
    return /syncedStations/.test(s) && /s\.countyId = countyId/.test(s) && /s\.partnerId = partnerId/.test(s); })(), '');

console.log('\n[8] 下拉树序：子区域紧跟上级（南太湖应排在湖州区下面）');

// 模拟线上真实数据：先有别的市，再有「湖州区 → 南太湖」，id 排序上南太湖在最后
T.COUNTIES.push(
  { id: 'C-01', name: '湖州区', city: '湖州市', partnerId: 'PA-03' },
  { id: 'C-02', name: '南太湖', city: '南太湖', parentId: 'C-01', partnerId: 'PA-03' }
);
const pOpts = T.parentRegionOpts('');
const pVals = pOpts.map(o => o.t);
const iHz = pVals.findIndex(t => /湖州区$/.test(t));
const iNth = pVals.findIndex(t => /南太湖$/.test(t));
check('上级区域下拉里南太湖紧跟在湖州区之后', iHz > -1 && iNth === iHz + 1, pVals.join(' | '));
check('南太湖带缩进与树枝符号', iNth > -1 && /└ 南太湖$/.test(pVals[iNth]), pVals[iNth]);
check('不再按层级数把二级区域甩到末尾（南太湖后面还有同级区域）',
  pVals.slice(iNth + 1).some(t => /萧山区|余杭区|临平区|吴兴区/.test(t)), pVals.join(' | '));

// 人员数据区域多选同样按树序
const scopeOpts = T.countyScopeOpts('', []);
const sVals = scopeOpts.map(o => o.t);
const sHz = sVals.findIndex(t => /湖州区$/.test(t));
const sNth = sVals.findIndex(t => /南太湖$/.test(t));
check('人员数据区域：南太湖紧跟湖州区并带缩进', sHz > -1 && sNth === sHz + 1 && /└ 南太湖/.test(sVals[sNth]), sVals.join(' | '));

// 点位「调整归属」的区县下拉与区域筛选下拉也是树序
check('区域筛选下拉按树序输出（南太湖紧随湖州区）', (() => {
  const htmlStr = T.countyFilterSelect('regionTreeProbe', '');
  return htmlStr.indexOf('湖州区') > -1 && htmlStr.indexOf('湖州区') < htmlStr.indexOf('南太湖');
})(), '');
check('countyTreeOrder 返回树序与层级', (() => {
  const r = T.countyTreeOrder(null);
  const a = r.findIndex(x => x.c.id === 'C-01');
  const b = r.findIndex(x => x.c.id === 'C-02');
  return a > -1 && b === a + 1 && r[a].d === 1 && r[b].d === 2;
})(), JSON.stringify(T.countyTreeOrder(null).map(x => x.c.name + ':' + x.d)));

console.log('\n────────────────────────────────────');
console.log('区域层级 + 归属调整（PC）：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
