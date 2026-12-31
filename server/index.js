'use strict';
/**
 * 换电站管理 —— 统一后端服务
 * 零外部依赖，Node 原生 http。
 * 职责：① 提供两端共用的 REST API；② 静态托管 PC 端页面（同源，免 CORS）。
 *
 * 启动：node index.js  （默认 8787，可用 PORT 覆盖）
 * 小程序调用：需把 https 域名加入「request 合法域名」
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');

const S = require('./lib/schema');
const R = require('./lib/rules');
const DB = require('./lib/store');

const PORT = Number(process.env.PORT) || 8787;
// 静态资源随服务一起部署，保证只上传 server 目录也能直接打开 PC 端
const PC_DIR = path.resolve(__dirname, 'public');

/* ============================ 响应 ============================ */
function send(res, status, payload, headers) {
  const body = JSON.stringify(payload);
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, X-User-Id',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Cache-Control': 'no-store'
  }, headers || {}));
  res.end(body);
}
const ok = (res, data, meta) => send(res, 200, { ok: true, data, meta: meta || {} });
const bad = (res, code, message, status) => send(res, status || 400, { ok: false, code, message });

/**
 * 读取请求体，并把 query 里的 userId 补进 body。
 *
 * 为什么要补：云托管网关会剥掉自定义请求头（X-User-Id），只保证 query 与 body 透传。
 * 本地直连时请求头有效，线上无效——若只认请求头，线上所有写操作都会变成「身份无效」，
 * 而 POST /api/points 更会把匿名请求兜底成 users[0]（超管）。所以身份取值顺序固定为
 * body.userId → query.userId → X-User-Id 请求头，三处任一即可，两端都用 query 兜底。
 */
function readBody(req, limit) {
  const max = Number(limit) > 0 ? Number(limit) : 8 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    let raw = '';
    let tooLarge = false;
    req.on('data', c => {
      if (tooLarge) return;
      raw += c;
      // 超限不要 destroy：连接被掐断时客户端只看到「fetch failed」，根本不知道是文件太大。
      // 标记后停手、把剩余字节读完（不再累加，内存不会涨），再回 413 与具体上限。
      if (raw.length > max) { tooLarge = true; raw = ''; }
    });
    req.on('end', () => {
      if (tooLarge) {
        return reject(Object.assign(
          new Error('请求体过大（上限 ' + Math.round(max / 1024 / 1024) + ' MB）'),
          { status: 413, code: 'BODY_TOO_LARGE' }));
      }
      let body = {};
      if (raw) {
        try { body = JSON.parse(raw); } catch (e) { return reject(new Error('JSON 解析失败')); }
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
      if (!body.userId && req.__q && req.__q.userId) body.userId = req.__q.userId;
      resolve(body);
    });
    req.on('error', reject);
  });
}

/**
 * 统一取身份。
 *
 * ① 令牌优先：登录接口签发 `v1.<uid>.<exp>.<sig>`（HMAC-SHA256），放在
 *    Authorization: Bearer / body.token / query.token 任一处。这是线上唯一合法通道。
 * ② 开发直传：ALLOW_DEV_IDENTITY=1 时才认 body/query 里的 userId，仅供本地调试与自动化测试。
 *    默认关闭——否则「PC 端手机号+密码」「小程序微信手机号」两道登录都形同虚设。
 * 绝不兜底成某个默认账号：缺身份即 401，不做「默认超管」这种便利。
 */
const AUTH = require('./lib/auth');
const WX = require('./lib/wx');
const ALLOW_DEV_IDENTITY = process.env.ALLOW_DEV_IDENTITY === '1';

function identityOf(req, body) {
  const tk = AUTH.tokenOf(req, body);
  if (tk) {
    const info = AUTH.explain(tk);
    if (!info.uid) {
      // 过期与「签名不对」分开说：前者重新登录即可，后者多半说明密钥变了（部署换了密钥/多实例各一份）
      const expired = info.reason === 'expired';
      console.log('[auth] 令牌被拒 reason=' + info.reason + ' exp=' + (info.exp ? new Date(info.exp).toISOString() : '-'));
      throw Object.assign(
        R.fail('BAD_TOKEN', expired ? '登录已过期，请重新登录' : '登录凭证无效，请重新登录', 401),
        { status: 401, reason: info.reason });
    }
    return DB.userOf(info.uid);
  }
  if (ALLOW_DEV_IDENTITY) {
    const id = (body && body.userId) || (req.__q && req.__q.userId) ||
      req.headers['x-user-id'] || '';
    if (id) return DB.userOf(id);
  }
  throw Object.assign(R.fail('NO_TOKEN', '未登录：请先登录后再操作', 401), { status: 401 });
}

function who(req, body) { return identityOf(req, body); }

/* ============================ 视图裁剪 ============================ */
/**
 * 谁能拿到完整手机号：本人、平台管理员（*）、本主体合作方管理员（partner.staff.manage）。
 * 判断逻辑在 rules.canSeeFullPhone（纯函数，可单测），这里只做包装。
 */
function canSeeFullPhone(viewer, target) {
  return R.canSeeFullPhone(DB.load(), viewer, target);
}
/**
 * 账号下发前的脱敏：手机号打码、剔除密码散列（散列永不出服务端）
 * phone 永远是掩码（列表/看板都用它）；有管理权的人额外拿 phoneFull 明文，
 * 只给「编辑账号」表单回填与核对用 —— 否则管理员只能看着 186****0228 猜号码。
 */
