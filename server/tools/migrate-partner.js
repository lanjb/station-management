'use strict';
/**
 * 迁移：引入「合作方」模块后的数据补齐（幂等，可重复执行）
 *
 * 背景：原模型只有「合作方 · 现场」一个角色，没有主体内管理员与人员层级，
 * 也没记录人员负责的站点。本脚本补齐：
 *   1) 角色：partner_admin（管理员）/ partner_staff（现场人员）/ partner（只读对账）
 *   2) 区县：新增临平区（空闲区域，用于演示「新建合作方」）
 *   3) partners：countyIds / adminUserId / status / createdAt / createdBy
 *   4) users：partnerRole / title / stationIds / status / createdAt
 *      并新增各合作方的管理员与现场人员账号
 *   5) points：reporterId（按上报人姓名回填，现场人员「只看自己上报」依赖此字段）
 *
 * 用法：node tools/migrate-partner.js
 */
const fs = require('fs');
const path = require('path');
const R = require('../lib/rules');

const DATA_DIR = path.resolve(__dirname, '../data');
const FILES = ['seed.json', 'db.json'];

const ROLE_DEFS = [
  { id: 'admin', name: '我方 · 运营管理员', short: '运营', caps: ['*'] },
  {
    id: 'planner', name: '我方 · 规划评审', short: '规划',
    caps: ['point.submit', 'build.submit', 'point.receive', 'plan.assess', 'scheme.issue', 'accept.judge',
      'station.activate', 'workorder.dispatch', 'workorder.handle', 'inspect.submit', 'export']
  },
  {
    id: 'finance', name: '我方 · 结算', short: '结算',
    caps: ['billing.edit', 'contract.edit', 'workorder.dispatch', 'partner.manage', 'export']
  },
  {
    id: 'partner_admin', name: '合作方 · 管理员', short: '合管',
    caps: ['readonly.partner', 'partner.staff.manage', 'point.submit', 'build.submit',
      'inspect.submit', 'workorder.handle', 'export']
  },
  {
    id: 'partner_staff', name: '合作方 · 现场人员', short: '合现',
    caps: ['readonly.partner', 'point.submit', 'build.submit', 'inspect.submit', 'workorder.handle']
  },
  { id: 'partner', name: '合作方 · 只读对账', short: '合账', caps: ['readonly.partner'] },
  { id: 'tenant', name: '租户 · 报修', short: '租户', caps: ['readonly.tenant', 'repair.submit'] }
];

const NEW_COUNTY = { id: 'C-LP', name: '临平区', city: '杭州市', partnerId: '' };

/** 新增账号：按合作方主体补齐「管理员 + 现场人员」，并留一个只读对账账号 */
const NEW_USERS = [
  {
    id: 'U06', name: '张伟', role: 'partner_staff', partnerRole: 'staff',
    partnerId: 'PA-01', title: '选址员', stationIds: ['ST01', 'ST02'], phone: '138****1102'
  },
  {
    id: 'U07', name: '李强', role: 'partner_staff', partnerRole: 'staff',
    partnerId: 'PA-01', title: '维保员', stationIds: ['ST01'], phone: '138****1103'
  },
  {
    id: 'U08', name: '赵敏', role: 'partner_admin', partnerRole: 'admin',
    partnerId: 'PA-02', title: '负责人', stationIds: [], phone: '133****5567'
  },
  {
    id: 'U09', name: '刘洋', role: 'partner_staff', partnerRole: 'staff',
    partnerId: 'PA-02', title: '施工员', stationIds: [], phone: '133****5568'
  },
  {
    id: 'U10', name: '巧储 · 周敏', role: 'partner', partnerRole: '',
    partnerId: 'PA-01', title: '对账员', stationIds: [], phone: '135****3303'
  }
];

/** 上报人姓名 → 账号（仅用于历史数据回填 reporterId） */
const REPORTER_MAP = {
  '张伟': 'U06', '李强': 'U07', '巧储 · 王海': 'U04', '群力 · 赵敏': 'U08'
};

const STAMP = '2026-11-26 09:00';

function migrate(db) {
  const log = [];

  // 1) 角色
  ROLE_DEFS.forEach(def => {
    const i = (db.roles || []).findIndex(x => x.id === def.id);
    if (i > -1) db.roles[i] = def; else db.roles.push(def);
  });
  log.push('角色 ' + db.roles.length + ' 个');

  // 2) 区县
  if (!(db.counties || []).some(c => c.id === NEW_COUNTY.id)) {
    db.counties.push(Object.assign({}, NEW_COUNTY));
    log.push('新增区县 ' + NEW_COUNTY.name);
  }

  // 3) 合作方字段
  (db.partners || []).forEach(p => {
    if (!Array.isArray(p.countyIds) || !p.countyIds.length) p.countyIds = [p.countyId];
    if (!p.status) p.status = '合作中';
    if (!p.createdAt) p.createdAt = STAMP;
    if (!p.createdBy) p.createdBy = 'U01';
  });

  // 4) 账号字段
  (db.users || []).forEach(u => {
    if (!u.status) u.status = '启用';
    if (!Array.isArray(u.stationIds)) u.stationIds = [];
    if (!u.title) u.title = u.role === 'partner' ? '对账员' : '';
    if (!u.createdAt) u.createdAt = STAMP;
    if (!u.createdBy) u.createdBy = 'U01';
    if (u.partnerId && !u.partnerRole) u.partnerRole = 'staff';
  });

  // 原 U04 是合作方联系人，按职责升级为管理员（能力为原现场能力的超集，不减弱）
  const u04 = (db.users || []).find(u => u.id === 'U04');
  if (u04 && u04.partnerId) {
    u04.role = 'partner_admin';
    u04.partnerRole = 'admin';
    u04.title = '负责人';
    log.push('U04 升级为合作方管理员（' + u04.partnerId + '）');
  }

  // 新增人员账号
  NEW_USERS.forEach(def => {
    if ((db.users || []).some(u => u.id === def.id)) return;
    db.users.push(Object.assign({ tenantId: '', status: '启用', last: '未登录', createdAt: STAMP, createdBy: 'U01' }, def));
    log.push('新增账号 ' + def.id + ' ' + def.name);
  });

  // 合作方管理员绑定
  const adminMap = { 'PA-01': 'U04', 'PA-02': 'U08' };
  Object.keys(adminMap).forEach(pid => {
    const p = (db.partners || []).find(x => x.id === pid);
    if (p && !p.adminUserId) p.adminUserId = adminMap[pid];
  });

  // 5) 点位上报人 ID
  let filled = 0;
  (db.points || []).forEach(p => {
    if (!p.reporterId && REPORTER_MAP[p.reporter]) { p.reporterId = REPORTER_MAP[p.reporter]; filled++; }
  });
  if (filled) log.push('回填 reporterId ' + filled + ' 条');

  // 6) scope 文案统一由外键生成
  (db.users || []).forEach(u => { u.scope = R.scopeText(db, u) || u.scope || ''; });

  return log;
}

let changed = 0;
FILES.forEach(f => {
  const file = path.join(DATA_DIR, f);
  if (!fs.existsSync(file)) return;
  const db = JSON.parse(fs.readFileSync(file, 'utf8'));
  const log = migrate(db);
  fs.writeFileSync(file, JSON.stringify(db, null, 2), 'utf8');
  changed++;
  console.log('已迁移 ' + f + '：' + log.join('；'));
});
console.log(changed ? '完成，共 ' + changed + ' 个文件' : '未找到数据文件');
