'use strict';
/**
 * PC 端「按区域筛选」自检
 * 运行：node tests/county-filter.test.js
 *
 * 业务口径（2026-12-30）：
 *   ① 初选接收 / 规划工作台 / 建设方案 / 建设与验收 都带「按区域筛选」下拉；
 *   ② 下拉选项只列登录用户拥有的区域（含下级）：我方与平台最高方 = 全部区域，
 *      合作方账号 = 账号数据区域（或本主体管辖）+ 下级，租户 = 没有区域（下拉禁用）；
 *   ③ 越界/过期的筛选值自动归零为「全部区域」，不会筛查到别人的数据；
 *   ④ 筛选真的会收窄行数：各页面按所选区域只展示本区域数据，空态仍保留筛选器。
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

const runnable = code + '\n;globalThis.__T = { myCountyIds, countyFilterSelect, countyFilterVal, countyFilterLabel, ' +
  'pointCountyId, countySubtreeIds, partnerScopeIdsOf, page_intake, page_plan, page_scheme, page_build, page_ledger, ' +
  'replaceAll, setIdentity, COUNTIES, PARTNERS, USERS, POINTS, SCHEMES, STATIONS, ROLES, S, page_system, userInCounty, userCoverageIds, pointInCounty, planPickRows, ' +
  'ME: () => me };';
vm.runInThisContext(runnable, { filename: 'pc-inline.js' });
const T = globalThis.__T;

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 300))); }
};
const section = t => console.log('\n' + t);
const optCount = html => (String(html).match(/<option/g) || []).length;
const resetFilters = () => { T.S.f = {}; };

/* ---------------- 1. 内置演示数据：只有区县名的老数据也能筛 ---------------- */
section('[1] 点位区域 id 兜底');
{
  const p4 = T.POINTS.find(p => p.id === 'PT004');
  check('演示点位没有 countyId 时按区县名反查', !p4.countyId && T.pointCountyId(p4) === 'C-YH', T.pointCountyId(p4));
  check('有 countyId 时优先用 countyId', T.pointCountyId({ countyId: 'C-XS', county: '余杭区' }) === 'C-XS');
  check('查不到区县时返回空串', T.pointCountyId({ county: '不存在区' }) === '');
}

/* ---------------- 2. 账号视角：下拉只列本人拥有的区域 ---------------- */
section('[2] 我的区域范围（myCountyIds / 下拉选项）');
{
  T.setIdentity('U01'); // 我方平台管理员
  check('我方管理员 → 不限区域（null）', T.myCountyIds() === null);
  resetFilters();
  let html = T.countyFilterSelect('intakeCounty');
  check('我方管理员下拉列出全部区域', optCount(html) === T.COUNTIES.length + 1 && html.indexOf('萧山区') > -1 && html.indexOf('余杭区') > -1 && html.indexOf('临平区') > -1);
  check('我方管理员下拉不禁用', !/disabled/.test(html));

  T.setIdentity('U02'); // 规划评审，同为我方
  check('我方规划评审同样不限区域', T.myCountyIds() === null);

  T.setIdentity('U04'); // 合作方管理员（杭州巧储 → 萧山区，未设个人区域）
  const ids04 = T.myCountyIds();
  check('合作方账号只见本主体区域', Array.isArray(ids04) && ids04.length === 1 && ids04[0] === 'C-XS', JSON.stringify(ids04));
  resetFilters();
  html = T.countyFilterSelect('intakeCounty');
  check('合作方账号下拉只列萧山区（不含其他合作方区县）', html.indexOf('萧山区') > -1 && html.indexOf('余杭区') === -1 && html.indexOf('临平区') === -1 && optCount(html) === 2);

  T.setIdentity('U08'); // 群力资产 → 余杭区
  const ids08 = T.myCountyIds();
  check('另一合作方账号只见余杭区', Array.isArray(ids08) && ids08.length === 1 && ids08[0] === 'C-YH', JSON.stringify(ids08));

  T.setIdentity('U05'); // 租户
  check('租户没有区域概念（空数组）', Array.isArray(T.myCountyIds()) && T.myCountyIds().length === 0);
  resetFilters();
  html = T.countyFilterSelect('intakeCounty');
  check('租户下拉禁用且只有「全部区域」', /disabled/.test(html) && optCount(html) === 1, html);

  // 过期筛选值：不属于本人的区域自动归零
  T.setIdentity('U04');
  resetFilters();
  T.S.f.intakeCounty = 'C-YH';
  check('越界筛选值被清成「全部区域」', T.countyFilterVal('intakeCounty') === '' && T.S.f.intakeCounty === '');
  T.S.f.intakeCounty = 'C-XS';
  check('本人区域内的筛选值保留', T.countyFilterVal('intakeCounty') === 'C-XS');
}