function sanitizeUser(u, viewer) {
  const out = Object.assign({}, u, { phone: R.maskPhone(u.phone) });
  // 区域与参与站点统一成数组：老账号记录里可能根本没有这两个字段，
  // 前端拿 undefined 去做 .length / .indexOf 就会静默出错，所以在这里补齐。
  out.countyIds = Array.isArray(u.countyIds) ? u.countyIds.slice() : [];
  out.stationIds = Array.isArray(u.stationIds) ? u.stationIds.slice() : [];
  out.hasPassword = !!u.passwordHash;
  // 微信只给「是否已绑定 + 掩码」，完整 openid 是登录凭据，绝不能下发
  out.wxBound = !!u.wxOpenid;
  out.wxOpenidMasked = R.maskOpenid(u.wxOpenid);
  // 软删除标识：列表要能打「已删除」标并保留查看入口（记录与历史数据都还在库里）
  out.deleted = R.isUserDeleted(u);
  out.deletedAt = u.deletedAt || '';
  out.deletedBy = u.deletedBy || '';
  if (u.phone && canSeeFullPhone(viewer, u)) out.phoneFull = u.phone;
  delete out.passwordHash;
  delete out.wxOpenid;
  return out;
}
/**
 * 按身份裁剪数据范围：**合作方不论角色，一律看所属主体（点位/站点的归属合作方）的全部数据**；
 * 租户只看自己柜位，我方看全域。裁剪在服务端完成，前端隐藏入口不算权限。
 * 角色只决定「能改什么」（caps），不决定「能看什么」——2026-12-08 统一。
 */
function bootstrap(userId) {
  const db = DB.load();
  const user = userId ? DB.userOf(userId) : db.users[0];
  // 平台最高方（总部主体）与我方同口径：全域可见，不再按单主体 / 账号区域裁剪
  const ours = R.isOurUser(user) || R.isPlatformUser(db, user);
  const partner = R.partnerOfUser(db, user);

  const pts = R.scopedPoints(db, user);
  const sts = R.scopedStations(db, user);
  const stIds = sts.map(s => s.id);
  const orders = R.scopedOrders(db, user);
  const cabs = db.cabinets.filter(c => stIds.includes(c.stationId));

  // 合作方只能看到自己这一家；租户看不到合作方主体
  const partners = ours ? db.partners : (partner ? [partner] : []);
  // 区县：合作方看「账号区域 + 全部下级区域」；主体级账号（未设区域）看本主体管辖 + 下级。
  // 账号区域决定了他能操作哪些区域，所以这里也必须按账号裁，不能一律给主体全量。
  const myCountyIds = R.userScopeCountyIds(db, user);
  const visibleCountyIds = ours ? null
    : partner ? (myCountyIds.length ? myCountyIds : R.partnerScopeCountyIds(db, partner))
      : [];
  const counties = ours ? db.counties
    : (visibleCountyIds || []).map(id => db.counties.find(c => c.id === id)).filter(Boolean);
  // 人员：管理员看本主体全部；现场人员看本主体；租户只看自己。
  // 手机号：列表下发掩码 phone，另对有管理权的人给 phoneFull 明文（编辑表单回填用）。
  const users = R.scopedUsers(db, user).map(u => sanitizeUser(u, user));
  // 租户：我方全量；合作方只看自己站点柜位上已租的租户；租户只看自己
  const tenantIdsOfMine = [...new Set(cabs.filter(c => c.tenantId).map(c => c.tenantId))];
  const tenants = ours ? db.tenants
    : user.role === 'tenant' ? db.tenants.filter(t => t.id === user.tenantId)
      : db.tenants.filter(t => tenantIdsOfMine.indexOf(t.id) > -1);
  // 消息：非我方只看发给自己的
  const messages = ours ? db.messages : db.messages.filter(m => m.to === user.name);

  return {
    viewer: {
      id: user.id, name: user.name, role: user.role,
      partnerId: user.partnerId || '', partnerRole: user.partnerRole || '',
      tenantId: user.tenantId || '', stationIds: user.stationIds || [],
      // 账号的区域属性：空 = 本主体全部（主体级账号）；有值 = 只看这些区域（含下级）
      countyIds: R.userCountyIds(user),
      // 平台最高方（总部主体）标记：该主体人员默认全域可见，不受区域配置限制
      isPlatform: R.isPlatformUser(db, user),
      status: user.status || '启用',
      scope: R.scopeText(db, user) || user.scope || '',
      caps: (R.roleOf(db, user) || { caps: [] }).caps || []
    },
    users, roles: db.roles,
    counties, partners, tenants,
    points: pts, stations: sts, cabinets: cabs,
    schemes: db.schemes.filter(s => pts.some(p => p.id === s.pointId)),
    tasks: (db.tasks || []).filter(t => pts.some(p => p.id === t.pointId)),
    builds: Object.keys(db.builds || {}).reduce((a, k) => {
      if (pts.some(p => p.id === k)) a[k] = db.builds[k];
      return a;
    }, {}),
    accepts: (db.accepts || []).filter(a => pts.some(p => p.id === a.pointId)),
    contracts: R.scopedContracts(db, user),
    meters: R.scopedMeters(db, user),
    bills: R.scopedBills(db, user),
    inspections: R.scopedInspections(db, user),
    orders, messages,
    logs: R.scopedLogs(db, user),
    marks: user.role === 'tenant' ? [] : db.marks,
    params: db.params,
    enum: S.ENUM,
    meta: db.meta
  };
}

