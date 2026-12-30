/**
 * 登录态与权限（F-101）
 *
 * 说明：
 * - 本文件为「演示身份」登录，用于在未接入服务端时跑通现场作业闭环。
 * - 真实上线时：wx.login 取 code → 服务端 code2Session 换 openid / session_key
 *   → 服务端签发自有登录态 token，前端只存 token（session_key 绝不下发前端，E-03）。
 *   届时把 demoLogin 换成 requestLogin，其余页面无需改动（统一走 services/api.js）。
 */

const SESSION_KEY = 'esms_session_v1';

/**
 * 演示身份：合作方管理员 / 合作方现场人员 / 我方现场人员 / 租户
 *
 * 说明：小程序内 role 仍用 'partner' 表示「合作方现场作业身份」，
 * 主体内的两级（管理员 / 现场人员）用 partnerRole 区分——
 * 管理员多一项「管理本主体人员」，其余现场能力两者一致。
 * uid 指向统一库账号，数据范围由服务端按该账号的 partnerId / stationIds 裁剪。
 */
const DEMO_USERS = [
  {
    id: 'U1',
    uid: 'U04',
    phone: '13500003302',
    name: '王海',
    org: '杭州巧储（萧山）',
    duty: '负责人 · 合作方管理员',
    role: 'partner',
    partnerRole: 'admin',
    roleLabel: '合作方管理员',
    initials: '王',
    scope: { partnerId: 'PA-01', counties: ['萧山区'], stations: [], desc: '杭州巧储 · 萧山区 · 本主体全部' }
  },
  {
    id: 'U2',
    uid: 'U06',
    phone: '13800001102',
    name: '张伟',
    org: '杭州巧储（萧山）',
    duty: '选址员 · 负责 2 个站点',
    role: 'partner',
    partnerRole: 'staff',
    roleLabel: '合作方现场人员',
    initials: '张',
    scope: {
      partnerId: 'PA-01', counties: ['萧山区'],
      stations: ['ST01', 'ST02'],
      desc: '杭州巧储 · 市心广场东侧站、北干金城路站'
    }
  },
  {
    id: 'U3',
    uid: 'U07',
    phone: '13800001103',
    name: '李强',
    org: '杭州巧储（萧山）',
    duty: '维保员 · 负责 1 个站点',
    role: 'partner',
    partnerRole: 'staff',
    roleLabel: '合作方现场人员',
    initials: '李',
    scope: {
      partnerId: 'PA-01', counties: ['萧山区'],
      stations: ['ST01'],
      desc: '杭州巧储 · 市心广场东侧站'
    }
  },
  {
    id: 'U4',
    uid: 'U02',
    phone: '13900007781',
    name: '王敏',
    org: '我方 · 运营部',
    duty: '现场协同 · 只读查看',
    role: 'our',
    partnerRole: '',
    roleLabel: '我方现场人员',
    initials: '王',
    scope: { partnerId: null, counties: null, stations: [], desc: '我方 · 全量点位只读' }
  },
  {
    id: 'U5',
    uid: 'U05',
    phone: '13600009918',
    name: '陈立',
    org: '极兔速递（萧山网点）',
    duty: '租户 · 本人柜位与账单',
    role: 'tenant',
    partnerRole: '',
    roleLabel: '换电柜企业（租户）',
    initials: '陈',
    scope: { partnerId: null, counties: null, stations: [], tenantId: 'T01', desc: '极兔速递 · 本人所租柜位' }
  }
];

// 操作权限矩阵（§3.2）：角色 → 允许的操作
const PERMISSIONS = {
  'point:report': ['partner', 'our'],   // 9.21：含我方现场人员，有权限者均可上报
  'point:read': ['partner', 'our'],
  'build:upload': ['partner'],
  'accept:site': ['partner'],
  'inspect:submit': ['partner'],
  'order:handle': ['partner'],
  'station:read': ['partner', 'our'],
  'bill:read': ['partner', 'tenant'],
  'tenant:view': ['tenant'],
  'tenant:repair': ['tenant'],
  // 仅合作方管理员：管本主体人员与负责站点
  'staff:manage': ['partner']
};

function getSession() {
  try {
    return wx.getStorageSync(SESSION_KEY) || null;
  } catch (e) {
    return null;
  }
}

/**
 * 把服务端登录态映射成页面使用的身份结构。
 *
 * 服务端的角色是细分的（partner_admin / partner_staff / partner / admin / planner / finance / tenant），
 * 页面只按「合作方 / 我方 / 租户」三类分支，所以在这里收敛；合作方内部层级继续用 partnerRole 表达。
 * 数据范围直接取服务端算好的 stationIds / partnerId / 文案，前端不再自行推断。
 */