/* ---------------- 3. 层级区域：账号区域含全部下级 ---------------- */
section('[3] 层级区域（区域树 + 账号数据区域）');
{
  const backup = {
    COUNTIES: T.COUNTIES.slice(), PARTNERS: T.PARTNERS.slice(),
    USERS: T.USERS.slice(), ROLES: T.ROLES.slice()
  };
  T.replaceAll(T.ROLES, [
    { id: 'admin', name: '平台管理员', caps: ['*'] },
    { id: 'partner_admin', name: '合作方管理员', caps: ['partner.staff.manage'] }
  ]);
  T.replaceAll(T.COUNTIES, [
    { id: 'C-A', name: '湖州区', city: '湖州市', partnerId: 'PA-T', parentId: '' },
    { id: 'C-A1', name: '南浔区', city: '湖州市', partnerId: 'PA-T', parentId: 'C-A' },
    { id: 'C-A2', name: '南浔镇', city: '湖州市', partnerId: 'PA-T', parentId: 'C-A1' },
    { id: 'C-B', name: '吴兴区', city: '湖州市', partnerId: 'PA-O', parentId: '' }
  ]);
  T.replaceAll(T.PARTNERS, [
    { id: 'PA-T', name: '测试主体有限公司', short: '测试主体', countyIds: ['C-A'], status: '合作中' },
    { id: 'PA-O', name: '别家主体有限公司', short: '别家', countyIds: ['C-B'], status: '合作中' }
  ]);
  T.replaceAll(T.USERS, [
    { id: 'U01', name: '管理员', role: 'admin', status: '启用' },
    { id: 'U-R1', name: '南浔人员', role: 'partner_admin', partnerRole: 'admin', partnerId: 'PA-T', countyIds: ['C-A1'], status: '启用' },
    { id: 'U-R2', name: '主体账号', role: 'partner_admin', partnerRole: 'admin', partnerId: 'PA-T', countyIds: [], status: '启用' }
  ]);
  T.S.f = {};

  T.setIdentity('U-R1');
  const ids1 = T.myCountyIds().slice().sort();
  check('账号设了 C-A1 → 含 C-A1 与下级 C-A2，不含上级 C-A 与别家 C-B', JSON.stringify(ids1) === JSON.stringify(['C-A1', 'C-A2']), JSON.stringify(ids1));
  let html = T.countyFilterSelect('schemeCounty');
  check('下级区域选项带上级路径，避免同名歧义', html.indexOf('湖州区 / 南浔区') > -1, html);
  check('看不到上级区域 C-A 与别家区域 C-B', html.indexOf('value="C-A"') === -1 && html.indexOf('value="C-B"') === -1);
  check('countyFilterLabel 单级区域只显示名称', T.countyFilterLabel(T.COUNTIES.find(c => c.id === 'C-B')) === '吴兴区');

  T.setIdentity('U-R2');
  const ids2 = T.myCountyIds().slice().sort();
  check('主体级账号（未设个人区域）→ 本主体管辖 C-A 及全部下级', JSON.stringify(ids2) === JSON.stringify(['C-A', 'C-A1', 'C-A2']), JSON.stringify(ids2));

  // 还原内置演示数据，供后续渲染用
  T.replaceAll(T.COUNTIES, backup.COUNTIES);
  T.replaceAll(T.PARTNERS, backup.PARTNERS);
  T.replaceAll(T.USERS, backup.USERS);
  T.replaceAll(T.ROLES, backup.ROLES);
  T.setIdentity('U01');
  T.S.f = {};
}

