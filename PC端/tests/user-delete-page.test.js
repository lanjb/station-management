'use strict';
/**
 * PC 端「账号删除（软删除）」自检
 * 运行：node tests/user-delete-page.test.js
 *
 * 业务口径（2026-12-30）：
 *   ① 用户·权限·日志列表：操作列对可管理账号提供「删除」，自己的账号不给删；
 *   ② 已删除账号：状态列显示「已删除」+ 删除时间 + 数据保留，操作列只剩「查看 / 恢复」；
 *   ③ 删除/恢复都先弹确认框，写清「打标识、改状态、数据保留」；取消则不发请求；
 *   ④ 已删除账号不能再编辑 / 重置密码 / 登录说明 / 改状态；人员统计不计入在岗人数。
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

const runnable = code + '\n;globalThis.__T = { ACTIONS, API, page_system, page_partner, ' +
  'replaceAll, setIdentity, POINTS, STATIONS, PARTNERS, COUNTIES, USERS, ROLES, TENANTS, ENUM, S, ' +
  'userIsActive, partnerStaffOf, partnerAdminOf, canManageUsers, ' +
  'ME: () => me };';
vm.runInThisContext(runnable, { filename: 'pc-inline.js' });
const T = globalThis.__T;

let lastToast = null;
globalThis.toast = (m, k) => { lastToast = { m, k }; };
let lastDrawer = null;
globalThis.openDrawer = cfg => { lastDrawer = cfg; };
let confirmAnswer = true, confirmCfg = null, confirmCount = 0;
globalThis.confirmModal = async opt => { confirmCfg = opt; confirmCount++; return confirmAnswer; };

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 300))); }
};
const section = t => console.log('\n' + t);

/* ---------------- 造一份最小数据 ---------------- */
T.replaceAll(T.ROLES, [
  { id: 'admin', name: '平台管理员', short: '管理员', caps: ['*'] },
  { id: 'planner', name: '规划评审', short: '规划', caps: ['plan.assess'] },
  { id: 'partner_admin', name: '合作方管理员', short: '合作方管理员', caps: ['partner.staff.manage'] },
  { id: 'partner_staff', name: '合作方现场人员', short: '现场', caps: ['point.submit'] }
]);
T.replaceAll(T.COUNTIES, [
  { id: 'C-XS', name: '萧山区', city: '杭州市', partnerId: 'PA-01', parentId: '' }
]);
T.replaceAll(T.PARTNERS, [
  { id: 'PA-01', name: '杭州巧储新能源科技有限公司', short: '杭州巧储', countyIds: ['C-XS'], status: '合作中', isPlatform: true, adminUserId: 'U04' }
]);
T.replaceAll(T.TENANTS, []);
T.replaceAll(T.STATIONS, []);
T.replaceAll(T.POINTS, []);
T.replaceAll(T.USERS, [
  { id: 'U01', name: '沈立群', role: 'admin', phone: '138****2210', status: '启用' },
  { id: 'U02', name: '周颖', role: 'planner', phone: '139****7781', status: '启用' },
  {
    id: 'U04', name: '巧储 · 王海', role: 'partner_admin', partnerRole: 'admin', partnerId: 'PA-01',
    phone: '135****3302', countyIds: [], stationIds: [], title: '负责人', status: '启用'
  },
  {
    id: 'U07', name: '李强', role: 'partner_staff', partnerRole: 'staff', partnerId: 'PA-01',
    phone: '138****1103', countyIds: [], stationIds: [], title: '选址员', status: '启用'
  },
  {
    id: 'U08', name: '赵敏', role: 'partner_staff', partnerRole: 'staff', partnerId: 'PA-01',
    phone: '133****5567', countyIds: [], stationIds: [], title: '选址员', status: '已删除',
    deleted: true, deletedAt: '2026-12-30 18:20', deletedBy: 'U01'
  }
]);
T.setIdentity('U01');
T.S.tabs.system = 'user';
T.S.tabs.partner = 'staff';

