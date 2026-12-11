'use strict';
/**
 * 三处页面修订的自检（无需浏览器）
 * 运行：node tests/scheme-edit-and-plan.test.js
 *
 * 对应三张截图的红字要求：
 *   ① 规划工作台「评估与结论」：已下发建设的点位再打开，结论与依据要回填已保存的内容
 *   ② 建设方案列表：状态未变更前可编辑，操作列不能只有「查看」
 *   ③ 建设与验收「资料链」：照片张数、方案行要能点开查看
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
global.location = { hash: '', protocol: 'http:', search: '', token: '', href: 'http://x/' };
try { Object.defineProperty(global, 'navigator', { value: { userAgent: 'node' }, configurable: true }); } catch (e) {}
global.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve({ ok: false }) });
global.setTimeout = fn => { try { fn && fn(); } catch (e) {} return 0; };

const runnable = code + '\n;globalThis.__T = { POINTS, SCHEMES, BUILDS, ACCEPT, S, schemeEditable };';
vm.runInThisContext(runnable, { filename: 'pc-inline.js' });
const T = globalThis.__T;

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 260))); }
};

/* ---------- ① 评估结论回填 ---------- */
console.log('\n[1] 规划工作台的结论回填');
const pt = T.POINTS[0];
pt.plan = '建设';
pt.archive = '';
pt.stage = '建设';
pt.received = true;
pt.judges = [{ who: 'Admin', at: '2026-11-30 15:51', result: '建设', archive: '', basis: '两公里内无同类换电点位，骑手密度高' }];
pt.incomplete = [];
pt.logs = [];
T.S.selPoint = pt.id;
T.S.f.planDraft = null;
T.S.f.planStage = '全部';

