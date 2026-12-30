'use strict';
/**
 * 业务规则层（纯函数，无 IO）
 * PC 端与小程序共用，任何一端都不得自行实现同类计算。
 * 口径来源：需求文档 §4.2「唯一口径」+ REQ-043/047/049
 */
const { ENUM, ENTITIES } = require('./schema');

/* ============================ 参数 ============================ */
/** 取参数值：未确认返回 null（严禁用 0 兜底） */
function param(db, key) {
  const p = (db.params || []).find(x => x.key === key);
  return p ? p.value : null;
}
function isPending(db, key) {
  const p = (db.params || []).find(x => x.key === key);
  return !p || p.status === 'pending' || p.value === null || p.value === undefined;
}

/* ============================ 权限 ============================ */
function roleOf(db, user) {
  return (db.roles || []).find(r => r.id === (user && user.role)) || null;
}
function can(db, user, cap) {
  const r = roleOf(db, user);
  if (!r) return false;
  return r.caps.includes('*') || r.caps.includes(cap);
}

/* ---------- 合作方身份（F-001 / REQ-038 / REQ-054） ---------- */
/** 三类合作方角色：只读对账（partner）、管理员（partner_admin）、现场人员（partner_staff） */
const PARTNER_ROLES = ['partner', 'partner_admin', 'partner_staff'];
const OUR_ROLES = ['admin', 'planner', 'finance'];

function isPartnerUser(user) { return !!user && PARTNER_ROLES.indexOf(user.role) > -1; }
function isPartnerAdmin(user) { return !!user && user.role === 'partner_admin'; }
function isPartnerStaff(user) { return !!user && user.role === 'partner_staff'; }
function isOurUser(user) { return !!user && OUR_ROLES.indexOf(user.role) > -1; }

/**
 * 软删除账号（2026-12-30）：打 deleted 标记 + 状态改「已删除」，记录与历史业务数据全部保留。
 * 删除后不能登录、不能调接口、不能再编辑（恢复走 restoreUser）；统计「在册/启用人数」时不算它。
 * 老数据只有 status='已删除' 没有 deleted 字段时也按已删除认。
 */
function isUserDeleted(u) { return !!(u && (u.deleted === true || u.status === '已删除')); }
/** 正常在岗账号：未删除且状态为启用 */
function isUserActive(u) { return !!u && !isUserDeleted(u) && u.status === '启用'; }

/**
 * 平台最高方（2026-12-30）：总部主体（如杭州巧储）的公司级标记。
 * 该主体下的人员默认查看全部区域数据，不需要给每个人配「数据区域」；
 * 写法上按「归属主体」判，新加人员自动生效，不靠逐个账号配置。
 */
function isPlatformPartner(p) { return !!(p && p.isPlatform); }
function isPlatformUser(db, user) {
  if (!isPartnerUser(user)) return false;
  return isPlatformPartner(partnerOfUser(db, user));
}
/** 全域可见身份：我方账号 + 平台方合作方账号（读范围一致，能做什么仍由角色 caps 决定） */
function isUniversalUser(db, user) { return isOurUser(user) || isPlatformUser(db, user); }

/** 租户可见站点：其已租柜位所在站点（外键判断，不看 scope 文案） */
function tenantStationIds(db, user) {
  const cabs = (db.cabinets || []).filter(c => c.tenantId === user.tenantId);
  return [...new Set(cabs.map(c => c.stationId))];
}

function partnerOfUser(db, user) {
  if (!user || !user.partnerId) return null;
  return (db.partners || []).find(p => p.id === user.partnerId) || null;
}

/**
 * 区域归属主体：本区域配了合作方就归它；没配则随最近一个有归属的上级区域。
 * 这样「市级合作方管着下级区县、下级区县还没单独签约」时，下级数据天然算本主体，
 * 一旦下级配了别家合作方，数据立刻跟着走——不需要另外维护可见范围。
 */
function countyOwnerId(db, countyId) {
  if (!countyId) return null;
  let cur = (db.counties || []).find(c => c.id === countyId);
  const seen = {};
  let guard = 0;
  while (cur && !seen[cur.id] && guard < 12) {
    seen[cur.id] = true;
    const p = partnerByCounty(db, cur.id);
    if (p) return p.id;
    cur = cur.parentId ? (db.counties || []).find(c => c.id === cur.parentId) : null;
    guard++;
  }
  return null;
}

/**
 * 一条业务数据的归属主体（唯一判定，点位/站点/工单/账单都用它）。
 *
 * 优先级：站点实体 > 自身 partnerId > 所在区域。
 * 为什么站点优先：现场争议永远以「这条数据挂在哪个站上」为准——
 * 点位预填的 partnerId 可能来自上报人当时的身份，建站时资产划转过就该跟站点走。
 *
 * 2026-12-08 口径变更：数据可见范围**只由归属主体决定，与账号角色无关**。
 * 以前现场人员被 stationIds 再窄一层，结果「配的是现场人员」就只看得到自己上报的，
 * 页面上像整库没数据（廖致清、汪洋等一批账号都踩过）。
 */