function dashboard(userId) {
  const db = DB.load();
  const user = userId ? DB.userOf(userId) : db.users[0];
  const pts = R.scopedPoints(db, user);
  const sts = R.scopedStations(db, user);
  const orders = R.scopedOrders(db, user);
  const cabs = db.cabinets.filter(c => sts.some(s => s.id === c.stationId));

  const byStage = {};
  S.ENUM.POINT_STAGE.forEach(s => { byStage[s] = pts.filter(p => p.stage === s).length; });

  const vac = R.vacancy(db, { stationIds: sts.map(s => s.id) });
  return {
    points: pts.length,
    pointsByStage: byStage,
    pendingReceive: pts.filter(p => !p.received).length,
    pendingPlan: pts.filter(p => p.received && !p.planResult).length,
    building: pts.filter(p => p.stage === '建设').length,
    stations: sts.length,
    activeStations: sts.filter(s => s.state === '已启用').length,
    cabinets: cabs.length,
    rented: cabs.filter(c => c.state === '已租').length,
    vacancy: vac,
    orders: {
      total: orders.length,
      pending: orders.filter(o => o.status === '待派单').length,
      doing: orders.filter(o => o.status === '处理中').length,
      returned: orders.filter(o => o.status === '已回单').length,
      closed: orders.filter(o => o.status === '已闭环').length
    },
    payable: R.payable(db, { period: '2026-10' }),
    receivable: R.receivable(db, { period: '2026-10' }),
    abnormalInspections: db.inspections.filter(i => i.result === '异常').length
  };
}

/* ============================ 路由 ============================ */
const routes = [];
const route = (method, pattern, handler) => routes.push({ method, pattern, handler });

/* --- 基础 --- */
route('GET', /^\/api\/health$/, (req, res) => {
  const db = DB.load();
  ok(res, { status: 'up', time: DB.now(), schema: db.meta.version, entities: S.COLLECTIONS.length });
});

// 读接口同样要验身份：bootstrap 会把整个可见范围吐给前端，不能只靠 userId 认人
route('GET', /^\/api\/bootstrap$/, (req, res, m, q) => {
  const me = identityOf(req, { token: q.token });
  ok(res, bootstrap(me.id));
});

route('GET', /^\/api\/dashboard$/, (req, res, m, q) => {
  const me = identityOf(req, { token: q.token });
  ok(res, dashboard(me.id));
});

route('GET', /^\/api\/schema$/, (req, res) => {
  const db = DB.load();
  ok(res, { enum: S.ENUM, entities: S.ENTITIES, params: db.params, validate: S.validateAll(db) });
});

/* --- 现场照片：小程序拍完即传，点位里只存 /api/photos/PIC-0001 短地址 ---
   必须注册在通用 /api/([a-z]+) 之前：'photos' 全是小写字母，会被它抢走。 */
/** 请求的对外源站，用于把照片地址补成完整 URL。
 *  容器里看到的 Host 常是网关内网地址（127.0.0.1:PORT），手机访问不到，
 *  因此回环地址一律退到 PUBLIC_ORIGIN（部署域名）。 */
const PUBLIC_ORIGIN = process.env.PUBLIC_ORIGIN || 'https://station-management-28501.app.workbuddy.host';
/** 分享码：网关会在转发前把它从 query 里剥掉，服务端拿不到，只能配置。
 *  它只用于拼「给客户端直接当 <image src> 用的完整地址」，落库时会被剥掉。 */
const PUBLIC_SHARECODE = process.env.PUBLIC_SHARECODE || 'CKGYIV223D';
function originOf(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() ||
    (req.socket && req.socket.encrypted ? 'https' : 'http');
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const loopback = /^(127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\])(:\d+)?$/i.test(host);
  if (host && !loopback) return proto + '://' + host;
  return PUBLIC_ORIGIN.replace(/\/+$/, '');
}

route('POST', /^\/api\/photos$/, async (req, res, m, q) => {
  // 单张现场照常有 3–5MB，base64 后膨胀约 1/3，8MB 上限会把大图直接顶成 413。
  // 与附件一致放到 12MB：原图 8MB 以内都能收，压缩重传那条路则远低于此。
  const body = await readBody(req, 12 * 1024 * 1024);
  const me = identityOf(req, body);
  const out = DB.savePhoto(me, body, originOf(req));
  // 老版本小程序把 url 直接塞进 <image src>：请求头带不上，sharecode 也只能拼进地址，
  // 否则网关会先回一个 403（照片"打不开"的另一个隐藏原因）。
  // 注意：网关转发前会把 query 里的 sharecode 剥掉，所以这里不能指望 q.sharecode。
  const sc = (q && q.sharecode) || PUBLIC_SHARECODE;
  if (sc && out.url.indexOf('sharecode=') === -1) out.url += '&sharecode=' + encodeURIComponent(sc);
  ok(res, out);
});

// 取图：<img src> / <image src> 发不出自定义 header，令牌只能走 query。
// 三种放行方式：① 该图自带的 k（长期有效，只对这张图有效）；② token；③ 测试用 userId。
route('GET', /^\/api\/photos\/([A-Za-z0-9_-]+)$/, (req, res, m, q) => {
  const p = DB.photoOf(m[1]);
  if (!p) return send(res, 404, { ok: false, code: 'NOT_FOUND', message: '照片不存在：' + m[1] });

  // ① 图自带的随机通行证：不依赖登录态，令牌过期 / 换设备 / PC 端直接 <img> 都能看
  const signed = !!(q && q.k && p.key && q.k === p.key);
  if (!signed) {
    const me = identityOf(req, { token: (q && q.token) || '' });
    // 照片跟着点位走数据范围：合作方不该看到别家点位的现场照
    if (p.pointId) {
      const visible = R.scopedPoints(DB.load(), me).some(x => x.id === p.pointId);
      if (!visible) return send(res, 403, { ok: false, code: 'NO_PERM', message: '无权查看该照片' });
    } else if (p.byId && p.byId !== me.id && !R.can(DB.load(), me, '*')) {
      // 还没回挂到点位的图：只有拍的人自己和最高权限能看。
      // 这类图是「拍完上传了但表单没提交」的中间态，不能让任何登录用户都能翻。
      return send(res, 403, { ok: false, code: 'NO_PERM', message: '无权查看该照片' });
    }
  }
  const buf = Buffer.from(p.data, 'base64');
  res.writeHead(200, {
    'Content-Type': p.mime || 'image/jpeg',
    'Content-Length': buf.length,
    'Cache-Control': 'private, max-age=86400'
  });
  res.end(buf);
});