/* ---------------- 1. 用户列表渲染 ---------------- */
section('[1] 用户列表默认不显示已删除账号（账号范围：在岗 / 含已删除）');
{
  T.S.f.userScope = '';
  const html = T.page_system();
  check('在岗账号有「删除」按钮', /data-act="deleteUser" data-id="U07"/.test(html));
  check('不能删除自己的账号（U01 无删除按钮）', !/data-act="deleteUser" data-id="U01"/.test(html));
  check('已删除账号默认不在用户列表显示', html.indexOf('赵敏') === -1 && !/data-act="restoreUser" data-id="U08"/.test(html));
  check('在岗账号正常显示', html.indexOf('李强') > -1 && html.indexOf('巧储 · 王海') > -1);
  check('账号范围切换器默认「在岗账号」，并带已删除数量', /data-filter="userScope"/.test(html) && /<option value="active" selected>在岗账号<\/option>/.test(html) && /含已删除（1）/.test(html));
  check('页面说明写清软删除语义与默认隐藏', /软删除/.test(html) && /全部保留/.test(html) && /默认不在列表显示/.test(html));

  T.S.f.userScope = 'all';
  const all = T.page_system();
  check('切到「含已删除」后出现已删除账号', all.indexOf('赵敏') > -1 && /data-act="restoreUser" data-id="U08"/.test(all));
  check('已删除账号进入「恢复」入口，不再给编辑/重置密码/删除', /data-act="restoreUser" data-id="U08"/.test(all) &&
    !/data-act="editUser" data-id="U08"/.test(all) &&
    !/data-act="resetPwd" data-id="U08"/.test(all) &&
    !/data-act="deleteUser" data-id="U08"/.test(all));
  check('已删除账号状态列显示「已删除」与「数据保留」', /已删除<\/span>/.test(all) && /数据保留/.test(all));
  check('已删除账号名称旁有「已删除」标记', all.indexOf('赵敏') > -1 && all.indexOf('已删除</span>') > -1);
  check('切换器回显「含已删除」', /<option value="all" selected>/.test(all));
  T.S.f.userScope = '';
}

section('[2] 非管理员：看不到删除 / 恢复入口');
{
  T.setIdentity('U02');
  const html = T.page_system();
  check('规划评审无删除按钮', !/data-act="deleteUser"/.test(html));
  check('规划评审无恢复按钮', !/data-act="restoreUser"/.test(html));
  check('合作方人员列表同样标记已删除并收起操作', (() => {
    T.setIdentity('U04');
    const h = T.page_partner();
    return /data-act="toggleStaff" data-id="U07"/.test(h) && !/data-act="toggleStaff" data-id="U08"/.test(h);
  })());
  T.setIdentity('U01');
}