function ownerPartnerId(db, obj) {
  if (!obj) return null;
  if (obj.stationId) {
    const st = (db.stations || []).find(s => s.id === obj.stationId);
    if (st && st.partnerId) return st.partnerId;
  }
  if (obj.partnerId) return obj.partnerId;
  return countyOwnerId(db, obj.countyId);
}

/**
 * 合作方账号可访问的站点：本主体全部站点，**不再按角色或 stationIds 收窄**。
 * user.stationIds 保留为「参与站点」（派单/巡检分派用），不再是可见范围开关。
 */
function partnerStationIds(db, user) {
  if (!user || !user.partnerId) return [];
  return (db.stations || []).filter(s => ownerPartnerId(db, s) === user.partnerId).map(s => s.id);
}

/* ---------- 人员的「数据区域」（2026-12-08） ----------
   合作方账号除了所属主体，还带一个区域属性：只看这些区域的数据。
   口径：**上级区域看得到下级，下级看不到上级**；未设置区域 = 本主体全部（主体级账号）。
   为什么要有：同一家合作方在湖州既有市级管理员，也有只管南浔镇的现场人员，
   只按主体放开会把整个市的数据摊给镇上的账号。
*/
/** 账号登记的区域 id（兼容只填 countyId 的老数据） */
function userCountyIds(user) {
  if (!user) return [];
  const ids = Array.isArray(user.countyIds) ? user.countyIds.filter(Boolean) : [];
  if (ids.length) return ids;
  return user.countyId ? [user.countyId] : [];
}

/** 账号的**可见**区域：登记区域 + 全部下级区域（上级看下级） */
function userScopeCountyIds(db, user) {
  const out = [];
  userCountyIds(user).forEach(id => {
    countySubtree(db, id).forEach(x => { if (out.indexOf(x) === -1) out.push(x); });
  });
  return out;
}

/** 一条数据所在的区域：站点实体优先（账单/工单只有 stationId），其次自身 countyId */
function objCountyId(db, obj) {
  if (!obj) return '';
  if (obj.stationId) {
    const st = (db.stations || []).find(s => s.id === obj.stationId);
    if (st && st.countyId) return st.countyId;
  }
  return obj.countyId || '';
}

/**
 * 数据是否落在账号的区域范围内。
 * 未设区域（主体级账号）恒为 true；区域字段缺失的数据也放行——
 * 归属不到任何区域的数据若被区域过滤掉，现场只会看到「数据莫名其妙少了一条」。
 */
function inUserRegion(db, user, obj) {
  if (!isPartnerUser(user)) return true;
  if (isPlatformUser(db, user)) return true;   // 平台最高方：全域，不看区域配置
  const scope = userScopeCountyIds(db, user);
  if (!scope.length) return true;
  const cid = objCountyId(db, obj);
  if (!cid) return true;
  return scope.indexOf(cid) > -1;
}

/** 数据范围描述（由外键生成，不落库文案，改名/调整站点后自动同步） */
function scopeText(db, user) {
  if (!user) return '';
  const p = partnerOfUser(db, user);
  if (p) {
    const nameOf = id => ((db.counties || []).find(c => c.id === id) || {}).name || '';
    const own = userCountyIds(user);
    const scope = userScopeCountyIds(db, user);
    const pts = scopedPoints(db, user).length;
    const sts = scopedStations(db, user).length;
    // 平台最高方：主体级标记，人员自动全域可见，不看账号上的区域配置
    if (isPlatformPartner(p)) {
      return '平台方 · ' + p.short + ' · 全部区域（点位 ' + pts + ' / 站点 ' + sts + '）';
    }
    const head = '合作方 · ' + p.short;
    // 主体级账号：没有区域属性，看本主体全部
    if (!own.length) {
      return head + ' · 本主体全部区域（点位 ' + pts + ' / 站点 ' + sts + '）';
    }
    const ownNames = own.map(nameOf).filter(Boolean);
    // 区域被划走/删掉后账号上会留下无效 id：说清楚，别让人以为是系统没数据
    if (!ownNames.length) {
      return head + ' · 原设区域已失效（点位 ' + pts + ' / 站点 ' + sts + '）';
    }
    const extra = scope.filter(id => own.indexOf(id) === -1).map(nameOf).filter(Boolean);
    // 有下级区域时把「含下级」说出来：同一个人看到的数据比别人多，得知道为什么
    return head + ' · 区域 ' + ownNames.join('、') +
      (extra.length ? '（含下级：' + extra.join('、') + '）' : '') +
      ' · 点位 ' + pts + ' / 站点 ' + sts;
  }
  if (user.role === 'tenant') {
    const t = (db.tenants || []).find(x => x.id === user.tenantId);
    return '租户 · ' + ((t && t.name) || user.tenantId) + ' · 仅本人所租柜位';
  }
  if (user.role === 'finance') return '我方 · 全部区县（结算口径）';
  return '我方 · 全部区县';
}