/* ---------------- 4. 初选接收 ---------------- */
section('[4] 初选接收：按区域筛选收窄');
{
  T.setIdentity('U01');
  resetFilters();
  let html = T.page_intake();
  const allCnt = T.POINTS.length;
  check('未选区域时列出全部点位', /共 \d+ 条/.test(html) && new RegExp('共 ' + allCnt + ' 条').test(html));
  check('含区域筛选下拉', /data-filter="intakeCounty"/.test(html));

  resetFilters();
  T.S.f.intakeCounty = 'C-YH';
  html = T.page_intake();
  const yhCnt = T.POINTS.filter(p => T.pointCountyId(p) === 'C-YH').length;
  check('选余杭区后只展示余杭点位', new RegExp('共 ' + yhCnt + ' 条').test(html) && yhCnt > 0, '期望 ' + yhCnt);
  check('余杭点位在列表中', html.indexOf('未来科技城文一西路') > -1);
  check('萧山点位被筛掉', html.indexOf('市心广场东侧非机动车位') === -1 && html.indexOf('XJ-2026-0001') === -1);
  check('下拉回显已选区域', /value="C-YH" selected/.test(html));

  // 合作方账号：即便传入别人的区域也被归零，下拉里也看不到别家区县
  T.setIdentity('U04');
  resetFilters();
  T.S.f.intakeCounty = 'C-YH';
  html = T.page_intake();
  check('合作方传入越界区域被归零为全部', T.S.f.intakeCounty === '' && !/value="C-YH"/.test(html));
  check('合作方下拉只有本区域选项', html.indexOf('value="C-XS"') > -1 && html.indexOf('value="C-YH"') === -1 && html.indexOf('value="C-LP"') === -1);
  resetFilters();
  T.S.f.intakeCounty = 'C-XS';
  html = T.page_intake();
  check('合作方按本区域筛选后不含余杭点位', html.indexOf('未来科技城文一西路') === -1 && html.indexOf('市心广场') > -1 && /value="C-XS" selected/.test(html));
}

/* ---------------- 5. 规划工作台 ---------------- */
section('[5] 规划工作台：地图与选点按区域收敛');
{
  T.setIdentity('U01');
  resetFilters();
  let html = T.page_plan();
  check('含区域筛选下拉', /data-filter="planCounty"/.test(html));
  check('未选区域时选点含余杭点位', html.indexOf('XJ-2026-0004') > -1 || html.indexOf('XJ-2026-0001') > -1);

  resetFilters();
  T.S.f.planCounty = 'C-YH';
  html = T.page_plan();
  check('选余杭区后选点只含余杭点位', html.indexOf('XJ-2026-0004') > -1 || html.indexOf('XJ-2026-0010') > -1);
  check('萧山点位不出现在选点列表', html.indexOf('XJ-2026-0001') === -1 && html.indexOf('XJ-2026-0002') === -1);

  // 合作方账号：按本区域筛选只看本区
  T.setIdentity('U04');
  resetFilters();
  T.S.f.planCounty = 'C-XS';
  html = T.page_plan();
  check('合作方按本区域筛选后规划页只含萧山点位', html.indexOf('XJ-2026-0001') > -1 && html.indexOf('XJ-2026-0004') === -1 && html.indexOf('XJ-2026-0010') === -1);
  check('合作方规划页下拉只有萧山区', html.indexOf('value="C-YH"') === -1 && html.indexOf('value="C-XS"') > -1);
}