let out = global['page_plan']();
check('已保存的结论依据回填到输入框', out.indexOf('两公里内无同类换电点位，骑手密度高') > -1);
check('「建设」按钮处于选中态（class=radio on）', /class="radio on" data-act="pickRes" data-v="建设"/.test(out), out.match(/class="radio[^"]*"[^>]*data-v="建设"/));
check('提示已保存 + 上次判定人/时间', out.indexOf('已保存') > -1 && out.indexOf('上次判定：Admin · 2026-11-30 15:51') > -1);
check('评估依据标记为必填（与后端一致）', /评估依据<span class="req">\*<\/span>/.test(out));

// 换到另一个点位：不能把上一个点位的依据带过去
const pt2 = T.POINTS[1];
pt2.plan = ''; pt2.archive = ''; pt2.judges = []; pt2.stage = '初选';
T.S.f.planDraft = null;
T.S.selPoint = pt2.id;
out = global['page_plan']();
check('换点位后不串用上一条依据', out.indexOf('两公里内无同类换电点位') === -1);
check('无判定时显示当前判定人提示', out.indexOf('系统记录判定人与时间') > -1);
check('草稿按点位隔离（pid 跟着当前点位）', T.S.f.planDraft && T.S.f.planDraft.pid === pt2.id,
  T.S.f.planDraft && T.S.f.planDraft.pid);

/* ---------- ② 方案编辑 ---------- */
console.log('\n[2] 建设方案的编辑入口');
T.SCHEMES.length = 0;
T.SCHEMES.push({
  id: 'SC01', pointId: pt.id, ver: 'V1.0', cabinets: 2, power: '容量20kw', spec: '按下面要求',
  issuedAt: '2026-11-30 14:41', issuedBy: 'Admin',
  files: [{ id: 'ATT-0001', name: '柜位布置图.png', size: 1200, mime: 'image/png', url: '/api/attachments/ATT-0001?k=abcdef1234567890' }]
});
Object.keys(T.BUILDS).forEach(k => delete T.BUILDS[k]);
T.ACCEPT.length = 0;

check('建设中且未提交结果 → 可编辑', T.schemeEditable(T.SCHEMES[0]) === true);

let html2 = global['page_scheme']();
check('方案列表出现「编辑」按钮', html2.indexOf('data-act="editScheme" data-id="SC01"') > -1);
check('可编辑时不显示「已锁定」', html2.indexOf('已锁定') === -1);

T.BUILDS[pt.id] = { pointId: pt.id, photos: 3, submittedAt: '2026-11-30 16:00' };
check('已提交建设结果 → 锁定', T.schemeEditable(T.SCHEMES[0]) === false);
html2 = global['page_scheme']();
check('锁定时操作列显示「已锁定」并保留查看', html2.indexOf('已锁定') > -1 && html2.indexOf('data-act="openScheme"') > -1);

delete T.BUILDS[pt.id];
T.ACCEPT.push({ id: 'AC01', pointId: pt.id, result: '合格', round: 1, at: '2026-11-30 16:10', items: 'b', who: 'Admin' });
check('已进入验收 → 锁定', T.schemeEditable(T.SCHEMES[0]) === false);
T.ACCEPT.length = 0;

pt.stage = '验收';
check('点位不在建设阶段 → 锁定', T.schemeEditable(T.SCHEMES[0]) === false);
pt.stage = '建设';

/* ---------- ③ 资料核对：方案要求与完工实测同屏 ---------- */
console.log('\n[3] 建设与验收的资料核对');
pt.photos = [
  { cat: 'site', label: '现场照片', time: '2026-11-30 14:00', place: '建塘路东', url: '/api/photos/PIC-0001?k=aabbccddeeff0011' },
  { cat: 'around', label: '周边环境', time: '2026-11-30 14:01', place: '建塘路东', url: '/api/photos/PIC-0002?k=aabbccddeeff0012' },
  { cat: 'power', label: '供电条件', time: '2026-11-30 14:02', place: '配电房', url: '' }
];
T.S.f.buildSel = pt.id;
const out3 = global['page_build']();
check('照片直接铺在页面上（不再要人点弹窗）', out3.indexOf('data-act="zoomPhoto"') > -1 &&
  out3.indexOf('/api/photos/PIC-0001') > -1);
check('不再有「点开才看」的资料链角标', out3.indexOf('data-act="showLinkPhotos"') === -1);
check('对照表四列齐全', ['核对项', '方案要求', '完工实测', '结论'].every(t => out3.indexOf(t) > -1));
check('三组资料同屏（现场初选 / 建设方案 / 完工实测）',
  ['现场初选', '建设方案', '完工实测'].every(t => out3.indexOf(t) > -1));
check('现场坐标与地址就地显示', out3.indexOf('坐标 ') > -1);
check('方案全文仍可点开', out3.indexOf('data-act="openScheme" data-id="SC01"') > -1);
check('现场照片只数非完工照片（3 张，不含 build）', out3.indexOf('现场 3 张') > -1);
check('未提交时完工组明确「待现场提交」', out3.indexOf('待现场提交') > -1);
check('未抄表时结论标缺', out3.indexOf('未抄表') > -1 || out3.indexOf('未提交') > -1);

T.BUILDS[pt.id] = { pointId: pt.id, photos: 3, submittedAt: '2026-11-30 16:00' };
pt.photos.push(
  { cat: 'build', label: '柜位', time: '2026-11-30 15:40', place: '现场', url: '/api/photos/PIC-0003?k=aabbccddeeff0013' },
  { cat: 'build', label: '供电', time: '2026-11-30 15:41', place: '现场', url: '/api/photos/PIC-0004?k=aabbccddeeff0014' },
  { cat: 'build', label: '现场', time: '2026-11-30 15:42', place: '现场', url: '/api/photos/PIC-0005?k=aabbccddeeff0015' }
);
const out4 = global['page_build']();
check('完工照片同屏可见', out4.indexOf('/api/photos/PIC-0003') > -1 && out4.indexOf('完工 3 张') > -1);
check('完工时间就地显示', out4.indexOf('2026-11-30 16:00') > -1);

/* 动作存在性：页面上的 data-act 必须有处理函数（点下去不能没反应） */
const hasActs = /\beditScheme: d =>/.test(code) && /\bzoomPhoto: d =>/.test(code) && /\bopenScheme: d =>/.test(code);
check('editScheme / zoomPhoto / openScheme 已注册到 ACTIONS', hasActs);

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败（共 ' + (pass + fail) + ' 项）');
process.exit(fail ? 1 : 0);