/* ---------------- 3. 删除 / 恢复动作 ---------------- */
(async () => {
  section('[3] 删除动作：确认框 + DELETE 请求');
  const calls = [];
  T.API.push = (m, p, body, opt) => { calls.push({ m, p, body, opt }); return Promise.resolve({ id: 'U07', deleted: true }); };

  confirmAnswer = false; confirmCount = 0;
  await T.ACTIONS.deleteUser({ id: 'U07' });
  check('取消确认则不发请求', calls.length === 0, JSON.stringify(calls));
  check('确认框写清打标识 / 改状态 / 数据保留', /删除账号/.test(confirmCfg.title) && /标识/.test(confirmCfg.html) &&
    /已删除/.test(confirmCfg.html) && /全部保留/.test(confirmCfg.html) && /不能登录/.test(confirmCfg.html), confirmCfg.html);
  check('删除按钮为危险操作样式', confirmCfg.danger === true);

  confirmAnswer = true;
  await T.ACTIONS.deleteUser({ id: 'U07' });
  check('确认后发 DELETE /api/users/U07', calls.length === 1 && calls[0].m === 'DELETE' && calls[0].p === '/api/users/U07', JSON.stringify(calls[0] && { m: calls[0].m, p: calls[0].p }));
  check('成功提示写明已打标识、数据保留', /数据保留/.test((calls[0].opt || {}).toast || ''), calls[0].opt && calls[0].opt.toast);

  calls.length = 0;
  await T.ACTIONS.deleteUser({ id: 'U01' });
  check('删自己被拦，不发请求', calls.length === 0 && /不能删除自己/.test((lastToast || {}).m || ''), (lastToast || {}).m);

  section('[4] 恢复动作：POST /restore，状态先置停用');
  calls.length = 0;
  confirmAnswer = false;
  await T.ACTIONS.restoreUser({ id: 'U08' });
  check('取消恢复不发请求', calls.length === 0);
  confirmAnswer = true;
  await T.ACTIONS.restoreUser({ id: 'U08' });
  check('确认后 POST /api/users/U08/restore', calls.length === 1 && calls[0].m === 'POST' && calls[0].p === '/api/users/U08/restore', JSON.stringify(calls[0] && { m: calls[0].m, p: calls[0].p }));
  check('恢复提示写明先置停用、确认后再启用', /停用/.test(confirmCfg.html) && /启用/.test(confirmCfg.html), confirmCfg.html);

  section('[5] 已删除账号冻结：编辑 / 重置密码 / 登录说明都被拦');
  lastDrawer = null; lastToast = null;
  T.ACTIONS.editUser({ id: 'U08' });
  check('已删除账号不能打开编辑表单', lastDrawer === null && /已删除/.test((lastToast || {}).m || ''), (lastToast || {}).m);
  lastDrawer = null; lastToast = null;
  T.ACTIONS.resetPwd({ id: 'U08' });
  check('已删除账号不能重置密码', lastDrawer === null && /已删除/.test((lastToast || {}).m || ''), (lastToast || {}).m);
  lastToast = null;
  T.ACTIONS.bindWx({ id: 'U08' });
  check('已删除账号不能查看/变更登录说明', /已删除/.test((lastToast || {}).m || ''), (lastToast || {}).m);

  section('[6] 在岗统计与管理员识别不计已删除账号');
  check('userIsActive：启用才算在岗', T.userIsActive(T.USERS.find(u => u.id === 'U07')) === true &&
    T.userIsActive(T.USERS.find(u => u.id === 'U08')) === false);
  check('partnerStaffOf 不含已删除人员', T.partnerStaffOf({ id: 'PA-01' }).every(u => !u.deleted) &&
    T.partnerStaffOf({ id: 'PA-01' }).length === 2);
  T.PARTNERS[0].adminUserId = 'U08';   // 管理员被删除：不再识别为在岗管理员
  check('partnerAdminOf 跳过已删除的管理员', T.partnerAdminOf(T.PARTNERS[0]) === null);
  T.PARTNERS[0].adminUserId = 'U04';
  check('正常管理员仍可识别', (T.partnerAdminOf(T.PARTNERS[0]) || {}).id === 'U04');

  section('[7] 源码级：删除/恢复走真实接口');
  check('用户列表含 deleteUser / restoreUser 动作', /data-act="deleteUser"/.test(src) && /data-act="restoreUser"/.test(src));
  check('删除接口为 DELETE /api/users/:id', /'DELETE', '\/api\/users\/' \+ u\.id/.test(src));
  check('恢复接口为 POST /api/users/:id/restore', /'\/api\/users\/' \+ u\.id \+ '\/restore'/.test(src));
  check('用户列表有「账号范围」切换器（在岗 / 含已删除）', /data-filter="userScope"/.test(src) && /userScope === 'all' \? USERS : USERS\.filter\(u => !u\.deleted\)/.test(src));
  check('删除确认框提示默认不再显示、切含已删除可恢复', /含已删除/.test(src) && /默认不在列表显示/.test(src));

  console.log('\n────────────────────────────────────');
  console.log('账号删除（PC 页面）：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();