/**
 * 合作方账号可见的点位：**归属本主体、且落在账号区域范围内**的全部点位，与角色无关。
 * 归属判定见 ownerPartnerId（站点 > 点位 partnerId > 所在区域）；区域判定见 inUserRegion。
 * 以前这里对现场人员再收窄到「负责站点 + 本人上报」，点位还没建站时 stationId 为空，
 * 只剩「本人上报」一条路，于是新配的现场账号登进去一片空白。
 */
function scopedPoints(db, user) {
  if (!user) return [];
  if (isUniversalUser(db, user)) return db.points || [];
  if (isPartnerUser(user)) {
    if (!user.partnerId) return [];
    return (db.points || []).filter(pt =>
      ownerPartnerId(db, pt) === user.partnerId && inUserRegion(db, user, pt));
  }
  if (user.role === 'tenant') {
    const stIds = tenantStationIds(db, user);
    return (db.points || []).filter(pt => stIds.includes(pt.stationId));
  }
  return db.points || [];
}
function scopedStations(db, user) {
  if (!user) return [];
  if (isUniversalUser(db, user)) return db.stations || [];
  if (isPartnerUser(user)) {
    if (!user.partnerId) return [];
    // 与点位同一口径：归属本主体、且在本账号区域内
    return (db.stations || []).filter(s =>
      ownerPartnerId(db, s) === user.partnerId && inUserRegion(db, user, s));
  }
  if (user.role === 'tenant') {
    const stIds = tenantStationIds(db, user);
    return (db.stations || []).filter(s => stIds.includes(s.id));
  }
  return db.stations || [];
}
function scopedOrders(db, user) {
  const stIds = scopedStations(db, user).map(s => s.id);
  if (isUniversalUser(db, user)) return db.orders || [];
  return (db.orders || []).filter(o =>
    stIds.includes(o.stationId) ||
    // 指派给自己的工单：站点不在本主体（跨主体协同）也要能处理，与角色无关
    (!!o.assignee && o.assignee === user.name));
}
function scopedInspections(db, user) {
  const stIds = scopedStations(db, user).map(s => s.id);
  if (isUniversalUser(db, user)) return db.inspections || [];
  return (db.inspections || []).filter(i => stIds.includes(i.stationId));
}
function scopedContracts(db, user) {
  const stIds = scopedStations(db, user).map(s => s.id);
  if (isUniversalUser(db, user)) return db.contracts || [];
  return (db.contracts || []).filter(c => stIds.includes(c.stationId));
}
function scopedBills(db, user) {
  if (isUniversalUser(db, user)) return db.bills || [];
  if (user && user.role === 'tenant') {
    const cabIds = (db.cabinets || []).filter(c => c.tenantId === user.tenantId).map(c => c.id);
    return (db.bills || []).filter(b => b.tenantId === user.tenantId || cabIds.includes(b.cabinetId));
  }
  const stIds = scopedStations(db, user).map(s => s.id);
  return (db.bills || []).filter(b => stIds.includes(b.stationId));
}
function scopedMeters(db, user) {
  if (isUniversalUser(db, user)) return db.meters || [];
  const stIds = scopedStations(db, user).map(s => s.id);
  return (db.meters || []).filter(m => {
    if (m.stationId) return stIds.includes(m.stationId);
    // 无站点的合作方总表：按表计自身归属给，没写归属的一律不给——
    // 总表是全体共用的一张表，放给所有合作方等于把别人家的电量也交出去
    if (!isPartnerUser(user)) return false;
    return ownerPartnerId(db, m) === user.partnerId;
  });
}
/**
 * 人员可见性：本主体内、与自己区域有交集的人员；租户只看自己；我方看全部。
 * 区域口径与业务数据一致——上级区域能看到下级区域的人，下级看不到上级的；
 * 没设区域的主体级账号对同主体所有人可见（他们是管这片的人）。
 * 管理动作（增删改、重置密码）另由 caps 控制，不等同于可见性。
 */
function scopedUsers(db, user) {
  if (!user) return [];
  if (isUniversalUser(db, user)) return db.users || [];
  if (isPartnerUser(user)) {
    const scope = userScopeCountyIds(db, user);
    return (db.users || []).filter(u => {
      if (u.partnerId !== user.partnerId) return false;
      if (!scope.length) return true;                 // 主体级账号：本主体全部
      if (u.id === user.id) return true;
      const own = userCountyIds(u);
      if (!own.length) return true;                   // 主体级同事：上级，能看
      return own.some(id => scope.indexOf(id) > -1);  // 同级或下级
    });
  }
  return (db.users || []).filter(u => u.id === user.id);
}
function scopedLogs(db, user) {
  if (isUniversalUser(db, user)) return db.logs || [];
  return (db.logs || []).filter(l => l.who === user.name);
}

/** 能否管理目标账号：我方全量；合作方管理员仅限本主体；一律不能动自己以外的其他主体 */
function canManageUser(db, operator, target) {
  if (!operator || !target) return false;
  if (can(db, operator, '*')) return true;
  if (isPartnerAdmin(operator)) {
    if (target.id === operator.id) return true;                  // 改自己的资料
    return !!target.partnerId && target.partnerId === operator.partnerId;
  }
  return operator.id === target.id;                              // 其他人只能改自己
}

