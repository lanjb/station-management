'use strict';
/**
 * PC 端「验收合格后状态同步」自检（无需浏览器）
 * 运行：node tests/accept-status-page.test.js
 *
 * 查什么：
 *   ① 判定合格后，点位列与详情不再显示「待验收」，而是「验收合格 · 待启用」；
 *   ② 区 A 顶部标签从「建设结果已提交」推进到「验收合格 · 待启用」；
 *   ③ 区 B 结案：不再给判定按钮，改为「去启用站点」；
 *   ④ 工作台待办里有「验收合格待启用」，启用页按点位外键认验收，不靠名字猜；
 *   ⑤ 没有合格落点时一切照旧（不能把待验收也标成已合格）。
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

const runnable = code + '\n;globalThis.__T = { POINTS, SCHEMES, BUILDS, ACCEPT, STATIONS, ACTIONS, S, stagePill, setIdentity, acceptPassed };';
vm.runInThisContext(runnable, { filename: 'pc-inline.js' });
const T = globalThis.__T;

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 300))); }
};

T.setIdentity('U11');

const p = T.POINTS[0];
p.plan = '建设';
p.stage = '验收';
p.received = true;
p.acceptedAt = '';
p.acceptedBy = '';
p.acceptedRound = 0;
delete p.hold;
T.SCHEMES.length = 0;
T.SCHEMES.push({ id: 'SC01', pointId: p.id, ver: 'V1.0', cabinets: 2, power: '380V 60kW', spec: '按图施工', issuedAt: '2026-11-30 15:00', files: [] });
Object.keys(T.BUILDS).forEach(k => delete T.BUILDS[k]);
T.BUILDS[p.id] = { pointId: p.id, started: '2026-11-28', finished: '2026-11-30', submittedAt: '2026-11-30 16:20', photos: 3, note: '按图施工', meterReading: 128.6, deviceNos: 'G01、G02' };
T.ACCEPT.length = 0;
T.S.f.buildSel = p.id;
T.S.f.actSel = '';

/* ---------------- 未判定：仍是待验收 ---------------- */

console.log('\n[1] 未判定时保持待验收');
let out = global['page_build']();
check('区 A 标签仍是建设结果已提交', out.indexOf('建设结果已提交，待验收') > -1);
check('区 B 仍给判定按钮', out.indexOf('data-act="judgeAccept"') > -1);
check('阶段标签仍是待验收', T.stagePill(p).indexOf('待验收') > -1, T.stagePill(p));
check('acceptPassed 为 false', T.acceptPassed(p) === false);

/* ---------------- 合格后 ---------------- */

console.log('\n[2] 判定合格后的两端状态');
T.ACCEPT.push({ id: 'AC99', pointId: p.id, who: 'Admin', at: '2026-11-30 18:21', result: '合格', items: '柜位安装/供电接入/接地/标识/现场清洁均通过', round: 1 });
p.acceptedAt = '2026-11-30 18:21';
p.acceptedBy = 'Admin';
p.acceptedRound = 1;

check('acceptPassed 为 true', T.acceptPassed(p) === true);
const pill = T.stagePill(p);
check('阶段标签变「验收合格」', pill.indexOf('验收合格') > -1, pill);
check('阶段标签带「待启用」', pill.indexOf('待启用') > -1, pill);
check('不再显示「待验收」', pill.indexOf('待验收') < 0, pill);

out = global['page_build']();
check('区 A 标签推进到验收合格待启用', out.indexOf('验收合格 · 待启用') > -1);
check('区 A 不再显示建设结果已提交', out.indexOf('建设结果已提交，待验收') < 0);
check('区 B 显示结案说明', out.indexOf('验收已合格，本环节结案') > -1);
check('区 B 不再给「判定合格」按钮', out.indexOf('>判定合格<') < 0);
check('区 B 保留「撤销合格并返工」纠错入口', out.indexOf('撤销合格并返工') > -1 && /data-v="不合格"/.test(out));
check('区 B 给「去启用站点」', out.indexOf('data-act="goActivate"') > -1);

/* ---------------- 仅靠验收记录兜底（历史数据无 acceptedAt） ---------------- */

console.log('\n[3] 老数据只有验收记录也能认');
p.acceptedAt = '';
p.acceptedBy = '';
p.acceptedRound = 0;
check('无 acceptedAt 时按最后一条合格记录判定', T.acceptPassed(p) === true);
out = global['page_build']();
check('页面仍显示验收合格待启用', out.indexOf('验收合格 · 待启用') > -1);

/* ---------------- 不合格 / 重新待验收 ---------------- */

console.log('\n[4] 不合格后回到待验收');
T.ACCEPT.push({ id: 'AC100', pointId: p.id, who: 'Admin', at: '2026-11-30 19:00', result: '不合格', items: '柜体未固定', round: 2 });
p.stage = '建设';
check('不合格后不再算已合格', T.acceptPassed(p) === false);
out = global['page_build']();
check('页面回到判定入口', out.indexOf('data-act="judgeAccept"') > -1);

/* ---------------- 工作台与启用页 ---------------- */

console.log('\n[5] 工作台待办与启用页');
T.ACCEPT.length = 0;
T.ACCEPT.push({ id: 'AC101', pointId: p.id, who: 'Admin', at: '2026-11-30 18:21', result: '合格', items: '通过', round: 1 });
p.stage = '验收';
p.acceptedAt = '2026-11-30 18:21';
p.acceptedBy = 'Admin';
p.acceptedRound = 1;
const dash = global['page_dash']();
check('工作台出现「验收合格待启用」待办', dash.indexOf('验收合格待启用') > -1);
check('工作台待验收 KPI 提示已合格数量', dash.indexOf('已合格待启用') > -1);

const st = T.STATIONS[0];
if (st) {
  st.pointId = p.id;
  st.state = '未启用';
  const act = global['page_activate']();
  check('启用页按外键认出验收通过', act.indexOf('已通过') > -1);
}

/* ---------------- 动作拦截 ---------------- */

console.log('\n[6] 合格后重复判定被拦');
let blocked = false;
try {
  T.ACTIONS.judgeAccept({ id: p.id, v: '合格' });
} catch (e) { blocked = true; }
check('judgeAccept 不会新增合格记录', T.ACCEPT.filter(a => a.result === '合格').length === 1,
  T.ACCEPT.map(a => a.result).join(','));
check('不抛异常（用 toast 提示）', blocked === false);

console.log('\n验收状态同步（PC 端）测试：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
