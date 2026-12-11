'use strict';
/**
 * 小程序身份快照校正 自检
 * 运行：node tests/identity-sync.test.js
 *
 * 线上真实场景（2026-12-08）：
 *   U14 廖致清在 PC 端被改成「我方 · 运营管理员」，PC 上能看全部 18 个点位；
 *   同一个小程序里一条数据都没有。原因是登录页「有会话就直接进」，
 *   手机上存的还是**首次登录那一刻的身份快照**（当时是合作方/别的角色），
 *   过滤按旧身份判范围，全被挡掉；退出重进也不好——令牌还在，登录页照样放行。
 *
 * 验四件事：
 *   ① syncViewer 只在身份真变了时才覆盖本机 session，且不动 loginAt；
 *   ② 不是同一账号、viewer 为空时一律不动（不能把 A 的令牌配上 B 的身份）；
 *   ③ pull 拿到 bootstrap 后自动校正，并给一句「账号权限已更新」；
 *   ④ 校正后**这一次**读就用新身份（否则数据是新的、判范围还是旧的，依旧空）。
 */

const storage = {};
const toasts = [];
let bootViewer = null;
let bootPoints = [];
let bootTasks = [];

global.wx = {
  request(opt) {
    const url = String(opt.url || '');
    const respond = obj => opt.success && opt.success({ data: obj, statusCode: 200 });
    if (url.indexOf('/bootstrap') > -1) {
      return respond({
        ok: true,
        data: {
          viewer: bootViewer,
          counties: [{ id: 'C-01', name: '湖州区', partnerId: 'PA-03' }],
          partners: [{ id: 'PA-03', name: '湖州华数', short: '湖州华数', countyId: 'C-01' }],
          points: bootPoints, tasks: bootTasks,
          stations: [], cabinets: [], schemes: [], accepts: [],
          orders: [], messages: [], tenants: [], users: [], roles: [],
          contracts: [], meters: [], bills: [], inspections: [], logs: [], marks: [], params: []
        }
      });
    }
    return respond({ ok: true, data: {} });
  },
  getStorageSync: k => (k in storage ? storage[k] : ''),
  setStorageSync: (k, v) => { storage[k] = v; },
  removeStorageSync: k => { delete storage[k]; },
  showToast: o => toasts.push((o && o.title) || ''),
  showModal() {},
  reLaunch() {},
  switchTab() {},
  navigateTo() {}
};
const appObj = { globalData: {} };
global.getApp = () => appObj;

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(JSON.stringify(extra)).slice(0, 280))); }
};
const section = t => console.log('\n' + t);
const wait = ms => new Promise(r => setTimeout(r, ms));

const auth = require('../utils/auth');
const store = require('../utils/store');
const api = require('../services/api');

function resetStorage() {
  Object.keys(storage).forEach(k => delete storage[k]);
  appObj.globalData = {};
  toasts.length = 0;
}

/** 一个「合作方管理员」的旧快照 */
const OLD_VIEWER = {
  id: 'U14', name: '廖致清', role: 'partner_admin',
  partnerId: 'PA-03', partnerRole: 'admin',
  stationIds: [], caps: ['readonly.partner', 'point.submit']
};
/** PC 端改完之后服务端下发的身份 */
const NEW_VIEWER = {
  id: 'U14', name: '廖致清', role: 'admin',
  partnerId: '', partnerRole: '',
  stationIds: [], caps: ['*'], scope: '我方 · 全部区县', status: '启用'
};

function seedOldSession() {
  resetStorage();
  const u = auth.fromServer(OLD_VIEWER);
  u.loginAt = 1765000000000;   // 固定成「首次登录」那一刻，便于验证不被覆盖
  auth.setSession(u);
  return u;
}

