'use strict';
/**
 * 区域管理页自检（无需浏览器）
 * 运行：node tests/region-page.test.js
 *
 * 查什么：
 *   1. 导航里有「区域管理」，且只给我方身份（合作方三类看不到）
 *   2. 页面渲染不抛异常、不含 undefined，区域/归属/规模都在
 *   3. 筛选（已分配 / 未分配 / 关键词）真的会收窄行数
 *   4. 只有空区域给「删除」入口；有资产的区域不给，避免点了才报错
 *   5. 权限：规划评审能看不能改（没有新增/编辑/划转入口）
 *   6. 页面上每个 data-act 都能在 ACTIONS 里找到处理函数
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = path.resolve(__dirname, '../index.html');
const html = fs.readFileSync(FILE, 'utf8');
const code = html.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/\/\* 启动 \*\/[\s\S]*$/, '');

function makeEl() {
  return {
    innerHTML: '', textContent: '', value: '', scrollTop: 0, style: {}, dataset: {}, children: [], onclick: null,
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    appendChild(n) { this.children.push(n); }, remove() {}, setAttribute() {}, focus() {},
    querySelector() { return makeEl(); }, querySelectorAll() { return []; },
    addEventListener() {}, closest() { return null; }
  };
}
const cache = {};
const cached = sel => (cache[sel] = cache[sel] || makeEl());
global.document = {
  querySelector: sel => cached(sel),
  getElementById: id => cached('#' + id),
  createElement: () => makeEl(),
  addEventListener() {},
  body: { dataset: {} },
  hidden: false
};
global.window = { addEventListener() {}, scrollTo() {} };
global.location = { hash: '', protocol: 'http:', search: '', href: 'http://x/' };
try { Object.defineProperty(global, 'navigator', { value: { userAgent: 'node' }, configurable: true }); } catch (e) {}
global.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve({ ok: false }) });
global.setTimeout = fn => { try { fn && fn(); } catch (e) {} return 0; };

const runnable = code + '\n;globalThis.__T = { PAGES, ACTIONS, S, COUNTIES, PARTNERS, STATIONS, POINTS, USERS,' +
  ' page_region, regionTable, regionAgg, setIdentity, can, routeAllowed, renderNav };';
vm.runInThisContext(runnable, { filename: 'pc-inline.js' });
const T = globalThis.__T;

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 400))); }
};

/* ---------------- 导航 ---------------- */
console.log('\n[1] 导航入口');
const navIds = T.PAGES.reduce((a, g) => a.concat(g.items.map(i => ({ id: i.id, t: i.t, g: g.group }))), []);
const regionNav = navIds.find(x => x.id === 'region');
check('导航里有「区域管理」', !!regionNav, JSON.stringify(navIds.map(x => x.id)));
check('放在「合作方」分组下（与合作方并列）', regionNav && regionNav.g === '合作方', regionNav && regionNav.g);

T.setIdentity('U04');   // 合作方管理员
check('合作方管理员看不到区域管理页', T.routeAllowed('region') === false);
T.setIdentity('U10');
check('合作方只读身份看不到区域管理页', T.routeAllowed('region') === false);
T.setIdentity('U05');
check('租户身份看不到区域管理页', T.routeAllowed('region') === false);
T.setIdentity('U02');
check('规划评审可以看到区域管理页', T.routeAllowed('region') === true);
T.setIdentity('U01');
check('运营管理员可以看到区域管理页', T.routeAllowed('region') === true);

/* ---------------- 渲染 ---------------- */
console.log('\n[2] 页面渲染');
T.S.f = {};
T.S.f.regionStatus = '全部';
let htmlOut = '';
try { htmlOut = T.page_region(); } catch (e) { htmlOut = ''; check('页面渲染不抛异常', false, e.message); }
check('页面渲染不抛异常', !!htmlOut);
check('产出不含 undefined / NaN', !/undefined|NaN/.test(htmlOut), (htmlOut.match(/.{0,40}(undefined|NaN).{0,40}/) || [''])[0]);
check('列出全部区域', T.COUNTIES.every(c => htmlOut.indexOf(c.name) > -1),
  T.COUNTIES.filter(c => htmlOut.indexOf(c.name) === -1).map(c => c.name).join(','));
check('未分配区域有「未分配」标记', /未分配/.test(htmlOut));
check('展示统计口径（覆盖合作方 / 归属缺口）', /覆盖合作方/.test(htmlOut) && /归属缺口/.test(htmlOut));
check('含新增区域入口', /data-act="newRegion"/.test(htmlOut));