/* --- 方案附件：建设方案的图纸（PDF）与效果图（图片） ---
   与照片同一套「自带 k 的长期通行证」思路，但独立集合，避免污染现场照口径。
   同样要注册在通用 /api/([a-z]+) 之前，否则会被它抢走。 */
route('POST', /^\/api\/attachments$/, async (req, res, m, q) => {
  // 附件按 8MB 原文件放开：base64 约 10.7MB，请求体上限给到 12MB（其余接口仍是 8MB）
  const body = await readBody(req, 12 * 1024 * 1024);
  const me = identityOf(req, body);
  const out = DB.saveAttachment(me, body, originOf(req));
  // 下载/预览链接可能被直接放进 <a href> / <img src>：网关缺 sharecode 会回 403 文本，
  // 这里补上（与照片一致，不能指望 q.sharecode —— 网关转发前已剥掉）
  const sc = (q && q.sharecode) || PUBLIC_SHARECODE;
  if (sc && out.url.indexOf('sharecode=') === -1) out.url += '&sharecode=' + encodeURIComponent(sc);
  ok(res, out);
});

// 取附件：?k= 自带通行证；否则按登录身份 + 点位数据范围判定
route('GET', /^\/api\/attachments\/([A-Za-z0-9_-]+)$/, (req, res, m, q) => {
  const a = DB.attachmentOf(m[1]);
  if (!a) return send(res, 404, { ok: false, code: 'NOT_FOUND', message: '附件不存在：' + m[1] });

  const signed = !!(q && q.k && a.key && q.k === a.key);
  if (!signed) {
    const me = identityOf(req, { token: (q && q.token) || '' });
    if (a.pointId) {
      const visible = R.scopedPoints(DB.load(), me).some(x => x.id === a.pointId);
      if (!visible) return send(res, 403, { ok: false, code: 'NO_PERM', message: '无权查看该附件' });
    } else if (a.byId && a.byId !== me.id && !R.can(DB.load(), me, '*')) {
      // 传了但方案还没下达：只有上传者本人与最高权限能看
      return send(res, 403, { ok: false, code: 'NO_PERM', message: '无权查看该附件' });
    }
  }

  const buf = Buffer.from(a.data, 'base64');
  const dl = String((q && q.dl) || '') === '1';
  const fn = encodeURIComponent(a.name || ('attachment.' + (a.ext || 'bin')));
  res.writeHead(200, {
    'Content-Type': a.mime || 'application/octet-stream',
    'Content-Length': buf.length,
    // inline：图片和 PDF 浏览器能直接显示；dl=1 时强制下载并带上原文件名
    'Content-Disposition': (dl ? 'attachment' : 'inline') + "; filename*=UTF-8''" + fn,
    'Cache-Control': 'private, max-age=86400'
  });
  res.end(buf);
});

route('POST', /^\/api\/admin\/reset$/, (req, res) => {
  DB.reset();
  ok(res, { reset: true, time: DB.now() });
});

/* --- 整库备份 / 恢复：部署前后搬运用，仅最高权限 ---
   为什么要它：云托管每次部署都是新容器 + 整包，包内 data/db.json 会覆盖线上库。
   部署前 backup 拉回本地、部署后 restore 推回去，数据才不会丢。 */
route('GET', /^\/api\/admin\/backup$/, (req, res) => {
  ok(res, DB.backupDb(who(req)));
});
route('POST', /^\/api\/admin\/restore$/, async (req, res) => {
  const body = await readBody(req);
  ok(res, DB.restoreDb(who(req, body), body));
});

/**
 * 清空业务数据（点位及其下游），保留区域/合作方/租户/账号/角色/参数/日志。
 *
 * 场景：演示数据用完、准备录真实点位。不能直接删库文件——那会连账号一起丢，
 * 而且云容器重启就复原。所以做成受控动作：仅 `*`、必须 confirm:"PURGE"、
 * 清理前先落整库备份并把备份对象一并返回（容器内文件重启即丢）。
 * scope: "business"（默认，含消息与地图标记）/ "chain"（仅业务主链）。
 */
route('POST', /^\/api\/admin\/purge$/, async (req, res) => {
  const body = await readBody(req);
  ok(res, DB.purgeBusiness(who(req, body), body));
});

/* --- 只读集合 --- */
const READABLE = {
  counties: 'counties', partners: 'partners', tenants: 'tenants', points: 'points',
  stations: 'stations', cabinets: 'cabinets', schemes: 'schemes', tasks: 'tasks',
  accepts: 'accepts', contracts: 'contracts', meters: 'meters', bills: 'bills',
  inspections: 'inspections', orders: 'orders', messages: 'messages', logs: 'logs',
  marks: 'marks', users: 'users', roles: 'roles', params: 'params'
};
Object.keys(READABLE).forEach(name => {
  route('GET', new RegExp('^/api/' + name + '$'), (req, res, m, q) => {
    const db = DB.load();
    let list = db[name];
    if (q.stage) list = list.filter(x => x.stage === q.stage);
    if (q.status) list = list.filter(x => x.status === q.status);
    if (q.period) list = list.filter(x => x.period === q.period);
    if (q.keyword) {
      const kw = String(q.keyword).toLowerCase();
      list = list.filter(x => JSON.stringify(x).toLowerCase().includes(kw));
    }
    ok(res, list);
  });
});

