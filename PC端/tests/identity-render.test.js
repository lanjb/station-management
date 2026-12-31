'use strict';
/* 库文件隔离：本测试会起后端读真实 bootstrap。数据要与正式库一致，
   但写入（登录/日志）不能落在正式库上——复制一份到临时目录再跑。 */
(function isolateDb() {
  const os = require('os'), fs = require('fs'), path = require('path');
  const tmp = path.join(os.tmpdir(), 'qs-pc-test-db-' + process.pid + '.json');
  try { fs.copyFileSync(path.resolve(__dirname, '../../server/data/db.json'), tmp); } catch (e) { /* 无正式库时用 seed */ }
  process.env.DATA_FILE = tmp;
})();
// 渲染自检用「直传 userId」通道（线上默认关闭，只认登录令牌）
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 按身份渲染自检（无需浏览器）
 * 运行：node tests/identity-render.test.js
 *
 * 查什么：
 *   1. 用服务端真实 bootstrap（已按身份裁剪）灌进 PC 端后，各身份可见页面全部能渲染
 *   2. 页面不含 undefined；合作方现场人员/新主体（无站点无点位）也不会崩
 *   3. 口径统一（2026-12-08）：合作方三种角色可见页面一致（范围只跟主体），租户仍看不到合作方页
 *   4. 越权直接调用页面渲染函数时给出空态而不是抛异常
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = path.resolve(__dirname, '../index.html');
const code = fs.readFileSync(FILE, 'utf8')
  .match(/<script>([\s\S]*?)<\/script>/)[1]
  .replace(/\/\* 启动 \*\/[\s\S]*$/, '');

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
// PC 端脚本自己会调用 fetch（离线探测）；测试自身要用真实 fetch，先留一份
const nativeFetch = global.fetch;
global.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve({ ok: false }) });
// 不覆盖 setTimeout：node 原生 fetch（undici）依赖它，覆盖会导致请求被 terminated

vm.runInThisContext(code + '\n;globalThis.__T = { PAGES, ACTIONS, applyBootstrap, setIdentity, routeAllowed, ROUTE_BY_ROLE };',
  { filename: 'pc-inline.js' });
const T = globalThis.__T;

const { server } = require('../../server/index');
let BASE = '';
async function boot(uid) {
  const r = await nativeFetch(BASE + '/api/bootstrap?userId=' + uid);
  const j = await r.json();
  if (!j.ok) throw new Error('bootstrap 失败：' + (j.message || r.status));
  T.applyBootstrap(j.data);
  T.setIdentity(uid);
  return j.data;
}

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 300))); }
};