/* ---------------- 筛选 ---------------- */
console.log('\n[3] 筛选与行数');
const rowsOf = h => (h.match(/data-act="regionDetail"/g) || []).length;
T.S.f.regionStatus = '全部';
check('默认展示全部区域', rowsOf(T.page_region()) === T.COUNTIES.length, rowsOf(T.page_region()) + ' / ' + T.COUNTIES.length);
T.S.f.regionStatus = '已分配';
const assignedCount = T.COUNTIES.filter(c => c.partnerId).length;
check('筛「已分配」只剩余已归属区域', rowsOf(T.page_region()) === assignedCount, rowsOf(T.page_region()) + ' / ' + assignedCount);
T.S.f.regionStatus = '未分配';
const freeCount = T.COUNTIES.filter(c => !c.partnerId).length;
check('筛「未分配」只剩空白区域', rowsOf(T.page_region()) === freeCount, rowsOf(T.page_region()) + ' / ' + freeCount);
T.S.f.regionStatus = '全部';
T.S.f.regionKw = '临平';
check('关键词能收窄到单个区域', rowsOf(T.page_region()) === 1, rowsOf(T.page_region()));
T.S.f.regionKw = '';

/* ---------------- 操作入口的取舍 ---------------- */
console.log('\n[4] 操作入口');
T.S.f.regionStatus = '全部';
const h1 = T.page_region();
check('有站点的区域不出现删除入口', !/data-act="delRegion" data-id="C-XS"/.test(h1), '萧山区有站点，不该给删除');
const emptyRegion = T.COUNTIES.find(c => !c.partnerId &&
  !T.STATIONS.some(s => s.county === c.name) && !T.POINTS.some(p => p.county === c.name));
check('空区域给删除入口', !emptyRegion || new RegExp('data-act="delRegion" data-id="' + emptyRegion.id + '"').test(h1),
  emptyRegion ? emptyRegion.name : '无空区域');
check('未分配区域给「分配」、已分配给「划转」', /分配<\/button>/.test(h1) && /划转<\/button>/.test(h1));
check('每个区域行都有详情入口', rowsOf(h1) === T.COUNTIES.length);

/* ---------------- 权限 ---------------- */
console.log('\n[5] 权限：能看不能改');
T.setIdentity('U02');   // 规划评审：无 region.manage
const h2 = T.page_region();
check('规划评审没有新增区域按钮', !/data-act="newRegion"/.test(h2));
check('规划评审没有编辑入口', !/data-act="editRegion"/.test(h2));
check('规划评审没有划转入口', !/data-act="assignRegion"/.test(h2));
check('规划评审仍能看区域与详情', /data-act="regionDetail"/.test(h2));
check('页面写明只读原因', /只读|只看不改|看不到本页/.test(h2));
T.setIdentity('U01');

/* ---------------- 动作覆盖 ---------------- */
console.log('\n[6] 交互入口都有处理函数');
const acts = [...new Set((h1.match(/data-act="([a-zA-Z]+)"/g) || []).map(x => x.split('"')[1]))];
const missing = acts.filter(a => typeof T.ACTIONS[a] !== 'function');
check('区域页所有 data-act 都有 ACTIONS 实现', missing.length === 0, '缺：' + missing.join(','));
check('区域相关动作齐全', ['newRegion', 'editRegion', 'assignRegion', 'regionDetail', 'delRegion']
  .every(k => typeof T.ACTIONS[k] === 'function'));

/* ---------------- 数据口径 ---------------- */
console.log('\n[7] 统计口径与页面一致');
const xs = T.COUNTIES.find(c => c.name === '萧山区');
const agg = T.regionAgg(xs);
check('区域站点数按区县归属统计', agg.sts.length === T.STATIONS.filter(s => s.county === '萧山区').length);
check('区域点位数按区县归属统计', agg.pts.length === T.POINTS.filter(p => p.county === '萧山区').length);
check('柜位按所属站点统计', agg.cabs.every(cb => agg.sts.some(s => s.id === cb.stationId)));
check('多区域合作方的管辖集合与区域归属同向',
  T.PARTNERS.every(p => {
    const ids = p.countyIds && p.countyIds.length ? p.countyIds : [];
    return ids.every(id => {
      const c = T.COUNTIES.find(x => x.id === id);
      return !c || !c.partnerId || c.partnerId === p.id;
    });
  }));

console.log('\n────────────────────────────────────');
console.log('区域管理页自检：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