/* ==================================================================== */
(async function run() {
  section('[1] syncViewer：只在身份真变时覆盖');
  let old = seedOldSession();
  check('旧快照是合作方身份', old.role === 'partner' && old.scope.partnerId === 'PA-03', old.role);

  const r1 = auth.syncViewer(NEW_VIEWER);
  const now = auth.currentUser();
  check('角色改了要报 changed', r1.changed === true);
  check('角色从合作方改成我方', now.role === 'our', now.role);
  check('主体清空（我方没有 partnerId）', !now.scope.partnerId, now.scope.partnerId);
  check('权限位跟着服务端走', JSON.stringify(now.caps) === JSON.stringify(['*']), now.caps);
  check('范围文案用服务端算好的', now.scope.desc === '我方 · 全部区县', now.scope.desc);
  check('不覆盖 loginAt（那是这次登录的时间）', now.loginAt === 1765000000000, now.loginAt);
  check('写回了本地 storage', (storage[auth.SESSION_KEY] || {}).role === 'our');

  const r2 = auth.syncViewer(NEW_VIEWER);
  check('同一身份再同步一次不动（避免每次拉库都写 storage）', r2.changed === false);

  section('[2] 不该动的情况');
  seedOldSession();
  const r3 = auth.syncViewer({ id: 'U15', name: '汪洋', role: 'admin', caps: ['*'] });
  check('不是同一账号 → 不动（防止 A 的令牌配上 B 的身份）',
    r3.changed === false && auth.currentUser().role === 'partner', auth.currentUser().role);

  const r4 = auth.syncViewer(null);
  check('viewer 为空 → 不动', r4.changed === false && auth.currentUser().role === 'partner');

  const r5 = auth.syncViewer({});
  check('viewer 没有 id → 不动', r5.changed === false);

  section('[3] 角色没变但负责站点变了');
  seedOldSession();
  const r6 = auth.syncViewer(Object.assign({}, OLD_VIEWER, { stationIds: ['ST-1'] }));
  check('站点范围变了也算变更', r6.changed === true);
  check('站点写进 scope.stations', JSON.stringify(auth.currentUser().scope.stations) === JSON.stringify(['ST-1']),
    auth.currentUser().scope.stations);

  section('[4] pull 之后自动校正');
  resetStorage();
  const stale = auth.fromServer(OLD_VIEWER);
  stale.loginAt = 1765000000000;
  auth.setSession(stale);
  api.setToken('v1.U14.9999999999999.sig');

  store.init(true);
  bootViewer = NEW_VIEWER;
  bootPoints = [
    { id: 'PT001', code: 'XJ-1', name: 'A 点位', countyId: 'C-01', partnerId: 'PA-03', stage: '建设', planResult: '建设', photos: [], logs: [] },
    { id: 'PT002', code: 'XJ-2', name: 'B 点位', countyId: 'C-01', partnerId: 'PA-01', stage: '建设', planResult: '建设', photos: [], logs: [] }
  ];
  bootTasks = [
    { id: 'TK1', pointId: 'PT001', planVersion: 'V1', cabinetCount: 1, status: '待施工', files: [] },
    { id: 'TK2', pointId: 'PT002', planVersion: 'V1', cabinetCount: 1, status: '待施工', files: [] }
  ];

  // 用旧身份对象发请求：这是页面 onShow 时抓到的对象，正常不会自己变
  const staleUser = auth.fromServer(OLD_VIEWER);
  const res = await api.listTasks(staleUser);

  check('请求成功', res.ok === true, res.code);
  check('本机 session 已被服务端校正成我方', auth.currentUser().role === 'our', auth.currentUser().role);
  check('给出「账号权限已更新」提示', toasts.some(t => t.indexOf('权限已更新') > -1), toasts.join('|'));
  check('★ 这一次读就用新身份：两条点位都看得到（旧身份只能看 1 条）',
    (res.data || []).length === 2, (res.data || []).map(x => x.id));
  check('可以立刻下拉刷新拿到全部', (await api.listTasks(auth.currentUser(), 'x')).ok === true);

  section('[5] 静态守则');
  const fs = require('fs');
  const path = require('path');
  const ROOT = path.resolve(__dirname, '..');
  const apiJs = fs.readFileSync(path.join(ROOT, 'services/api.js'), 'utf8');
  const authJs = fs.readFileSync(path.join(ROOT, 'utils/auth.js'), 'utf8');
  const homeJs = fs.readFileSync(path.join(ROOT, 'pages/home/home.js'), 'utf8');
  check('auth 导出 syncViewer', /module\.exports[\s\S]*syncViewer/.test(authJs));
  check('pull 成功后调用 syncViewer', /__hydrateFromUnified\(r\.data\)[\s\S]{0,400}syncViewer/.test(apiJs));
  check('read 用校正后的身份去读（meOf）', /function meOf/.test(apiJs) && /meOf\(user\)/.test(apiJs));
  check('首页入口按最新身份重算', /auth\.currentUser\(\) \|\| user/.test(homeJs) && /buildEntries\(me\)/.test(homeJs));

  console.log('\n────────────────────────────────────');
  console.log('身份快照校正：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();
