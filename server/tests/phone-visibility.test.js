'use strict';
/**
 * 手机号可见性 自检
 * 运行：node tests/phone-visibility.test.js
 *
 * 背景：PC 端「编辑账号」抽屉原来只能看到 186****0228 这样的掩码，管理员没法核对号码，
 * 用户要求这里不脱敏。做法是接口对「有权的人」额外下发 phoneFull 明文，
 * 列表展示仍走掩码 phone。本测试守住这条边界：
 *   ① 本人 / 平台管理员 / 本主体合作方管理员 → 能拿明文；
 *   ② 现场人员 / 只读对账 / 我方规划、结算 / 租户 / 别家管理员 → 只能看掩码；
 *   ③ 下发对象里 phone 永远是掩码，明文只出现在 phoneFull，且密码散列与 openid 永不下发。
 */

const path = require('path');
const fs = require('fs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 300))); }
};

const ROOT = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const R = require('../lib/rules');

/* 最小库：只有角色定义，够 can() 用 */
const db = {
  roles: [
    { id: 'admin', caps: ['*'] },
    { id: 'planner', caps: ['point.receive', 'plan.assess'] },
    { id: 'finance', caps: ['billing.edit', 'partner.manage'] },
    { id: 'partner_admin', caps: ['readonly.partner', 'partner.staff.manage', 'point.submit'] },
    { id: 'partner_staff', caps: ['readonly.partner', 'point.submit'] },
    { id: 'partner', caps: ['readonly.partner'] },
    { id: 'tenant', caps: ['readonly.tenant'] }
  ]
};

const T = { id: 'U20', name: '沈桂江', role: 'partner_staff', partnerId: 'PA-03', phone: '18612340228' };
const P = {
  admin: { id: 'U01', name: 'Admin', role: 'admin' },
  planner: { id: 'U02', name: '规划', role: 'planner' },
  finance: { id: 'U03', name: '结算', role: 'finance' },
  pAdminSame: { id: 'U10', name: '合管A', role: 'partner_admin', partnerId: 'PA-03' },
  pAdminOther: { id: 'U11', name: '合管B', role: 'partner_admin', partnerId: 'PA-09' },
  pStaffSame: { id: 'U12', name: '同事', role: 'partner_staff', partnerId: 'PA-03' },
  pReadonly: { id: 'U13', name: '对账', role: 'partner', partnerId: 'PA-03' },
  tenant: { id: 'U30', name: '租户', role: 'tenant', tenantId: 'T1' }
};

console.log('\n[1] 谁可以拿到完整手机号');
check('本人可以', R.canSeeFullPhone(db, T, T) === true);
check('平台管理员可以', R.canSeeFullPhone(db, P.admin, T) === true);
check('本主体合作方管理员可以', R.canSeeFullPhone(db, P.pAdminSame, T) === true);
check('别家合作方管理员不行', R.canSeeFullPhone(db, P.pAdminOther, T) === false);
check('同主体现场人员不行（同事也不给）', R.canSeeFullPhone(db, P.pStaffSame, T) === false);
check('合作方只读对账不行', R.canSeeFullPhone(db, P.pReadonly, T) === false);
check('我方规划不行', R.canSeeFullPhone(db, P.planner, T) === false);
check('我方结算不行', R.canSeeFullPhone(db, P.finance, T) === false);
check('租户不行', R.canSeeFullPhone(db, P.tenant, T) === false);
check('没登录（viewer 为空）不行', R.canSeeFullPhone(db, null, T) === false);
check('target 为空不报错', R.canSeeFullPhone(db, P.admin, null) === false);

console.log('\n[2] 掩码规则不变');
check('掩码格式 3+4 星+后 4 位', R.maskPhone('18612340228') === '186****0228', R.maskPhone('18612340228'));
check('带 +86 也能归一', R.maskPhone('+86 186-1234-0228') === '186****0228', R.maskPhone('+86 186-1234-0228'));
check('空号返回空串', R.maskPhone('') === '' && R.maskPhone(null) === '');

console.log('\n[3] 服务端下发实现（静态）');
const idx = read('index.js');
check('sanitizeUser 接收 viewer 参数', /function sanitizeUser\(u,\s*viewer\)/.test(idx));
check('phone 字段始终走 maskPhone', /phone:\s*R\.maskPhone\(u\.phone\)/.test(idx));
check('只有 canSeeFullPhone 为真才写 phoneFull',
  /if \(u\.phone && canSeeFullPhone\(viewer, u\)\) out\.phoneFull = u\.phone;/.test(idx));
check('bootstrap 传 viewer', /scopedUsers\(db, user\)\.map\(u => sanitizeUser\(u, user\)\)/.test(idx));
check('合作方详情传 viewer', /map\(u => sanitizeUser\(u, viewer\)\)/.test(idx));
check('密码散列与 openid 仍然删除',
  idx.indexOf('delete out.passwordHash') >= 0 && idx.indexOf('delete out.wxOpenid') >= 0);
check('规则函数来自 rules（可单测）', idx.indexOf('R.canSeeFullPhone(DB.load(), viewer, target)') >= 0);

console.log('\n[4] PC 端表单（两处编辑入口）');
const pc = read('../PC端/index.html');
const hits = (pc.match(/value: u\.phoneFull \|\| ''/g) || []).length;
check('两个编辑入口都回填明文（编辑账号 + 编辑人员）', hits === 2, hits);
check('提示语说明「不改直接保存即可」', pc.indexOf('不改直接保存即可') >= 0);
check('未改号不提交（避免被当成改号）',
  (pc.match(/if \(v\.phone && v\.phone !== u\.phoneFull\)/g) || []).length === 2);
check('没有再把掩码当默认值回填', pc.indexOf("k: 'phone', label: '手机号', req: false, value: ''") < 0);
check('副本与源一致（server/public/index.html）',
  read('public/index.html').length === pc.length);

console.log('\n────────────────────────────────────');
console.log('手机号可见性：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