/** 能否替某人分配站点：站点必须属于该人所属合作方 */
function assignableStations(db, operator, targetPartnerId) {
  if (!targetPartnerId) return [];
  return (db.stations || []).filter(s => s.partnerId === targetPartnerId);
}

/* ============================ 账务口径（§4.2） ============================ */
/** 用电量 = 止 − 起；无效返回 null（不得生成确定电费） */
function usageOf(meter) {
  if (!meter) return null;
  const { start, end } = meter;
  if (typeof start !== 'number' || typeof end !== 'number') return null;
  if (end <= 0 || start < 0 || end < start) return null;
  return end - start;
}

/**
 * 应付合作方（我方 → 合作方）
 * = N × R_in  +  Q × (E_base + dE_in)  +  M_in × N
 * 硬约束：场租按落柜数 N 计，**不看出租情况**
 */
function payable(db, opts) {
  const o = opts || {};
  const period = o.period || '';
  const N = param(db, 'N');
  const R_in = param(db, 'R_in');
  const E_base = param(db, 'E_base');
  const dE_in = param(db, 'dE_in');
  const M_in = param(db, 'M_in');

  // 用量：合作方总表（无 stationId 的抄表记录）
  const meters = (db.meters || []).filter(m => m.period === period && !m.stationId);
  const Q = meters.reduce((s, m) => s + (usageOf(m) || 0), 0);
  const qValid = meters.length > 0 && meters.every(m => usageOf(m) !== null);

  const pending = [];
  if (R_in === null) pending.push('R_in');
  if (E_base === null) pending.push('E_base');
  if (M_in === null) pending.push('M_in');
  if (!qValid) pending.push('Q(抄表)');

  const rent = R_in === null || N === null ? null : N * R_in * (o.cabinetFactor || 1);
  const power = (E_base === null || dE_in === null || !qValid) ? null : Q * (E_base + dE_in);
  const maint = M_in === null ? null : M_in * N;

  return {
    period, N,
    rent, power, maint,
    total: (rent === null || power === null || maint === null) ? null : rent + power + maint,
    Q: qValid ? Q : null,
    pending,
    note: '场租按落柜数 N 计，与是否出租无关（硬约束①）'
  };
}

/**
 * 应收租户（租户 → 我方）
 * = Σ柜位场租 R_out  +  Σ用量 × (E_base + dE_out)  +  Σ维保 M_out
 * 硬约束：与应付分段独立出账，不合并
 */
function receivable(db, opts) {
  const o = opts || {};
  const period = o.period || '';
  const E_base = param(db, 'E_base');
  const dE_out = param(db, 'dE_out');
  const M_out = param(db, 'M_out');
  const R_out = o.R_out !== undefined ? o.R_out : null;

  const bills = (db.bills || []).filter(b => b.period === period);
  const cached = bills.reduce((s, b) => s + (typeof b.amount === 'number' ? b.amount : 0), 0);

  const meters = (db.meters || []).filter(m => m.period === period && m.stationId);
  const Q = meters.reduce((s, m) => s + (usageOf(m) || 0), 0);
  const qValid = meters.length > 0 && meters.every(m => usageOf(m) !== null);

  const pending = [];
  if (R_out === null) pending.push('R_out(租户场租单价)');
  if (E_base === null) pending.push('E_base');
  if (dE_out === null) pending.push('dE_out');
  if (M_out === null) pending.push('M_out');

  const rentedCabs = (db.cabinets || []).filter(c => c.state === '已租');
  const power = (E_base === null || dE_out === null || !qValid) ? null : Q * (E_base + dE_out);

  return {
    period, rentedCabinets: rentedCabs.length,
    Q: qValid ? Q : null,
    power,
    billedTotal: bills.length ? cached : null,
    bills: bills.length,
    pending,
    note: '租户账单与应付合作方两段独立出账，不合并（硬约束②）'
  };
}

/** 空置成本（单列，不并入应付）：可租未租的柜位数 × R_in */
function vacancy(db, opts) {
  const R_in = param(db, 'R_in');
  const stIds = (opts && opts.stationIds) || null;
  const cabs = (db.cabinets || []).filter(c =>
    c.state !== '未启用' && c.state !== '停用' && (!stIds || stIds.includes(c.stationId)));
  const rentable = cabs.length;
  const rented = cabs.filter(c => c.state === '已租').length;
  const vacant = rentable - rented;
  const cost = R_in === null ? null : vacant * R_in;
  return {
    rentable, rented, vacant,
    occupancy: rentable ? +(rented / rentable * 100).toFixed(1) : 0,
    cost,
    pending: R_in === null ? ['R_in'] : [],
    note: '空置成本在账单页单独一行展示，不计入应付合作方金额（硬约束①）'
  };
}

/* ============================ 状态机 ============================ */
const STAGE_NEXT = {
  '初选': ['规划'],
  '规划': ['建设', '规划'],   // 规划可反复评估（再激活）
  '建设': ['验收', '建设'],
  '验收': ['启用', '建设'],   // 不合格退回建设
  '启用': []
};

