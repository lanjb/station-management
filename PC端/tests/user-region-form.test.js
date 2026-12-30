'use strict';
/**
 * PC 端「人员的区域属性 + 手机号免重填」自检
 * 运行：node tests/user-region-form.test.js
 *
 * 业务口径（2026-12-08）：
 *   ① 人员除所属主体外还有「数据区域」；上级区域含下级，下级看不到上级；
 *   ② 区域表单里选了上级区域，合作方锁定为上级的合作方；
 *   ③ 账号编辑的手机号脱敏回显、非必填、留空即保留原号（不能把掩码写回库）；
 *   ④ 列表与详情都要能看出这个人的数据区域。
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

const runnable = code + '\n;globalThis.__T = { ACTIONS, API, openStaffEditor, openStaffDrawer, page_system, ' +
  'countyScopeOpts, countyScopeOptsRaw: countyScopeOpts, partnerScopeIdsOf, userRegionText, staffScopeText, ' +
  'countyOptsForPartner, stationOptsForPartner, countyFilterSelect, countyFilterVal, countyFilterLabel, myCountyIds, ' +
  'replaceAll, setIdentity, POINTS, STATIONS, PARTNERS, COUNTIES, USERS, ROLES, TENANTS, ENUM, S, ' +
  'ME: () => me, LAST: () => globalThis.__lastCfg };';
// 捕获抽屉配置：openDrawer 是顶层函数声明（挂在全局），改掉它就能拿到 fields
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

/* ---------------- 造一份最小数据 ---------------- */
T.replaceAll(T.ROLES, [
  { id: 'admin', name: '平台管理员', caps: ['*'] },
  { id: 'partner_admin', name: '合作方管理员', caps: ['partner.staff.manage', 'point.submit'] },
  { id: 'partner_staff', name: '合作方现场人员', caps: ['point.submit'] },
  { id: 'partner', name: '合作方只读对账', caps: ['readonly.partner'] }
]);
T.replaceAll(T.PARTNERS, [
  { id: 'PA-T', name: '测试主体有限公司', short: '测试主体', countyIds: ['C-A'], status: '合作中' },
  { id: 'PA-O', name: '别家主体有限公司', short: '别家', countyIds: ['C-B'], status: '合作中' }
]);
T.replaceAll(T.COUNTIES, [
  { id: 'C-A', name: '湖州区', city: '湖州市', partnerId: 'PA-T', parentId: '' },
  { id: 'C-A1', name: '南浔区', city: '湖州市', partnerId: 'PA-T', parentId: 'C-A' },
  { id: 'C-A11', name: '南浔镇', city: '湖州市', partnerId: 'PA-T', parentId: 'C-A1' },
  { id: 'C-B', name: '余杭区', city: '杭州市', partnerId: 'PA-O', parentId: '' }
]);
T.replaceAll(T.TENANTS, [{ id: 'T01', name: '极兔速递' }]);
T.replaceAll(T.USERS, [
  { id: 'U01', name: '沈立群', role: 'admin', phone: '138****2210', caps: ['*'], status: '启用' },
  {
    id: 'U13', name: '张三', role: 'partner_staff', partnerRole: 'staff', partnerId: 'PA-T',
    phone: '138****2210', countyIds: ['C-A1'], stationIds: [], title: '选址员', status: '启用'
  },
  {
    id: 'U12', name: '湖州华数人员', role: 'partner_admin', partnerRole: 'admin', partnerId: 'PA-T',
    phone: '139****0001', countyIds: [], stationIds: [], title: '负责人', status: '启用'
  }
]);
T.replaceAll(T.STATIONS, []);
T.setIdentity('U01');

/* ---------------- 1. 区域选项与范围文案 ---------------- */
section('[1] 数据区域选项：只列本主体，且带层级缩进');
{
  const opts = T.countyScopeOpts('PA-T', []);
  const ids = opts.map(o => o.v);
  check('列出本主体全部区域（含下级）', ids.indexOf('C-A') > -1 && ids.indexOf('C-A1') > -1 && ids.indexOf('C-A11') > -1, ids.join(','));
  check('不列别家区域', ids.indexOf('C-B') === -1, ids.join(','));
  check('下级有缩进标记', opts.filter(o => o.v === 'C-A11')[0].t.indexOf('└') > -1, opts.filter(o => o.v === 'C-A11')[0].t);
  const kept = T.countyScopeOpts('PA-T', ['C-B']);
  check('账号上残留的旧区域也列出来（避免静默清掉）', kept.some(o => o.v === 'C-B'), kept.map(o => o.v).join(','));
}