function fromServer(u) {
  if (!u) return null;
  const roleMap = { partner_admin: 'partner', partner_staff: 'partner', partner: 'partner', tenant: 'tenant' };
  const labels = {
    partner_admin: '合作方管理员', partner_staff: '合作方现场人员', partner: '合作方只读对账',
    tenant: '换电柜企业（租户）', admin: '平台管理员', planner: '平台规划', finance: '平台结算'
  };
  const role = roleMap[u.role] || 'our';
  const roleLabel = labels[u.role] || '我方现场人员';
  return {
    id: u.id,
    uid: u.id,                 // 统一库账号，接口据此取数
    name: u.name,
    org: u.org || '',
    duty: u.title || roleLabel,
    role,
    partnerRole: u.partnerRole || '',
    roleLabel,
    initials: String(u.name || '?').slice(0, 1),
    phone: u.phone || '',
    caps: u.caps || [],
    scope: {
      partnerId: u.partnerId || null,
      tenantId: u.tenantId || null,
      // 平台最高方（总部主体）：该主体人员默认查看全部区域数据，不受主体/区域裁剪
      isPlatform: !!u.isPlatform,
      // 账号的区域属性：空 = 本主体全部（主体级账号）；有值 = 只看这些区域（含下级）
      countyIds: u.countyIds || [],
      counties: u.counties || [],
      stations: u.stationIds || [],
      desc: u.scope || ''
    },
    loginAt: Date.now()
  };
}

/** 小程序运行时才有 getApp；Node 侧（自动化测试）没有，取引用时兜一层，别抛错 */
function appRef() {
  try {
    return typeof getApp === 'function' ? getApp() : null;
  } catch (e) {
    return null;
  }
}

function setSession(user) {
  wx.setStorageSync(SESSION_KEY, user);
  const app = appRef();
  if (app && app.globalData) app.globalData.user = user;
}

function clearSession() {
  wx.removeStorageSync(SESSION_KEY);
  const app = appRef();
  if (app && app.globalData) app.globalData.user = null;
}

function currentUser() {
  const app = appRef();
  if (app && app.globalData && app.globalData.user) return app.globalData.user;
  return getSession();
}

/** 操作权限校验（越权直接拒绝，且不暴露对象详情） */
function can(user, action) {
  if (!user) return false;
  const allow = PERMISSIONS[action];
  if (!allow) return false;
  if (allow.indexOf(user.role) === -1) return false;
  // 人员管理只给合作方管理员，现场人员即便同 role 也不放行
  if (action === 'staff:manage') return user.partnerRole === 'admin';
  return true;
}

/** 是否合作方现场作业身份（管理员与现场人员都算） */
function isPartner(user) { return !!user && user.role === 'partner'; }
/** 是否合作方管理员（可管本主体人员） */
function isPartnerAdmin(user) { return isPartner(user) && user.partnerRole === 'admin'; }

/** 从身份取数据范围描述 */
function scopeDesc(user) {
  if (!user || !user.scope) return '';
  return user.scope.desc || '';
}

/**
 * 用服务端下发的 viewer 校正本机身份。
 *
 * 为什么需要：登录页「有会话就直接进」，本机存的是**首次登录那一刻的身份快照**。
 * PC 端后来改了角色或所属主体（比如合作方现场人员提成运营管理员），手机上毫无感知——
 * 数据按旧身份判范围，表现就是「PC 上看着有全部权限，小程序里一条数据都没有」，
 * 而且退出重进也不会好：令牌还在，登录页照样直接放行，快照一直没换。
 *
 * 所以每次拉到统一库就顺手校一次。只改身份相关字段，不动 loginAt（那是「这次登录」的时间）。
 */
function syncViewer(v) {
  if (!v || !v.id) return { changed: false };
  const cur = currentUser();
  if (!cur) return { changed: false };
  // 不是同一个账号就别动：避免「A 的令牌配 B 的数据」这种更糟的错位
  if ((cur.uid || cur.id) !== v.id) return { changed: false };
  const next = fromServer(v);
  if (!next) return { changed: false };

  const key = u => [
    u.role || '',
    u.partnerId || (u.scope && u.scope.partnerId) || '',
    (u.scope && u.scope.isPlatform) ? 'platform' : '',
    (u.stationIds || (u.scope && u.scope.stations) || []).join(','),
    (u.caps || []).join(',')
  ].join('|');

  if (key(cur) === key(next)) return { changed: false };
  next.loginAt = cur.loginAt || Date.now();
  setSession(next);
  return { changed: true, before: cur, after: next };
}

module.exports = {
  SESSION_KEY,
  DEMO_USERS,
  PERMISSIONS,
  getSession,
  setSession,
  clearSession,
  currentUser,
  fromServer,
  syncViewer,
  can,
  isPartner,
  isPartnerAdmin,
  scopeDesc
};