function canAdvance(from, to) {
  return (STAGE_NEXT[from] || []).includes(to);
}

/** 点位可接收：三类照片齐备 + 坐标有效 */
function pointReceivable(pt) {
  const cats = new Set((pt.photos || []).map(p => p.cat));
  const need = ['site', 'around', 'power'];
  const missing = need.filter(c => !cats.has(c));
  const coordOk = typeof pt.lng === 'number' && typeof pt.lat === 'number' &&
    Math.abs(pt.lng) > 0 && Math.abs(pt.lat) > 0;
  return { ok: missing.length === 0 && coordOk, missing, coordOk };
}

/** 工单可闭环：必须有回单结果 + 凭证照片 */
function closable(order) {
  return !!(order && order.result && order.proof > 0);
}

/* ============================ 校验与错误 ============================ */
function fail(code, message, status) {
  const e = new Error(message || code);
  e.code = code;
  e.status = status || 400;
  return e;
}

/** 新建点位入参校验 */
function validateNewPoint(db, input) {
  const errs = [];
  if (!input.name || !String(input.name).trim()) errs.push('点位名称必填');
  if (!input.address || !String(input.address).trim()) errs.push('详细地址必填');
  const lng = Number(input.lng), lat = Number(input.lat);
  if (!Number.isFinite(lng) || Math.abs(lng) < 1) errs.push('经度无效（需现场定位）');
  if (!Number.isFinite(lat) || Math.abs(lat) < 1) errs.push('纬度无效（需现场定位）');
  if (!input.countyId) errs.push('所属区县必填');
  if (errs.length) return errs;

  const partner = partnerByCounty(db, input.countyId);
  if (!partner) errs.push('该区县未配置合作方，无法上报（REQ-043）');
  else if (partner.status === '已终止') errs.push('该区县合作方已终止合作，暂停上报');

  const cats = new Set((input.photos || []).map(p => p.cat));
  ['site', 'around', 'power'].forEach(c => {
    if (!cats.has(c)) errs.push('缺少' + ({ site: '现场', around: '周边', power: '供电' }[c]) + '照片');
  });
  return errs;
}

/* ============================ 合作方与人员校验 ============================ */
/** 合作方管辖的全部区县（兼容只填 countyId 的老数据） */
function partnerCountyIds(partner) {
  if (!partner) return [];
  const ids = Array.isArray(partner.countyIds) && partner.countyIds.length
    ? partner.countyIds.slice() : [partner.countyId];
  return ids.filter(Boolean);
}
/** 按区县反查合作方：partner.countyIds 优先，回落 county.partnerId */
function partnerByCounty(db, countyId) {
  if (!countyId) return null;
  const byList = (db.partners || []).find(p => partnerCountyIds(p).indexOf(countyId) > -1);
  if (byList) return byList;
  const c = (db.counties || []).find(x => x.id === countyId);
  if (c && c.partnerId) return (db.partners || []).find(p => p.id === c.partnerId) || null;
  return null;
}
/* ---------- 区域层级（2026-12-05） ----------
   区域不再是平铺的一张表：市 → 区县 → 镇/街道，任意层级用 parentId 自引用。
   为什么要有层级：现实里「湖州市」统管南浔、吴兴，市级账号要能看到区县的数据，
   而区县仍各有自己的合作方（合同主体不能混）。所以层级只解决**可见范围**，
   不解决归属：点位/站点仍归各自 partnerId，上级看得到、改不了别人的。
*/

/** 区域深度：顶级为 1。带环保护，脏数据也不会死循环 */
function countyDepth(db, id, guard) {
  let depth = 1;
  let cur = (db.counties || []).find(c => c.id === id);
  const seen = guard || {};
  while (cur && cur.parentId && !seen[cur.id]) {
    seen[cur.id] = true;
    cur = (db.counties || []).find(c => c.id === cur.parentId);
    if (cur) depth++;
    if (depth > 12) break;
  }
  return depth;
}

/** 区域子树（含自身），按层级展开；环上重复的 id 只保留一次 */
function countySubtree(db, id) {
  const out = [id];
  const seen = {};
  seen[id] = true;
  let frontier = [id];
  for (let i = 0; i < 12 && frontier.length; i++) {
    const next = [];
    (db.counties || []).forEach(c => {
      const pid = c.parentId || '';
      if (pid && frontier.indexOf(pid) > -1 && !seen[c.id]) {
        seen[c.id] = true;
        out.push(c.id);
        next.push(c.id);
      }
    });
    frontier = next;
  }
  return out;
}

/** 区域树高：自身算 1，用来限制「把一棵大树挂到深层」 */
function countyHeight(db, id) {
  const kids = (db.counties || []).filter(c => (c.parentId || '') === id);
  if (!kids.length) return 1;
  return 1 + kids.reduce((m, c) => Math.max(m, countyHeight(db, c.id)), 0);
}

/** 合作方的**可见**区域：管辖区域 + 全部下级区域 */
function partnerScopeCountyIds(db, partner) {
  const out = [];
  partnerCountyIds(partner).forEach(id => {
    countySubtree(db, id).forEach(x => { if (out.indexOf(x) === -1) out.push(x); });
  });
  return out;
}

