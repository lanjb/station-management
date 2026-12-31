'use strict';
/**
 * 小程序「点位展示页按区域 / 状态筛选」自检（纯逻辑 + 静态，无需微信环境）
 * 运行：node tests/points-region-filter.test.js
 *
 * 需求（2026-12-31）：
 *   ①「我的初选点位」「站点建设」两个页面加筛选条件：按区域筛选，区域选项与登录人员的区域匹配
 *     （合作方账号只列自己区域；我方/平台最高方列数据里出现的全部区域）；
 *   ② 状态等直接筛选显示：初选点位沿用状态段选（条数随区域变化）；站点建设新增
 *     全部 / 待建设 / 已挂起 / 待验收 / 已验收状态段选，分组随之收窄；
 *   ③ 区域与状态可叠加；筛选后无数据给「该条件下暂无…」并给「重置筛选」；
 *   ④ 换身份 / 区域调整后原选区县不在了，自动退回「全部区域」，不筛出空列表不自知。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const filters = require('../utils/filters');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 300))); }
};
const section = t => console.log('\n' + t);
const wait = () => new Promise(r => setTimeout(r, 0));

/* ---------------- 1. 公共区域筛选逻辑 ---------------- */
section('[1] 区域筛选公共逻辑（utils/filters）');
{
  const mixed = [
    { county: '萧山区' }, { county: '余杭区' }, { county: '萧山区' }, { county: '—' }, {}
  ];
  const our = { role: 'our', scope: { counties: null } };
  const partner = { role: 'partner', scope: { partnerId: 'PA-01', counties: ['萧山区'] } };

  check('我方：区县去重归集、略过空值，首项「全部区域」',
    JSON.stringify(filters.countyOptions(mixed, our)) === JSON.stringify(['全部区域', '萧山区', '余杭区']),
    JSON.stringify(filters.countyOptions(mixed, our)));
  check('合作方：只列本人区域（范围外的余杭区不出现）',
    JSON.stringify(filters.countyOptions(mixed, partner)) === JSON.stringify(['全部区域', '萧山区']),
    JSON.stringify(filters.countyOptions(mixed, partner)));
  check('空列表仍给「全部区域」', JSON.stringify(filters.countyOptions([], partner)) === JSON.stringify(['全部区域']));
  check('countyOf：0 = 全部（空串）', filters.countyOf(['全部区域', '萧山区'], 0) === '');
  check('countyOf：取到选中区县', filters.countyOf(['全部区域', '萧山区'], 1) === '萧山区');
  check('countyOf：越界当全部', filters.countyOf(['全部区域', '萧山区'], 9) === '' && filters.countyOf(null, 1) === '');
  check('matchCounty：未选区域全命中', filters.matchCounty({ county: '余杭区' }, '') === true);
  check('matchCounty：按区县名精确命中', filters.matchCounty({ county: '萧山区' }, '萧山区') === true &&
    filters.matchCounty({ county: '余杭区' }, '萧山区') === false);
  check('indexOfCounty：按区县名回算下标', filters.indexOfCounty(['全部区域', '萧山区', '余杭区'], '余杭区') === 2);
  check('indexOfCounty：区县不在了退回 0', filters.indexOfCounty(['全部区域', '萧山区'], '余杭区') === 0 &&
    filters.indexOfCounty(['全部区域', '萧山区'], '') === 0);
}

/* ---------------- 页面运行桩 ---------------- */
const apiPath = require.resolve('../services/api');
const pagePath = require.resolve('../utils/page');
let pointsPayload = { ok: true, data: [] };
let tasksPayload = { ok: true, data: [] };
const navCalls = [];
global.wx = {
  reLaunch: o => navCalls.push(o && o.url),
  navigateTo: o => navCalls.push(o && o.url),
  switchTab: o => navCalls.push(o && o.url),
  stopPullDownRefresh() {},
  showToast() {}, showLoading() {}, hideLoading() {}, showModal() {}
};
require.cache[apiPath] = {
  id: apiPath, filename: apiPath, loaded: true, exports: {
    listPoints: () => Promise.resolve(pointsPayload),
    listTasks: () => Promise.resolve(tasksPayload),
    listStations: () => Promise.resolve({ ok: true, data: [] }),
    listInspections: () => Promise.resolve({ ok: true, data: [] })
  }
};
const currentUserRef = { user: null };
require.cache[pagePath] = {
  id: pagePath, filename: pagePath, loaded: true, exports: {
    setTab() {},
    requireUser: () => currentUserRef.user,
    toast() {}, denyTo() {}, back() {}
  }
};