/* ---------------- 6. 建设方案 ---------------- */
section('[6] 建设方案：方案按点位所在区域筛');
{
  T.setIdentity('U01');
  resetFilters();
  let html = T.page_scheme();
  check('含区域筛选下拉', /data-filter="schemeCounty"/.test(html));
  check('未选区域时列出全部方案', /共 3 条/.test(html), (html.match(/共 \d+ 条/) || [''])[0]);

  resetFilters();
  T.S.f.schemeCounty = 'C-YH';
  html = T.page_scheme();
  check('余杭区没有方案 → 0 条并给区域空态', /共 0 条/.test(html) && /该区域暂无建设方案/.test(html));
  check('空态仍保留区域筛选器', /data-filter="schemeCounty"/.test(html));

  // 给余杭点位补一个方案后再筛
  T.SCHEMES.push({ id: 'SC-YH', pointId: 'PT004', ver: 'V1.0', cabinets: 2, power: '—', spec: '—', issuedAt: '2026-12-01 10:00', issuedBy: '周颖', files: [] });
  resetFilters();
  T.S.f.schemeCounty = 'C-YH';
  html = T.page_scheme();
  check('余杭方案出现且只剩本区域方案', /共 1 条/.test(html) && html.indexOf('V1.0') > -1 && html.indexOf('XJ-2026-0004') > -1 && html.indexOf('XJ-2026-0001') === -1 && html.indexOf('XJ-2026-0002') === -1,
    (html.match(/共 \d+ 条/) || [''])[0] + ' | XJ4=' + (html.indexOf('XJ-2026-0004') > -1));
  check('萧山方案被筛掉', html.indexOf('XJ-2026-0001') === -1 && html.indexOf('XJ-2026-0002') === -1);
  T.SCHEMES.pop();

  // 合作方账号：按本区域筛选后看不到别家方案
  T.setIdentity('U08'); // 群力资产 → 余杭区
  resetFilters();
  T.SCHEMES.push({ id: 'SC-YH2', pointId: 'PT004', ver: 'V1.0', cabinets: 2, power: '—', spec: '—', issuedAt: '2026-12-02 10:00', issuedBy: '周颖', files: [] });
  T.S.f.schemeCounty = 'C-YH';
  html = T.page_scheme();
  check('余杭合作方按本区域筛选只看到余杭方案（没有萧山方案）', /共 1 条/.test(html) && html.indexOf('XJ-2026-0004') > -1 && html.indexOf('XJ-2026-0001') === -1 && html.indexOf('XJ-2026-0003') === -1);
  T.SCHEMES.pop();
  resetFilters();
  html = T.page_scheme();
  check('余杭合作方下拉只有余杭区', html.indexOf('value="C-XS"') === -1 && html.indexOf('value="C-YH"') > -1);
}

/* ---------------- 7. 建设与验收 ---------------- */
section('[7] 建设与验收：待建单位按区域收敛');
{
  T.setIdentity('U01');
  resetFilters();
  let html = T.page_build();
  check('含区域筛选下拉', /data-filter="buildCounty"/.test(html));
  check('未选区域时默认选点进入工作台', html.indexOf('XJ-2026-0003') > -1 || html.indexOf('XJ-2026-0004') > -1);

  resetFilters();
  T.S.f.buildCounty = 'C-YH';
  html = T.page_build();
  check('选余杭区后选中余杭点位', html.indexOf('XJ-2026-0004') > -1 && html.indexOf('XJ-2026-0003') === -1);
  check('下拉回显已选区域', /value="C-YH" selected/.test(html));

  resetFilters();
  T.S.f.buildCounty = 'C-LP'; // 临平区无点位 → 空态
  html = T.page_build();
  check('无点位区域给出空态', /该区域暂无待建设单位/.test(html));
  check('空态仍保留区域筛选器', /data-filter="buildCounty"/.test(html));

  T.setIdentity('U04');
  resetFilters();
  html = T.page_build();
  check('合作方建设页只含本区域点位', html.indexOf('XJ-2026-0004') === -1 && html.indexOf('value="C-YH"') === -1);
}

/* ---------------- 8. 台账：区县选项收敛 ---------------- */
section('[8] 台账站点点：区县筛选只列本人区域');
{
  T.setIdentity('U04');
  resetFilters();
  T.S.tabs.ledger = 'station';
  let html = T.page_ledger();
  const sel04 = (html.match(/<select class="sel" data-filter="county">[\s\S]*?<\/select>/) || [''])[0];
  check('合作方台账区县选项只有萧山区', /data-filter="county"/.test(html) && /<option[^>]*>萧山区<\/option>/.test(sel04) && !/余杭区|临平区/.test(sel04), sel04);
  T.S.f.county = '余杭区';
  html = T.page_ledger();
  check('越界区县值被归零为全部', T.S.f.county === '全部');

  T.setIdentity('U01');
  resetFilters();
  T.S.tabs.ledger = 'station';
  html = T.page_ledger();
  check('我方台账区县选项含全部区县', html.indexOf('>萧山区<') > -1 && html.indexOf('>余杭区<') > -1 && html.indexOf('>临平区<') > -1);
}