route('GET', /^\/api\/points\/([^/]+)$/, (req, res, m) => {
  const db = DB.load();
  const p = db.points.find(x => x.id === m[1]);
  if (!p) return bad(res, 'NO_POINT', '点位不存在', 404);
  ok(res, {
    point: p,
    station: db.stations.find(s => s.id === p.stationId) || null,
    schemes: db.schemes.filter(s => s.pointId === p.id),
    tasks: (db.tasks || []).filter(t => t.pointId === p.id),
    accepts: (db.accepts || []).filter(a => a.pointId === p.id),
    build: (db.builds || {})[p.id] || null,
    receivable: R.pointReceivable(p)
  });
});

/* --- 账务 --- */
route('GET', /^\/api\/billing\/payable$/, (req, res, m, q) =>
  ok(res, R.payable(DB.load(), { period: q.period || '2026-10' })));
route('GET', /^\/api\/billing\/receivable$/, (req, res, m, q) =>
  ok(res, R.receivable(DB.load(), { period: q.period || '2026-10' })));
route('GET', /^\/api\/billing\/vacancy$/, (req, res, m, q) =>
  ok(res, R.vacancy(DB.load())));

/* --- 点位写操作 --- */
route('POST', /^\/api\/points$/, async (req, res, m, q) => {
  const body = await readBody(req);
  const user = who(req, body);
  const source = body.source || (q.from === 'mp' ? '小程序' : 'PC');
  const r = DB.submitPoint(user, body, source);
  ok(res, r, { duplicated: r.duplicated });
});

/** 修订初选资料：只允许「已上报、尚未接收」的点位（小程序现场改名称/地址/备注/坐标并重拍照片） */
route('POST', /^\/api\/points\/([^/]+)\/basic$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.revisePoint(user, m[1], body, body.source || '小程序'));
});

/** 删除初选点位：只允许「已上报、尚未接收」的阶段（小程序撤销上报 / 我方剔除重复点） */
route('POST', /^\/api\/points\/([^/]+)\/delete$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.deletePoint(user, m[1], body, body.source || '小程序'));
});

/** 调整点位归属（区县 / 合作方）：规划岗仅「已上报、尚未接收」阶段可改；Admin 任意阶段可改（同步关联站点） */
route('POST', /^\/api\/points\/([^/]+)\/assign$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.assignPoint(user, m[1], body, body.source || 'PC'));
});

route('POST', /^\/api\/points\/([^/]+)\/receive$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.receivePoint(user, m[1], body.source || 'PC'));
});

route('POST', /^\/api\/points\/([^/]+)\/plan$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.submitPlan(user, m[1], body, body.source || 'PC'));
});

route('POST', /^\/api\/points\/([^/]+)\/reactivate$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.reactivatePoint(user, m[1], body.source || 'PC'));
});

route('POST', /^\/api\/points\/([^/]+)\/scheme$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  const r = DB.issueScheme(user, Object.assign({ pointId: m[1] }, body), body.source || 'PC');
  ok(res, r, { warning: r.warning });
});

/** 修改已下达方案：仅限「建设中且未提交建设结果、未验收」的新版方案 */
route('PUT', /^\/api\/schemes\/([^/]+)$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.updateScheme(user, m[1], body, body.source || 'PC'));
});

route('POST', /^\/api\/points\/([^/]+)\/construction$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.submitConstruction(user, Object.assign({ pointId: m[1] }, body), body.source || '小程序'));
});

/** 现场挂起站点：现场条件无法满足建设方案时先不建设（小程序） */
route('POST', /^\/api\/points\/([^/]+)\/hold$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.holdPoint(user, m[1], body, body.source || '小程序'));
});

/** 恢复建设：挂起原因消除后回到施工（平台端） */
route('POST', /^\/api\/points\/([^/]+)\/resume$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.resumePoint(user, m[1], body, body.source || 'PC'));
});

route('POST', /^\/api\/points\/([^/]+)\/site-record$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.submitSiteRecord(user, m[1], body, body.source || '小程序'));
});

route('POST', /^\/api\/points\/([^/]+)\/accept$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.judgeAccept(user, m[1], body, body.source || 'PC'));
});

/* --- 站点 --- */
// 建站：点位验收合格 → 建站点 + N 个柜位（可一步启用）。一个请求一个事务，
// 避免「先建站再建柜位」中途失败留下半个站点，启用页只剩空白。
route('POST', /^\/api\/points\/([^/]+)\/station$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.createStationForPoint(user, m[1], body, body.source || 'PC'));
});

route('POST', /^\/api\/stations\/([^/]+)\/activate$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.activateStation(user, m[1], body.source || 'PC'));
});

/** 调整站点柜位数量（落柜数 N）：增减柜位并同步柜位明细，已租柜位不可移除 */
route('POST', /^\/api\/stations\/([^/]+)\/cabinets$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.adjustStationN(user, m[1], body, body.source || 'PC'));
});

/* --- 工单 --- */
route('POST', /^\/api\/orders\/([^/]+)\/dispatch$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.dispatchOrder(user, m[1], body, body.source || 'PC'));
});
route('POST', /^\/api\/orders\/([^/]+)\/accept$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.acceptOrder(user, m[1], body.source || '小程序'));
});
route('POST', /^\/api\/orders\/([^/]+)\/submit$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.submitOrder(user, m[1], body, body.source || '小程序'));
});
route('POST', /^\/api\/orders\/([^/]+)\/close$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.closeOrder(user, m[1], body.source || 'PC'));
});

/* --- 巡检 / 报修 --- */
route('POST', /^\/api\/inspections$/, async (req, res) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.submitInspection(user, body, body.source || '小程序'));
});
route('POST', /^\/api\/repairs$/, async (req, res) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.submitRepair(user, body, body.source || '小程序'));
});

/* --- 合作方与人员（F-001 / 合作方模块） --- */
route('POST', /^\/api\/partners$/, async (req, res) => {
  const body = await readBody(req);
  const user = who(req, body);
  const r = DB.createPartner(user, body);
  ok(res, r, { adminId: r.admin.id, partnerId: r.partner.id });
});

