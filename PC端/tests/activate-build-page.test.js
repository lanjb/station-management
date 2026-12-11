'use strict';
/**
 * PC 端「验收合格 → 建站并启用」自检（无需浏览器）
 * 运行：node tests/activate-build-page.test.js
 *
 * 为什么要有这份测试：线上出过「验收合格了，点去启用，启用页一片空白」——
 * 启用页只列站点表，而建站是验收之后的独立一步，没有入口就死循环。
 * 这里守住三件事：
 *   ① 已验收合格但没建站的点位，必须在启用页露出来并给「建站并启用」；
 *   ② 建站入口真的调对接口（POST /api/points/:id/station）；
 *   ③ 一条站点都没有时，空态要说清下一步，而不是「暂无数据 · 调整筛选条件」。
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

const runnable = code + '\n;globalThis.__T = { POINTS, STATIONS, CABINETS, ACCEPT, ACTIONS, S, acceptPassed, setIdentity, page_activate };';
vm.runInThisContext(runnable, { filename: 'pc-inline.js' });
const T = globalThis.__T;

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 300))); }
};

T.setIdentity('U11');

/* ---------------- 场景：一个点位验收合格，但站点表是空的 ---------------- */

const p = T.POINTS[0];
p.stage = '验收';
p.received = true;
p.plan = '建设';
p.acceptedAt = '2026-12-02 10:20';
p.acceptedBy = 'Admin';
p.acceptedRound = 1;
p.stationId = '';
T.STATIONS.length = 0;
T.CABINETS.length = 0;
T.ACCEPT.length = 0;
T.S.f.actSel = '';

console.log('\n[1] 验收合格但未建站：启用页要露出这个点位');

let out = T.page_activate();
check('有「待建站」区块', out.indexOf('待建站') > -1);
check('列出该点位名称', out.indexOf(p.name) > -1, p.name);
check('给出「建站并启用」按钮', out.indexOf('data-act="buildStation"') > -1);
check('按钮带上点位 id', out.indexOf('data-act="buildStation" data-id="' + p.id + '"') > -1, p.id);
check('空站点时不再只说「暂无数据」', out.indexOf('还没有建档站点') > -1);
check('不再出现误导性的「调整筛选条件」', out.indexOf('调整筛选条件') === -1);

console.log('\n[2] 从验收工作台跳过来：actSel 存点位 id 也要能定位');
T.S.f.actSel = p.id;
out = T.page_activate();
check('显示「还没有建档站点」提示卡', out.indexOf('建站是启用前的必要一步') > -1);
check('提示卡里有建站按钮', out.indexOf('data-act="buildStation" data-id="' + p.id + '"') > -1);
T.S.f.actSel = '';

console.log('\n[3] 未验收合格的点位不该出现在待建站里');
const p2 = T.POINTS[1];
p2.stage = '建设';
p2.acceptedAt = '';
p2.acceptedRound = 0;
out = T.page_activate();
check('未合格点位名称不在待建站区块里', out.indexOf('待建站（已验收合格') > -1 && out.indexOf(p2.code) === -1, p2.code);

console.log('\n[4] 建站完成后：点位从待建站消失，站点出现在站点表');

T.STATIONS.push({
  id: 'ST01', code: 'ST-XS-001', name: p.name, county: p.county, partnerId: p.partnerId,
  address: p.address, lng: p.lng, lat: p.lat, N: 2, state: '已启用',
  opened: '2026-12-02', pointId: p.id, rentable: 2, rented: 0
});
T.CABINETS.push({ id: 'CB01', code: 'ST-XS-001-C1', stationId: 'ST01', state: '可租赁', tenantId: '', tenant: '', contract: '' });
out = T.page_activate();
check('待建站区块消失', out.indexOf('待建站（已验收合格') === -1);
check('站点表里有该站点', out.indexOf('ST-XS-001') > -1);
check('状态为已启用', out.indexOf('已启用') > -1);
check('可租数正确显示', out.indexOf('2 / 0') > -1);
check('列出站点后不再提示「还没有建档站点」', out.indexOf('还没有建档站点') === -1);

console.log('\n[5] 建站动作：注册、走对接口、权限与前置校验');

check('buildStation 已注册到 ACTIONS', typeof T.ACTIONS.buildStation === 'function');
const actSrc = String(T.ACTIONS.buildStation);
check('调用点位建站接口', actSrc.indexOf("'/api/points/' + p.id + '/station'") > -1);
check('带上落柜数与启用标记', actSrc.indexOf('activate: true') > -1 && actSrc.indexOf('N, activate') > -1);
check('先校验建站权限', actSrc.indexOf("can('station.activate')") > -1);
check('未验收合格直接拒绝', actSrc.indexOf('还未验收合格') > -1);
check('已有站点不重复建', actSrc.indexOf('已有站点') > -1);
check('建站后本地落站点与柜位', actSrc.indexOf('STATIONS.push') > -1 && actSrc.indexOf('CABINETS.push') > -1);

console.log('\n[6] 一条站点都没有、也没有合格点位：空态指向下一步');
T.STATIONS.length = 0;
T.CABINETS.length = 0;
T.POINTS.forEach(x => { x.acceptedAt = ''; x.acceptedRound = 0; });
out = T.page_activate();
check('空态提示去判定验收', out.indexOf('先到「建设与验收」判定合格') > -1);
check('不再出现「暂无数据」', out.indexOf('暂无数据') === -1);

console.log('\n[7] 区 B 结案按钮：没站点时按钮就说「去建站并启用」');
const p3 = T.POINTS[2];
p3.stage = '验收';
p3.plan = '建设';
p3.acceptedAt = '2026-12-02 11:00';
p3.acceptedBy = 'Admin';
p3.acceptedRound = 1;
p3.stationId = '';
T.STATIONS.length = 0;
T.CABINETS.length = 0;
T.S.f.buildSel = p3.id;
let out3 = '';
try { out3 = global['page_build'] ? global['page_build']() : ''; } catch (e) { out3 = 'ERR:' + e.message; }
check('区 B 结案按钮写「去建站并启用」', out3.indexOf('去建站并启用') > -1, out3.slice(0, 120));
check('按钮带点位 id（不是空 id）', out3.indexOf('data-act="goActivate" data-id="' + p3.id + '"') > -1, p3.id);
check('不再提示「启用前需先在启用页新建站点」的旧说法', out3.indexOf('启用前需先在启用页新建站点') === -1);

console.log('\n----------------------------------------');
console.log('建站并启用（PC）测试：' + pass + ' 通过 / ' + fail + ' 失败（共 ' + (pass + fail) + '）');
process.exit(fail ? 1 : 0);
