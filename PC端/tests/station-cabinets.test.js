'use strict';
/**
 * PC 端「站点详情 · 柜位数量可调整」自检（无需浏览器）
 * 运行：node tests/station-cabinets.test.js
 *
 * 查什么：
 *   ① 站点详情右侧「租赁与计费」的柜位总数显示 N，并带「调整」入口（仅我方有权角色可见）；
 *   ② 合作方 / 租户只看不调：不渲染调整按钮；
 *   ③ 柜位总数、可租 / 已租、出租率与柜位明细始终用同一份 N / 柜位数据；
 *   ④ 动作 adjustStationN 已注册，且确认走服务端调整柜位接口。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = path.resolve(__dirname, '../index.html');
const src = fs.readFileSync(FILE, 'utf8');
const code = src.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/\/\* 启动 \*\/[\s\S]*$/, '');

function makeEl() {
  const el = {
    innerHTML: '', textContent: '', value: '', scrollTop: 0, style: {}, dataset: {}, children: [], onclick: null,
    classList: { _set: new Set(), add(c) { this._set.add(c); }, remove(c) { this._set.delete(c); }, contains(c) { return this._set.has(c); }, toggle() {} },
    appendChild(n) { this.children.push(n); }, remove() { this._removed = true; }, setAttribute() {}, focus() {},
    querySelector() { return makeEl(); }, querySelectorAll() { return []; },
    addEventListener() {}, closest() { return null; }
  };
  return el;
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
global.location = { hash: '', protocol: 'http:', search: '', token: '', href: 'http://x/' };
try { Object.defineProperty(global, 'navigator', { value: { userAgent: 'node' }, configurable: true }); } catch (e) {}
global.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve({ ok: false }) });
global.setTimeout = fn => { try { fn && fn(); } catch (e) {} return 0; };

const runnable = code + '\n;globalThis.__T = { stationDetail, STATIONS, CABINETS, USERS, setIdentity, ACTIONS, pointDetail };';
vm.runInThisContext(runnable, { filename: 'pc-inline.js' });
const T = globalThis.__T;

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 320))); }
};

// 造一个站点：N=3，C1/C2 可租赁，C3 已租（用例结束后清理注入数据）
const ST = {
  id: 'ST-T1', code: 'ST-XS-901', name: '自检站点', county: '萧山区', partnerId: 'PA-01',
  address: '自检路 1 号', lng: 120.26, lat: 30.18, N: 3, state: '已启用',
  opened: '2026-12-31', pointId: 'PT-T1', rentable: 3, rented: 1
};
const CABS = [
  { id: 'CB-T1', code: 'ST-XS-901-C1', stationId: 'ST-T1', state: '可租赁', tenantId: '', tenant: '', contract: '' },
  { id: 'CB-T2', code: 'ST-XS-901-C2', stationId: 'ST-T1', state: '可租赁', tenantId: '', tenant: '', contract: '' },
  { id: 'CB-T3', code: 'ST-XS-901-C3', stationId: 'ST-T1', state: '已租', tenantId: 'T01', tenant: '饿了么', contract: 'HT-2026-099' }
];
T.STATIONS.push(ST);
CABS.forEach(c => T.CABINETS.push(c));

const admin = T.USERS.find(u => u.role === 'admin' && u.status !== '停用');
const planner = T.USERS.find(u => u.role === 'planner' && u.status !== '停用');
const partnerUser = T.USERS.find(u => /^partner/.test(u.role) && u.status !== '停用');
const tenantUser = T.USERS.find(u => u.role === 'tenant' && u.status !== '停用');

console.log('\n[1] 我方身份：柜位总数带调整入口');
if (admin) {
  T.setIdentity(admin.id);
  const v = T.stationDetail(ST);
  check('柜位总数显示 3 台', /<dt>柜位总数<\/dt><dd><b>3<\/b> 台/.test(v.side), v.side.match(/<dt>柜位总数<\/dt>.*?<\/dd>/));
  check('带「调整」按钮且指向 adjustStationN + 站点 id',
    v.side.indexOf('data-act="adjustStationN"') > -1 && v.side.indexOf('data-id="ST-T1"') > -1);
  check('调整按钮在柜位总数同一行', /柜位总数<\/dt><dd>.*?data-act="adjustStationN"/.test(v.side));
  check('可租 / 已租显示 3 / 1 台', v.side.indexOf('3 / 1 台') > -1);
  check('出租率按已租 ÷ N 计算 33%', v.side.indexOf('33%') > -1, v.side.match(/<dt>出租率<\/dt><dd>[^<]*/));
  check('柜位明细列出 3 个柜位', v.main.indexOf('3 个柜位') > -1 && v.main.indexOf('ST-XS-901-C1') > -1 &&
    v.main.indexOf('ST-XS-901-C2') > -1 && v.main.indexOf('ST-XS-901-C3') > -1);
  check('落柜数 N 提示调整入口在右侧「柜位总数」', /落柜数 N<\/dt><dd><b>3<\/b> 台.*?柜位总数/.test(v.main));
  check('已租柜位渲染不报错（已租状态）', v.main.indexOf('已租') > -1);
} else {
  check('种子数据缺少 admin 账号（跳过身份用例）', false, '无 admin');
}