section('[2] 范围文案：空 = 本主体全部区域');
{
  check('未设区域显示「本主体全部区域」', T.userRegionText({ countyIds: [] }) === '本主体全部区域');
  check('设了区域显示区域名', T.userRegionText({ countyIds: ['C-A1', 'C-A11'] }) === '南浔区、南浔镇',
    T.userRegionText({ countyIds: ['C-A1', 'C-A11'] }));
}

/* ---------------- 3. 注册账号：带数据区域 ---------------- */
section('[3] 注册账号表单：数据区域字段');
{
  T.ACTIONS.newUser();
  const f = fieldOf(T.LAST(), 'countyIds');
  check('有「数据区域」字段', !!f, Object.keys(T.LAST()));
  check('是合作方角色才显示', JSON.stringify(f.showWhen.in) === JSON.stringify(['partner_admin', 'partner_staff', 'partner']), JSON.stringify(f.showWhen));
  check('默认不选 = 全部区域', Array.isArray(f.value) && f.value.length === 0);
  // 选项跟着所属合作方走：由 optsFrom.build(partnerId, keep, initial) 生成
  const built = f.optsFrom && f.optsFrom.k === 'partnerId' && f.optsFrom.build('PA-T', [], true);
  check('区域选项由「所属合作方」联动生成', !!built, JSON.stringify(f.optsFrom));
  check('选项按层级缩进', (built.opts || []).some(o => o.t.indexOf('└') > -1), (built.opts || []).map(o => o.t).join('|'));
  check('未选合作方时暂列全部区域（含别家），选定后只列本主体', (T.countyOptsForPartner('', [], true).opts || []).length === T.COUNTIES.length &&
    built.opts.every(o => o.v !== 'C-B'), (built.opts || []).map(o => o.v).join(','));
  check('说明写清「含下级」', /含下级/.test(f.hint), f.hint);
  // 平台最高方（巧储）主体：数据区域列全部区域并全部锁定（默认全域）
  T.PARTNERS[0].isPlatform = true;
  const platBuilt = T.countyOptsForPartner('PA-T', [], true);
  check('平台最高方：数据区域列全部区域', (platBuilt.opts || []).length === T.COUNTIES.length, (platBuilt.opts || []).map(o => o.v).join(','));
  check('平台最高方：区域选项全部锁定不可改', (platBuilt.opts || []).every(o => o.dis === true), JSON.stringify(platBuilt.opts));
  check('平台最高方：默认全部选中', (platBuilt.value || []).length === T.COUNTIES.length, JSON.stringify(platBuilt.value));
  check('平台最高方提示写明自动全域、无需配置', /全部区域/.test(platBuilt.hint) && /无需/.test(platBuilt.hint), platBuilt.hint);
  T.PARTNERS[0].isPlatform = false;
  // 切换合作方：旧区域若不在新主体范围内要丢弃，避免提交被服务端拒绝
  T.replaceAll(T.PARTNERS, [
    { id: 'PA-T', name: '测试主体有限公司', short: '测试主体', countyIds: ['C-A'], status: '合作中' },
    { id: 'PA-O', name: '别家主体有限公司', short: '别家', countyIds: ['C-B'], status: '合作中' }
  ]);
  const switched = T.countyOptsForPartner('PA-O', ['C-A1'], false);
  check('切换合作方后只保留新主体内的区域', switched.value.indexOf('C-A1') === -1, JSON.stringify(switched.value));
  check('切换合作方后列新主体的区域', (switched.opts || []).some(o => o.v === 'C-B') && (switched.opts || []).every(o => o.v !== 'C-A1'), (switched.opts || []).map(o => o.v).join(','));
}