/* ---------------- 9. 用户·权限·日志：人员按区域筛选 ---------------- */
section('[9] 用户与角色：按数据区域筛选人员（下拉只列本人区域）');
{
  // 加一个下级区域与一个只在子区域有权限的账号，验证「上级含下级」
  T.COUNTIES.push({ id: 'C-LP-BY', name: '北苑街道', city: '杭州市', parentId: 'C-LP' });
  T.USERS.push(
    { id: 'U-T1', name: '子区人员', role: 'partner_staff', partnerId: 'PA-01', partnerRole: 'staff', countyIds: ['C-LP-BY'], scope: 'x', status: '启用' },
    { id: 'U-T2', name: '上级人员', role: 'partner_staff', partnerId: 'PA-01', partnerRole: 'staff', countyIds: ['C-LP'], scope: 'x', status: '启用' }
  );
  T.setIdentity('U01');
  resetFilters();
  T.S.tabs.system = 'user';
  let html = T.page_system();
  check('用户列表有「数据区域」筛选下拉', /data-filter="userCounty"/.test(html));
  const selAll = (html.match(/<select class="sel" data-filter="userCounty"[\s\S]*?<\/select>/) || [''])[0];
  check('我方账号下拉列出全部区域（含树序下级）', /全部区域/.test(selAll) && /萧山区/.test(selAll) && /余杭区/.test(selAll) && /临平区/.test(selAll) && /北苑街道/.test(selAll), selAll);
  check('默认全部区域：在岗账号都在（含我方、合作方、租户）',
    html.indexOf('巧储 · 王海') > -1 && html.indexOf('赵敏') > -1 && html.indexOf('沈立群') > -1 && html.indexOf('极兔 · 李锐') > -1);

  // 筛萧山区：只列数据区域在萧山区的人员；我方 / 余杭 / 租户都不在
  resetFilters();
  T.S.f.userCounty = 'C-XS';
  html = T.page_system();
  check('筛萧山区：列出萧山合作方人员', html.indexOf('巧储 · 王海') > -1 && html.indexOf('张伟') > -1 && html.indexOf('巧储 · 周敏') > -1);
  check('筛萧山区：我方（全域）不在', html.indexOf('沈立群') === -1);
  check('筛萧山区：余杭合作方人员不在', html.indexOf('赵敏') === -1 && html.indexOf('刘洋') === -1);
  check('筛萧山区：无区域概念的租户不在', html.indexOf('极兔 · 李锐') === -1);
  check('下拉回显已选区域', /value="C-XS" selected/.test(html));

  // 筛余杭区：反过来
  resetFilters();
  T.S.f.userCounty = 'C-YH';
  html = T.page_system();
  check('筛余杭区：只剩余杭合作方人员（不含我方与萧山人员）', html.indexOf('赵敏') > -1 && html.indexOf('刘洋') > -1 &&
    html.indexOf('巧储 · 王海') === -1 && html.indexOf('张伟') === -1 && html.indexOf('沈立群') === -1);

  // 选上级含全部下级、选下级只列该下级：上级人员只管临平区（含北苑街道），子区人员只管北苑街道
  resetFilters();
  T.S.f.userCounty = 'C-LP-BY';
  html = T.page_system();
  check('选下级区域：只列数据区域就在该下级的人员（上级人员不列）', html.indexOf('子区人员') > -1 && html.indexOf('上级人员') === -1 && html.indexOf('沈立群') === -1);
  resetFilters();
  T.S.f.userCounty = 'C-LP';
  html = T.page_system();
  check('选上级区域：下级人员一并列出（上级人员 + 子区人员）', html.indexOf('子区人员') > -1 && html.indexOf('上级人员') > -1);
  check('选上级区域：其他区域人员仍不在', html.indexOf('巧储 · 王海') === -1 && html.indexOf('赵敏') === -1);

  // 无匹配：空态带条件提示，仍保留筛选器
  resetFilters();
  T.USERS.push({ id: 'U-DEL-X', name: '已删人员', role: 'partner_staff', partnerId: 'PA-02', deleted: true, status: '已删除', deletedAt: '2026-12-30 08:35', scope: 'x' });
  T.S.f.userCounty = 'C-YH';
  html = T.page_system();
  check('区域筛选与「账号范围」叠加：已删除账号默认仍隐藏', html.indexOf('已删人员') === -1);
  T.S.f.userScope = 'all';
  html = T.page_system();
  check('切到含已删除后，该区域的已删除账号出现', html.indexOf('已删人员') > -1 && /data-act="restoreUser" data-id="U-DEL-X"/.test(html));
  T.USERS.pop();

  // 合作方账号视角：下拉只列本人拥有的区域（萧山），越界值归零
  T.setIdentity('U04');
  resetFilters();
  T.S.tabs.system = 'user';
  html = T.page_system();
  const sel04 = (html.match(/<select class="sel" data-filter="userCounty"[\s\S]*?<\/select>/) || [''])[0];
  check('合作方账号下拉只列本人区域（萧山区）', /萧山区/.test(sel04) && !/余杭区|临平区|北苑街道/.test(sel04), sel04);
  T.S.f.userCounty = 'C-YH';
  T.page_system();
  check('合作方传入越界区域被归零为全部区域', T.S.f.userCounty === '');

  // 租户：没有区域概念，下拉禁用
  T.setIdentity('U05');
  resetFilters();
  html = T.page_system();
  const sel05 = (html.match(/<select class="sel" data-filter="userCounty"[^>]*>/) || [''])[0];
  check('租户账号区域下拉禁用', /disabled/.test(sel05) && T.myCountyIds().length === 0, sel05);

  // 源码级：userInCounty 覆盖口径（全域 / 主体管辖 / 显式区域）
  check('全域账号（我方/平台方）视为覆盖全部区域', T.userCoverageIds(T.USERS.find(u => u.id === 'U01')) === null);
  check('未设区域的主体账号按本主体管辖区域算', JSON.stringify(T.userCoverageIds(T.USERS.find(u => u.id === 'U04'))) === JSON.stringify(['C-XS']));
  check('全域账号（我方）不命中任何具体区县筛选', !T.userInCounty(T.USERS.find(u => u.id === 'U01'), 'C-XS') && !T.userInCounty(T.USERS.find(u => u.id === 'U01'), 'C-LP'));
  const pa01 = T.PARTNERS.find(p => p.id === 'PA-01');
  pa01.isPlatform = true;
  check('平台最高方账号按主体所在区域归属（萧山命中、湖州/余杭不命中）',
    T.userInCounty(T.USERS.find(u => u.id === 'U04'), 'C-XS') &&
    !T.userInCounty(T.USERS.find(u => u.id === 'U04'), 'C-YH') &&
    !T.userInCounty(T.USERS.find(u => u.id === 'U04'), 'C-LP'));
  pa01.isPlatform = false;
  check('合作方人员命中本主体区域', T.userInCounty(T.USERS.find(u => u.id === 'U04'), 'C-XS'));
  T.setIdentity('U01');
  resetFilters();
}