route('PUT', /^\/api\/partners\/([^/]+)$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.updatePartner(user, m[1], body));
});

/** 合作方详情：主体 + 管理员 + 人员 + 站点/柜位统计（服务端裁剪，不可越权查看别家） */
route('GET', /^\/api\/partners\/([^/]+)$/, (req, res, m, q) => {
  const db = DB.load();
  const viewer = q.userId ? DB.userOf(q.userId) : db.users[0];
  const p = (db.partners || []).find(x => x.id === m[1]);
  if (!p) return bad(res, 'NO_PARTNER', '合作方不存在', 404);
  // 我方与平台最高方可查看任意合作方主体；其余合作方账号只能看自己这一家
  if (!R.isOurUser(viewer) && !R.isPlatformUser(db, viewer) && viewer.partnerId !== p.id) {
    return bad(res, 'FORBIDDEN', '只能查看本合作方主体（REQ-038）', 403);
  }
  // 详情页同样按账号范围裁剪：区域受限的合作方账号不该在这里看到别区域的人与站点
  const mineUsers = R.scopedUsers(db, viewer).map(u => u.id);
  const mineSts = R.scopedStations(db, viewer).map(s => s.id);
  const minePts = R.scopedPoints(db, viewer).map(pt => pt.id);
  const sts = db.stations.filter(s => s.partnerId === p.id && mineSts.indexOf(s.id) > -1);
  const pts = db.points.filter(pt => pt.partnerId === p.id && minePts.indexOf(pt.id) > -1);
  const stIds = sts.map(s => s.id);
  const cabs = db.cabinets.filter(c => stIds.indexOf(c.stationId) > -1);
  const staff = db.users.filter(u => u.partnerId === p.id && mineUsers.indexOf(u.id) > -1).map(u => sanitizeUser(u, viewer));
  ok(res, {
    partner: p,
    // 合作方可见区域（管辖 + 下级）：小程序分配「数据区域」时要用到，只给本级会选不到下级
    // 平台最高方视同全域，直接给全部区域
    counties: R.isPlatformPartner(p) ? db.counties
      : db.counties.filter(c => R.partnerScopeCountyIds(db, p).indexOf(c.id) > -1),
    admin: staff.find(u => u.id === p.adminUserId) || null,
    staff,
    stations: sts,
    points: pts,
    cabinets: cabs,
    stats: {
      stations: sts.length,
      activeStations: sts.filter(s => s.state === '已启用').length,
      points: pts.length,
      pointsByStage: S.ENUM.POINT_STAGE.reduce((a, k) => {
        a[k] = pts.filter(pt => pt.stage === k).length; return a;
      }, {}),
      cabinets: cabs.length,
      rentable: cabs.filter(c => c.state === '可租赁' || c.state === '已租').length,
      rented: cabs.filter(c => c.state === '已租').length,
      staff: staff.length,
      staffActive: staff.filter(u => u.status !== '停用').length
    }
  });
});

/** 新增合作方人员（合作方管理员自助 / 我方代建） */
route('POST', /^\/api\/partners\/([^/]+)\/staff$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.createPartnerStaff(user, Object.assign({}, body, { partnerId: m[1] })));
});

/** 变更账号（我方任意 / 合作方管理员本主体 / 本人改资料），统一走 updateUser 分流 */
route('PUT', /^\/api\/users\/([^/]+)$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.updateUser(user, m[1], body));
});

route('POST', /^\/api\/users\/([^/]+)\/status$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.updateUser(user, m[1], { status: body.status }));
});

/**
 * 删除账号（软删除）：打删除标识 + 状态改「已删除」，记录与历史业务数据全部保留，
 * 只是不能再登录 / 调接口 / 被编辑。仅平台管理员（user.manage）可删，不能删自己或最后一个管理员。
 */
route('DELETE', /^\/api\/users\/([^/]+)$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.deleteUser(user, m[1]));
});

/** 恢复已删除账号：取消删除标识，状态先置「停用」，确认后再启用 */
route('POST', /^\/api\/users\/([^/]+)\/restore$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.restoreUser(user, m[1]));
});

/* --- 账号注册（PC 端）与手机号登录（小程序端） --- */
/** 我方管理员注册账号：小程序端用该手机号登录，不是另建一套用户 */
route('POST', /^\/api\/users$/, async (req, res) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.createUser(user, body));
});

/* ============================ 登录 ============================ */
/**
 * 两端各走一条通道，都返回同一份登录态（token + 身份摘要 + caps）：
 *   PC 端   —— 手机号 + 密码（password-login）
 *   小程序  —— 微信手机号一键验证（wx-phone），不发短信、不要密码
 * 手机号是同一份数据（users.phone），所以两端看到的数据范围完全一致。
 */

/**
 * PC 端：手机号 + 密码，或 用户名 + 密码（内部管理账号用短名，如 Admin）。
 * 入参名兼容 account / username / phone —— 前端传哪个都能认，避免调用方各自猜。
 */
route('POST', /^\/api\/auth\/password-login$/, async (req, res) => {
  const body = await readBody(req);
  const acc = body.account || body.username || body.phone;
  ok(res, DB.loginByPassword(acc, body.password));
});

/**
 * 小程序：微信手机号一键登录。
 * code 由 <button open-type="getPhoneNumber"> 给出，服务端凭 appid/secret 向微信换取手机号，
 * 客户端拿不到也伪造不了。未配置微信能力（本地/演示环境）时，允许直接提交 phone 兜底，
 * 用环境变量 WX_PHONE_MOCK=0 可强制关闭这条兜底。
 */