/**
 * 合作方对某区域是否只是「上级看下级」（范围里、但不归自己）。
 * 用于前端标注只读、以及写操作报错时说清楚原因。
 */
function isInheritedCounty(db, partner, countyId) {
  const own = partnerCountyIds(partner);
  if (own.indexOf(countyId) > -1) return false;
  return partnerScopeCountyIds(db, partner).indexOf(countyId) > -1;
}

/** 该区县是否已被其他合作方占用（REQ-043）——下级区域随上级，也要算占用 */
function countiesTakenBy(db, countyIds, excludePartnerId) {
  return (db.partners || [])
    .filter(p => p.id !== excludePartnerId)
    .filter(p => partnerScopeCountyIds(db, p).some(id => countyIds.indexOf(id) > -1));
}
function phoneTaken(db, phone, excludeUserId) {
  const p = normPhone(phone);
  if (!p) return null;
  return (db.users || []).find(u => normPhone(u.phone) === p && u.id !== excludeUserId) || null;
}

/* ============================ 账号与手机号登录 ============================ */
/** 手机号归一：去掉空格、横线、+86 等，只留数字 */
function normPhone(v) {
  const p = String(v == null ? '' : v).replace(/\D/g, '');
  return p.length > 11 && p.indexOf('86') === 0 ? p.slice(-11) : p;
}
/** 展示用打码：138****2210 */
function maskPhone(v) {
  const p = normPhone(v);
  if (!p) return '';
  if (p.length < 7) return p.slice(0, 3) + '****';
  return p.slice(0, 3) + '****' + p.slice(-4);
}
function isPhone(v) { return /^1[3-9]\d{9}$/.test(normPhone(v)); }

/**
 * 谁能拿到完整手机号（接口下发 phoneFull 明文）：
 *   ① 本人；② 平台管理员（*）；③ 本主体的合作方管理员（partner.staff.manage）。
 * 其余角色只看掩码 —— 手机号是登录凭据，不因为「在同一张列表里」就放明文。
 */
function canSeeFullPhone(db, viewer, target) {
  if (!viewer || !target) return false;
  if (viewer.id && viewer.id === target.id) return true;
  if (can(db, viewer, '*')) return true;
  return can(db, viewer, 'partner.staff.manage') &&
    !!viewer.partnerId && viewer.partnerId === target.partnerId;
}

/** openid 只用于内部比对，对外一律给掩码（首4+末4），避免被拿去当凭据 */
function maskOpenid(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '';
  if (s.length <= 10) return s.slice(0, 2) + '***' + s.slice(-2);
  return s.slice(0, 4) + '****' + s.slice(-4);
}
function isOpenid(v) { return typeof v === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(v); }

/* ---------------- 用户名（PC 端登录的第二标识） ----------------
   手机号是强制标识（小程序、通知都要用）；用户名是可选别名，
   给内部管理/演示账号用短名登录，例如 Admin。
   规则：2–20 位，字母开头，只允许字母数字与 _ . -；比较时不区分大小写。 */
function normUsername(v) { return String(v == null ? '' : v).trim(); }
function isUsername(v) {
  return typeof v === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{1,19}$/.test(normUsername(v));
}
function userByUsername(db, name) {
  const n = normUsername(name).toLowerCase();
  if (!n) return null;
  return (db.users || []).find(u => normUsername(u.username).toLowerCase() === n) || null;
}
function usernameTaken(db, name, excludeUserId) {
  const hit = userByUsername(db, name);
  return !!hit && hit.id !== excludeUserId;
}
/** 按手机号查账号（登录唯一入口），不区分打码/完整写法 */
function userByPhone(db, phone) {
  const p = normPhone(phone);
  if (!p) return null;
  return (db.users || []).find(u => normPhone(u.phone) === p) || null;
}

/**
 * 账号的「数据区域」必须落在所属合作方的可见区域里。
 * 允许选下级区域（合作方管辖 A，账号只管 A 下面的镇），但不能选到别家去。
 */
function badUserCounties(db, partnerId, countyIds) {
  const p = (db.partners || []).find(x => x.id === partnerId);
  if (!p || !Array.isArray(countyIds) || !countyIds.length) return [];
  // 平台最高方：全域口径，人员的数据区域可选全部区域（实际也自动全域）
  if (isPlatformPartner(p)) return [];
  const scope = partnerScopeCountyIds(db, p);
  return countyIds.filter(id => scope.indexOf(id) === -1);
}

/**
 * 新建账号校验。
 * 关键约束：角色与主体必须自洽——合作方角色绑合作方、租户角色绑租户、我方角色不绑任何主体。
 * 手机号是全站唯一且是小程序登录凭据，因此必须 11 位真实格式。
 */