/* ---------------- 10. 选上级区域时同时显示全部下级区域数据 ---------------- */
section('[10] 上级区域含下级：选湖州区能带出南太湖 / 南浔区 / 吴兴区 / 织里的点位');
{
  T.COUNTIES.push(
    { id: 'C-HZ', name: '湖州区', city: '湖州市' },
    { id: 'C-NTH', name: '南太湖', city: '湖州市', parentId: 'C-HZ' },
    { id: 'C-NX', name: '南浔区', city: '湖州市', parentId: 'C-HZ' },
    { id: 'C-WX', name: '吴兴区', city: '湖州市', parentId: 'C-HZ' },
    { id: 'C-ZL', name: '织里', city: '湖州市', parentId: 'C-HZ' }
  );
  const base = T.POINTS[0];
  const mk = (id, name, cid, cname, plan) => Object.assign({}, base, {
    id: id, code: 'HZ-' + id, name: name, countyId: cid, county: cname,
    address: cname + '测试路 1 号', lng: 120.1, lat: 30.8, stage: '规划', received: true,
    plan: plan || '', archive: '', judges: [], photos: [], incomplete: []
  });
  T.POINTS.push(mk('PT-HZ1', '南太湖测试点', 'C-NTH', '南太湖'),
    mk('PT-HZ2', '南浔测试点', 'C-NX', '南浔区'),
    mk('PT-HZ3', '湖州本级测试点', 'C-HZ', '湖州区'),
    Object.assign(mk('PT-HZ4', '织里建设点', 'C-ZL', '织里', '建设'), { stage: '建设' }));

  T.setIdentity('U01');
  resetFilters();
  T.S.tabs.system = 'user';
  // pointInCounty 基础口径
  check('pointInCounty：上级区域命中下级点位', ['PT-HZ1', 'PT-HZ2', 'PT-HZ3', 'PT-HZ4'].every(id =>
    T.pointInCounty(T.POINTS.find(x => x.id === id), 'C-HZ')));
  check('pointInCounty：下级区域不命中上级/兄弟点位', !T.pointInCounty(T.POINTS.find(x => x.id === 'PT-HZ3'), 'C-NTH') &&
    !T.pointInCounty(T.POINTS.find(x => x.id === 'PT-HZ2'), 'C-NTH'));
  check('pointInCounty：不选区域全部命中', T.pointInCounty(T.POINTS.find(x => x.id === 'PT-HZ1'), ''));

  // 规划工作台地图：选湖州区 → 地图统计与点位列表含 4 个下级/本级点位，选中点也在范围内
  resetFilters();
  T.S.tabs.plan = 'map';
  T.S.f.planCounty = 'C-HZ';
  let html = T.page_plan();
  check('规划地图：选上级区域显示全部下级点位（地图点位计数 4）', /4 个点位/.test(html), (html.match(/\d+ 个点位/) || [''])[0]);
  check('规划地图：选点下拉包含下级点位', html.indexOf('南太湖测试点') > -1 && html.indexOf('南浔测试点') > -1 &&
    html.indexOf('湖州本级测试点') > -1 && html.indexOf('织里建设点') > -1);
  const picks = T.planPickRows('');
  check('选点候选列表跟随上级区域（含 4 条）', (picks.match(/data-act="pickPoint"/g) || []).length === 4,
    String((picks.match(/data-act="pickPoint"/g) || []).length));
  check('选上级区域不会落到空态', !/该区域暂无可规划点位/.test(html));
  check('下拉回显已选上级区域', /value="C-HZ" selected/.test(html));

  // 只选下级区域：只该下级点位
  resetFilters();
  T.S.f.planCounty = 'C-NTH';
  html = T.page_plan();
  check('选下级区域只显示该下级点位（1 个）', /1 个点位/.test(html) && html.indexOf('南太湖测试点') > -1 &&
    html.indexOf('南浔测试点') === -1, (html.match(/\d+ 个点位/) || [''])[0]);

  // 初选接收 / 建设方案 / 建设与验收同口径
  resetFilters();
  T.S.f.intakeCounty = 'C-HZ';
  html = T.page_intake();
  check('初选接收：选上级区域带出下级点位', html.indexOf('南太湖测试点') > -1 && html.indexOf('南浔测试点') > -1);

  resetFilters();
  T.SCHEMES.push({ id: 'SC-HZ', pointId: 'PT-HZ1', ver: 'V1.0', cabinets: 2, power: 'x', spec: 'y', issuedAt: '2026-12-01', issuedBy: 'z', files: [] });
  T.S.f.schemeCounty = 'C-HZ';
  html = T.page_scheme();
  check('建设方案：选上级区域带出下级点位的方案', html.indexOf('南太湖测试点') > -1 && /共 1 条/.test(html));
  T.SCHEMES.pop();

  resetFilters();
  T.S.f.buildCounty = 'C-HZ';
  html = T.page_build();
  check('建设与验收：选上级区域带出下级建设点位', html.indexOf('织里建设点') > -1);

  // 合作方视角：下拉只列本人区域（不越界），选本级照常
  T.setIdentity('U04');
  resetFilters();
  T.S.f.planCounty = 'C-XS';
  html = T.page_plan();
  check('合作方账号选本级区域仍正常（不命中湖州点位）', html.indexOf('南太湖测试点') === -1);
  T.setIdentity('U01');
  resetFilters();
}

console.log('\n────────────────────────────────────');
console.log('区域筛选（PC 页面）：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