let pointsCfg = null, tasksCfg = null;
global.Page = cfg => {
  if (!pointsCfg && cfg && typeof cfg.onFilter === 'function') { pointsCfg = cfg; return; }
  tasksCfg = cfg;
};
require('../pages/points/points.js');
require('../pages/tasks/tasks.js');

function mk(cfg, data) {
  const inst = Object.assign({}, cfg);
  inst.data = Object.assign({}, JSON.parse(JSON.stringify(cfg.data)), data || {});
  inst.setData = function (patch) { Object.assign(this.data, patch); };
  return inst;
}

/* ---------------- 2. 我的初选点位 ---------------- */
(async () => {
  section('[2] 我的初选点位：区域 + 状态筛选');
  const pointsJs = read('pages/points/points.js');
  const pointsWxml = read('pages/points/points.wxml');

  const P1 = { id: 'PT1', name: 'A', county: '萧山区', statusKey: 'PENDING_PLAN', statusLabel: '待规划' };
  const P2 = { id: 'PT2', name: 'B', county: '萧山区', statusKey: 'BUILDING', statusLabel: '建设中' };
  const P3 = { id: 'PT3', name: 'C', county: '萧山区', statusKey: 'HOLD', statusLabel: '已挂起' };
  const P4 = { id: 'PT4', name: 'D', county: '余杭区', statusKey: 'PENDING_PLAN', statusLabel: '待规划' };

  // 合作方账号：服务端已裁剪为本主体 + 萧山区
  const partner = { id: 'U04', uid: 'U04', name: '王海', role: 'partner', partnerRole: 'admin',
    scope: { partnerId: 'PA-01', counties: ['萧山区'], desc: '杭州巧储 · 萧山区 · 本主体全部' } };
  pointsPayload = { ok: true, data: [P1, P2, P3] };
  currentUserRef.user = partner;

  const pg = mk(pointsCfg);
  pg.load(partner);
  await wait();
  check('加载后列出全部点位', pg.data.all.length === 3 && pg.data.list.length === 3);
  check('区域选项与登录人员区域匹配（只有萧山区）',
    JSON.stringify(pg.data.countyOptions) === JSON.stringify(['全部区域', '萧山区']), JSON.stringify(pg.data.countyOptions));
  check('状态计数含全部与各状态', pg.data.counts.all === 3 && pg.data.counts.PENDING_PLAN === 1 && pg.data.counts.BUILDING === 1 && pg.data.counts.HOLD === 1,
    JSON.stringify(pg.data.counts));

  // 切区域
  pg.onCountyChange({ detail: { value: 1 } });
  check('选萧山区后区县状态写入', pg.data.county === '萧山区' && pg.data.countyIndex === 1);
  check('列表仍 3 条（都是萧山）', pg.data.list.length === 3);

  // 区域 + 状态叠加
  pg.onFilter({ currentTarget: { dataset: { key: 'pending_plan' } } });
  // 真实 key 是 PENDING_PLAN；上一行验证非匹配 key 不会误留数据
  check('未知状态 key 不返回数据', pg.data.list.length === 0, pg.data.list.length);
  pg.onFilter({ currentTarget: { dataset: { key: 'PENDING_PLAN' } } });
  check('状态筛选按 statusKey 精确匹配', pg.data.list.length === 1 && pg.data.list[0].id === 'PT1');
  check('状态计数仍按当前区域（all=3）', pg.data.counts.all === 3 && pg.data.counts.PENDING_PLAN === 1);

  // 我方视角：数据里出现两个区县，选项都列
  const our = { id: 'U02', uid: 'U02', name: '周颖', role: 'our', scope: { counties: null, desc: '我方 · 全部区县' } };
  pointsPayload = { ok: true, data: [P1, P2, P4] };
  currentUserRef.user = our;
  const pg2 = mk(pointsCfg);
  pg2.load(our);
  await wait();
  check('我方账号区域选项列出数据里全部区县',
    JSON.stringify(pg2.data.countyOptions) === JSON.stringify(['全部区域', '萧山区', '余杭区']), JSON.stringify(pg2.data.countyOptions));
  pg2.onCountyChange({ detail: { value: 2 } }); // 余杭区
  check('选余杭区后只剩余杭点位', pg2.data.county === '余杭区' && pg2.data.list.length === 1 && pg2.data.list[0].id === 'PT4');
  check('区域切换后各状态条数跟着变（待规划=1）', pg2.data.counts.all === 1 && pg2.data.counts.PENDING_PLAN === 1 && !pg2.data.counts.BUILDING,
    JSON.stringify(pg2.data.counts));

  // 空态 → 重置筛选（不跳上报）
  pg2.onFilter({ currentTarget: { dataset: { key: 'INVALID' } } });
  check('筛选无结果显示空列表', pg2.data.list.length === 0);
  navCalls.length = 0;
  pg2.onEmptyAction();
  check('空态点「重置筛选」恢复全部并清区域', pg2.data.filter === 'all' && pg2.data.county === '' && pg2.data.countyIndex === 0 && pg2.data.list.length === 3);
  check('有筛选时的空态动作不跳上报页', navCalls.length === 0, JSON.stringify(navCalls));
  pg2.onEmptyAction();
  check('无筛选时点空态动作去上报', navCalls.indexOf('/pages/report/report') > -1, JSON.stringify(navCalls));

  // 换身份后原选区县不在新范围：自动退回全部区域
  const pg3 = mk(pointsCfg, { county: '余杭区', countyIndex: 2 });
  pointsPayload = { ok: true, data: [P1, P2] }; // 新身份（合作方）只有萧山区数据
  const partner2 = { id: 'U09', uid: 'U09', name: '赵敏', role: 'partner', scope: { partnerId: 'PA-02', counties: ['萧山区'] } };
  pg3.load(partner2);
  await wait();
  check('原选区县不在新范围 → 自动退回全部区域', pg3.data.county === '' && pg3.data.countyIndex === 0 && pg3.data.list.length === 2,
    JSON.stringify({ county: pg3.data.county, idx: pg3.data.countyIndex }));

  // 静态：入口与文案
  check('页面有区域选择器（picker + onCountyChange）', /<picker[^>]*range="\{\{countyOptions\}\}"[^>]*bindchange="onCountyChange"/.test(pointsWxml));
  check('状态条数用 counts[item.key]（随区域变化）', pointsWxml.indexOf('counts[item.key]') > -1 && !/all\.length/.test(pointsWxml));
  check('空态按「区域或状态筛选」给「重置筛选」', pointsWxml.indexOf('重置筛选') > -1 && pointsWxml.indexOf('bind:action="onEmptyAction"') > -1);
  check('js 调公共区域逻辑（countyOptions / matchCounty / countyOf）',
    pointsJs.indexOf("require('../../utils/filters')") > -1 && pointsJs.indexOf('filters.countyOptions') > -1 &&
    pointsJs.indexOf('filters.matchCounty') > -1 && pointsJs.indexOf('filters.countyOf') > -1);

  /* ---------------- 3. 站点建设 ---------------- */
  section('[3] 站点建设：区域 + 状态筛选');
  const tasksJs = read('pages/tasks/tasks.js');
  const tasksWxml = read('pages/tasks/tasks.wxml');

  const T1 = { id: 'T1', name: '萧山待建', county: '萧山区', stage: '建设', task: { planVersion: 'V1.0' } };
  const T2 = { id: 'T2', name: '余杭挂起', county: '余杭区', stage: '建设', task: { planVersion: 'V1.0' }, holdInfo: { reason: '物业不同意' } };
  const T3 = { id: 'T3', name: '萧山待验收', county: '萧山区', stage: '验收', acceptPassed: false, task: {} };
  const T4 = { id: 'T4', name: '萧山已验收', county: '萧山区', stage: '验收', acceptPassed: true, task: {} };
  const T5 = { id: 'T5', name: '萧山其他', county: '萧山区', stage: '规划', statusKey: 'PLANNING' };
  tasksPayload = { ok: true, data: [T1, T2, T3, T4, T5] };
  currentUserRef.user = our;

  const tp = mk(tasksCfg);
  tp.load(our);
  await wait();
  check('默认分四组：待建设 / 已挂起 / 待验收 / 已验收',
    JSON.stringify(tp.data.groups.map(g => g.key)) === JSON.stringify(['pending', 'hold', 'accepting', 'passed']), JSON.stringify(tp.data.groups.map(g => g.key)));
  check('待建设不含挂起（挂起单独成组）', tp.data.groups[0].items.length === 1 && tp.data.groups[0].items[0].id === 'T1' &&
    tp.data.groups[1].items.length === 1 && tp.data.groups[1].items[0].id === 'T2');
  check('状态筛选条数：全部5 / 待建设1 / 已挂起1 / 待验收1 / 已验收1',
    JSON.stringify(tp.data.statusCounts) === JSON.stringify({ all: 5, pending: 1, hold: 1, accepting: 1, passed: 1 }),
    JSON.stringify(tp.data.statusCounts));
  check('区域选项列出数据里全部区县',
    JSON.stringify(tp.data.countyOptions) === JSON.stringify(['全部区域', '萧山区', '余杭区']), JSON.stringify(tp.data.countyOptions));
  check('其他状态含未进组的点位', tp.data.others.length === 1 && tp.data.others[0].id === 'T5');
  check('默认不显示空态', tp.data.empty === false);

  // 区域筛选
  tp.onCountyChange({ detail: { value: 2 } });
  check('选余杭区后只剩余杭任务（挂起项落在已挂起组）', tp.data.county === '余杭区' && tp.data.groups.length === 1 &&
    tp.data.groups[0].key === 'hold' && tp.data.groups[0].items.length === 1 && tp.data.groups[0].items[0].id === 'T2');
  check('区域筛选后状态条数跟着变（全部1/待建设0/已挂起1）',
    JSON.stringify(tp.data.statusCounts) === JSON.stringify({ all: 1, pending: 0, hold: 1, accepting: 0, passed: 0 }),
    JSON.stringify(tp.data.statusCounts));
  check('区域筛选后「其他状态」也为空', tp.data.others.length === 0);

  // 状态筛选：已挂起（单独一组）
  tp.onCountyChange({ detail: { value: 0 } });
  tp.onStatusFilter({ currentTarget: { dataset: { key: 'hold' } } });
  check('选「已挂起」只剩挂起项并单独成组', tp.data.groups.length === 1 && tp.data.groups[0].key === 'hold' &&
    tp.data.groups[0].title === '已挂起' && tp.data.groups[0].items.length === 1 && tp.data.groups[0].items[0].id === 'T2');

  // 状态筛选：待验收
  tp.onStatusFilter({ currentTarget: { dataset: { key: 'accepting' } } });
  check('选「待验收」只剩待验收组', tp.data.groups.length === 1 && tp.data.groups[0].key === 'accepting' && tp.data.groups[0].items[0].id === 'T3');
  check('状态筛选生效时「其他状态」收起', tasksWxml.indexOf("others.length && statusFilter === 'all'") > -1);

  // 区域 + 状态叠加 → 空态 → 重置
  tp.onCountyChange({ detail: { value: 1 } }); // 萧山区
  tp.onStatusFilter({ currentTarget: { dataset: { key: 'hold' } } }); // 萧山没有挂起项
  check('区域 + 状态无结果 → 空态', tp.data.groups.length === 0 && tp.data.empty === true);
  tp.onEmptyAction();
  check('空态「重置筛选」恢复全部与默认状态', tp.data.statusFilter === 'all' && tp.data.county === '' && tp.data.countyIndex === 0 &&
    tp.data.groups.length === 4 && tp.data.empty === false);

  // 待建设筛选（不含挂起）
  tp.onStatusFilter({ currentTarget: { dataset: { key: 'pending' } } });
  check('选「待建设」只列可动手的待建设项（挂起项不混入）', tp.data.groups.length === 1 && tp.data.groups[0].key === 'pending' &&
    tp.data.groups[0].items.length === 1 && tp.data.groups[0].items[0].id === 'T1');

  // 合作方账号：区域选项只列自己区域
  const tp2 = mk(tasksCfg, { county: '', countyIndex: 0 });
  tasksPayload = { ok: true, data: [T1, T3] };
  tp2.load(partner);
  await wait();
  check('合作方站点建设只列本人区域选项',
    JSON.stringify(tp2.data.countyOptions) === JSON.stringify(['全部区域', '萧山区']), JSON.stringify(tp2.data.countyOptions));

  // 静态
  check('站点建设有区域选择器', /<picker[^>]*range="\{\{countyOptions\}\}"[^>]*bindchange="onCountyChange"/.test(tasksWxml));
  check('站点建设有状态筛选条（statusFilters / onStatusFilter）',
    tasksWxml.indexOf('statusFilters') > -1 && tasksWxml.indexOf('bindtap="onStatusFilter"') > -1 && tasksWxml.indexOf('statusCounts[item.key]') > -1);
  check('状态项齐全：全部/待建设/已挂起/待验收/已验收',
    ['全部', '待建设', '已挂起', '待验收', '已验收'].every(l => tasksJs.indexOf("label: '" + l + "'") > -1));
  check('空态按筛选条件给「该条件下暂无建设任务」+ 重置',
    tasksWxml.indexOf('该条件下暂无建设任务') > -1 && tasksWxml.indexOf('重置筛选') > -1 && tasksWxml.indexOf('bind:action="onEmptyAction"') > -1);
  check('原分组与验收分流口径未变',
    tasksJs.indexOf("title: '待建设'") > -1 && tasksJs.indexOf("title: '待验收'") > -1 && tasksJs.indexOf("title: '已验收'") > -1 &&
    tasksJs.indexOf("x.stage === '验收' && !x.acceptPassed") > -1);

  console.log('\n────────────────────────────────────');
  console.log('点位区域/状态筛选（小程序）：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();