function validateNewUser(db, input, excludeUserId) {
  const errs = [];
  const v = input || {};
  if (!String(v.name || '').trim()) errs.push('姓名必填');

  const phone = normPhone(v.phone);
  if (!phone) errs.push('手机号必填（小程序端用该手机号登录）');
  else if (!isPhone(phone)) errs.push('手机号格式不正确，需 11 位且以 1 开头：' + v.phone);
  else if (phoneTaken(db, phone, excludeUserId)) errs.push('手机号已被其他账号使用：' + maskPhone(phone));

  const uname = normUsername(v.username);
  if (uname) {
    if (!isUsername(uname)) errs.push('用户名需 2–20 位、以字母开头，只能用字母数字与 _ . -');
    else if (usernameTaken(db, uname, excludeUserId)) errs.push('用户名已被占用：' + uname);
  }

  const roleIds = (db.roles || []).map(r => r.id);
  const role = v.role;
  if (!role) errs.push('角色必填');
  else if (roleIds.indexOf(role) === -1) errs.push('角色不存在：' + role);

  if (role && PARTNER_ROLES.indexOf(role) > -1) {
    const p = (db.partners || []).find(x => x.id === v.partnerId);
    if (!p) errs.push('合作方账号必须选择所属合作方');
    else if (p.status === '已终止') errs.push('合作方已终止合作，不能新增账号');
    const bad = badUserCounties(db, v.partnerId, v.countyIds);
    if (bad.length) errs.push('数据区域不属于该合作方：' + bad.join('、'));
  } else if (role === 'tenant') {
    if (!(db.tenants || []).some(t => t.id === v.tenantId)) errs.push('租户账号必须选择所属租户');
  } else if (role) {
    if (v.partnerId || v.tenantId) errs.push('我方账号不绑定合作方或租户');
  }

  if (v.title && ENUM.STAFF_TITLE.indexOf(v.title) === -1) errs.push('岗位取值不在字典内：' + v.title);
  if (Array.isArray(v.stationIds) && v.stationIds.length) {
    if (PARTNER_ROLES.indexOf(role) === -1) errs.push('只有合作方人员可分配负责站点');
    else {
      const own = (db.stations || []).filter(s => s.partnerId === v.partnerId).map(s => s.id);
      const bad = v.stationIds.filter(id => own.indexOf(id) === -1);
      if (bad.length) errs.push('负责站点不属于该合作方：' + bad.join('、'));
    }
  }
  return errs;
}

/** 账号变更校验：只校验本次真的改了的字段，避免「没填就报错」 */
function validateUserPatch(db, target, patch, excludeUserId) {
  const errs = [];
  const p = patch || {};
  if ('name' in p && !String(p.name || '').trim()) errs.push('姓名不能为空');
  // 手机号留空 = 不变更（页面只回显掩码，编辑其他字段时不会带号码过来）
  if ('phone' in p && String(p.phone == null ? '' : p.phone).trim() !== '') {
    const phone = normPhone(p.phone);
    if (!isPhone(phone)) errs.push('手机号格式不正确，需 11 位且以 1 开头：' + p.phone);
    else if (phoneTaken(db, phone, excludeUserId || target.id)) errs.push('手机号已被其他账号使用：' + maskPhone(phone));
  }
  if ('username' in p) {
    const un = normUsername(p.username);
    if (un && !isUsername(un)) errs.push('用户名需 2–20 位、以字母开头，只能用字母数字与 _ . -');
    else if (un && usernameTaken(db, un, excludeUserId || target.id)) errs.push('用户名已被占用：' + un);
  }
  if ('title' in p && p.title && ENUM.STAFF_TITLE.indexOf(p.title) === -1) errs.push('岗位取值不在字典内：' + p.title);
  if ('status' in p && ENUM.USER_STATUS.indexOf(p.status) === -1) errs.push('账号状态取值不合法：' + p.status);
  if ('countyIds' in p && Array.isArray(p.countyIds) && p.countyIds.length) {
    const bad = badUserCounties(db, target.partnerId, p.countyIds);
    if (bad.length) errs.push('数据区域不属于该合作方：' + bad.join('、'));
  }
  if ('stationIds' in p && Array.isArray(p.stationIds) && p.stationIds.length) {
    const own = (db.stations || []).filter(s => s.partnerId === target.partnerId).map(s => s.id);
    const bad = p.stationIds.filter(id => own.indexOf(id) === -1);
    if (bad.length) errs.push('负责站点不属于该合作方：' + bad.join('、'));
  }
  return errs;
}


/**
 * 合作方建档校验：名称/简称/区域/管理员账号缺一不可。
 * 管理员账号随合作方一起开通——这是本模块的硬规则（无管理员的合作方不允许建档）。
 */
