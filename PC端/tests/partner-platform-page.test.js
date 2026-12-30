'use strict';
/**
 * PC 端「平台最高方（总部主体）」展示与表单自检
 * 运行：node tests/partner-platform-page.test.js
 *
 * 业务口径（2026-12-30）：
 *   ① 杭州巧储这类总部主体在合作方上打 isPlatform 标记；
 *   ② 该主体「管辖区域」显示「全部区域 · 平台最高方」，不再只写单个区县；
 *   ③ 该主体人员「数据区域」显示「全部区域（平台方自动）」，人员表单不再让他选区域；
 *   ④ 编辑/新增合作方表单可勾选「平台最高方」，提交带 isPlatform 布尔值。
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

const runnable = code + '\n;globalThis.__T = { ACTIONS, API, page_partner, openStaffEditor, openStaffDrawer, ' +
  'partnerRegionChips, partnerCountyLabel, partnerIsPlatform, partnerCountyNames, userRegionText, ' +
  'replaceAll, setIdentity, PARTNERS, COUNTIES, USERS, STATIONS, ROLES, S, ME: () => me, T: (k, v) => { S.tabs[k] = v; }, ' +
  'LAST: () => globalThis.__lastCfg };';
vm.runInThisContext(runnable, { filename: 'pc-inline.js' });
const T = globalThis.__T;

globalThis.__lastCfg = null;
globalThis.openDrawer = cfg => { globalThis.__lastCfg = cfg; };

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 300))); }
};
const section = t => console.log('\n' + t);
const fieldOf = (cfg, k) => (cfg.fields || []).filter(f => f.k === k)[0] || null;

/* ---------------- 造一份最小数据：PA-T 是平台最高方，PA-O 是普通合作方 ---------------- */
T.replaceAll(T.ROLES, [
  { id: 'admin', name: '平台管理员', short: '运营', caps: ['*'] },
  { id: 'partner_admin', name: '合作方管理员', short: '合管', caps: ['partner.staff.manage', 'point.submit'] },
  { id: 'partner_staff', name: '合作方现场人员', short: '合现', caps: ['point.submit'] },
  { id: 'partner', name: '合作方只读对账', short: '合账', caps: ['readonly.partner'] }
]);
T.replaceAll(T.PARTNERS, [
  { id: 'PA-T', name: '杭州巧储新能源科技有限公司', short: '杭州巧储', countyIds: ['C-A'], status: '合作中', isPlatform: true, adminUserId: 'U12' },
  { id: 'PA-O', name: '群力资产管理有限公司', short: '群力资产', countyIds: ['C-B'], status: '合作中', adminUserId: 'U20' }
]);
T.replaceAll(T.COUNTIES, [
  { id: 'C-A', name: '萧山区', city: '杭州市', partnerId: 'PA-T', parentId: '' },
  { id: 'C-B', name: '余杭区', city: '杭州市', partnerId: 'PA-O', parentId: '' }
]);
T.replaceAll(T.USERS, [
  { id: 'U01', name: 'Admin', role: 'admin', phone: '138****0000', caps: ['*'], status: '启用' },
  { id: 'U12', name: '巧储 · 王海', role: 'partner_admin', partnerRole: 'admin', partnerId: 'PA-T', phone: '135****3302', countyIds: ['C-A'], stationIds: [], title: '负责人', status: '启用' },
  { id: 'U13', name: '张伟', role: 'partner_staff', partnerRole: 'staff', partnerId: 'PA-T', phone: '138****1102', countyIds: [], stationIds: [], title: '选址员', status: '启用' },
  { id: 'U20', name: '赵敏', role: 'partner_admin', partnerRole: 'admin', partnerId: 'PA-O', phone: '133****5567', countyIds: ['C-B'], stationIds: [], title: '负责人', status: '启用' }
]);
T.replaceAll(T.STATIONS, []);
T.setIdentity('U01');

/* ---------------- 1. 区域展示 ---------------- */
section('[1] 管辖区域：平台最高方显示「全部区域」，普通合作方照旧');
{
  const plat = T.PARTNERS.find(p => p.id === 'PA-T');
  const normal = T.PARTNERS.find(p => p.id === 'PA-O');
  const ph = T.partnerRegionChips(plat);
  check('平台方 chips 含「全部区域」', ph.indexOf('全部区域') > -1, ph);
  check('平台方 chips 含「平台最高方」', ph.indexOf('平台最高方') > -1, ph);
  check('平台方不再只写萧山区', ph.indexOf('>萧山区<') === -1, ph);
  const nh = T.partnerRegionChips(normal);
  check('普通合作方仍显示区域名', nh.indexOf('>余杭区<') > -1 && nh.indexOf('平台最高方') === -1, nh);
  check('纯文本：平台方 = 全部区域（平台最高方）', T.partnerCountyLabel(plat) === '全部区域（平台最高方）', T.partnerCountyLabel(plat));
  check('纯文本：普通合作方 = 余杭区', T.partnerCountyLabel(normal) === '余杭区', T.partnerCountyLabel(normal));
}