route('POST', /^\/api\/auth\/wx-phone$/, async (req, res) => {
  const body = await readBody(req);
  if (body.code) {
    const phone = await WX.phoneByCode(body.code);
    return ok(res, DB.loginByWxPhone(phone, '小程序'));
  }
  const mockAllowed = process.env.WX_PHONE_MOCK === '1' ||
    (process.env.WX_PHONE_MOCK !== '0' && !WX.configured());
  if (mockAllowed && body.phone) {
    return ok(res, DB.loginByWxPhone(body.phone, '小程序（演示·手工手机号）'));
  }
  throw Object.assign(
    R.fail('NO_WX_CODE', '未获取到微信手机号授权，请重新点击「微信手机号一键登录」', 400),
    { status: 400 });
});

/**
 * 小程序登录（微信 openid）。
 *
 * 为什么不用手机号一键登录：手机号快速验证要求小程序为非个人主体且已认证，
 * 未认证的小程序一点按钮就是 errno 102（jsapi has no permission）。而 wx.login 换 openid 不受此限制。
 * 所以：openid 已绑定 → 直接签发令牌；未绑定 → 第一次填一次手机号，
 * 与 users.phone 匹配上即登录并把这个微信记到账号上，之后打开即静默登录。
 * 不再有「6 位绑定码 + 管理员代绑」这一环。
 */
route('POST', /^\/api\/auth\/wx-openid$/, async (req, res) => {
  const body = await readBody(req);
  if (body.code) {
    const openid = await WX.openidByCode(body.code);
    const out = DB.loginByOpenid(openid, body.phone, '小程序');
    // 结果留痕：首次登录靠手机号匹配，这一步不写日志的话，现场只会看到「登录失败」而服务端一片安静
    DB.pushLog(null, '小程序微信登录：' + (out && out.needPhone ? '未绑定，等待输入手机号'
      : out && out.boundNow ? '手机号匹配成功并记下微信' : '已签发令牌') +
      (body.phone ? '（手机号 ' + String(body.phone).replace(/\D/g, '').slice(-4) + '****）' : ''), '', '小程序');
    return ok(res, out);
  }
  // 自动化测试用：直接给 openid，线上不设 WX_OPENID_MOCK
  if (process.env.WX_OPENID_MOCK === '1' && body.openid) {
    // 走同一条 openidByCode 的 mock 通道，保证诊断里的 tries/lastTry 一致留痕
    const openid = await WX.openidByCode('mock:' + body.openid);
    return ok(res, DB.loginByOpenid(openid, body.phone, '小程序（测试）'));
  }
  throw Object.assign(
    R.fail('NO_WX_CODE', '未取得微信登录凭证，请重新打开小程序', 400),
    { status: 400 });
});

/**
 * 小程序登录诊断（免登录）。
 *
 * 真机上「登录失败，请检查网络」分不清三种情况：请求没到服务端（request 合法域名未登记）、
 * 到了但微信拒了 code、微信配置不对。这里一次给出：服务端时间、微信配置与 token 探测、
 * 最近一次 openid 登录尝试的原始错误码。不含 secret、不含完整 code / openid。
 */
route('GET', /^\/api\/auth\/diag$/, async (req, res) => {
  const p = await WX.probe();
  ok(res, Object.assign({}, p, {
    serverTime: new Date().toISOString(),
    hint: !p.configured ? '服务端未读到小程序 appid/secret'
      : !p.tokenOk ? '服务端取不到微信 access_token：' + p.tokenErr
        : !p.tries ? '服务端从未收到小程序的登录请求 —— 多半是 request 合法域名未登记（真机上请求根本发不出去）'
          : (p.lastTry && p.lastTry.ok ? '最近一次登录请求已通过微信校验'
            : '最近一次登录请求被微信拒绝：' + ((p.lastTry && (p.lastTry.errcode + ' ' + p.lastTry.msg)) || '未知')),
    legalDomainExample: 'https://station-management-28501.app.workbuddy.host'
  }));
});

/** 登录能力探测：前端据此决定展示「微信登录」还是「手机号一键登录」、是否展开演示兜底 */
route('GET', /^\/api\/auth\/methods$/, (req, res) => {
  ok(res, {
    password: true,
    wxPhone: true,
    wxOpenid: true,
    wxConfigured: WX.configured(),
    wxMock: process.env.WX_PHONE_MOCK !== '0' && !WX.configured()
  });
});

/* 微信绑定不再由管理员手工完成：小程序首次登录用手机号匹配账号时自动记下 openid。
   管理员只剩「解绑」——换手机、换人使用时把旧微信摘掉，让对方用手机号重新登录即可。 */

/** 解除微信绑定（换人使用、微信换号时用；解绑后对方用手机号重新登录会自动绑回来） */
route('DELETE', /^\/api\/users\/([^/]+)\/openid$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.unbindOpenid(user, m[1]));
});

/** 设置 / 重置密码（我方管理员重置任意；本人改自己需旧密码） */
route('POST', /^\/api\/users\/([^/]+)\/password$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.setPassword(user, m[1], body.newPassword || body.password, body.oldPassword));
});

route('POST', /^\/api\/auth\/logout$/, (req, res) => ok(res, DB.logout()));

/* --- 参数 / 合同 / 抄表 --- */
route('PUT', /^\/api\/params\/([^/]+)$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.saveParam(user, decodeURIComponent(m[1]), body.value));
});
route('POST', /^\/api\/contracts$/, async (req, res) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.createContract(user, body));
});
route('POST', /^\/api\/meters$/, async (req, res) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.submitMeter(user, body));
});

/* --- 区域（区县）管理 ---
   区县是四级台账顶层，也是合作方「区域属性」与数据范围边界。
   注意：这三条必须排在下面的通用 /api/:name 之前 —— 'regions' 全是小写字母，
   会被通用写接口的 ^/api/([a-z]+)$ 匹配走。 */