/* ---------------- 4. 编辑账号：手机号脱敏、留空不变 ---------------- */
section('[4] 编辑账号：手机号不用重填');
{
  T.ACTIONS.editUser({ id: 'U13' });
  const cfg = T.LAST();
  const ph = fieldOf(cfg, 'phone');
  check('手机号字段存在', !!ph);
  check('不是必填（留空可保存）', !ph.req, JSON.stringify(ph.req));
  check('不回填掩码值（避免把 138****2210 写回库）', ph.value === '', ph.value);
  check('占位符显示当前脱敏号', /138\*\*\*\*2210/.test(ph.ph), ph.ph);
  check('说明写清留空即保留原号', /留空即保留原号/.test(ph.hint), ph.hint);
  const rg = fieldOf(cfg, 'countyIds');
  check('有数据区域字段且回填当前值', !!rg && JSON.stringify(rg.value) === JSON.stringify(['C-A1']), rg && rg.value);
  const rgBuilt = rg && rg.optsFrom ? rg.optsFrom.build('PA-T', rg.value, true) : { opts: [] };
  check('区域选项只列本主体', (rgBuilt.opts || []).length > 0 && (rgBuilt.opts || []).every(o => o.v !== 'C-B'), (rgBuilt.opts || []).map(o => o.v).join(','));
  check('说明写清上级含下级、下级看不到上级', /上级区域自动含下级/.test(rg.hint) && /下级看不到上级/.test(rg.hint), rg.hint);
}

/* ---------------- 5. 合作方人员编辑：同一个坑 ---------------- */
section('[5] 合作方 → 人员 编辑：手机号同样不重填');
{
  T.setIdentity('U12');   // 本主体管理员
  T.openStaffEditor('U13');
  const cfg = T.LAST();
  const ph = fieldOf(cfg, 'phone');
  check('手机号非必填', !ph.req, JSON.stringify(ph.req));
  check('不回填掩码值', ph.value === '', ph.value);
  check('占位符显示当前脱敏号', /138\*\*\*\*2210/.test(ph.ph), ph.ph);
  const rg = fieldOf(cfg, 'countyIds');
  check('可分配数据区域', !!rg && JSON.stringify(rg.value) === JSON.stringify(['C-A1']), rg && rg.value);
  check('参与站点仍在（只影响派单）', !!fieldOf(cfg, 'stationIds'));
  T.setIdentity('U01');
}

/* ---------------- 6. 新增人员：带区域 ---------------- */
section('[6] 合作方新增人员：带数据区域');
{
  T.openStaffDrawer('PA-T');
  const cfg = T.LAST();
  const rg = fieldOf(cfg, 'countyIds');
  check('有数据区域字段', !!rg);
  check('默认全部区域', Array.isArray(rg.value) && rg.value.length === 0);
  check('说明写清含下级', /含下级/.test(rg.hint), rg.hint);
}

/* ---------------- 7. 区域表单：下级合作方锁定 ---------------- */
section('[7] 区域表单：选了上级，合作方锁定为上级合作方');
{
  T.API.pull = () => Promise.resolve(true);
  return (async () => {
    await T.ACTIONS.newRegion();
    const cfg = T.LAST();
    const pt = fieldOf(cfg, 'partnerId');
    check('合作方字段有 lockTo（联动上级）', !!pt.lockTo && pt.lockTo.k === 'parentId', JSON.stringify(pt.lockTo));
    check('锁定后取上级的合作方', pt.lockTo.pick('C-A1') === 'PA-T', pt.lockTo.pick('C-A1'));
    check('未分配上级时为空', pt.lockTo.pick('C-X') === '', pt.lockTo.pick('C-X'));
    check('锁定提示写清「不能单独指定」', /不能单独指定/.test(pt.lockHint), pt.lockHint);

    await T.ACTIONS.editRegion({ id: 'C-A11' });
    const cfg2 = T.LAST();
    check('编辑区域说明写清合作方会跟随上级', /连带改变本区域的合作方/.test(cfg2.sub), cfg2.sub);
    finish();
  })();
}

/* ---------------- 8. 源码级：列表与文案 ---------------- */
section('[8] 列表列与旧文案清零');
{
  check('用户与角色列表有「数据区域」列', /\{ t: '数据区域'/.test(src));
  check('合作方人员列表有「数据区域」列', (src.match(/\{ t: '数据区域'/g) || []).length >= 2);
  check('不再出现「接口不下发完整号，需要改号时重新输入」', src.indexOf('接口不下发完整号') === -1);
  check('不再出现「可见范围始终是本主体全部数据」', src.indexOf('可见范围始终是本主体全部数据') === -1);
  check('区域页说明写清下级随上级', /下级区域的合作方固定等于上级合作方/.test(src));
}

function finish() {
  console.log('\n────────────────────────────────────');
  console.log('人员区域属性与手机号免重填：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
}