function validateNewPartner(db, input, excludePartnerId) {
  const errs = [];
  if (!input.name || !String(input.name).trim()) errs.push('合作方名称（合同主体）必填');
  if (!input.short || !String(input.short).trim()) errs.push('合作方简称必填');

  let ids = Array.isArray(input.countyIds) ? input.countyIds.slice() : [];
  if (!ids.length && input.countyId) ids = [input.countyId];
  if (!ids.length) errs.push('至少选择一个管辖区域（区县）');
  ids.forEach(id => {
    if (!(db.counties || []).some(c => c.id === id)) {
      errs.push('区县不存在：' + id + '（页面数据可能已过期，请刷新页面后重新选择）');
    }
  });
  if (ids.length) {
    const taken = countiesTakenBy(db, ids, excludePartnerId);
    if (taken.length) {
      errs.push('区县已归属其他合作方（一个区县唯一合作方，REQ-043）：' +
        taken.map(p => p.short).join('、'));
    }
  }

  if (input.adminName !== undefined && !String(input.adminName || '').trim()) {
    errs.push('合作方管理员姓名必填（建档即开通管理员账号）');
  }
  if (input.adminPhone !== undefined) {
    if (!String(input.adminPhone || '').trim()) errs.push('管理员手机号必填');
    else if (phoneTaken(db, input.adminPhone)) errs.push('手机号已被其他账号使用：' + input.adminPhone);
  }
  if (input.status && ENUM.PARTNER_STATUS.indexOf(input.status) === -1) {
    errs.push('合作方状态取值不在字典内：' + input.status);
  }
  // 平台最高方全库只能有一家：总部主体唯一，否则「谁看全域」说不清
  if (input.isPlatform) {
    const other = (db.partners || []).find(p => p.id !== excludePartnerId && p.isPlatform);
    if (other) errs.push('平台最高方只能设一家，当前已是：' + (other.short || other.name));
  }
  return errs;
}

/** 合作方人员校验：手机号唯一、岗位合法、站点必须属于该合作方 */
function validateStaff(db, input, partner, excludeUserId) {
  const errs = [];
  if (!input.name || !String(input.name).trim()) errs.push('人员姓名必填');
  if (!input.phone || !String(input.phone).trim()) errs.push('手机号必填');
  else if (phoneTaken(db, input.phone, excludeUserId)) errs.push('手机号已被其他账号使用：' + input.phone);
  if (!partner) errs.push('所属合作方不存在');
  else if (partner.status === '已终止') errs.push('合作方已终止合作，不能新增或变更人员');
  if (input.title && ENUM.STAFF_TITLE.indexOf(input.title) === -1) {
    errs.push('岗位取值不在字典内：' + input.title);
  }
  if (Array.isArray(input.countyIds) && partner) {
    const bad = badUserCounties(db, partner.id, input.countyIds);
    if (bad.length) errs.push('数据区域不属于本合作方：' + bad.join('、'));
  }
  if (Array.isArray(input.stationIds) && partner) {
    const own = (db.stations || []).filter(s => s.partnerId === partner.id).map(s => s.id);
    const bad = input.stationIds.filter(id => own.indexOf(id) === -1);
    if (bad.length) errs.push('负责站点不属于本合作方：' + bad.join('、'));
  }
  return errs;
}

/**
 * 「同一个现场」的判定：100 米内 + 名称对得上，两条都满足才算重复上报。
 *
 * 只看距离会误杀：同一小区南门/北门两个点位常常只隔几十米，
 * 后一个会被静默吞掉，现场表现为「提交成功了，两端都找不到」。
 * 名称归一化后去括注、空格、标点，再判相等/包含关系
 * （“春和云境” 与 “拱墅区春和云境(杭玻街南50米)” 视为同一现场）。
 */
function normSiteName(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s（）()【】\[\]{}、,，。.·\-—_/\\|:：;；'"“”‘’!！?？]/g, '');
}

function sameSiteName(a, b) {
  const x = normSiteName(a);
  const y = normSiteName(b);
  if (!x || !y) return false;
  if (x === y) return true;
  // 短的一侧至少 4 个字才允许包含判定，避免「站」「点」这种过短的词把别家吃掉
  const short = x.length <= y.length ? x : y;
  const long = short === x ? y : x;
  return short.length >= 4 && long.indexOf(short) > -1;
}

module.exports = {
  param, isPending, roleOf, can,
  sameSiteName, normSiteName,
  PARTNER_ROLES, OUR_ROLES,
  isPartnerUser, isPartnerAdmin, isPartnerStaff, isOurUser,
  isPlatformPartner, isPlatformUser, isUniversalUser,
  isUserDeleted, isUserActive,
  partnerOfUser, partnerStationIds, tenantStationIds, scopeText,
  countyOwnerId, ownerPartnerId,
  userCountyIds, userScopeCountyIds, objCountyId, inUserRegion, badUserCounties,
  scopedPoints, scopedStations, scopedOrders, scopedInspections,
  scopedContracts, scopedBills, scopedMeters, scopedUsers, scopedLogs,
  canManageUser, assignableStations,
  usageOf, payable, receivable, vacancy,
  STAGE_NEXT, canAdvance, pointReceivable, closable,
  fail, validateNewPoint,
  partnerCountyIds, partnerByCounty, countiesTakenBy, phoneTaken,
  countyDepth, countySubtree, countyHeight, partnerScopeCountyIds, isInheritedCounty,
  validateNewPartner, validateStaff,
  normPhone, maskPhone, isPhone, maskOpenid, isOpenid, userByPhone, canSeeFullPhone,
  normUsername, isUsername, userByUsername, usernameTaken, validateNewUser, validateUserPatch,
  ENUM, ENTITIES
};