section('[2] 人员数据区域：平台方人员自动全域，不显示成单个区县');
{
  const u12 = T.USERS.find(u => u.id === 'U12');
  const u20 = T.USERS.find(u => u.id === 'U20');
  check('PA-T 人员显示「全部区域（平台方自动）」', T.userRegionText(u12) === '全部区域（平台方自动）', T.userRegionText(u12));
  check('普通合作方人员仍按配置显示', T.userRegionText(u20) === '余杭区', T.userRegionText(u20));
  check('普通主体未配区域仍是「本主体全部区域」', T.userRegionText({ partnerId: 'PA-O', countyIds: [] }) === '本主体全部区域', T.userRegionText({ partnerId: 'PA-O', countyIds: [] }));
}

/* ---------------- 3. 合作方列表 / 详情渲染 ---------------- */
section('[3] 合作方列表页渲染');
{
  T.T('partner', 'list');
  const html = T.page_partner();
  check('列表里有「全部区域」', html.indexOf('全部区域') > -1);
  check('列表里有「平台最高方」标记', html.indexOf('平台最高方') > -1);
  check('普通合作方仍显示余杭区', html.indexOf('>余杭区<') > -1);
  check('页面说明写明平台最高方默认全域', /平台最高方（总部主体）<\/b>：该主体人员默认查看全部区域数据/.test(html));
}

/* ---------------- 4. 编辑合作方表单：平台最高方开关 ---------------- */
section('[4] 编辑合作方：平台最高方开关与提交值');
(async () => {
  let captured = null;
  T.API.pull = () => Promise.resolve(true);
  T.API.push = (m, p, body) => { captured = { m, p, body }; return Promise.resolve({ ok: true }); };

  await T.ACTIONS.editPartner({ id: 'PA-T' });
  const cfg = T.LAST();
  const f = fieldOf(cfg, 'isPlatform');
  check('有「平台最高方」字段', !!f);
  check('是单选（否/是）', f && f.type === 'radio' && f.opts.length === 2, f && f.type);
  check('平台方回填 value = 1', f && f.value === '1', f && f.value);
  check('说明写清默认查看全部区域数据', /默认查看全部区域数据/.test(f.hint || ''), f && f.hint);
  check('说明写清全库只能设一家', /只能设一家/.test(f.hint || ''), f && f.hint);

  await cfg.onSubmit({ name: '杭州巧储新能源科技有限公司', short: '杭州巧储', countyIds: ['C-A'], contact: '王海', phone: '', scope: '', since: '2025-03-18', status: '合作中', isPlatform: '1' });
  check('提交 PUT /api/partners/PA-T', captured && captured.m === 'PUT' && captured.p === '/api/partners/PA-T', JSON.stringify(captured && { m: captured.m, p: captured.p }));
  check('提交体带 isPlatform: true（布尔）', captured && captured.body.isPlatform === true, JSON.stringify(captured && captured.body));

  await T.ACTIONS.editPartner({ id: 'PA-O' });
  const cfg2 = T.LAST();
  const f2 = fieldOf(cfg2, 'isPlatform');
  check('普通合作方回填 value = 0', f2 && f2.value === '0', f2 && f2.value);
  await cfg2.onSubmit({ name: '群力资产管理有限公司', short: '群力资产', countyIds: ['C-B'], contact: '赵敏', phone: '', scope: '', since: '', status: '合作中', isPlatform: '0' });
  check('取消勾选提交 isPlatform: false', captured && captured.body.isPlatform === false, JSON.stringify(captured && captured.body));

  section('[5] 人员表单：平台方列全部区域并锁定（默认全域）');
  T.ACTIONS.editStaff({ id: 'U12' });
  const ecfg = T.LAST();
  const ef = fieldOf(ecfg, 'countyIds');
  check('编辑人员仍有「数据区域」行', !!ef);
  check('平台方人员列出全部区域', ef && (ef.opts || []).length === T.COUNTIES.length, JSON.stringify(ef && (ef.opts || []).map(o => o.v)));
  check('平台方人员区域全部锁定不可改', ef && (ef.opts || []).every(o => o.dis === true), JSON.stringify(ef && ef.opts));
  check('平台方人员区域全部选中（默认全域）', ef && ef.value.length === T.COUNTIES.length, JSON.stringify(ef && ef.value));
  check('提示写明全部区域（平台最高方自动）', /全部区域/.test(ef && ef.hint || '') && /无需/.test(ef && ef.hint || ''), ef && ef.hint);

  T.openStaffDrawer('PA-T');
  const dcfg = T.LAST();
  const df = fieldOf(dcfg, 'countyIds');
  check('新增平台方人员：提示默认全部区域、不用配置', /默认查看<b>全部区域数据<\/b>/.test(dcfg.sub || '') && /不用配置数据区域/.test(dcfg.sub || ''), dcfg.sub);
  check('新增平台方人员：列出全部区域并锁定', df && (df.opts || []).length === T.COUNTIES.length && (df.opts || []).every(o => o.dis === true), JSON.stringify(df && df.opts));

  T.openStaffDrawer('PA-O');
  const dcfg2 = T.LAST();
  const df2 = fieldOf(dcfg2, 'countyIds');
  check('新增普通合作方人员：区域选项仍在', df2 && (df2.opts || []).length > 0, JSON.stringify(df2 && (df2.opts || []).map(o => o.v)));
  check('普通合作方只列本主体区域', df2 && (df2.opts || []).every(o => o.v !== 'C-A'), JSON.stringify(df2 && (df2.opts || []).map(o => o.v)));

  console.log('\n────────────────────────────────────');
  console.log('平台最高方（PC 页面）：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();