route('GET', /^\/api\/regions$/, (req, res) => {
  ok(res, DB.listRegions(who(req)));
});
route('POST', /^\/api\/regions$/, async (req, res) => {
  const body = await readBody(req);
  ok(res, DB.saveRegion(who(req, body), body));
});
route('PUT', /^\/api\/regions\/([^/]+)$/, async (req, res, m) => {
  const body = await readBody(req);
  const user = who(req, body);
  ok(res, DB.saveRegion(user, Object.assign({}, body, { id: decodeURIComponent(m[1]) })));
});
route('DELETE', /^\/api\/regions\/([^/]+)$/, (req, res, m) => {
  ok(res, DB.deleteRegion(who(req), decodeURIComponent(m[1])));
});

/* --- 通用建档 / 改档（走 schema 校验，供 PC 端各建档动作复用） --- */
// 注意：users 不在此列。账号必须走 createUser / updateUser，
// 否则通用写会绕过「角色与主体自洽、手机号唯一且可登录」这些校验，等于留了个后门。
const WRITABLE = ['stations', 'cabinets', 'partners', 'counties', 'tenants', 'marks',
  'contracts', 'schemes', 'tasks', 'meters', 'bills'];

route('POST', /^\/api\/([a-z]+)$/, async (req, res, m) => {
  const name = m[1];
  if (!WRITABLE.includes(name)) return bad(res, 'NOT_WRITABLE', '该集合不支持通用新增：' + name, 405);

  const body = await readBody(req);
  const user = who(req, body);
  if (!R.can(DB.load(), user, '*') && !R.can(DB.load(), user, 'station.activate') &&
      !R.can(DB.load(), user, 'contract.edit')) {
    return bad(res, 'FORBIDDEN', '当前身份无建档权限', 403);
  }

  const d = DB.load();
  const rec = Object.assign({}, body);
  delete rec.userId;
  rec[S.ENTITIES[name].key] = rec[S.ENTITIES[name].key] || S.nextId(d, name);

  const errs = S.validate(name, rec, d);
  if (errs.length) return bad(res, 'INVALID', errs.join('；'));

  d[name].push(rec);
  DB.pushLog(user, '建档：' + name + ' ' + rec[S.ENTITIES[name].key], rec[S.ENTITIES[name].key], body.source || 'PC');
  DB.save();
  ok(res, rec);
});

route('PUT', /^\/api\/([a-z]+)\/([^/]+)$/, async (req, res, m) => {
  const name = m[1];
  if (!WRITABLE.includes(name)) return bad(res, 'NOT_WRITABLE', '该集合不支持通用修改：' + name, 405);

  const body = await readBody(req);
  const user = who(req, body);
  const d = DB.load();
  const key = S.ENTITIES[name].key;
  const rec = d[name].find(x => x[key] === m[2]);
  if (!rec) return bad(res, 'NOT_FOUND', '记录不存在：' + m[2], 404);

  Object.keys(body).forEach(k => {
    if (k !== 'userId' && k !== 'source' && S.ENTITIES[name].fields[k]) rec[k] = body[k];
  });

  const errs = S.validate(name, rec, d);
  if (errs.length) return bad(res, 'INVALID', errs.join('；'));

  DB.pushLog(user, '修改：' + name + ' ' + m[2], m[2], body.source || 'PC');
  DB.save();
  ok(res, rec);
});

/* ============================ 静态托管 ============================ */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon'
};

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.join(PC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(PC_DIR)) return send(res, 403, { ok: false, message: 'forbidden' });
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    // 单页应用：非静态资源一律回 index.html
    if (!path.extname(rel)) {
      const idx = path.join(PC_DIR, 'index.html');
      if (fs.existsSync(idx)) {
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
        return res.end(fs.readFileSync(idx));
      }
    }
    return send(res, 404, { ok: false, message: 'not found: ' + rel });
  }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': 'no-cache'
  });
  res.end(fs.readFileSync(file));
}

/* ============================ 服务 ============================ */
const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = parsed.pathname;
  const q = parsed.query || {};

  if (req.method === 'OPTIONS') return send(res, 204, {});

  if (pathname.startsWith('/api/')) {
    // 先按「方法 + 路径」精确匹配；方法不符的记录为候选，全部试完再判 405
    let methodMismatch = false;
    for (const r of routes) {
      if (r.method !== req.method) {
        if (pathname.match(r.pattern)) methodMismatch = true;
        continue;
      }
      const m = pathname.match(r.pattern);
      if (!m) continue;
      req.__q = q;   // 供 readBody / who() 兜底取身份
      try {
        await r.handler(req, res, m, q);
      } catch (e) {
        const status = e.status || 500;
        if (status >= 500) console.error('[500]', pathname, e);
        bad(res, e.code || 'ERROR', e.message, status);
      }
      return;
    }
    if (methodMismatch) return bad(res, 'METHOD', '不支持的请求方法：' + req.method, 405);
    return bad(res, 'NOT_FOUND', '未知接口：' + pathname, 404);
  }

  serveStatic(req, res, pathname);
});

if (require.main === module) {
  const db = DB.load();
  server.listen(PORT, () => {
    console.log('换电站管理统一后端已启动  http://127.0.0.1:' + PORT);
    console.log('  PC 端页面     http://127.0.0.1:' + PORT + '/');
    console.log('  接口自检     http://127.0.0.1:' + PORT + '/api/health');
    console.log('  统一库 v' + db.meta.version + '：点位 ' + db.points.length +
      ' / 站点 ' + db.stations.length + ' / 柜位 ' + db.cabinets.length +
      ' / 工单 ' + db.orders.length + ' / 账单 ' + db.bills.length);
  });
}

module.exports = { server, bootstrap, dashboard };