// 演示账号可能被后台软删除（U01 / U03）：不在岗就换一个同角色的在岗账号，别让用例被数据状态带红
const _allUsers = (() => {
  try { return JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../server/data/db.json'), 'utf8')).users || []; } catch (e) { return []; }
})();
const _pick = (id, roles) => {
  const alive = _allUsers.filter(u => !u.deleted && u.status === '启用');
  const hit = alive.find(u => u.id === id) || alive.find(u => roles.indexOf(u.role) > -1);
  return hit ? hit.id : id;
};
const CASES = [
  [_pick('U01', ['admin']), '我方 · 运营管理员'],
  [_pick('U03', ['finance', 'admin']), '我方 · 结算'],
  ['U04', '合作方 · 管理员（巧储）'],
  ['U06', '合作方 · 现场人员（2 站）'],
  ['U09', '合作方 · 现场人员（群力全部站点）'],
  ['U10', '合作方 · 只读对账'],
  ['U05', '租户']
];

(async () => {
  // 2026-12-30：PA-01 杭州巧储是平台最高方（总部主体），人员默认全域可见。
  // 临时库显式打标，保证无论从 db.json 还是 seed 起库，都按新口径测。
  try {
    const f = process.env.DATA_FILE;
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    const pa = (j.partners || []).find(p => p.id === 'PA-01');
    if (pa) { pa.isPlatform = true; fs.writeFileSync(f, JSON.stringify(j)); }
  } catch (e) { /* 无库文件时由 seed 兜底，下面 boot 会报错 */ }

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port;

  let platSizes = null;
  for (const [uid, label] of CASES) {
    console.log('\n[' + uid + '] ' + label);
    let d;
    try { d = await boot(uid); } catch (e) { check('拉取统一库', false, e.message); continue; }

    const allowedRoutes = T.PAGES.reduce((a, g) => a.concat(g.items), []).map(i => i.id)
      .filter(r => T.routeAllowed(r));
    check('可见页面 ' + allowedRoutes.length + ' 个（' + allowedRoutes.join(',') + '）', allowedRoutes.length > 0);

    let bad = 0;
    allowedRoutes.forEach(r => {
      const fn = global['page_' + r];
      if (typeof fn !== 'function') { check(r + ' 渲染函数存在', false); bad++; return; }
      let out = '';
      try { out = fn(); } catch (e) { check(r + ' 渲染不抛异常', false, e.message); bad++; return; }
      const hasUndef = typeof out !== 'string' || out.indexOf('undefined') > -1;
      if (hasUndef) {
        check(r + ' 不含 undefined', false, (out.match(/.{0,40}undefined.{0,40}/) || [''])[0]);
        bad++;
      }
    });
    if (!bad) check('所有可见页面渲染正常、无 undefined', true);

    // 越权页面不得可用
    if (uid === 'U06' || uid === 'U09') {
      // 2026-12-08 改口径：可见范围只跟所属主体，现场人员也能进合作方/方案/账单/报表页
      check('现场人员与本主体管理员可见页面一致', T.routeAllowed('partner') && T.routeAllowed('plan') &&
        T.routeAllowed('bill') && T.routeAllowed('report'), '');
      check('现场人员仍可看现场作业页（初选/建设/巡检）',
        T.routeAllowed('intake') && T.routeAllowed('build') && T.routeAllowed('ops'));
    }
    if (uid === 'U10') {
      check('只读对账与本主体管理员可见页面一致', T.routeAllowed('partner') && T.routeAllowed('build') &&
        T.routeAllowed('bill'), '');
    }
    if (uid === 'U05') {
      check('租户看不到合作方页', !T.routeAllowed('partner'));
    }
    if (uid === 'U04') {
      check('合作方管理员可见合作方与人员页', T.routeAllowed('partner'));
      // 2026-12-30 新口径：杭州巧储是平台最高方（总部主体），人员默认全域可见
      check('平台方管理员：viewer.isPlatform = true', d.viewer.isPlatform === true);
      check('平台方管理员可见全部合作方主体（≥2 家）', d.partners.length >= 2, d.partners.map(p => p.id));
      check('平台方人员含别家主体', d.users.some(u => u.partnerId !== 'PA-01'));
      check('平台方点位为全量（≥22）', d.points.length >= 22, d.points.length);
      platSizes = { points: d.points.length, stations: d.stations.length };
    }
    if (uid === 'U06') {
      // 平台方现场人员与管理员同口径（全域），不再按负责站点 / 本人上报裁剪
      check('平台方现场人员同样是全量（与管理员同条数）',
        !!platSizes && d.points.length === platSizes.points && d.stations.length === platSizes.stations,
        { cur: { p: d.points.length, s: d.stations.length }, plat: platSizes });
    }
    if (uid === 'U09') {
      // 普通合作方口径不变：只看本主体（PA-02），跨主体隔离仍生效
      check('普通合作方只返回本主体（PA-02）',
        d.partners.length === 1 && d.partners[0].id === 'PA-02' &&
        d.points.every(p => p.partnerId === 'PA-02') &&
        d.users.every(u => !u.partnerId || u.partnerId === 'PA-02'),
        { partners: d.partners.map(p => p.id), points: d.points.length });
      check('普通合作方点位不超过全量', d.points.length <= 80, d.points.length);
    }
  }

  // 新主体（无站点、无点位）也能渲染：模拟 PA-03 管理员登录
  console.log('\n[新建合作方] 无站点无点位时的页面渲染');
  const empty = {
    viewer: { id: 'U99', name: '吴刚', role: 'partner_admin', partnerId: 'PA-99', partnerRole: 'admin', stationIds: [], scope: '合作方 · 临平城投（临平区）· 本主体全部', caps: ['readonly.partner', 'partner.staff.manage', 'point.submit', 'build.submit', 'inspect.submit', 'workorder.handle', 'export'] },
    users: [{ id: 'U99', name: '吴刚', role: 'partner_admin', partnerRole: 'admin', partnerId: 'PA-99', title: '负责人', stationIds: [], status: '启用', phone: '133****0001', scope: '本主体全部' }],
    roles: [
      { id: 'partner_admin', name: '合作方 · 管理员', short: '合管', caps: ['readonly.partner', 'partner.staff.manage', 'point.submit', 'build.submit', 'inspect.submit', 'workorder.handle', 'export'] }
    ],
    counties: [{ id: 'C-LP', name: '临平区', city: '杭州市', partnerId: 'PA-99' }],
    partners: [{ id: 'PA-99', short: '临平城投', name: '临平城投能源有限公司', countyId: 'C-LP', countyIds: ['C-LP'], contact: '吴刚', phone: '133****0001', scope: '临平区全域', adminUserId: 'U99', status: '合作中', since: '2026-11-26', createdAt: '2026-11-26 10:00' }],
    tenants: [], points: [], stations: [], cabinets: [], schemes: [], tasks: [], builds: {}, accepts: [],
    contracts: [], meters: [], bills: [], inspections: [], orders: [], messages: [], logs: [], marks: [],
    params: [{ key: 'N', label: 'N', value: 2, status: 'confirmed' }],
    enum: {}, meta: { version: '1.0.0' }
  };
  T.applyBootstrap(empty);
  T.setIdentity('U99');
  ['partner', 'ledger', 'intake', 'plan', 'build', 'activate', 'ops', 'bill'].forEach(r => {
    const fn = global['page_' + r];
    let out = '';
    try { out = fn(); } catch (e) { check(r + ' 渲染不抛异常', false, e.message); return; }
    const undef = out.indexOf('undefined');
    check(r + ' 空数据下渲染正常', typeof out === 'string' && out.length > 0 && undef === -1,
      undef > -1 ? out.slice(Math.max(0, undef - 40), undef + 40) : '');
  });
  // 详情面板：本主体无站点
  cached('#drawerRoot').children.length = 0;
  global.showPartnerPanel('PA-99');
  const panel = cached('#drawerRoot').children[cached('#drawerRoot').children.length - 1];
  const ph = panel ? panel.innerHTML : '';
  check('合作方详情面板可打开（无站点）',
    ph.indexOf('panel-hd') > -1 && ph.indexOf('该合作方还没有站点') > -1, ph.slice(0, 160));
  check('面板内容不含 undefined', ph.indexOf('undefined') === -1);

  console.log('\n────────────────────────────────────');
  console.log('按身份渲染自检：' + pass + ' 通过 / ' + fail + ' 失败');
  server.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); server.close(); process.exit(1); });