console.log('\n[2] 规划评审同样可调整');
if (planner) {
  T.setIdentity(planner.id);
  const v = T.stationDetail(ST);
  check('规划评审能看到「调整」入口', v.side.indexOf('data-act="adjustStationN"') > -1);
} else {
  console.log('  - 无 planning 前提数据，跳过');
}

console.log('\n[3] 合作方 / 租户只看不调');
if (partnerUser) {
  T.setIdentity(partnerUser.id);
  const v = T.stationDetail(ST);
  check('合作方账号不显示调整按钮', v.side.indexOf('adjustStationN') === -1);
  check('合作方账号仍能看到柜位总数', /柜位总数<\/dt><dd><b>3<\/b> 台/.test(v.side));
} else {
  check('种子数据缺少合作方账号（跳过身份用例）', false, '无 partner');
}
if (tenantUser) {
  T.setIdentity(tenantUser.id);
  const v = T.stationDetail(ST);
  check('租户账号不显示调整按钮', v.side.indexOf('adjustStationN') === -1);
}

console.log('\n[4] 调整后同口径刷新（N=4 时各处一起变）');
const ST2 = Object.assign({}, ST, { N: 4, rentable: 4, rented: 1 });
T.CABINETS.push({ id: 'CB-T4', code: 'ST-XS-901-C4', stationId: 'ST-T1', state: '可租赁', tenantId: '', tenant: '', contract: '' });
if (admin) {
  T.setIdentity(admin.id);
  const v = T.stationDetail(ST2);
  check('柜位总数 4 台', /柜位总数<\/dt><dd><b>4<\/b> 台/.test(v.side));
  check('可租 / 已租 4 / 1 台', v.side.indexOf('4 / 1 台') > -1);
  check('出租率 25%', v.side.indexOf('25%') > -1);
  check('柜位明细 4 个柜位且列出 C4', v.main.indexOf('4 个柜位') > -1 && v.main.indexOf('ST-XS-901-C4') > -1);
  check('落柜数 N 同步为 4', /落柜数 N<\/dt><dd><b>4<\/b> 台/.test(v.main));
}

console.log('\n[5] 动作与接口注册');
check('ACTIONS.adjustStationN 已注册为函数', typeof T.ACTIONS.adjustStationN === 'function');
check('动作调用服务端调整柜位接口 /api/stations/:id/cabinets', /\/api\/stations\/' \+ encodeURIComponent\(st\.id\) \+ '\/cabinets'/.test(src));
check('动作先校验权限 station.activate', /adjustStationN:[\s\S]*?can\('station\.activate'\)/.test(src));

// 清理注入数据
[ST, ST2].forEach(x => { const i = T.STATIONS.indexOf(x); if (i > -1) T.STATIONS.splice(i, 1); });
CABS.concat([{ id: 'CB-T4' }]).forEach(c => {
  for (let i = T.CABINETS.length - 1; i >= 0; i--) if (T.CABINETS[i].id === c.id) T.CABINETS.splice(i, 1);
});

console.log('\n站点柜位数量测试：' + pass + ' 通过 / ' + fail + ' 失败（共 ' + (pass + fail) + '）');
process.exit(fail ? 1 : 0);
