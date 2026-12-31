'use strict';
/**
 * 统一数据层 + 业务动作（唯一写入入口）
 * PC 端与小程序的所有写操作都必须经过这里的动作函数，
 * 保证同一业务动作只有一份实现、一份校验、一份留痕。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const S = require('./schema');
const R = require('./rules');
const AUTH = require('./auth');
const WX = require('./wx');

const DATA_DIR = path.resolve(__dirname, '../data');
/**
 * 运行时库文件。
 *
 * DATA_FILE 存在的唯一原因：测试会把库 reset 成 seed，若指向正式库，
 * 跑一遍 `node tests/*.test.js` 就等于把线上拉回来的真实数据抹成种子数据，
 * 下一次部署再把这个「旧本地值」推上线 —— 「新增合作方报区域不存在」就是这么来的。
 * 测试通过 tests/_env.js 指到系统临时目录，与正式库彻底隔离。
 */
const DB_FILE = process.env.DATA_FILE
  ? path.resolve(process.env.DATA_FILE)
  : path.join(DATA_DIR, 'db.json');
const SEED_FILE = path.join(DATA_DIR, 'seed.json');

let db = null;

/* ============================ 持久化 ============================ */
function load(force) {
  if (db && !force) return db;
  if (!fs.existsSync(DB_FILE)) {
    fs.copyFileSync(SEED_FILE, DB_FILE);
  }
  db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  normalizeKeyed(db);
  return db;
}

/**
 * `builds` 是「以 pointId 为键的对象」，不是集合。
 *
 * 曾经被清库动作写成 `[]`，于是 `d.builds[pointId] = {...}` 变成往数组上挂命名属性：
 * 进程内还能读到（bootstrap 用 Object.keys 恰好也能遍历到），但 JSON.stringify 只序列化
 * 下标项，一到 save() / 备份 / 重启就整条消失 —— 现场提交的完工资料和电表读数会静默没了，
 * 点位却还停在「验收」。这里在装载时把它纠正回对象，并把已挂上的命名键搬过去。
 */
function normalizeKeyed(d) {
  if (!d || typeof d !== 'object') return d;
  const b = d.builds;
  if (b && typeof b === 'object' && !Array.isArray(b)) return d;
  const obj = {};
  if (b && typeof b === 'object') {
    Object.keys(b).forEach(k => {
      if (!/^\d+$/.test(k) && b[k] && typeof b[k] === 'object') obj[k] = b[k];
    });
  }
  d.builds = obj;
  return d;
}
function save() {
  // 先写临时文件再原子替换，避免半个 JSON 落盘
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, DB_FILE);
}
function reset() {
  fs.copyFileSync(SEED_FILE, DB_FILE);
  db = null;
  return load(true);
}
function raw() { return load(); }

/* ============================ 工具 ============================ */
const now = () => {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
    ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
};

// 新建账号的初始密码：管理员可告知对方，登录后自行修改；可用环境变量覆盖
const DEFAULT_PASSWORD = process.env.DEFAULT_PASSWORD || 'Qs@123456';

/** 登录 / 鉴权前置：已删除、已停用账号一律拒绝（已删除优先，提示更准确） */
function assertAccountUsable(u) {
  if (R.isUserDeleted(u)) {
    const e = R.fail('USER_DELETED', '账号已删除，请联系管理员', 403);
    e.status = 403;
    throw e;
  }
  if (u.status === '停用') {
    const e = R.fail('USER_DISABLED', '账号已停用，请联系管理员', 403);
    e.status = 403;
    throw e;
  }
}

function userOf(id) {
  const u = (load().users || []).find(x => x.id === id);
  if (!u) throw R.fail('NO_USER', id ? '身份无效：' + id : '缺少身份：请求未带 userId（云托管网关会剥掉自定义请求头，请用 query 或 body 传）');
  // 已删除账号：令牌仍在有效期内也一律拒绝，历史数据保留但不能再进入系统
  if (R.isUserDeleted(u)) {
    const e = R.fail('USER_DELETED', '账号已删除：' + u.name);
    e.status = 403;
    throw e;
  }
  // 停用账号不能继续操作（合作方终止、离职停用后的兜底）
  if (u.status === '停用') {
    const e = R.fail('USER_DISABLED', '账号已停用：' + u.name);
    e.status = 403;
    throw e;
  }
  return u;
}

function guard(user, cap) {
  if (!R.can(load(), user, cap)) {
    const err = R.fail('FORBIDDEN', '当前身份（' + (R.roleOf(load(), user) || {}).name + '）无「' + cap + '」权限');
    err.status = 403;
    throw err;
  }
}

/**
 * 数据区域闸门：合作方账号只能动自己区域内的数据（上级区域可动下级，反之不行）。
 * 可见范围在 bootstrap 已经裁过，但接口不能靠前端不点——越权请求必须在这里被拦。
 */
/**
 * 写操作前的归属闸门（合作方账号）。
 *
 * 顺序不能反：先看主体，再看区域。
 *   - 主体：这条数据归不归本合作方。inUserRegion 对「未设区域」的账号一律放行，
 *     所以它管不了跨主体——只靠区域判断会让 A 合作方的人写 B 合作方的点位。
 *   - 区域：账号设了区域时，还要落在「登记区域 + 下级」之内。
 * 我方账号（admin/planner/finance…）不受限。
 */
function assertRegion(user, obj, what) {
  if (!R.isPartnerUser(user)) return;
  const d = load();
  // 平台最高方：全域数据可见可管，不受归属主体与区域限制（能力仍由角色 caps 决定）
  if (R.isPlatformUser(d, user)) return;
  const label = what || '该数据';
  const owner = R.ownerPartnerId(d, obj);
  if (user.partnerId && owner && owner !== user.partnerId) {
    throw R.fail('FORBIDDEN', label + '不属于本合作方，无法操作', 403);
  }
  if (R.inUserRegion(d, user, obj)) return;
  throw R.fail('FORBIDDEN', label + '不在当前账号的数据区域内，无法操作', 403);
}

function pushLog(user, action, obj, source) {
  const d = load();
  const ids = d.logs.map(l => Number(String(l.id).replace(/\D/g, '')) || 0);
  d.logs.unshift({
    id: 'LG-' + String(Math.max(0, ...ids) + 1).padStart(3, '0'),
    at: now(),
    who: user ? user.name : '系统',
    role: user ? (R.roleOf(d, user) || {}).short || '' : '系统',
    action, obj: obj || '',
    source: source || '系统'
  });
  if (d.logs.length > 300) d.logs.length = 300;
}

function pushMessage(type, title, to, relType, relId, body) {
  const d = load();
  const ids = d.messages.map(m => Number(String(m.id).replace(/\D/g, '')) || 0);
  d.messages.unshift({
    id: 'M' + String(Math.max(0, ...ids) + 1).padStart(2, '0'),
    type, title, to: to || '', at: now(), status: '已发送',
    relType: relType || '', relId: relId || '', body: body || ''
  });
}

function findPoint(id) {
  const p = load().points.find(x => x.id === id);
  if (!p) throw R.fail('NO_POINT', '点位不存在：' + id);
  return p;
}
function findStation(id) {
  const s = load().stations.find(x => x.id === id);
  if (!s) throw R.fail('NO_STATION', '站点不存在：' + id);
  return s;
}
function findOrder(id) {
  const o = load().orders.find(x => x.id === id);
  if (!o) throw R.fail('NO_ORDER', '工单不存在：' + id);
  return o;
}

/* ============================ 点位动作 ============================ */

/** 入参照片 → 落库结构（初选上报与重复上报回填共用，避免两处口径漂移） */
/**
 * 照片地址统一成站内相对地址（/api/photos/PIC-0001?k=...）。
 *
 * 为什么要归一化：上传接口给客户端的是完整地址（老版本小程序 <image> 不会拼域名，
 * 只有拿到完整地址才显示得出来），客户端提交点位时又会把这个完整地址原样带回来。
 * 库里若存了带域名的地址，换域名/换环境（本地 8787 → 线上）就全部失效。
 */
function relPhotoUrl(u) {
  let s = String(u || '');
  const m = /^https?:\/\/[^/]+(\/api\/photos\/.+)$/i.exec(s);
  if (m) s = m[1];
  // sharecode 是分享链接的入参，不是照片的标识：客户端把完整地址带回来时要剥掉，
  // 否则换一次分享码，库里存的所有旧地址就都失效了
  s = s.replace(/([?&])sharecode=[^&]*/gi, '$1').replace(/\?&/, '?').replace(/[?&]$/, '');
  return s;
}

function buildPhotos(list, fallbackPlace) {
  return (list || []).map(x => ({
    cat: x.cat, label: x.label || '', time: x.time || x.shotAtText || now(),
    place: x.place || x.placeText || fallbackPlace || '', tint: x.tint || '', url: relPhotoUrl(x.url)
  }));
}

/** 现场备注：一段纯文本，去掉控制字符、压掉多余空行，最多 200 字（小程序输入框同口径） */
const REMARK_MAX = 200;
function cleanRemark(s) {
  const t = String(s || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return t.length > REMARK_MAX ? t.slice(0, REMARK_MAX) : t;
}

/* ============================ 施工规格与供电坐标 ============================ */

/** 线材只有两种截面，别让现场自由输入（「6平方」「6mm²」混着来，备料时对不上） */
const CABLE_SPECS = ['6方', '10方'];

/**
 * 施工规格四件套：线材 / 线路长度 / 柜体数量 / 混凝土基座
 *
 * 为什么必填：这四个数是施工备料与报价的直接依据——线材规格决定买什么线，
 * 长度决定线缆用量，柜体数量决定发几台柜、建几个柜位，基座数量决定土建工程量。
 * 现场上报时不给，后面就得挨个打电话回问，一个点位问四次。
 */
function parseSiteSpec(input) {
  const raw = input || {};
  const cable = String(raw.cable || '').trim();
  if (CABLE_SPECS.indexOf(cable) === -1) {
    throw R.fail('INVALID', '请选择线材规格（6方 / 10方）');
  }

  const len = Number(raw.cableLen);
  if (!Number.isFinite(len) || len <= 0) throw R.fail('INVALID', '请填写线路长度（米）');
  if (len > 500) throw R.fail('INVALID', '线路长度请填 1–500 米');

  const cab = Number(raw.cabinetCount);
  if (!Number.isInteger(cab) || cab < 1) throw R.fail('INVALID', '柜体数量请填 1–20 的整数');
  if (cab > 20) throw R.fail('INVALID', '柜体数量请填 1–20 的整数');

  const base = Number(raw.baseCount);
  if (!Number.isInteger(base) || base < 0) {
    throw R.fail('INVALID', '混凝土基座数量请填 0–20 的整数（柜体挂墙或利用既有基座填 0）');
  }
  if (base > 20) throw R.fail('INVALID', '混凝土基座数量请填 0–20 的整数');

  return {
    cable,
    // 一位小数：浮点算出来的 35.4999999 直接入库，PC 端显示会很难看
    cableLen: Math.round(len * 10) / 10,
    cabinetCount: cab,
    baseCount: base
  };
}

/**
 * 供电接入点坐标
 *
 * 供电照片只能说明「长什么样」，说不清「在哪」——老小区里一排配电箱长得一样，
 * 施工队拿着照片在巷子里来回找。这里单独采一次供电箱坐标，后续按坐标导航。
 */
function parsePowerLoc(input) {
  const raw = input || {};
  const lng = Number(raw.powerLng), lat = Number(raw.powerLat);
  if (!Number.isFinite(lng) || Math.abs(lng) < 1 || !Number.isFinite(lat) || Math.abs(lat) < 1) {
    throw R.fail('NO_POWER_LOCATION',
      '请到供电接入点（配电箱 / 电表箱）旁采集供电坐标：供电照片要能按坐标找到位置');
  }
  return {
    powerLng: lng,
    powerLat: lat,
    powerAcc: Number(raw.powerAcc) || 0,
    powerAt: now()
  };
}

/**
 * 完工实际用料：线材 / 线路长度 / 基座数量
 *
 * 与上报时的「计划值」同名同口径，但含义是「实际用的」——备料按计划，验收看实际。
 * 三项都允许缺省：老版本客户端没有这三个输入框，硬拦会让人交不了验收；
 * 但只要填了就必须合法，别把「8 方」「-3 米」这种值放进完工记录。
 */
function parseBuildSpec(input) {
  const raw = input || {};
  const out = { cable: '', cableLen: null, baseCount: null };

  const cable = String(raw.cable || '').trim();
  if (cable) {
    if (CABLE_SPECS.indexOf(cable) === -1) throw R.fail('INVALID', '线材只能是 6方 / 10方');
    out.cable = cable;
  }

  if (raw.cableLen !== undefined && raw.cableLen !== null && String(raw.cableLen).trim() !== '') {
    const len = Number(raw.cableLen);
    if (!Number.isFinite(len) || len <= 0 || len > 500) {
      throw R.fail('INVALID', '完工线缆长度请填 1–500 米');
    }
    out.cableLen = Math.round(len * 10) / 10;
  }

  if (raw.baseCount !== undefined && raw.baseCount !== null && String(raw.baseCount).trim() !== '') {
    const base = Number(raw.baseCount);
    if (!Number.isInteger(base) || base < 0 || base > 20) {
      throw R.fail('INVALID', '混凝土基座数量请填 0–20 的整数（挂墙或利用既有基座填 0）');
    }
    out.baseCount = base;
  }

  return out;
}

/** 上报初选点位（小程序现场 / PC 代录） */
function submitPoint(user, input, source) {
  const d = load();
  // 现场上报用 point.submit：合作方管理员、现场人员、我方规划岗都有；
  // 接收（point.receive）仍是我方专属，两者不能混用。
  guard(user, 'point.submit');

  // 合作方只能报本主体管辖区域内的点位（按 partnerId / countyIds 外键，不解析文案）
  // 平台最高方（总部主体）人员默认全域，可选任意区域，不按本主体管辖区域限制
  if (R.isPartnerUser(user) && !R.isPlatformUser(d, user)) {
    if (!user.partnerId) throw R.fail('FORBIDDEN', '当前账号未绑定合作方主体');
    const partner = (d.partners || []).find(p => p.id === user.partnerId);
    if (!partner) throw R.fail('FORBIDDEN', '所属合作方不存在');
    if (partner.status === '已终止') throw R.fail('FORBIDDEN', '合作方已终止合作，暂停上报');
    // 管辖范围 = 直接登记的区域 + 归到自己名下的下级区域。
    // 只比 partnerCountyIds 会把子区域挡在门外：按约定下级区域不写进 partner.countyIds
    // （湖州华数 → 湖州区 C-01 → 南太湖 C-02，C-02 只带 partnerId 不带登记），
    // 所以归属判定必须走 countyOwnerId 向上继承，否则南太湖的用户永远报不上去。
    const own = R.countyOwnerId(d, input.countyId);
    const allowed = R.partnerCountyIds(partner);
    const allowedHere = own === partner.id || allowed.indexOf(input.countyId) > -1;
    if (!allowedHere) {
      // 报错要报「能选哪些」，且用区域名称——现场看不懂 C-01/C-02 这种内部编码
      const names = R.partnerScopeCountyIds(d, partner)
        .filter(id => R.countyOwnerId(d, id) === partner.id)
        .map(id => {
          const c = (d.counties || []).find(x => x.id === id);
          return c ? c.name : id;
        });
      // 403 而非 400：这是越权拒绝，与 assertRegion 的写操作闸门保持同一语义
      throw R.fail('FORBIDDEN', '只能上报本合作方管辖区域内的点位（' +
        (names.length ? names.join('、') : allowed.join('、')) + '）', 403);
    }
  }

  // 先查重、再校验三类照片。
  // 顺序很关键：重报是为了「补照片」，只拍了一两张就来提交是常态，
  // 若先卡「三类齐备」，现场就会收到「缺少周边照片」而被逼着把已有的照片重拍一遍。
  const lng0 = Number(input.lng), lat0 = Number(input.lat);
  const coordOk = Number.isFinite(lng0) && Number.isFinite(lat0) &&
    Math.abs(lng0) > 1 && Math.abs(lat0) > 1;
  // 100 米内只是「可能同现场」，还得看名字：
  // 同一个小区里两个不同点位（南门充电棚 / 北门快递驿站）直线距离常常不到 100 米，
  // 只按距离去重会把后一个静默吃掉——现场表现为「提交成功，两端都找不到」。
  const near = coordOk ? d.points.reduce((best, p) => {
    const dx = (p.lng - lng0) * 111320 * Math.cos(p.lat * Math.PI / 180);
    const dy = (p.lat - lat0) * 110540;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist >= 100) return best;
    return (!best || dist < best.dist) ? { point: p, dist: Math.round(dist) } : best;
  }, null) : null;
  const dup = near && R.sameSiteName(near.point.name, input.name) ? near.point : null;

  // 回填分支也要挡住空表单：名称、地址、区县必须齐，否则退回正常校验去报错
  if (dup && String(input.name || '').trim() && String(input.address || '').trim() && input.countyId) {
    // 重复上报不能把照片一起丢掉。
    // 现场最常见的场景就是：上次提交时照片没传上去（点位里是 wxfile:// 死链），
    // 人到现场重拍再报一次——如果这里直接 return，新照片会被静默丢弃，
    // PC 端永远是「未上传」。所以按类别回填：同类别没有可用图 → 替换死链/补位。
    const alive = u => /^(\/api\/photos\/|https?:\/\/|data:image\/)/i.test(String(u || ''));
    const incoming = buildPhotos(input.photos, input.address || dup.address);
    let refilled = 0;
    incoming.forEach(x => {
      if (!x.url) return;
      if (!Array.isArray(dup.photos)) dup.photos = [];
      const dead = dup.photos.findIndex(p => p.cat === x.cat && !alive(p.url));
      if (dead > -1) { dup.photos[dead] = x; refilled++; return; }
      if (!dup.photos.some(p => p.cat === x.cat && alive(p.url))) { dup.photos.push(x); refilled++; }
    });
    if (refilled) {
      linkPhotos(d, dup.id, dup.photos);
      dup.logs.push({ at: now(), text: '现场补齐照片 ' + refilled + ' 张（重复上报回填）', source: source || '小程序' });
    }
    // 现场备注同理：原点位没留备注、这次补了，就补上；已有备注不覆盖
    // （老备注可能是别的同事到现场后写的，冲掉比丢一条更糟）。
    const note = cleanRemark(input.remark);
    let remarkFilled = false;
    if (note && !cleanRemark(dup.remark)) {
      dup.remark = note;
      dup.logs.push({ at: now(), text: '补记现场备注（重复上报回填）', source: source || '小程序' });
      remarkFilled = true;
    }

    // 施工规格与供电坐标：清库前上报的老点位没有这四个数，现场重报一次正好补齐。
    // 与备注同一口径——已有值不覆盖（规划岗可能已按旧值备料）。
    // 解析失败不拦截：老版本客户端只带照片来重报，不能因为缺规格把补照片一起挡掉。
    let specFilled = false;
    try {
      const spec = parseSiteSpec(input);
      if (!dup.cable && !dup.cableLen && !dup.cabinetCount) {
        Object.assign(dup, spec);
        specFilled = true;
      }
      if (!(Number(dup.powerLng) > 1) || !(Number(dup.powerLat) > 1)) {
        Object.assign(dup, parsePowerLoc(input));
        specFilled = true;
      }
    } catch (e) { /* 规格不全：不影响补照片 */ }

    if (refilled || remarkFilled || specFilled) {
      dup.updatedAt = now();
      const bits = [];
      if (refilled) bits.push('照片 ' + refilled + ' 张');
      if (remarkFilled) bits.push('现场备注');
      if (specFilled) bits.push('施工规格');
      pushLog(user, '重复上报回填' + bits.join(' + ') + '：' + dup.code, dup.id, source);
      save();
    } else {
      pushLog(user, '重复上报拦截：' + dup.code, dup.id, source);
    }
    return {
      duplicated: true, photosRefilled: refilled, remarkFilled: remarkFilled,
      specFilled: specFilled, distance: near.dist, point: dup
    };
  }

  const errs = R.validateNewPoint(d, input);
  if (errs.length) throw R.fail('INVALID', errs.join('；'));

  // 施工规格与供电坐标：新点位必填；老点位（清库前上报的）靠重复上报回填
  const spec = parseSiteSpec(input);
  const power = parsePowerLoc(input);

  const county = d.counties.find(c => c.id === input.countyId);
  const ownerPartner = R.partnerByCounty(d, input.countyId);
  const id = S.nextId(d, 'points');
  const p = {
    id,
    code: S.nextPointCode(d, county.name),
    name: String(input.name).trim(),
    address: String(input.address).trim(),
    // 现场备注：现场人员在小程序里写的一句话，PC 端接收/规划时要看得到
    remark: cleanRemark(input.remark),
    // 施工规格与供电接入点坐标（现场上报必填，见 parseSiteSpec / parsePowerLoc）
    cable: spec.cable,
    cableLen: spec.cableLen,
    cabinetCount: spec.cabinetCount,
    baseCount: spec.baseCount,
    powerLng: power.powerLng,
    powerLat: power.powerLat,
    powerAcc: power.powerAcc,
    powerAt: power.powerAt,
    countyId: input.countyId,
    // 平台最高方代报别家区域时，归属按所选区域的主体走（不能一律挂到自己主体上）；
    // 普通合作方维持原口径：客户端带 partnerId 优先，其次区域归属。
    partnerId: R.isPlatformUser(d, user)
      ? ((ownerPartner && ownerPartner.id) || R.countyOwnerId(d, input.countyId) || county.partnerId)
      : (input.partnerId || (ownerPartner && ownerPartner.id) || county.partnerId),
    lng: Number(input.lng), lat: Number(input.lat),
    acc: Number(input.acc) || 0,
    stage: '初选', planResult: '', archive: '', received: false,
    reporter: input.reporter || user.name,
    reporterRole: input.reporterRole || '',
    reporterId: user.id,
    stationId: '',
    createdAt: now(), updatedAt: now(),
    photos: buildPhotos(input.photos, input.address),
    judges: [],
    logs: [{ at: now(), text: '初选上报（坐标 + 三类照片齐备）', source: source || '小程序' }]
  };
  // 照片是先上传后建点的，这里回挂归属，保证按点位的数据范围鉴权对照片同样生效
  linkPhotos(d, p.id, p.photos);
  d.points.unshift(p);

  pushLog(user, '上报初选点位：' + p.name + '（' + p.code + '）' +
    (near ? '（附近 ' + near.dist + ' 米已有 ' + near.point.code + '「' + near.point.name + '」，名称不同按新点位收录）' : ''),
  p.id, source);
  pushMessage('初选上报', '新初选点位待接收：' + p.name, '我方规划岗', 'point', p.id,
    '坐标 ' + p.lng.toFixed(6) + ',' + p.lat.toFixed(6) + '，三类照片齐备。');

  save();
  // nearby 只是提醒，不是拦截：同一小区里两个不同点位可能只隔几十米
  return {
    duplicated: false,
    point: p,
    nearby: near ? { code: near.point.code, name: near.point.name, distance: near.dist } : null
  };
}

/**
 * 修订初选资料（「未开始规划」阶段专用）
 *
 * 现场出问题往往不是没拍，而是拍糊了、地址写错、当晚回填才发现缺周边。
 * 规划岗一旦接收并出了结论，点位就进入评估与方案链路，此时再改坐标和照片，
 * 等于让结论建立在另一份资料上——所以闸门卡在「已上报、尚未被我方接收」这一刻。
 *
 * 只做原地更新：不新建点位、不改编号，避免同一现场在库里留下两条记录。
 */
function revisePoint(user, id, input, source) {
  const d = load();
  guard(user, 'point.submit');
  const p = findPoint(id);
  assertRegion(user, p, '该点位');

  // 数据范围与上报同口径：合作方只能改本主体点位；现场人员只改本人上报的那条
  // 平台最高方全域可管（报错文案/归属限制对平台方不生效）
  if (R.isPartnerUser(user) && !R.isPlatformUser(d, user)) {
    if (!user.partnerId || p.partnerId !== user.partnerId) {
      throw R.fail('FORBIDDEN', '该点位不属于本合作方，不能修改');
    }
    if (R.isPartnerStaff(user) && p.reporterId && p.reporterId !== user.id) {
      throw R.fail('FORBIDDEN', '只有上报人本人或本主体管理员可以修改该点位资料');
    }
  }

  // 状态闸门：接收后即进入规划，改资料会让规划结论失去依据
  if (p.received || p.stage !== '初选' || p.planResult ||
      (d.schemes || []).some(s => s.pointId === p.id) ||
      (d.tasks || []).some(t => t.pointId === p.id)) {
    throw R.fail('LOCKED',
      '该点位已进入规划评估（当前阶段：' + (p.stage || '—') + '），初选资料不可再修改；如需调整请联系我方规划岗');
  }

  const name = String(input.name || '').trim();
  const address = String(input.address || '').trim();
  if (!name) throw R.fail('INVALID', '点位名称必填');
  if (name.length > 40) throw R.fail('INVALID', '点位名称不超过 40 字');
  if (!address) throw R.fail('INVALID', '点位地址必填');
  if (address.length > 60) throw R.fail('INVALID', '点位地址不超过 60 字');

  const lng = Number(input.lng), lat = Number(input.lat);
  if (!Number.isFinite(lng) || Math.abs(lng) < 1 || !Number.isFinite(lat) || Math.abs(lat) < 1) {
    throw R.fail('NO_LOCATION', '坐标无效，请到现场重新取点');
  }

  // 只认真正可用的图片地址：wxfile:// 是拍摄手机上的临时路径，
  // 存进去 PC 端只能画占位块（「现场说传了、PC 看不到」的根因就在这里）。
  const alive = u => /^(\/api\/photos\/|https?:\/\/|data:image\/)/i.test(String(u || ''));
  const photos = buildPhotos(input.photos, address).filter(x => alive(x.url));
  const missing = ['site', 'around', 'power'].filter(c => !photos.some(x => x.cat === c));
  if (missing.length) {
    throw R.fail('MATERIAL_INCOMPLETE',
      '初选资料不齐备：缺少 ' + missing.map(c => S.ENUM.PHOTO_CAT_CN[c]).join('、') + ' 照片');
  }

  // 施工规格与供电坐标：修订时同样必填（规划岗手里的备料数必须是最新的）
  const spec = parseSiteSpec(input);
  const power = parsePowerLoc(input);

  const before = {
    name: p.name, address: p.address, remark: p.remark || '',
    lng: p.lng, lat: p.lat,
    cable: p.cable || '', cableLen: Number(p.cableLen) || 0,
    cabinetCount: Number(p.cabinetCount) || 0, baseCount: Number(p.baseCount) || 0,
    powerLng: Number(p.powerLng) || 0, powerLat: Number(p.powerLat) || 0,
    urls: (p.photos || []).map(x => String((x && x.url) || '')).sort().join('|')
  };

  // 被替换掉的旧照片解除归属：点位不再引用，但记录本身保留（现场取证资料不销毁）
  const keepIds = {};
  photos.forEach(x => {
    const m = /\/api\/photos\/([A-Za-z0-9_-]+)/.exec(String(x.url || ''));
    if (m) keepIds[m[1]] = true;
  });
  (d.photos || []).forEach(rec => {
    if (rec.pointId === p.id && !keepIds[rec.id]) rec.pointId = '';
  });

  p.name = name;
  p.address = address;
  p.remark = cleanRemark(input.remark);
  p.cable = spec.cable;
  p.cableLen = spec.cableLen;
  p.cabinetCount = spec.cabinetCount;
  p.baseCount = spec.baseCount;
  p.powerLng = power.powerLng;
  p.powerLat = power.powerLat;
  p.powerAcc = power.powerAcc;
  p.powerAt = power.powerAt;
  p.lng = lng;
  p.lat = lat;
  p.acc = Number(input.acc) || 0;
  p.photos = photos;
  p.revisedAt = now();
  p.revisedBy = user.name;
  p.revisedCount = (p.revisedCount || 0) + 1;
  p.updatedAt = now();
  linkPhotos(d, p.id, p.photos);

  const changes = [];
  if (before.name !== name) changes.push('名称');
  if (before.address !== address) changes.push('地址');
  if (before.remark !== (p.remark || '')) changes.push('现场备注');
  if (before.lng !== lng || before.lat !== lat) changes.push('坐标');
  if (before.cable !== spec.cable) changes.push('线材');
  if (before.cableLen !== spec.cableLen) changes.push('线路长度');
  if (before.cabinetCount !== spec.cabinetCount) changes.push('柜体数量');
  if (before.baseCount !== spec.baseCount) changes.push('混凝土基座');
  if (before.powerLng !== power.powerLng || before.powerLat !== power.powerLat) changes.push('供电坐标');
  if (before.urls !== photos.map(x => String(x.url || '')).sort().join('|')) changes.push('照片');

  p.logs.push({
    at: now(),
    text: '现场修订初选资料：' + (changes.join('、') || '未变更字段') + '（第 ' + p.revisedCount + ' 次）',
    source: source || '小程序'
  });
  pushLog(user, '修订初选资料：' + p.code, p.id, source);
  save();
  return p;
}

/**
 * 删除初选点位（小程序现场撤销上报 / 我方规划岗剔除重复点位）。
 *
 * 只有「已上报、尚未接收、未出规划结论」这一段能删。一旦我方接收进入规划，
 * 点位就是规划结论的依据，删掉等于把依据抽走——那种情况只能走「不建设」归档，
 * 留着痕迹才能解释「这个点为什么没建」。
 *
 * 硬删（列表与待接待办立刻消失，同一现场可以重新上报），但两类东西不销毁：
 *   ① 照片 / 附件只解除归属（pointId 置空），现场取证资料保留；
 *   ② 操作写进审计日志，含编码、名称、区县、合作方与照片张数。
 */
function deletePoint(user, id, input, source) {
  const d = load();
  guard(user, 'point.submit');
  const p = findPoint(id);
  assertRegion(user, p, '该点位');

  // 数据范围与上报、修订同口径：合作方只动本主体；现场人员只动本人上报的那条
  if (R.isPartnerUser(user) && !R.isPlatformUser(d, user)) {
    if (!user.partnerId || p.partnerId !== user.partnerId) {
      throw R.fail('FORBIDDEN', '该点位不属于本合作方，不能删除');
    }
    if (R.isPartnerStaff(user) && p.reporterId && p.reporterId !== user.id) {
      throw R.fail('FORBIDDEN', '只有上报人本人或本主体管理员可以删除该点位');
    }
  }

  // 状态闸门：接收 / 出结论后再删，会把规划链路断在中间
  if (p.received || p.stage !== '初选' || p.planResult) {
    throw R.fail('LOCKED',
      '该点位已进入规划评估（当前阶段：' + (p.stage || '—') + '），不能删除；' +
      '确实不建的请让我方规划岗在 PC 端出「不建设」结论归档');
  }

  // 兜底：凡有下游数据的一律不许删（正常流程走不到，防的是绕过前端的直接调用）
  const down = [
    [(d.schemes || []).some(s => s.pointId === p.id), '建设方案'],
    [(d.tasks || []).some(t => t.pointId === p.id), '建设任务'],
    [(d.accepts || []).some(a => a.pointId === p.id), '验收记录'],
    [(d.stations || []).some(s => s.pointId === p.id), '站点'],
    [!!((d.builds || {})[p.id]), '完工资料']
  ].filter(x => x[0]).map(x => x[1]);
  if (down.length) {
    throw R.fail('HAS_DOWNSTREAM', '该点位已有' + down.join('、') + '，不能删除', 409);
  }

  const photoCount = (d.photos || []).filter(x => x.pointId === p.id).length;
  const snap = {
    id: p.id, code: p.code, name: p.name, address: p.address || '',
    countyId: p.countyId || '', partnerId: p.partnerId || '',
    reporter: p.reporter || '', lng: p.lng, lat: p.lat,
    remark: p.remark || '', photos: photoCount
  };

  (d.photos || []).forEach(rec => { if (rec.pointId === p.id) rec.pointId = ''; });
  (d.attachments || []).forEach(rec => { if (rec.pointId === p.id) rec.pointId = ''; });

  // 关联消息不再指向已删点位，否则现场点开就是「点位不存在」
  (d.messages || []).forEach(m => {
    if (m.relType === 'point' && m.relId === p.id) {
      m.relId = '';
      m.status = '已失效';
      m.title = String(m.title || '') + '（点位已删除）';
    }
  });

  d.points = d.points.filter(x => x.id !== p.id);

  const reason = String((input && input.reason) || '').trim().slice(0, 60) || '现场主动撤销上报';
  pushLog(user,
    '删除初选点位：' + snap.name + '（' + snap.code + '）原因：' + reason + '，照片 ' + photoCount + ' 张留档',
    snap.id, source || '小程序');
  save();

  return { id: snap.id, code: snap.code, name: snap.name, photos: photoCount, deleted: true, snapshot: snap };
}

/**
 * 调整初选点位的归属（区县 / 合作方）
 *
 * 现场上报最常见的两类错：区县选错（人在南浔镇却报了吴兴）、合作方选错
 * （同一现场既有中通又有极兔）。编号里不含区县，改归属不必换号，
 * 但**必须**与该区县的合作方一致：点位的 partnerId 若不属于这个区县，
 * 合作方管理员在自己的列表里就看不到这条（数据范围按 partnerId + 区县过滤），
 * 等于把点位扔进了无人区。
 *
 * 闸门：一般规划岗只在「已上报、尚未接收、未出规划结论」时能改归属；
 * 进入规划后只有 Admin（角色 admin）能改回来（现场报错区县/合作方时兜底），
 * 改完点位与关联站点（若有）的区县、合作方一起同步，日志留痕。
 */
function assignPoint(user, id, input, source) {
  const d = load();
  // 归属决定「谁能看到这条」，是运营管理动作；合作方不能自己把点位挪给别人
  guard(user, 'point.receive');
  const p = findPoint(id);

  // 已接收 / 已进入规划的点位：普通规划岗不可再改，避免结论与合同主体对不上；
  // 但 Admin（角色 admin）登录时允许随时纠正——现场报错区县/合作方时要能改回来，
  // 改完把点位与关联站点（若有）的区域、合作方一起同步（2026-12-31 反馈）
  const isAdmin = user.role === 'admin';
  const lockedByFlow = p.received || p.stage !== '初选' || p.planResult ||
      (d.schemes || []).some(s => s.pointId === p.id) ||
      (d.tasks || []).some(t => t.pointId === p.id);
  if (lockedByFlow && !isAdmin) {
    throw R.fail('LOCKED',
      '该点位已进入规划评估（当前阶段：' + (p.stage || '—') + '），归属不可再调整；' +
      '如需换主体请联系我方运营管理员（Admin）处理');
  }

  const countyId = String((input && input.countyId) || p.countyId || '').trim();
  const county = (d.counties || []).find(c => c.id === countyId);
  if (!county) throw R.fail('INVALID', '所属区县不存在：' + (countyId || '未提供') + '（页面数据可能已过期）');

  // 合作方：显式指定优先，未指定则按区县归属带出（「上级区域」不参与归属，
  // 否则市级合作方会把下面所有区县的点位都记在自己名下，合同主体就乱了）
  const wanted = String((input && input.partnerId) || '').trim();
  const owner = R.partnerByCounty(d, countyId);
  const partnerId = wanted || (owner && owner.id) || '';
  const partner = (d.partners || []).find(x => x.id === partnerId);
  if (!partner) {
    throw R.fail('INVALID', '该区县没有可承接的合作方' + (wanted ? '（合作方不存在：' + wanted + '）' : '') +
      '；请先在「区域」里把区县划给一家合作方');
  }
  if (partner.status === '已终止') {
    throw R.fail('INVALID', '合作方「' + partner.short + '」已终止合作，不能承接点位');
  }
  if (R.countyOwnerId(d, countyId) !== partnerId) {
    const ownerP = (d.partners || []).find(x => x.id === R.countyOwnerId(d, countyId));
    throw R.fail('INVALID',
      '「' + partner.short + '」不负责「' + county.name + '」，该区域归' +
      (ownerP ? '「' + ownerP.short + '」' : '未分配') +
      '；请先在「区域」里把「' + county.name + '」划给该合作方，或改选负责该区县的合作方');
  }

  const sameCounty = countyId === (p.countyId || '');
  const samePartner = partnerId === (p.partnerId || '');
  if (sameCounty && samePartner) {
    return Object.assign({}, p, { changed: false });
  }

  const nameOfCounty = cid => ((d.counties || []).find(c => c.id === cid) || {}).name || cid || '未分配';
  const nameOfPartner = pid => ((d.partners || []).find(x => x.id === pid) || {}).name || pid || '未分配';
  const before = { countyId: p.countyId || '', partnerId: p.partnerId || '' };

  // 归属改动会改变「谁能看到这条」，审计里必须写全前后两端
  const bits = [];
  if (!sameCounty) bits.push('区县 ' + nameOfCounty(before.countyId) + ' → ' + county.name);
  if (!samePartner) bits.push('合作方 ' + nameOfPartner(before.partnerId) + ' → ' + partner.name);

  p.countyId = countyId;
  p.partnerId = partnerId;
  p.assignCount = (p.assignCount || 0) + 1;
  p.assignAt = now();
  p.assignBy = user.name;
  p.updatedAt = now();

  // 下游同步（2026-12-31）：站点自己存了一份 countyId / partnerId（台账、区域统计、数据范围都读它），
  // 方案 / 任务 / 验收 / 完工资料都按 pointId 挂，跟着点位走不用动；
  // 站点若不同步，点位已搬到新区县、站点还挂在旧区县，台账与可见范围立刻对不上。
  const syncedStations = [];
  (d.stations || []).forEach(s => {
    if (s.pointId !== p.id && !(p.stationId && s.id === p.stationId)) return;
    if (s.countyId === countyId && s.partnerId === partnerId) return;
    s.countyId = countyId;
    s.partnerId = partnerId;
    syncedStations.push(s.id);
  });

  p.logs.push({
    at: now(),
    text: '调整归属：' + bits.join('，') + '（第 ' + p.assignCount + ' 次）' +
      (syncedStations.length ? '；已同步站点 ' + syncedStations.join('、') + ' 的区域 / 合作方' : ''),
    source: source || 'PC'
  });
  pushLog(user, '调整点位归属：' + p.code + '（' + bits.join('，') + '）' +
    (syncedStations.length ? '，同步站点 ' + syncedStations.join('、') : '') +
    (lockedByFlow ? '【' + (p.stage || '已接收') + '阶段管理员调整】' : ''), p.id, source || 'PC');
  save();
  return Object.assign({}, p, { changed: true, before: before, syncedStations: syncedStations });
}

/** 接收初选点位 → 进入规划 */
function receivePoint(user, id, source) {
  const d = load();
  guard(user, 'point.receive');
  const p = findPoint(id);
  if (p.received) throw R.fail('ALREADY', '该点位已接收');

  const chk = R.pointReceivable(p);
  if (!chk.ok) {
    throw R.fail('INCOMPLETE',
      '不可接收：' + (chk.missing.length ? '缺' + chk.missing.map(c => S.ENUM.PHOTO_CAT_CN[c]).join('、') + '照片' : '') +
      (chk.coordOk ? '' : ' 坐标无效'));
  }

  p.received = true;
  p.stage = '规划';
  p.updatedAt = now();
  p.logs.push({ at: now(), text: '我方接收，进入规划评估', source: source || 'PC' });
  pushLog(user, '接收初选点位：' + p.code, p.id, source);
  save();
  return p;
}

/** 提交规划结论（含再激活） */
function submitPlan(user, id, input, source) {
  const d = load();
  guard(user, 'plan.assess');
  const p = findPoint(id);
  if (!p.received) throw R.fail('NOT_RECEIVED', '点位尚未接收，不能出规划结论');
  if (p.stage === '启用') throw R.fail('LOCKED', '已启用点位不可变更规划结论');

  const result = input.result;
  if (!['建设', '不建设'].includes(result)) throw R.fail('INVALID', '规划结论只能为「建设」或「不建设」');

  if (result === '不建设') {
    if (!S.ENUM.ARCHIVE.includes(input.archive) || !input.archive) {
      throw R.fail('INVALID', '不建设必须归档为「无效」或「替补」');
    }
    if (!input.reason || !String(input.reason).trim()) {
      throw R.fail('INVALID', '不建设必须填写原因');
    }
  } else if (!input.reason || !String(input.reason).trim()) {
    throw R.fail('INVALID', '建设结论必须填写评估依据');
  }

  // 再激活：已归档的不建设点位可重新评估为建设
  const wasArchived = p.planResult === '不建设';

  p.planResult = result;
  p.archive = result === '不建设' ? input.archive : '';
  p.updatedAt = now();
  p.judges.push({
    who: user.name, at: now(), result,
    archive: result === '不建设' ? input.archive : '',
    basis: String(input.reason).trim()
  });
  p.logs.push({
    at: now(),
    text: (wasArchived && result === '建设' ? '再激活：' : '') + '规划结论：' + result +
      (result === '不建设' ? ' → 归档为「' + input.archive + '」' : '') +
      '（' + String(input.reason).trim() + '）',
    source: source || 'PC'
  });

  pushLog(user, (wasArchived && result === '建设' ? '再激活 ' : '') + '规划结论：' + p.code + ' → ' + result +
    (result === '不建设' ? '/' + input.archive : ''), p.id, source);
  pushMessage('规划结论', '初选点位已完成规划：' + p.name,
    p.reporter || '合作方现场', 'point', p.id,
    '结论：' + result + (result === '不建设' ? '（归档 ' + input.archive + '）' : '') + '；依据：' + input.reason);

  save();
  return p;
}

/** 下达建设方案 → 点位进入建设 */
function issueScheme(user, input, source) {
  const d = load();
  guard(user, 'scheme.issue');
  const p = findPoint(input.pointId);
  assertRegion(user, p, '该点位');
  if (p.planResult !== '建设') throw R.fail('INVALID', '该点位规划结论不是「建设」，不能下达方案');
  if (['验收', '启用'].includes(p.stage)) throw R.fail('LOCKED', '点位已进入' + p.stage + '，不可重新下达方案');

  const cabinets = Number(input.cabinets);
  if (!Number.isFinite(cabinets) || cabinets < 1) throw R.fail('INVALID', '柜位数必须为正整数');

  const N = R.param(d, 'N');
  // 附件先归一化：老式字符串数组（只有文件名）与新版对象（带 id/url）都要能存
  const files = normFiles(d, input.files);
  const scheme = {
    id: S.nextId(d, 'schemes'),
    pointId: p.id,
    ver: input.ver || 'V1.0',
    cabinets,
    power: input.power || '',
    spec: input.spec || '',
    issuedAt: now(), issuedBy: user.name,
    files
  };
  d.schemes.push(scheme);

  d.tasks.push({
    id: S.nextId(d, 'tasks'),
    pointId: p.id, planVersion: scheme.ver, issuedAt: now(),
    cabinetCount: cabinets, powerCondition: input.power || '',
    requirement: input.spec || '', files, status: '待施工'
  });
  linkAttachments(d, p.id, files);

  const prev = p.stage;
  p.stage = '建设';
  p.updatedAt = now();
  p.logs.push({ at: now(), text: '建设方案 ' + scheme.ver + ' 下达（' + cabinets + ' 柜位），进入施工', source: source || 'PC' });

  pushLog(user, '下达建设方案 ' + scheme.ver + '：' + p.code, p.id, source);
  pushMessage('方案下达', '建设方案已下达：' + p.name, p.reporter || '合作方现场', 'point', p.id,
    '方案 ' + scheme.ver + '，' + cabinets + ' 柜位；请按施工要求作业并上传三类完工照片。');

  save();
  return { point: p, scheme, warning: (N !== null && cabinets !== N) ? '柜位数 ' + cabinets + ' 与默认落柜数 N=' + N + ' 不一致' : '' };
}

/**
 * 修改已下达的建设方案。
 * 允许窗口：点位仍在「建设」且**尚未提交建设结果、未进验收**——施工方已按旧方案动工之后再改，
 * 等于让现场按两套图纸干活，所以这三条一过就锁死，只能走新版本方案（issueScheme）。
 * 只改最新一版，历史版本留档不动。
 */
function updateScheme(user, id, input, source) {
  const d = load();
  guard(user, 'scheme.issue');
  const scheme = (d.schemes || []).find(x => x.id === String(id || '').trim());
  if (!scheme) throw R.fail('NOT_FOUND', '方案不存在：' + id, 404);
  const p = findPoint(scheme.pointId);
  assertRegion(user, p, '该点位');

  if (p.stage !== '建设') throw R.fail('LOCKED', '点位当前为「' + p.stage + '」，方案已锁定不可修改');
  if (d.builds && d.builds[p.id]) throw R.fail('LOCKED', '建设结果已提交，方案锁定不可修改');
  if ((d.accepts || []).some(a => a.pointId === p.id)) throw R.fail('LOCKED', '点位已进入验收，方案锁定不可修改');
  const latest = (d.schemes || []).filter(x => x.pointId === p.id).pop();
  if (latest && latest.id !== scheme.id) throw R.fail('LOCKED', '该点位已有更新版本方案，历史版本不可修改');

  const cabinets = (input.cabinets === undefined || input.cabinets === '')
    ? scheme.cabinets : Number(input.cabinets);
  if (!Number.isFinite(cabinets) || cabinets < 1) throw R.fail('INVALID', '柜位数必须为正整数');

  const ver = String(input.ver == null ? '' : input.ver).trim() || scheme.ver;
  // files 不传 = 保持原样；传空数组 = 全部清空（别把「没动附件」误判成「删光附件」）
  const files = input.files === undefined ? scheme.files : normFiles(d, input.files);

  scheme.ver = ver;
  scheme.cabinets = cabinets;
  if (input.power !== undefined) scheme.power = String(input.power || '');
  if (input.spec !== undefined) scheme.spec = String(input.spec || '');
  scheme.files = files;
  scheme.editedAt = now();
  scheme.editedBy = user.name;

  // 任务单是合作方施工依据，方案改了必须同步，否则小程序看到的还是旧要求
  const task = (d.tasks || []).filter(t => t.pointId === p.id).pop();
  if (task) {
    task.planVersion = ver;
    task.cabinetCount = cabinets;
    task.powerCondition = scheme.power;
    task.requirement = scheme.spec;
    task.files = files;
  }
  linkAttachments(d, p.id, files);

  p.updatedAt = now();
  p.logs.push({ at: now(), text: '建设方案 ' + ver + ' 修改（' + cabinets + ' 柜位）', source: source || 'PC' });
  pushLog(user, '修改建设方案 ' + ver + '：' + p.code, p.id, source);
  save();
  return { scheme, point: p };
}

/** 提交建设结果（小程序现场）：照片齐备 + 电表实测读数，转入待验收 */
function submitConstruction(user, input, source) {
  const d = load();
  guard(user, 'build.submit');
  const p = findPoint(input.pointId);
  assertRegion(user, p, '该点位');
  if (p.stage !== '建设') throw R.fail('INVALID', '点位当前为「' + p.stage + '」，不在建设态');
  // 挂起中的站点不能提交建设结果：现场已判定不具备条件，先由平台恢复建设再动工
  if (p.hold && p.hold.active) {
    throw R.fail('ON_HOLD', '站点已挂起（' + p.hold.reason + '），请先在平台端恢复建设后再提交');
  }

  const photos = (input.photos || []).map(x => ({
    cat: x.cat || 'build', label: x.label || '', time: x.time || x.shotAtText || now(),
    place: x.place || x.placeText || p.address, tint: x.tint || '', url: x.url || ''
  }));
  const buildCats = new Set(photos.filter(x => x.cat === 'build').map(x => x.label));
  const need = ['柜位', '供电', '现场'];
  const missing = need.filter(n => ![...buildCats].some(l => l.includes(n)));
  if (photos.filter(x => x.cat === 'build').length < 3 || missing.length) {
    throw R.fail('INCOMPLETE', '完工照片需柜位/供电/现场三类齐备' + (missing.length ? '，缺：' + missing.join('、') : ''));
  }

  // 电表读数：现场并网后的首读，不填不阻断（老版本客户端没有这个字段），填了必须是数
  let meterReading = null;
  if (input.meterReading !== undefined && input.meterReading !== null && String(input.meterReading).trim() !== '') {
    meterReading = Number(input.meterReading);
    if (!Number.isFinite(meterReading) || meterReading < 0) {
      throw R.fail('INVALID', '电表度数必须为不小于 0 的数字（单位 kWh）');
    }
  }
  const deviceCount = Number(input.deviceCount);
  // 完工实际用料：现场拍了照片、写了备注，还要记下「实际用了多少线、浇了几个基座」——
  // 这三项是验收比对与后续结算的依据，跟上报时的计划值分开存
  const spec = parseBuildSpec(input);
  const buildInfo = {
    at: now(), by: user.name,
    cable: spec.cable, cableLen: spec.cableLen, baseCount: spec.baseCount,
    meterReading, meterNo: String(input.meterNo || '').trim(),
    deviceCount: Number.isFinite(deviceCount) && deviceCount > 0 ? deviceCount : null,
    deviceNos: String(input.deviceNos || '').trim(),
    note: String(input.note || '').trim()
  };

  p.photos.push(...photos);
  p.stage = '验收';
  p.hold = p.hold ? Object.assign({}, p.hold, { active: false, closedAt: now() }) : undefined;
  p.buildInfo = buildInfo;
  // 重新提交 = 重新排队待验收，上一轮的合格结论失效（否则会被 ALREADY 拦住无法再判）
  p.acceptedAt = '';
  p.acceptedBy = '';
  p.acceptedRound = 0;
  p.updatedAt = now();
  p.logs.push({
    at: now(),
    text: '完工照片上传（柜位 / 供电 / 现场齐备）' +
      (spec.cable ? '，实际用料 ' + spec.cable + (spec.cableLen ? ' ' + spec.cableLen + ' 米' : '') : '') +
      (spec.baseCount != null ? '，基座 ' + spec.baseCount + ' 个' : '') + '，转入待验收',
    source: source || '小程序'
  });

  const task = (d.tasks || []).filter(t => t.pointId === p.id).pop();
  if (task) task.status = '待验收';

  d.builds[p.id] = Object.assign(d.builds[p.id] || {}, {
    pointId: p.id, finished: now().slice(0, 10), submittedAt: now(),
    photos: photos.length, powerOk: input.powerOk !== false, note: buildInfo.note,
    cable: buildInfo.cable, cableLen: buildInfo.cableLen, baseCount: buildInfo.baseCount,
    meterReading: buildInfo.meterReading, meterNo: buildInfo.meterNo,
    deviceCount: buildInfo.deviceCount, deviceNos: buildInfo.deviceNos, by: user.name
  });

  pushLog(user, '提交建设完工资料：' + p.code, p.id, source);
  pushMessage('验收提醒', '建设完工待验收：' + p.name, '我方验收岗', 'point', p.id,
    '三类完工照片已上传' + (meterReading !== null ? '，电表首读 ' + meterReading + ' kWh' : '') + '。');
  save();
  return p;
}


/**
 * 挂起站点（小程序现场）：现场实际条件无法满足建设方案时，先不建设。
 * 只允许「建设中、且尚未提交建设结果」的站点挂起；点名原因必须从字典里选，
 * 说明必填——运营在 PC 端要凭这两项判断是等条件、改方案还是换点位。
 */
function holdPoint(user, id, input, source) {
  const d = load();
  guard(user, 'build.submit');
  const p = findPoint(id);
  assertRegion(user, p, '该点位');
  if (p.stage !== '建设') throw R.fail('INVALID', '点位当前为「' + p.stage + '」，只有建设中的站点可挂起');
  if (d.builds && d.builds[p.id]) throw R.fail('LOCKED', '建设结果已提交，不能再挂起');
  if (p.hold && p.hold.active) throw R.fail('INVALID', '该站点已处于挂起状态');

  const reason = String(input.reason || '').trim();
  const note = String(input.note || '').trim();
  if (!reason) throw R.fail('INVALID', '请选择现场无法建设的原因');
  if (note.length < 5) throw R.fail('INVALID', '请填写现场情况说明（至少 5 个字），运营据此判断后续处理');

  const shots = (input.photos || []).map(x => ({
    cat: 'build', label: x.label || '挂起佐证',
    time: x.time || x.shotAtText || now(),
    place: x.place || x.placeText || p.address, tint: x.tint || '', url: x.url || ''
  }));
  if (shots.length) p.photos.push(...shots);

  p.hold = {
    active: true, reason, note, at: now(), by: user.name, source: source || '小程序',
    photos: shots.length
  };
  p.updatedAt = now();
  p.logs.push({ at: now(), text: '站点挂起：' + reason + '（' + note + '）', source: source || '小程序' });

  const task = (d.tasks || []).filter(t => t.pointId === p.id).pop();
  if (task) task.status = '已挂起';

  pushLog(user, '挂起站点：' + p.code + '（' + reason + '）', p.id, source);
  pushMessage('建设挂起', '站点挂起待处理：' + p.name, '我方运营', 'point', p.id, reason + '；' + note);
  save();
  return p;
}

/** 恢复建设（平台端）：挂起原因消除后回到施工，任务单同步回「施工中」 */
function resumePoint(user, id, input, source) {
  const d = load();
  guard(user, 'scheme.issue');
  const p = findPoint(id);
  assertRegion(user, p, '该点位');
  if (!p.hold || !p.hold.active) throw R.fail('INVALID', '该站点当前不在挂起状态');
  if (p.stage !== '建设') throw R.fail('INVALID', '点位当前为「' + p.stage + '」，不在建设阶段');

  p.hold = Object.assign({}, p.hold, {
    active: false, closedAt: now(), closedBy: user.name,
    resumeNote: String((input && input.note) || '').trim()
  });
  p.updatedAt = now();
  p.logs.push({
    at: now(),
    text: '恢复建设' + ((input && input.note) ? '：' + input.note : ''),
    source: source || 'PC'
  });

  const task = (d.tasks || []).filter(t => t.pointId === p.id).pop();
  if (task) task.status = '施工中';

  pushLog(user, '恢复建设：' + p.code, p.id, source);
  pushMessage('建设恢复', '站点恢复建设：' + p.name, p.reporter || '合作方现场', 'point', p.id,
    '平台已恢复该站点建设，请按方案继续施工并上传完工资料。');
  save();
  return p;
}

/** 验收现场配合提交（小程序）：只上传现场资料与说明，不判定结论 */
function submitSiteRecord(user, id, input, source) {
  const d = load();
  guard(user, 'build.submit');
  const p = findPoint(id);
  assertRegion(user, p, '该点位');
  if (!['建设', '验收'].includes(p.stage)) {
    throw R.fail('INVALID', '点位当前为「' + p.stage + '」，不在验收环节');
  }
  const photos = (input.photos || []).map(x => ({
    cat: x.cat === 'proof' || x.cat === 'inspect' ? 'build' : (x.cat || 'build'),
    label: x.label || '验收现场',
    time: x.time || x.shotAtText || now(),
    place: x.place || x.placeText || p.address,
    tint: x.tint || '', url: x.url || ''
  }));
  if (!photos.length) throw R.fail('INVALID', '请至少上传 1 张验收现场照片');

  p.photos.push(...photos);
  p.updatedAt = now();
  p.logs.push({
    at: now(),
    text: '现场配合提交（' + user.name + '）：' + (input.note || '验收现场资料') + '；验收结论由我方平台判定',
    source: source || '小程序'
  });
  pushLog(user, '验收现场资料提交：' + p.code, p.id, source);
  pushMessage('验收提醒', '验收现场资料已提交：' + p.name, '我方验收岗', 'point', p.id, input.note || '');
  save();
  return p;
}

/** 验收判定（复验不限次数） */
function judgeAccept(user, id, input, source) {
  const d = load();
  guard(user, 'accept.judge');
  const p = findPoint(id);
  if (p.stage !== '验收' && p.stage !== '建设') throw R.fail('INVALID', '点位当前为「' + p.stage + '」，不在验收环节');
  if (p.hold && p.hold.active) throw R.fail('ON_HOLD', '站点已挂起（' + p.hold.reason + '），不能验收');
  if (!['合格', '不合格'].includes(input.result)) throw R.fail('INVALID', '验收结论只能为「合格」或「不合格」');
  if (!input.items || !String(input.items).trim()) throw R.fail('INVALID', '必须填写验收检查项结论');
  // 合格是一个终态（等站点启用），不是可以反复点的按钮：同一轮再判合格没有意义。
  // 但「判不合格」必须放行 —— 那是验收员点错成合格时唯一的纠错路径。
  if (p.acceptedAt && input.result === '合格') {
    throw R.fail('ALREADY', '第 ' + (p.acceptedRound || 1) + ' 轮已判定合格，请到「启用与租赁」启用站点；如需复验，由现场重新提交建设结果后再判');
  }

  const round = (d.accepts || []).filter(a => a.pointId === p.id).length + 1;
  d.accepts.push({
    id: S.nextId(d, 'accepts'), pointId: p.id, who: user.name, at: now(),
    result: input.result, items: String(input.items).trim(), round
  });

  const prev = p.stage;
  p.stage = input.result === '合格' ? '验收' : '建设';
  // 合格后阶段停在「验收」等启用，必须留一个可判定的落点，否则两端都只能显示「待验收」
  if (input.result === '合格') {
    p.acceptedAt = now();
    p.acceptedBy = user.name;
    p.acceptedRound = round;
  } else {
    p.acceptedAt = '';
    p.acceptedBy = '';
    p.acceptedRound = 0;
  }
  p.updatedAt = now();
  p.logs.push({
    at: now(),
    text: '验收' + (round > 1 ? '复验（第 ' + round + ' 轮）' : '') + '结论：' + input.result +
      '（' + String(input.items).trim() + '）' + (input.result === '不合格' ? '，返回建设态整改' : '，待启用站点'),
    source: source || 'PC'
  });

  const task = (d.tasks || []).filter(t => t.pointId === p.id).pop();
  if (task) task.status = input.result === '合格' ? '已验收' : '待施工';

  pushLog(user, '验收判定：' + p.code + ' → ' + input.result + (round > 1 ? '（第' + round + '轮）' : ''), p.id, source);
  pushMessage('验收结论', '验收结论：' + input.result, p.reporter || '合作方现场', 'point', p.id, String(input.items).trim());
  save();
  return { point: p, round, backToBuild: input.result === '不合格' };
}

/** 再激活：清除「不建设」结论，重走规划（REQ-042），原判定记录保留 */
function reactivatePoint(user, id, source) {
  const d = load();
  guard(user, 'plan.assess');
  const p = findPoint(id);
  if (p.stage === '启用') throw R.fail('LOCKED', '已启用点位不可再激活');
  if (p.planResult !== '不建设') throw R.fail('INVALID', '只有「不建设」结论的点位才需要再激活');

  p.planResult = '';
  p.archive = '';
  p.stage = '规划';
  p.updatedAt = now();
  p.logs.push({ at: now(), text: '再激活：清除不建设结论，重走规划（原判定记录保留）', source: source || 'PC' });
  pushLog(user, '再激活点位：' + p.code, p.id, source);
  save();
  return p;
}

/* ============================ 站点动作 ============================ */

/**
 * 点位是否已验收合格。
 *
 * 两个落点都认：`accepts` 里有一条合格，或点位上带 `acceptedAt`（结案标记）。
 * 只看其中一边会踩到「判定合格了却启不了站」——历史数据里两条通道并不总是同时齐。
 */
function pointAccepted(d, p) {
  if (!p) return false;
  if (p.acceptedAt) return true;
  return (d.accepts || []).some(a => a.pointId === p.id && a.result === '合格');
}

/** 站点编码：ST-<区县码>-<三位序号>，序号只在同一区县内递增 */
function nextStationCode(d, countyId) {
  const prefix = 'ST-' + (String(countyId || '').replace(/^C-/, '') || 'XX') + '-';
  const seq = (d.stations || [])
    .filter(s => String(s.code || '').indexOf(prefix) === 0)
    .reduce((m, s) => Math.max(m, Number(String(s.code).slice(prefix.length).replace(/\D/g, '')) || 0), 0);
  return prefix + String(seq + 1).padStart(3, '0');
}

/**
 * 建站：把已验收合格的点位建成站点，连带建 N 个柜位，可选立即启用。
 *
 * 为什么必须是一个动作，而不是 PC 端先 POST /api/stations 再逐个 POST /api/cabinets：
 * 站点与点位一对一，分几次请求时中途失败就会留下「有站点没柜位」或「站点挂错点位」，
 * 而启用页只认站点表 —— 现场看到的结果就是「验收合格了，启用页一条数据都没有」
 * （2026-12-02 真实发生：7 个点位全合格，stations 仍是 0）。
 */
function createStationForPoint(user, pointId, input, source) {
  const d = load();
  guard(user, 'station.activate');

  const p = d.points.find(x => x.id === pointId);
  if (!p) throw R.fail('NO_POINT', '点位不存在：' + pointId);
  if (!pointAccepted(d, p)) throw R.fail('NOT_ACCEPTED', '点位未通过验收，不能建站');
  const dup = (d.stations || []).find(s => s.pointId === p.id);
  if (dup) throw R.fail('ALREADY', '该点位已有站点：' + dup.code + '，请直接启用');

  const paramN = (d.params || []).find(x => x.key === 'N');
  const defN = paramN && Number(paramN.value) > 0 ? Number(paramN.value) : 2;
  const N = Math.max(1, Math.min(20, Number(input && input.N) || defN));
  const activate = !!(input && input.activate);

  const st = {
    id: S.nextId(d, 'stations'),
    code: nextStationCode(d, p.countyId),
    name: p.name,
    pointId: p.id,
    countyId: p.countyId,
    partnerId: p.partnerId,
    address: p.address || '',
    lng: p.lng,
    lat: p.lat,
    N,
    state: activate ? '已启用' : '未启用',
    openedAt: activate ? now().slice(0, 10) : '',
    rentable: activate ? N : 0
  };
  const errs = S.validate('stations', st, d);
  if (errs.length) throw R.fail('INVALID', errs.join('；'));

  // 先算好全部柜位再一次性落库：中途抛错不会留下半个站点。
  // 校验柜位时用一个「已含本站点」的只读视图——真实数据此刻还没动，
  // 校验失败也不会在内存里留下半个站点（load() 返回的是进程内同一对象）。
  const probe = Object.assign({}, d, { stations: d.stations.concat([st]) });
  const cabs = [];
  let seq = (d.cabinets || []).reduce((m, c) => Math.max(m, Number(String(c.id).replace(/\D/g, '')) || 0), 0);
  for (let i = 1; i <= N; i++) {
    seq += 1;
    cabs.push({
      id: 'CB' + String(seq).padStart(2, '0'),
      code: st.code + '-C' + i,
      stationId: st.id,
      state: activate ? '可租赁' : '未启用',
      tenantId: '', contractId: ''
    });
  }
  cabs.forEach(c => {
    const ce = S.validate('cabinets', c, probe);
    if (ce.length) throw R.fail('INVALID', ce.join('；'));
  });

  d.stations.push(st);
  d.cabinets.push(...cabs);

  p.stationId = st.id;
  if (activate) p.stage = '启用';
  p.updatedAt = now();
  p.logs.push({
    at: now(),
    text: (activate ? '验收合格，建成站点并启用' : '验收合格，建成站点待启用') + '（' + st.code + '，N=' + N + '）',
    source: source || 'PC'
  });

  pushLog(user, (activate ? '建站并启用：' : '建站：') + st.name + '（' + st.code + '，N=' + N + '）', st.id, source);
  if (activate) {
    pushMessage('站点启用', st.name + ' 已启用', p.reporter || '合作方现场', 'station', st.id, N + ' 个柜位已转为可租赁。');
  }
  save();
  return { station: st, cabinets: cabs, activated: activate, point: p };
}

/** 启用站点：柜位未启用 → 可租赁，点位阶段 → 启用 */
function activateStation(user, id, source) {
  const d = load();
  guard(user, 'station.activate');
  const st = findStation(id);
  if (st.state === '已启用') throw R.fail('ALREADY', '站点已启用');

  const p = d.points.find(x => x.id === st.pointId);
  if (!p) throw R.fail('INVALID', '站点未绑定点位，无法启用');
  if (!pointAccepted(d, p)) throw R.fail('NOT_ACCEPTED', '点位未通过验收，不允许启用站点');

  st.state = '已启用';
  st.openedAt = now().slice(0, 10);
  const cabs = d.cabinets.filter(c => c.stationId === st.id);
  cabs.forEach(c => { if (c.state === '未启用') c.state = '可租赁'; });
  st.rentable = cabs.filter(c => c.state !== '未启用' && c.state !== '停用').length;

  p.stage = '启用';
  p.stationId = st.id;
  p.updatedAt = now();
  p.logs.push({ at: now(), text: '验收合格，站点启用，柜位进入可租赁', source: source || 'PC' });

  pushLog(user, '启用站点：' + st.name + '（' + cabs.length + ' 柜位转可租赁）', st.id, source);
  pushMessage('站点启用', st.name + ' 已启用', p.reporter || '合作方现场', 'station', st.id, cabs.length + ' 个柜位已转为可租赁。');
  save();
  return { station: st, cabinets: cabs.length };
}

/**
 * 调整站点柜位数量（落柜数 N）
 *
 * 站点的柜位总数（N）建站后并非一成不变：现场加装 / 撤柜都要能改，
 * 而且改 N 不能只改数字——「柜位明细」里得有对应的柜位记录，否则
 * 台账、空置成本与租赁合同算的是两套数。
 *
 * 规则：
 *   - 增：按现有最大柜位序号继续补柜位；已启用站点补的柜位直接「可租赁」，未启用站点补「未启用」；
 *   - 减：只移除空闲柜位（可租赁 / 未启用），从序号最大的开始移除；
 *     已租、带租户/合同或存在生效中合同的柜位不能移除，减到低于在租数直接拒绝；
 *   - 同步 station.N 与 station.rentable，写操作日志与点位轨迹。
 */
function adjustStationN(user, id, input, source) {
  const d = load();
  guard(user, 'station.activate');
  const st = findStation(id);
  assertRegion(user, st, '站点');

  const N = Number(input && input.N);
  if (!Number.isInteger(N) || N < 1 || N > 20) throw R.fail('INVALID', '柜位数量请填 1–20 的整数');

  const cabs = d.cabinets.filter(c => c.stationId === st.id);
  const cur = cabs.length;
  const beforeN = Number(st.N) || 0;
  if (N === cur && beforeN === N) return { station: st, cabinets: cabs, added: 0, removed: 0, changed: false };

  // 在租 / 占用：已租、挂了租户或合同、或仍有生效中合同引用的柜位都不能被移除
  const activeCt = new Set((d.contracts || []).filter(ct => ct.status === '生效中').map(ct => ct.cabinetId));
  const locked = cabs.filter(c => c.state === '已租' || !!c.tenantId || !!c.contractId || activeCt.has(c.id));
  const removable = cabs.filter(c => locked.indexOf(c) === -1);

  const toRemove = Math.max(0, cur - N);
  const toAdd = Math.max(0, N - cur);

  if (toRemove > removable.length) {
    const minN = cur - removable.length;
    throw R.fail('IN_USE',
      '还有 ' + locked.length + ' 个已租 / 占用柜位不能移除，柜位数量最多只能减到 ' + minN + ' 个（当前 ' + cur + ' 个）');
  }

  // 减少：从柜位序号最大的空闲柜位开始移除
  const seqOf = c => Number((/-C(\d+)$/.exec(String(c.code || '')) || [])[1]) || 0;
  const rmIds = removable.slice().sort((a, b) => seqOf(b) - seqOf(a)).slice(0, toRemove).map(c => c.id);
  const rmSet = new Set(rmIds);
  const remaining = d.cabinets.filter(c => !rmSet.has(c.id));

  // 增加：接在剩余柜位的最大序号之后补，编码全局唯一（避开手工加过的非常规编码）
  const addCabs = [];
  if (toAdd > 0) {
    const usedCodes = new Set(remaining.map(c => c.code));
    let maxSeq = remaining
      .filter(c => c.stationId === st.id)
      .reduce((m, c) => Math.max(m, seqOf(c)), 0);
    let cbSeq = (d.cabinets || []).reduce((m, c) => Math.max(m, Number(String(c.id).replace(/\D/g, '')) || 0), 0);
    const newState = st.state === '已启用' ? '可租赁' : (st.state === '已停用' ? '停用' : '未启用');
    for (let i = 0; i < toAdd; i++) {
      let code;
      do { maxSeq += 1; code = st.code + '-C' + maxSeq; } while (usedCodes.has(code));
      usedCodes.add(code);
      cbSeq += 1;
      addCabs.push({
        id: 'CB' + String(cbSeq).padStart(2, '0'),
        code,
        stationId: st.id,
        state: newState,
        tenantId: '',
        contractId: ''
      });
    }
    const probe = Object.assign({}, d, { cabinets: remaining.concat(addCabs) });
    addCabs.forEach(c => {
      const ce = S.validate('cabinets', c, probe);
      if (ce.length) throw R.fail('INVALID', ce.join('；'));
    });
  }

  // 先全算好再落库：校验失败不会留下半个调整
  for (let i = d.cabinets.length - 1; i >= 0; i--) {
    if (rmSet.has(d.cabinets[i].id)) d.cabinets.splice(i, 1);
  }
  d.cabinets.push(...addCabs);

  st.N = N;
  const after = d.cabinets.filter(c => c.stationId === st.id);
  st.rentable = after.filter(c => c.state !== '未启用' && c.state !== '停用').length;

  const p = d.points.find(x => x.id === st.pointId);
  if (p) {
    p.updatedAt = now();
    if (!Array.isArray(p.logs)) p.logs = [];
    p.logs.push({
      at: now(),
      text: '调整柜位数量：' + beforeN + ' → ' + N + '（' + st.code + '，柜位 ' + cur + ' → ' + after.length +
        (toAdd ? '，新增 ' + toAdd + ' 个' : '') + (toRemove ? '，移除 ' + toRemove + ' 个' : '') + '）',
      source: source || 'PC'
    });
  }
  pushLog(user, '调整柜位数量：' + st.name + '（' + st.code + '）' + beforeN + ' → ' + N +
    (toAdd ? '，新增 ' + toAdd + ' 个' : '') + (toRemove ? '，移除 ' + toRemove + ' 个' : ''), st.id, source);
  save();
  return { station: st, cabinets: after, added: toAdd, removed: toRemove, changed: true };
}

/* ============================ 工单动作 ============================ */

function dispatchOrder(user, id, input, source) {
  const d = load();
  guard(user, 'workorder.dispatch');
  const o = findOrder(id);
  if (o.status !== '待派单') throw R.fail('INVALID', '只有「待派单」工单可派单，当前为「' + o.status + '」');
  if (!input.assignee || !String(input.assignee).trim()) throw R.fail('INVALID', '必须选择处理人');

  o.assignee = String(input.assignee).trim();
  o.status = '处理中';
  pushLog(user, '派单：' + o.id + ' → ' + o.assignee, o.id, source);
  pushMessage('派单', '新工单：' + (o.title || o.desc), o.assignee, 'workorder', o.id, '请尽快处理并上传凭证回单。');
  save();
  return o;
}

function acceptOrder(user, id, source) {
  const d = load();
  const o = findOrder(id);
  if (o.status !== '待派单') throw R.fail('INVALID', '工单当前为「' + o.status + '」，不可接单');
  o.assignee = o.assignee || user.name;
  o.status = '处理中';
  pushLog(user, '接单：' + o.id, o.id, source);
  save();
  return o;
}

function submitOrder(user, id, input, source) {
  const d = load();
  guard(user, 'workorder.handle');
  const o = findOrder(id);
  if (o.status !== '处理中') throw R.fail('INVALID', '只有「处理中」工单可回单，当前为「' + o.status + '」');
  if (!input.result || !String(input.result).trim()) throw R.fail('INVALID', '必须填写处理结果');
  const proof = Number(input.proof) || ((input.photos || []).length);
  if (!proof) throw R.fail('INVALID', '必须上传至少 1 张处理凭证');

  o.result = String(input.result).trim();
  o.proof = proof;
  o.status = '已回单';
  if (input.parts) o.parts = input.parts;
  if (input.photos) o.photos = (o.photos || []).concat(input.photos);

  pushLog(user, '工单回单：' + o.id, o.id, source);
  save();
  return o;
}

function closeOrder(user, id, source) {
  const d = load();
  guard(user, 'workorder.dispatch');
  const o = findOrder(id);
  if (o.status === '已闭环') throw R.fail('ALREADY', '工单已闭环');
  if (!R.closable(o)) throw R.fail('NO_PROOF', '缺处理结果或凭证，不能闭环');
  o.status = '已闭环';
  o.closedAt = now();
  pushLog(user, '工单闭环：' + o.id, o.id, source);
  save();
  return o;
}

/* ============================ 巡检 / 报修 ============================ */

function submitInspection(user, input, source) {
  const d = load();
  guard(user, 'inspect.submit');
  const st = findStation(input.stationId);
  const items = (input.items || []).map(x => ({
    key: x.key, name: x.name, result: x.result, note: x.note || ''
  }));
  if (!items.length) throw R.fail('INVALID', '巡检项不能为空');

  const abn = items.filter(x => x.result === '异常');
  if (abn.length && !input.abnormal) throw R.fail('INVALID', '存在异常项必须填写异常说明');

  const rec = {
    id: S.nextId(d, 'inspections'),
    stationId: st.id, period: input.period || now().slice(0, 7),
    who: user.name, at: now(), items, itemCount: items.length,
    abnormal: input.abnormal || '', abnormalCount: abn.length,
    result: abn.length ? '异常' : '正常',
    photos: input.photos || []
  };
  d.inspections.unshift(rec);

  // 异常项自动生成工单线索
  let order = null;
  if (abn.length) {
    const ids = d.orders.map(o => Number(String(o.id).split('-').pop()) || 0);
    order = {
      id: 'WO-2026-' + String(Math.max(100, ...ids) + 1).padStart(4, '0'),
      code: 'GD-' + now().replace(/\D/g, '').slice(0, 8) + '-' + String(d.orders.length + 1).padStart(3, '0'),
      stationId: st.id, cabinetId: '', type: '巡检异常',
      title: abn[0].name + ' 异常', desc: input.abnormal,
      source: '月巡检异常', createdAt: now(), level: '一般', assignee: '',
      status: '待派单', sla: R.param(d, 'slaHour'), closedAt: '', proof: 0,
      parts: '—', result: '', photos: []
    };
    d.orders.unshift(order);
    pushMessage('派单', '巡检异常已生成工单：' + order.id, '我方运维组', 'workorder', order.id, input.abnormal);
  }

  pushLog(user, '提交巡检：' + st.name + '（' + rec.result + '）', st.id, source);
  save();
  return { inspection: rec, order };
}

/** 租户报修（小程序租户端） */
function submitRepair(user, input, source) {
  const d = load();
  const st = findStation(input.stationId);
  if (!input.desc || !String(input.desc).trim()) throw R.fail('INVALID', '请填写故障描述');

  const ids = d.orders.map(o => Number(String(o.id).split('-').pop()) || 0);
  const order = {
    id: 'WO-2026-' + String(Math.max(100, ...ids) + 1).padStart(4, '0'),
    code: 'GD-' + now().replace(/\D/g, '').slice(0, 8) + '-' + String(d.orders.length + 1).padStart(3, '0'),
    stationId: st.id, cabinetId: input.cabinetId || '',
    type: input.type || '柜体故障', title: (input.title || '租户报修'),
    desc: String(input.desc).trim(), source: '租户直报',
    createdAt: now(), level: input.level || '一般', assignee: '',
    status: '待派单', sla: R.param(d, 'slaHour'), closedAt: '', proof: 0,
    parts: '—', result: '',
    photos: (input.photos || []).map(x => ({
      cat: 'other', label: x.label || '报修照片', time: x.time || x.shotAtText || now(),
      place: x.place || x.placeText || st.address, tint: '', url: x.url || ''
    }))
  };
  d.orders.unshift(order);

  pushLog(user, '租户报修：' + order.id + ' ' + order.desc, order.id, source);
  pushMessage('派单', '租户报修待派单：' + order.id, '我方运维组', 'workorder', order.id, order.desc);
  save();
  return order;
}

/* ============================ 合作方与人员（F-001 / 合作方模块） ============================ */

const countyNames = (d, ids) => ids.map(id => ((d.counties || []).find(c => c.id === id) || {}).name).filter(Boolean);

/**
 * 新建合作方：一个区县唯一合作方（REQ-043），并同步开通「合作方管理员」账号。
 * 建档与开通必须一次完成——没有管理员的合作方无法自助管理本区域与本主体人员。
 */
function createPartner(user, input) {
  const d = load();
  guard(user, 'partner.manage');

  const errs = R.validateNewPartner(d, input);
  if (errs.length) throw R.fail('INVALID', errs.join('；'));

  const ids = (Array.isArray(input.countyIds) && input.countyIds.length
    ? input.countyIds.slice() : [input.countyId]).filter(Boolean);
  if (!ids.length) throw R.fail('INVALID', '至少选择一个管辖区域（区县）');

  const pid = S.nextId(d, 'partners');       // PA-03
  const adminId = S.nextId(d, 'users');      // U10
  const names = countyNames(d, ids);

  const partner = {
    id: pid,
    short: String(input.short).trim(),
    name: String(input.name).trim(),
    countyId: ids[0],
    countyIds: ids,
    contact: String(input.adminName || input.contact || '').trim(),
    phone: String(input.adminPhone || input.phone || '').trim(),
    scope: input.scope || (names.join('、') + '全域（换电柜场地 / 供电）'),
    // 平台最高方（总部主体）：人员自动全域可见，不需要逐个配数据区域
    isPlatform: !!input.isPlatform,
    adminUserId: adminId,
    status: input.status || '合作中',
    since: input.since || now().slice(0, 10),
    createdAt: now(),
    createdBy: user.id
  };
  const admin = {
    id: adminId,
    name: String(input.adminName).trim(),
    role: 'partner_admin',
    partnerRole: 'admin',
    partnerId: pid,
    tenantId: '',
    title: '负责人',
    stationIds: [],                 // 空 = 本合作方全部站点
    status: '启用',
    scope: '',
    phone: String(input.adminPhone).trim(),
    passwordHash: AUTH.hashPassword(DEFAULT_PASSWORD),
    passwordAt: now(),
    last: '未登录',
    createdAt: now(),
    createdBy: user.id
  };
  // scope 文案由外键生成，避免手写文案与真实范围不一致
  admin.scope = R.scopeText(Object.assign({}, d, { partners: d.partners.concat([partner]) }), admin);

  d.partners.push(partner);
  d.users.push(admin);
  // 区县反查表同步（county.partnerId 是「一区县一合作方」的第二道保险）
  ids.forEach(cid => {
    const c = (d.counties || []).find(x => x.id === cid);
    if (c) c.partnerId = pid;
  });

  pushLog(user, '新建合作方：' + partner.name + '（' + names.join('、') + '），开通管理员 ' + admin.name, pid);
  pushMessage('合作方开通', '合作方账号已开通：' + partner.name,
    admin.name, 'partner', pid,
    '管辖区域：' + names.join('、') + '；管理员可在平台/小程序添加本主体人员并分配负责站点。');

  save();
  return { partner, admin };
}

/**
 * 变更合作方：改名、换区域、终止合作。
 * 终止合作时联动停用该主体全部账号（数据与留痕保留，可重新启用）。
 */
function updatePartner(user, id, patch) {
  const d = load();
  guard(user, 'partner.manage');
  const p = (d.partners || []).find(x => x.id === id);
  if (!p) throw R.fail('NO_PARTNER', '合作方不存在：' + id);

  const next = {
    short: patch.short !== undefined ? String(patch.short).trim() : p.short,
    name: patch.name !== undefined ? String(patch.name).trim() : p.name,
    contact: patch.contact !== undefined ? String(patch.contact).trim() : p.contact,
    phone: patch.phone !== undefined ? String(patch.phone).trim() : p.phone,
    scope: patch.scope !== undefined ? String(patch.scope).trim() : p.scope,
    status: patch.status || p.status,
    since: patch.since || p.since,
    // 平台最高方标记：勾选后该主体下全部人员自动查看全部区域数据（读全域，能做什么仍按角色）
    isPlatform: patch.isPlatform !== undefined ? !!patch.isPlatform : !!p.isPlatform,
    countyIds: Array.isArray(patch.countyIds) && patch.countyIds.length ? patch.countyIds.slice() : (p.countyIds || [p.countyId])
  };
  next.countyId = next.countyIds[0];

  const errs = R.validateNewPartner(d, next, p.id);
  if (errs.length) throw R.fail('INVALID', errs.join('；'));

  Object.assign(p, next);
  (p.countyIds || []).forEach(cid => {
    const c = (d.counties || []).find(x => x.id === cid);
    if (c && !c.partnerId) c.partnerId = p.id;
  });

  let disabled = 0;
  if (p.status === '已终止') {
    // 只停用正常在岗的账号：已删除 / 已停用的保持原状态（删除记录不能借这里被改成停用）
    d.users.filter(u => u.partnerId === p.id && R.isUserActive(u)).forEach(u => {
      u.status = '停用';
      disabled++;
    });
  }
  // 人员范围文案随主体/站点变化重算
  d.users.filter(u => u.partnerId === p.id).forEach(u => { u.scope = R.scopeText(d, u); });

  pushLog(user, '变更合作方：' + p.name + '（' + p.status + '）' +
    (disabled ? '，联动停用 ' + disabled + ' 个账号' : ''), p.id);
  save();
  return { partner: p, disabled };
}

/**
 * 新增合作方人员（合作方管理员自助 / 我方代建）。
 * 只能给本合作方加人；负责站点必须属于本合作方；手机号唯一。
 */
function createPartnerStaff(user, input) {
  const d = load();
  guard(user, 'partner.staff.manage');

  // 目标主体：合作方管理员固定为自己主体，我方管理员可指定
  const partnerId = R.isPartnerUser(user) ? user.partnerId : (input.partnerId || '');
  if (!partnerId) throw R.fail('INVALID', '未指定所属合作方');
  if (R.isPartnerUser(user) && input.partnerId && input.partnerId !== user.partnerId) {
    throw R.fail('FORBIDDEN', '只能为本合作方添加人员，不得跨主体建号');
  }
  const partner = (d.partners || []).find(p => p.id === partnerId);
  if (!partner) throw R.fail('NO_PARTNER', '合作方不存在：' + partnerId);
  if (partner.status !== '合作中') throw R.fail('INVALID', '合作方状态为「' + partner.status + '」，不能新增人员');

  const payload = {
    name: input.name,
    phone: input.phone,
    title: input.title || '选址员',
    // 平台最高方：主体自动全域，不记区域配置
    countyIds: R.isPlatformPartner(partner) ? []
      : (Array.isArray(input.countyIds) ? input.countyIds.filter(Boolean) : []),
    stationIds: Array.isArray(input.stationIds) ? input.stationIds.slice() : []
  };
  const errs = R.validateStaff(d, payload, partner);
  if (errs.length) throw R.fail('INVALID', errs.join('；'));

  const uid = S.nextId(d, 'users');
  const staff = {
    id: uid,
    name: String(payload.name).trim(),
    role: 'partner_staff',
    partnerRole: 'staff',
    partnerId: partner.id,
    tenantId: '',
    title: payload.title,
    countyIds: payload.countyIds,
    stationIds: payload.stationIds,
    status: '启用',
    scope: '',
    phone: String(payload.phone).trim(),
    passwordHash: AUTH.hashPassword(DEFAULT_PASSWORD),
    passwordAt: now(),
    last: '未登录',
    createdAt: now(),
    createdBy: user.id
  };
  staff.scope = R.scopeText(d, staff);
  d.users.push(staff);

  pushLog(user, '新增合作方人员：' + staff.name + '（' + partner.short + ' · ' + staff.title + '）', staff.id);
  pushMessage('人员开通', '合作方人员账号已开通：' + staff.name,
    staff.name, 'user', staff.id,
    '所属合作方：' + partner.name + '；数据范围：' + staff.scope + '。');
  save();
  return staff;
}

/**
 * 变更合作方人员：姓名、手机、岗位、负责站点、启用/停用。
 * 权限：我方全量；合作方管理员仅本主体；本人只能改自己（不能给自己改角色/范围）。
 */
function updatePartnerStaff(user, id, patch) {
  const d = load();
  const target = (d.users || []).find(u => u.id === id);
  if (!target) throw R.fail('NO_USER', '账号不存在：' + id);
  if (!R.canManageUser(d, user, target)) {
    throw R.fail('FORBIDDEN', '无权变更该账号（跨合作方或非本人）', 403);
  }
  const partner = (d.partners || []).find(p => p.id === target.partnerId);
  if (!partner) throw R.fail('INVALID', '该账号未绑定合作方，请走我方账号管理');

  const isSelf = target.id === user.id;
  if (isSelf && R.isUserDeleted(target)) throw R.fail('USER_DELETED', '账号已删除，请联系管理员', 403);
  // 手机号留空 = 不变更（页面只回显掩码，编辑其他字段时不会带号码过来）
  const phoneGiven = patch.phone !== undefined && String(patch.phone == null ? '' : patch.phone).trim() !== '';
  const next = {
    name: patch.name !== undefined ? String(patch.name).trim() : target.name,
    phone: phoneGiven ? String(patch.phone).trim() : target.phone,
    title: patch.title || target.title,
    // 平台最高方：主体自动全域，账号上不保留区域配置
    countyIds: R.isPlatformPartner(partner) ? []
      : (Array.isArray(patch.countyIds) ? patch.countyIds.filter(Boolean) : (target.countyIds || [])),
    stationIds: Array.isArray(patch.stationIds) ? patch.stationIds.slice() : (target.stationIds || []),
    status: patch.status || target.status
  };
  // 本人不能停用自己、也不能给自己扩站点范围（避免自授权）
  if (isSelf && next.status === '停用') throw R.fail('FORBIDDEN', '不能停用自己的账号');
  if (isSelf && JSON.stringify(next.stationIds) !== JSON.stringify(target.stationIds || [])) {
    throw R.fail('FORBIDDEN', '数据范围只能由管理员调整，不能自行扩权', 403);
  }
  if (isSelf && JSON.stringify(next.countyIds) !== JSON.stringify(R.isPlatformPartner(partner) ? [] : (target.countyIds || []))) {
    throw R.fail('FORBIDDEN', '数据区域只能由管理员调整，不能自行扩权', 403);
  }

  const errs = R.validateStaff(d, next, partner, target.id);
  if (errs.length) throw R.fail('INVALID', errs.join('；'));

  const before = target.stationIds ? target.stationIds.slice() : [];
  const beforeCounty = target.countyIds ? target.countyIds.slice() : [];
  Object.assign(target, next);
  target.scope = R.scopeText(d, target);

  const scopeChanged = JSON.stringify(before) !== JSON.stringify(target.stationIds || []);
  const countyChanged = JSON.stringify(beforeCounty) !== JSON.stringify(target.countyIds || []);
  pushLog(user, '变更合作方人员：' + target.name +
    (countyChanged ? '，数据区域 ' +
      ((target.countyIds || []).map(id => ((d.counties || []).find(c => c.id === id) || {}).name || id).join('、') ||
        '本主体全部') : '') +
    (scopeChanged ? '，负责站点 ' + ((target.stationIds || []).length || '全部') : '') +
    (next.status !== '启用' ? '，状态 ' + next.status : ''), target.id);
  save();
  return target;
}

/* ============================ 账号注册与手机号登录 ============================ */
/**
 * 账号的唯一真相在 PC 端：我方管理员在此注册「姓名 + 手机号 + 角色 + 主体 + 范围」，
 * 小程序端不做注册，只用该手机号登录并继承同一套数据范围。
 */

/**
 * 新增账号（我方管理员）。
 * 与合作方管理员建人的区别：这里可以建任意角色（我方 / 合作方 / 租户），
 * 因此必须校验角色与主体自洽，避免出现「合作方角色但没绑合作方」的悬空账号。
 */
function createUser(user, input) {
  const d = load();
  guard(user, 'user.manage');

  const errs = R.validateNewUser(d, input);
  if (errs.length) throw R.fail('INVALID', errs.join('；'));

  // 初始密码：不填则用统一初始密码（管理员可直接告知对方，首次登录后自行修改）
  const initPw = String(input.password || DEFAULT_PASSWORD);
  const pwProblem = AUTH.passwordProblem(initPw);
  if (pwProblem) throw R.fail('INVALID', '初始密码：' + pwProblem);

  const role = input.role;
  const partnerId = R.PARTNER_ROLES.indexOf(role) > -1 ? input.partnerId : '';
  const tenantId = role === 'tenant' ? input.tenantId : '';
  const uid = S.nextId(d, 'users');
  const newPartner = (d.partners || []).find(p => p.id === partnerId);

  const rec = {
    id: uid,
    name: String(input.name).trim(),
    role,
    partnerRole: role === 'partner_admin' ? 'admin' : role === 'partner_staff' ? 'staff' : '',
    partnerId,
    tenantId,
    title: input.title || '',
    // 数据区域：合作方账号可限定只看某几个区域（含下级）；空 = 本主体全部。
    // 平台最高方主体自动全域，账号上不再保留区域配置
    countyIds: R.PARTNER_ROLES.indexOf(role) > -1 && !R.isPlatformPartner(newPartner) && Array.isArray(input.countyIds)
      ? input.countyIds.filter(Boolean) : [],
    stationIds: Array.isArray(input.stationIds) ? input.stationIds.slice() : [],
    status: input.status || '启用',
    scope: '',
    phone: R.normPhone(input.phone),
    username: R.normUsername(input.username),
    passwordHash: AUTH.hashPassword(initPw),
    passwordAt: now(),
    last: '未登录',
    createdAt: now(),
    createdBy: user.id
  };
  rec.scope = R.scopeText(Object.assign({}, d, { users: d.users.concat([rec]) }), rec);
  d.users.push(rec);

  const roleName = ((d.roles || []).find(r => r.id === role) || {}).name || role;
  pushLog(user, '新增账号：' + rec.name + '（' + roleName + ' · ' + R.maskPhone(rec.phone) + '）', rec.id);
  pushMessage('账号开通', '账号已开通，可用手机号登录小程序：' + rec.name,
    rec.name, 'user', rec.id,
    '登录手机号：' + R.maskPhone(rec.phone) + '；角色：' + roleName + '；数据范围：' + rec.scope +
    '。小程序用微信手机号一键登录；PC 端用手机号 + 初始密码（请向管理员索取并尽快修改）。');
  save();
  const out = Object.assign({}, rec);
  delete out.passwordHash;
  out.hasPassword = true;
  return out;
}

/** 把角色映射成合作方内部层级（admin / staff / 空） */
function partnerRoleOf(role) {
  if (role === 'partner_admin') return 'admin';
  if (role === 'partner_staff') return 'staff';
  return '';
}

/**
 * 变更账号（统一入口）。
 * 权限分三档：
 *   我方管理员（user.manage）—— 可改任意账号，含角色、所属主体、范围、状态；
 *   合作方管理员 —— 仅本主体人员的现场字段（姓名/手机/岗位/负责站点/状态），不能改角色与主体；
 *   本人 —— 仅姓名与手机号，且不能停用自己、不能给自己扩站点。
 */
function updateUser(user, id, patch) {
  const d = load();
  const target = (d.users || []).find(u => u.id === id);
  if (!target) throw R.fail('NO_USER', '账号不存在：' + id);
  // 已删除账号冻结：不能再编辑（要改先走恢复）；记录本身保留，供查看与追溯
  if (R.isUserDeleted(target)) throw R.fail('USER_DELETED', '账号已删除，不能再变更；如需继续使用请先恢复', 403);

  const p = patch || {};
  const isOur = R.can(d, user, 'user.manage');
  const isSelf = target.id === user.id;
  const samePartnerAdmin = R.isPartnerAdmin(user) && !!target.partnerId && target.partnerId === user.partnerId;

  if (!isOur && !samePartnerAdmin && !isSelf) {
    throw R.fail('FORBIDDEN', '无权变更该账号（跨主体或非本人）', 403);
  }

  const touchesStructure = ('role' in p) || ('partnerId' in p) || ('tenantId' in p);
  if (isSelf && 'role' in p && p.role !== target.role) {
    throw R.fail('FORBIDDEN', '不能修改自己的角色（避免把自己锁在门外）', 403);
  }
  if (!isOur && touchesStructure) {
    throw R.fail('FORBIDDEN', '角色与所属主体只能由我方管理员调整', 403);
  }

  // 手机号是登录凭据，页面只回显掩码。留空表示「不变更」——不能把空串当成
  // 「把号码清空」，否则编辑姓名时手一抖保存就把账号的登录凭据废了。
  const phoneGiven = 'phone' in p && String(p.phone == null ? '' : p.phone).trim() !== '';
  const next = {
    name: 'name' in p ? String(p.name || '').trim() : target.name,
    phone: phoneGiven ? R.normPhone(p.phone) : target.phone,
    title: 'title' in p ? (p.title || '') : target.title,
    username: 'username' in p && isOur ? R.normUsername(p.username) : (target.username || ''),
    countyIds: Array.isArray(p.countyIds) ? p.countyIds.filter(Boolean) : (target.countyIds || []),
    stationIds: Array.isArray(p.stationIds) ? p.stationIds.slice() : (target.stationIds || []),
    status: p.status || target.status,
    role: target.role,
    partnerId: target.partnerId || '',
    tenantId: target.tenantId || ''
  };
  if (isOur) {
    // 用户名是登录标识，只允许我方管理员改（本人不能给自己换登录名）
    if ('username' in p) next.username = R.normUsername(p.username);
    if ('role' in p) next.role = p.role;
    if ('partnerId' in p) next.partnerId = p.partnerId || '';
    if ('tenantId' in p) next.tenantId = p.tenantId || '';
    // 换主体时区域不能跟着走：旧主体的区域对新主体毫无意义，
    // 不清理就会变成「区域不属于该合作方」的脏绑定（前端也拿不到对应选项）
    if (next.partnerId !== (target.partnerId || '') && !('countyIds' in p)) next.countyIds = [];
    // 角色变了就重算主体归属，避免留下悬空绑定
    if (next.role !== target.role) {
      if (R.PARTNER_ROLES.indexOf(next.role) === -1) {
        next.partnerId = '';
        next.countyIds = [];
        next.stationIds = [];        // 非合作方角色不再有「负责站点」概念
        next.title = '';
      }
      if (next.role !== 'tenant') next.tenantId = '';
    }
  }
  if (R.PARTNER_ROLES.indexOf(next.role) === -1) next.countyIds = [];

  if (isSelf && next.status === '停用') throw R.fail('FORBIDDEN', '不能停用自己的账号');
  if (isSelf && !isOur && JSON.stringify(next.stationIds) !== JSON.stringify(target.stationIds || [])) {
    throw R.fail('FORBIDDEN', '数据范围只能由管理员调整，不能自行扩权', 403);
  }
  if (isSelf && !isOur && JSON.stringify(next.countyIds) !== JSON.stringify(target.countyIds || [])) {
    throw R.fail('FORBIDDEN', '数据区域只能由管理员调整，不能自行扩权', 403);
  }

  // 结构变化走完整校验，纯资料变更走增量校验
  const errs = next.role !== target.role || next.partnerId !== (target.partnerId || '')
    ? R.validateNewUser(d, next, target.id)
    : R.validateUserPatch(d, Object.assign({}, target, { partnerId: next.partnerId }), p, target.id);
  if (errs.length) throw R.fail('INVALID', errs.join('；'));

  // 合作方主体状态校验：已终止不能再启用或加人
  if (R.PARTNER_ROLES.indexOf(next.role) > -1) {
    const partner = (d.partners || []).find(x => x.id === next.partnerId);
    if (!partner) throw R.fail('INVALID', '所属合作方不存在：' + next.partnerId);
    if (partner.status === '已终止' && (next.status === '启用' || next.role !== target.role)) {
      throw R.fail('INVALID', '合作方已终止合作，不能启用或变更该账号');
    }
    // 平台最高方：主体本身自动全域，账号上不再保留区域配置（选了也不生效，留着只会误导）
    if (R.isPlatformPartner(partner)) next.countyIds = [];
  }

  const before = {
    role: target.role, partnerId: target.partnerId || '', status: target.status,
    username: target.username || '',
    countyIds: (target.countyIds || []).slice(),
    stationIds: (target.stationIds || []).slice()
  };
  Object.assign(target, {
    name: next.name, phone: next.phone, title: next.title, username: next.username,
    countyIds: next.countyIds, stationIds: next.stationIds, status: next.status,
    role: next.role, partnerId: next.partnerId, tenantId: next.tenantId,
    partnerRole: partnerRoleOf(next.role)
  });
  target.scope = R.scopeText(d, target);

  const bits = [];
  if (before.role !== target.role) bits.push('角色改为 ' + ((d.roles || []).find(r => r.id === target.role) || {}).name);
  if (before.partnerId !== (target.partnerId || '')) bits.push('主体改为 ' + (target.partnerId || '我方'));
  if (JSON.stringify(before.countyIds) !== JSON.stringify(target.countyIds || [])) {
    const names = (target.countyIds || []).map(id => ((d.counties || []).find(c => c.id === id) || {}).name || id);
    bits.push('数据区域 ' + (names.length ? names.join('、') : '本主体全部'));
  }
  if (JSON.stringify(before.stationIds) !== JSON.stringify(target.stationIds || [])) {
    bits.push('负责站点 ' + ((target.stationIds || []).length || '全部'));
  }
  if (before.status !== target.status) bits.push('状态 ' + target.status);
  if ((before.username || '') !== (target.username || '')) bits.push('用户名 ' + (target.username || '（清空）'));
  pushLog(user, '变更账号：' + target.name + (bits.length ? '，' + bits.join('，') : ''), target.id);
  save();
  return target;
}

/* ---------- 账号软删除 / 恢复（2026-12-30） ---------- */
/**
 * 删除账号：软删除——打 deleted 标记、状态改「已删除」，记录与历史业务数据全部保留。
 * 删除后不能登录、不能调接口、不能再编辑；手机号仍保留占用（避免新账号与旧记录串号），
 * 需要继续使用走 restoreUser 恢复。仅我方平台管理员（user.manage）可删；
 * 不能删自己，也不能删掉最后一个启用的平台管理员。
 */
function deleteUser(user, id) {
  const d = load();
  guard(user, 'user.manage');
  const target = (d.users || []).find(u => u.id === id);
  if (!target) throw R.fail('NO_USER', '账号不存在：' + id, 404);
  if (R.isUserDeleted(target)) throw R.fail('ALREADY_DELETED', '账号已删除，无需重复操作');
  if (target.id === user.id) throw R.fail('FORBIDDEN', '不能删除自己的账号', 403);
  if (target.role === 'admin') {
    const others = (d.users || []).filter(u => u.role === 'admin' && u.id !== target.id && R.isUserActive(u));
    if (!others.length) throw R.fail('FORBIDDEN', '至少保留一个启用的平台管理员，不能删除最后一个', 403);
  }
  target.deleted = true;
  target.deletedAt = now();
  target.deletedBy = user.id;
  target.status = '已删除';        // 状态同步改掉：列表一眼可见，登录与鉴权都拒绝
  target.scope = R.scopeText(d, target);
  pushLog(user, '删除账号：' + target.name + '（已打删除标识，历史数据保留）', target.id);
  save();
  return target;
}

/** 恢复已删除账号：去掉删除标记，状态先置「停用」，确认无误后再人工启用（不会一恢复就能登录） */
function restoreUser(user, id) {
  const d = load();
  guard(user, 'user.manage');
  const target = (d.users || []).find(u => u.id === id);
  if (!target) throw R.fail('NO_USER', '账号不存在：' + id, 404);
  if (!R.isUserDeleted(target)) throw R.fail('NOT_DELETED', '账号未删除，无需恢复');
  target.deleted = false;
  target.deletedAt = '';
  target.deletedBy = '';
  target.status = '停用';
  target.scope = R.scopeText(d, target);
  pushLog(user, '恢复账号：' + target.name + '（已取消删除标识，状态置为停用，确认后再启用）', target.id);
  save();
  return target;
}

/* ---------- 手机号登录 ---------- */

// 验证码：演示环境不接短信服务商，生成后直接回给前端显示在页面上；
// 接入短信后只需把 demoCode 下发关掉、改为调用服务商发送，登录校验逻辑不用动。
const LOGIN_CODE = process.env.LOGIN_CODE || '123456';   // 万能码，服务重启后仍可登录
const CODE_TTL = 5 * 60 * 1000;
const MAX_FAILS = 5;
const LOCK_MS = 10 * 60 * 1000;
const codeBox = new Map();   // 手机号 → { code, exp, fails, lockUntil }

/** 申请登录验证码：手机号必须是已注册且启用的账号，否则明确告知「尚未开通」 */
function requestLoginCode(phone) {
  const d = load();
  const p = R.normPhone(phone);
  if (!R.isPhone(p)) throw R.fail('INVALID', '请输入 11 位手机号');
  const u = R.userByPhone(d, p);
  if (!u) throw R.fail('NO_ACCOUNT', '该手机号尚未开通账号，请联系管理员在平台侧注册', 404);
  assertAccountUsable(u);

  const box = codeBox.get(p) || { fails: 0, lockUntil: 0 };
  if (box.lockUntil && Date.now() < box.lockUntil) {
    const min = Math.ceil((box.lockUntil - Date.now()) / 60000);
    throw R.fail('LOCKED', '验证码错误次数过多，请 ' + min + ' 分钟后再试', 429);
  }
  const code = String(Math.floor(100000 + Math.random() * 900000));
  codeBox.set(p, { code, exp: Date.now() + CODE_TTL, fails: 0, lockUntil: 0 });
  return {
    phone: R.maskPhone(p),
    ttl: Math.round(CODE_TTL / 1000),
    demo: true,                 // 未接短信服务商：验证码直接返回，页面明示
    demoCode: code,
    hint: '演示环境不发送短信，验证码已显示在页面上'
  };
}

/**
 * 手机号 + 验证码登录。
 * 返回的 user 是「登录态」而非完整档案：不含完整手机号，含 caps 让前端能按能力隐藏入口
 * （真正的权限仍在服务端每次请求时判定）。
 */
function loginByPhone(phone, code) {
  const d = load();
  const p = R.normPhone(phone);
  if (!R.isPhone(p)) throw R.fail('INVALID', '请输入 11 位手机号');
  const given = String(code == null ? '' : code).trim();
  if (!given) throw R.fail('INVALID', '请输入验证码');

  const u = R.userByPhone(d, p);
  if (!u) throw R.fail('NO_ACCOUNT', '该手机号尚未开通账号，请联系管理员在平台侧注册', 404);
  assertAccountUsable(u);

  const box = codeBox.get(p) || { fails: 0, lockUntil: 0 };
  if (box.lockUntil && Date.now() < box.lockUntil) {
    const min = Math.ceil((box.lockUntil - Date.now()) / 60000);
    throw R.fail('LOCKED', '验证码错误次数过多，请 ' + min + ' 分钟后再试', 429);
  }
  const okMaster = given === LOGIN_CODE;
  const okBox = !!box.code && box.exp > Date.now() && given === box.code;
  if (!okMaster && !okBox) {
    box.fails = (box.fails || 0) + 1;
    if (box.fails >= MAX_FAILS) box.lockUntil = Date.now() + LOCK_MS;
    codeBox.set(p, box);
    const left = Math.max(0, MAX_FAILS - box.fails);
    throw R.fail('BAD_CODE', left ? '验证码不正确，还可尝试 ' + left + ' 次' : '验证码错误次数过多，账号已锁定 10 分钟', 401);
  }
  codeBox.delete(p);
  return issueSession(u, '验证码登录（演示）', '小程序');
}

/**
 * 建立登录态：留痕 + 签发令牌 + 返回前端需要的身份摘要。
 * 三个入口（验证码 / 密码 / 微信手机号）共用这一份，避免返回字段三套漂移。
 */
function issueSession(u, label, source) {
  const d = load();
  const role = (d.roles || []).find(r => r.id === u.role) || { caps: [] };
  const partner = (d.partners || []).find(x => x.id === u.partnerId);
  const tenant = (d.tenants || []).find(x => x.id === u.tenantId);

  u.last = now();
  pushLog(u, label, u.id, source || 'PC');
  save();

  const tok = AUTH.sign(u.id);
  // 小程序端用 counties（区域名）做本地范围判定，必须给「账号实际可见的区域」：
  // 只给主体管辖区域的话，区域受限账号会把自己范围内的点位判成越界而隐藏。
  // 平台最高方：默认全域，与 admin 同口径（counties 空 = 无固定管辖范围，可选全部区域；
  // 小程序上报页据此不锁区域，账号上的区域配置也不生效）
  if (R.isPlatformUser(d, u)) {
    return {
      token: tok.token,
      exp: tok.exp,
      userId: u.id,
      user: {
        id: u.id,
        name: u.name,
        role: u.role,
        partnerRole: u.partnerRole || '',
        partnerId: u.partnerId || '',
        tenantId: u.tenantId || '',
        countyIds: R.userCountyIds(u),
        stationIds: (u.stationIds || []).slice(),
        status: u.status,
        title: u.title || '',
        org: partner ? partner.short || partner.name : '我方',
        isPlatform: true,
        username: u.username || '',
        phone: R.maskPhone(u.phone),
        scope: R.scopeText(d, u) || u.scope || '',
        counties: [],
        caps: role.caps || [],
        last: u.last,
        hasPassword: !!u.passwordHash
      }
    };
  }
  const myCountyIds = R.userScopeCountyIds(d, u);
  const effCountyIds = myCountyIds.length ? myCountyIds
    : (partner ? R.partnerScopeCountyIds(d, partner) : []);
  return {
    token: tok.token,
    exp: tok.exp,
    userId: u.id,
    user: {
      id: u.id,
      name: u.name,
      role: u.role,
      partnerRole: u.partnerRole || '',
      partnerId: u.partnerId || '',
      tenantId: u.tenantId || '',
      countyIds: R.userCountyIds(u),
      stationIds: (u.stationIds || []).slice(),
      status: u.status,
      title: u.title || '',
      // 展示用：所属主体名称（合作方简称 / 租户名 / 我方）
      org: partner ? partner.short || partner.name : tenant ? tenant.name : '我方',
      // 平台最高方（总部主体）标记：小程序/PC 的本地范围判定据此放行全域
      isPlatform: R.isPlatformUser(d, u),
      username: u.username || '',
      phone: R.maskPhone(u.phone),
      scope: R.scopeText(d, u) || u.scope || '',
      counties: effCountyIds.map(id => ((d.counties || []).find(c => c.id === id) || {}).name).filter(Boolean),
      caps: role.caps || [],
      last: u.last,
      hasPassword: !!u.passwordHash
    }
  };
}

/* ---------- PC 端：手机号 + 密码 ---------- */

const pwBox = new Map();   // 手机号 → { fails, lockUntil }

/** 手机号 + 密码登录（PC 端）。连续 5 次错误锁 10 分钟，锁定与验证码通道各自独立 */
function loginByPassword(account, password) {
  const d = load();
  const raw = String(account == null ? '' : account).trim().replace(/\s/g, '');
  if (!raw) throw R.fail('INVALID', '请输入手机号或用户名');
  const pw = String(password == null ? '' : password);
  if (!pw) throw R.fail('INVALID', '请输入密码');

  // 11 位手机号走手机号；其余按用户名（不区分大小写）。
  // 两者共用一套锁定计数，key 前缀区分，避免同名手机号/用户名互相影响。
  const byPhone = R.isPhone(raw);
  if (!byPhone) {
    if (/^\d+$/.test(raw)) throw R.fail('INVALID', '手机号应为 11 位，或改用用户名登录');
    if (!R.isUsername(raw)) throw R.fail('INVALID', '请输入 11 位手机号，或 2–20 位以字母开头的用户名');
  }
  const p = byPhone ? R.normPhone(raw) : 'u:' + raw.toLowerCase();

  const box = pwBox.get(p) || { fails: 0, lockUntil: 0 };
  if (box.lockUntil && Date.now() < box.lockUntil) {
    const min = Math.ceil((box.lockUntil - Date.now()) / 60000);
    throw R.fail('LOCKED', '密码错误次数过多，请 ' + min + ' 分钟后再试', 429);
  }

  const u = byPhone ? R.userByPhone(d, raw) : R.userByUsername(d, raw);
  // 账号不存在与密码错误给同一句提示，避免被拿来探测哪些账号已开通
  if (!u) throw R.fail('BAD_PASSWORD', '账号或密码不正确', 401);
  assertAccountUsable(u);
  if (!u.passwordHash) {
    throw R.fail('NO_PASSWORD', '该账号尚未设置密码，请在「登录 → 忘记密码」由管理员重置', 403);
  }

  if (!AUTH.verifyPassword(pw, u.passwordHash)) {
    box.fails = (box.fails || 0) + 1;
    if (box.fails >= MAX_FAILS) box.lockUntil = Date.now() + LOCK_MS;
    pwBox.set(p, box);
    const left = Math.max(0, MAX_FAILS - box.fails);
    throw R.fail('BAD_PASSWORD', left ? '账号或密码不正确，还可尝试 ' + left + ' 次' : '密码错误次数过多，账号已锁定 10 分钟', 401);
  }
  pwBox.delete(p);
  return issueSession(u, 'PC 端密码登录', 'PC');
}

/**
 * 设置 / 重置密码。
 * 三档：我方管理员（user.manage）可重置任意账号且不需旧密码；
 *       本人改自己需提供旧密码（首次设置除外）；
 *       其他角色无权改他人。
 */
function setPassword(operator, targetId, newPw, oldPw) {
  const d = load();
  const target = (d.users || []).find(u => u.id === targetId);
  if (!target) throw R.fail('NO_USER', '账号不存在：' + targetId, 404);

  const isSelf = operator.id === target.id;
  const isOurs = R.isOurUser(operator) && ((R.roleOf(d, operator) || {}).caps || []).indexOf('*') > -1;
  if (!isSelf && !isOurs) {
    throw R.fail('FORBIDDEN', '无权修改他人密码', 403);
  }
  if (R.isUserDeleted(target)) throw R.fail('USER_DELETED', '账号已删除，不能重置密码；如需继续使用请先恢复', 403);
  const problem = AUTH.passwordProblem(newPw);
  if (problem) throw R.fail('INVALID', problem);

  if (isSelf && target.passwordHash && !isOurs) {
    if (!AUTH.verifyPassword(String(oldPw == null ? '' : oldPw), target.passwordHash)) {
      throw R.fail('BAD_PASSWORD', '原密码不正确', 401);
    }
  }

  target.passwordHash = AUTH.hashPassword(newPw);
  target.passwordAt = now();
  pwBox.delete(R.normPhone(target.phone));
  pushLog(operator, (isSelf ? '修改本人密码' : '重置密码：' + target.name), 'users', 'PC');
  save();
  return { id: target.id, name: target.name, passwordAt: target.passwordAt };
}

/**
 * 小程序：微信手机号一键登录。
 * 手机号由服务端用 code 向微信换取，客户端无法伪造；换到的号必须在平台侧已开通账号。
 */
function loginByWxPhone(phone, source) {
  const d = load();
  const p = R.normPhone(phone);
  if (!R.isPhone(p)) throw R.fail('WX_PHONE_EMPTY', '未能获取微信手机号，请重新授权', 400);
  const u = R.userByPhone(d, p);
  if (!u) throw R.fail('NO_ACCOUNT', '该微信手机号（' + R.maskPhone(p) + '）尚未开通账号，请联系管理员在平台侧注册', 404);
  assertAccountUsable(u);
  return issueSession(u, '微信手机号登录', source || '小程序');
}

/* ---------------- 小程序登录：微信 openid + 手机号匹配 ----------------
   未认证的小程序拿不到手机号（getPhoneNumber errno 102），但 wx.login 换 openid 一直可用。
   所以首次打开时只要填一次管理员在 PC 端登记的手机号：与 users.phone 匹配上即登录，
   同时把这个微信（openid）记到账号上，之后打开即静默登录，不用再填任何东西。
   不再有「6 位绑定码」这一环 —— 绑定是登录的副产物，不需要管理员再做一次操作。 */

/**
 * 小程序登录。
 *   openid 已绑定      → 直接签发令牌（静默登录）
 *   未绑定 + 无手机号  → 回 needPhone，由登录页给输入框
 *   未绑定 + 有手机号  → 按 users.phone 匹配账号，匹配上就地绑定并签发令牌
 */
function loginByOpenid(openid, phone, source) {
  const d = load();
  const id = String(openid == null ? '' : openid).trim();
  if (!id) throw R.fail('WX_OPENID_EMPTY', '未取得微信登录凭证，请重新打开小程序', 400);

  const bound = d.users.find(x => x.wxOpenid && x.wxOpenid === id);
  if (bound) {
    assertAccountUsable(bound);
    return issueSession(bound, '小程序微信登录', source || '小程序');
  }

  const p = R.normPhone(phone);
  if (!p) {
    return {
      needPhone: true,
      openidMasked: R.maskOpenid(id),
      hint: '这个微信还没有绑定账号：请输入管理员为你开通的手机号，完成一次登录后，以后打开小程序就自动进入'
    };
  }
  if (!R.isPhone(p)) throw R.fail('PHONE_INVALID', '手机号格式不对，请填 11 位号码', 400);

  const u = R.userByPhone(d, p);
  if (!u) {
    throw R.fail('NO_ACCOUNT',
      '手机号 ' + R.maskPhone(p) + ' 还没有开通账号，请联系管理员在 PC 端「用户 · 权限 · 日志」注册', 404);
  }
  assertAccountUsable(u);
  // 一个手机号只对一个微信：已被别的微信绑走时不给登，避免两个人互相顶掉
  if (u.wxOpenid && u.wxOpenid !== id) {
    throw R.fail('WX_TAKEN',
      '手机号 ' + R.maskPhone(p) + ' 已绑定另一个微信（' + R.maskOpenid(u.wxOpenid) +
      '）。换手机使用请先在 PC 端「用户 · 权限 · 日志」解绑微信后再登录', 409);
  }

  const firstBind = !u.wxOpenid;
  u.wxOpenid = id;
  u.wxOpenidAt = now();
  const out = issueSession(u, firstBind ? '手机号匹配登录并记下微信' : '手机号匹配登录', source || '小程序');
  out.boundNow = true;
  return out;
}

function unbindOpenid(user, userId) {
  const d = load();
  guard(user, 'user.manage');
  const target = d.users.find(x => x.id === userId);
  if (!target) throw R.fail('NO_USER', '账号不存在：' + userId, 404);
  if (R.isUserDeleted(target)) throw R.fail('USER_DELETED', '账号已删除，不能再变更', 403);
  if (!target.wxOpenid) return { id: target.id, wxBound: false };
  target.wxOpenid = '';
  target.wxOpenidAt = '';
  pushLog(user, '解绑微信', target.id, 'PC');
  save();
  return { id: target.id, wxBound: false };
}

/* ---------------- 区域（区县）管理 ----------------
   区县是四级台账的顶层（区县 → 合作方 → 站点 → 柜位），也是合作方「区域属性」与
   数据范围的第一道边界。归属关系存两处：counties.partnerId 与 partners.countyIds。
   本模块是唯一允许改这两处的入口 —— 必须一次写两边，否则会「看起来改了、实际没改」：
   PC 端合作方页读 countyIds，服务端 scopedPoints / scopedStations 也读 countyIds，
   只改 partnerId 的话数据范围不会变。
*/
function regionOf(db, id) { return (db.counties || []).find(c => c.id === id) || null; }

/** 区域编码：C-01、C-02…（存量 C-XS / C-YH 这类语义码不参与排序，只避让不覆盖） */
function nextCountyId(db) {
  const used = (db.counties || []).map(c => c.id);
  for (let i = 1; i < 1000; i++) {
    const id = 'C-' + String(i).padStart(2, '0');
    if (used.indexOf(id) === -1) return id;
  }
  return 'C-' + Date.now();
}

/** 区域规模：点位 / 站点 / 柜位，全部按 countyId 外键统计，不信任前端传值 */
function regionStats(db, c) {
  const stations = (db.stations || []).filter(s => s.countyId === c.id);
  const stIds = stations.map(s => s.id);
  const cabinets = (db.cabinets || []).filter(cb => stIds.indexOf(cb.stationId) > -1);
  const points = (db.points || []).filter(p => p.countyId === c.id);
  return {
    points: points.length,
    stations: stations.length,
    online: stations.filter(s => s.state === '已启用').length,
    cabinets: cabinets.length,
    rented: cabinets.filter(cb => cb.state === '已租').length
  };
}

/**
 * 含下级的规模：市级区域自己可能一个点位都没有，家底全在区县里。
 * 只统计、不改变归属——上级看得到数量，但这些资产仍归各自合作方。
 */
function regionSubtreeStats(db, c) {
  const ids = R.countySubtree(db, c.id);
  const stations = (db.stations || []).filter(s => ids.indexOf(s.countyId) > -1);
  const stIds = stations.map(s => s.id);
  const cabinets = (db.cabinets || []).filter(cb => stIds.indexOf(cb.stationId) > -1);
  const points = (db.points || []).filter(p => ids.indexOf(p.countyId) > -1);
  return {
    regions: ids.length,
    points: points.length,
    stations: stations.length,
    online: stations.filter(s => s.state === '已启用').length,
    cabinets: cabinets.length,
    rented: cabinets.filter(cb => cb.state === '已租').length
  };
}

function regionView(db, c) {
  const p = c.partnerId ? (db.partners || []).find(x => x.id === c.partnerId) || null : null;
  const parent = c.parentId ? regionOf(db, c.parentId) : null;
  const kids = (db.counties || []).filter(x => (x.parentId || '') === c.id);
  return {
    id: c.id, name: c.name, city: c.city || '',
    // 层级：上级、深度、直接下级。前端据此铺树，不用自己再算一遍
    parentId: c.parentId || '',
    parentName: parent ? parent.name : '',
    level: R.countyDepth(db, c.id),
    childIds: kids.map(k => k.id),
    childCount: kids.length,
    partnerId: c.partnerId || '',
    partnerShort: p ? p.short : '',
    partnerName: p ? p.name : '',
    partnerStatus: p ? p.status : '',
    assigned: !!p,
    stats: regionStats(db, c),
    subtree: regionSubtreeStats(db, c)
  };
}

/**
 * 区域列表：我方全量；合作方看「管辖区域 + 全部下级区域」。
 * 下级区域标 inherited，前端据此标「上级可见」，避免误以为是自己主体的数据。
 */
function listRegions(user) {
  const d = load();
  let rows = d.counties || [];
  let inheritedIds = [];
  // 我方与平台最高方都看全部区域（平台方是总部主体，不受单主体管辖区域限制）
  if (!R.isUniversalUser(d, user)) {
    const p = R.partnerOfUser(d, user);
    const scope = p ? R.partnerScopeCountyIds(d, p) : [];
    const own = p ? R.partnerCountyIds(p) : [];
    inheritedIds = scope.filter(id => own.indexOf(id) === -1);
    rows = rows.filter(c => scope.indexOf(c.id) > -1);
  }
  const list = rows.map(c => Object.assign(regionView(d, c), {
    inherited: inheritedIds.indexOf(c.id) > -1
  }));
  const summary = {
    total: list.length,
    assigned: list.filter(r => r.assigned).length,
    unassigned: list.filter(r => !r.assigned).length,
    inherited: list.filter(r => r.inherited).length,
    points: list.reduce((n, r) => n + r.stats.points, 0),
    stations: list.reduce((n, r) => n + r.stats.stations, 0),
    cabinets: list.reduce((n, r) => n + r.stats.cabinets, 0)
  };
  const partners = R.isOurUser(user)
    ? (d.partners || []).map(p => ({
        id: p.id, short: p.short, name: p.name, status: p.status,
        countyIds: R.partnerCountyIds(p)
      }))
    : [];
  return { list, summary, partners, canManage: R.can(d, user, 'region.manage') };
}

/** 把区域从原合作方摘掉、挂到新合作方；两边同时改，避免归属错位 */
function syncPartnerRegions(d, countyId, pid, inherited) {
  // 下级区域不单独签约：归属永远随上级，因此不进任何合作方的「管辖区域」名单，
  // 只在区域记录上写 partnerId（给 ownerPartnerId / partnerByCounty 用）。
  const c = regionOf(d, countyId);
  const target = (inherited || (c && c.parentId)) ? '' : pid;
  (d.partners || []).forEach(p => {
    const ids = R.partnerCountyIds(p);
    const had = ids.indexOf(countyId) > -1;
    let next = ids;
    if (p.id === target) { if (!had) next = ids.concat([countyId]); else return; }
    else if (had) { next = ids.filter(x => x !== countyId); }
    else return;
    p.countyIds = next;
    p.countyId = next[0] || '';
  });
}

/**
 * 新增 / 修改区域。input = { id?, name, city, partnerId?, moveAssets? }
 * moveAssets：区域内站点与点位仍挂在原合作方时，是否一并划给新合作方（默认不隐式改合同主体）。
 */
function saveRegion(user, input) {
  const d = load();
  guard(user, 'region.manage');

  const id = String(input.id || '').trim();
  const isNew = !id;
  const cur = isNew ? null : regionOf(d, id);
  if (!isNew && !cur) {
    throw R.fail('NOT_FOUND', '区域不存在：' + id + '（页面数据可能已过期，请刷新后重试）', 404);
  }

  // 改名时才需要 name；只改归属的调用可以不带 name，沿用原名
  const name = input.name === undefined || input.name === null
    ? (cur ? cur.name : '')
    : String(input.name).trim();
  const city = String(input.city == null ? (cur ? cur.city : '') : input.city).trim() || '杭州市';

  if (!name) throw R.fail('INVALID', '区域名称必填');
  if (name.length < 2 || name.length > 20) throw R.fail('INVALID', '区域名称需 2–20 个字');
  if ((d.counties || []).some(c => c.name === name && c.id !== id)) {
    throw R.fail('REGION_EXISTS', '区域已存在：' + name, 409);
  }

  const countyId = cur ? cur.id : nextCountyId(d);
  const beforePid = cur ? (cur.partnerId || '') : '';
  const beforeParent = cur ? (cur.parentId || '') : '';
  const oldName = cur ? cur.name : '';
  const oldCity = cur ? (cur.city || '') : '';
  let targetPid = input.partnerId === undefined ? beforePid : String(input.partnerId || '').trim();

  // 上级区域：改它等于改「谁能看到我」，必须先挡住成环与过深，
  // 否则界面会显示成一棵断掉的树，数据范围也会绕圈
  const parentId = input.parentId === undefined
    ? beforeParent : String(input.parentId || '').trim();
  if (parentId) {
    if (parentId === countyId) throw R.fail('INVALID', '上级区域不能是自己');
    const parent = regionOf(d, parentId);
    if (!parent) throw R.fail('INVALID', '上级区域不存在：' + parentId + '（页面数据可能已过期）');
    if (R.countySubtree(d, countyId).indexOf(parentId) > -1) {
      throw R.fail('INVALID', '不能把「' + name + '」挂到自己的下级「' + parent.name + '」下面：会形成环');
    }
    const level = R.countyDepth(d, parentId) + 1;
    const height = R.countyHeight(d, countyId);
    if (level + height - 1 > 5) {
      throw R.fail('INVALID',
        '区域层级最多 5 级（当前这棵树已有 ' + (level + height - 1) + ' 级）：' +
        '请先调整下级，或换一个更靠上的上级区域');
    }
    /* 一棵树只能属于一家合作方（2026-12-08）：
       下级区域的合作方固定等于上级合作方，不允许单独指定。
       否则会出现「湖州区归 A、下面的南浔镇归 B」，A 看得到却管不了、B 又只管一个镇。 */
    const parentPid = parent.partnerId || '';
    if (input.partnerId !== undefined && targetPid !== parentPid) {
      const pn = parentPid ? (((d.partners || []).find(x => x.id === parentPid) || {}).short || parentPid) : '未分配';
      throw R.fail('PARENT_PARTNER_LOCKED',
        '下级区域的合作方必须与上级「' + parent.name + '」一致（' + pn + '），不能单独指定；' +
        '要换主体请先改上级区域', 409);
    }
    targetPid = parentPid;
  }

  const partner = targetPid ? (d.partners || []).find(p => p.id === targetPid) : null;
  if (targetPid && !partner) throw R.fail('NO_PARTNER', '归属合作方不存在：' + targetPid, 400);
  if (partner && partner.status === '已终止') {
    throw R.fail('PARTNER_CLOSED', '合作方「' + partner.short + '」已终止合作，不能再划入区域', 409);
  }

  // 先算「要做哪些改动」，校验通过后才真正落库。
  // load() 返回的是进程内同一份对象：先改后抛会让内存停在半改状态，
  // 之后任何一次无关的 save() 都会把这半改结果写盘（脏数据）。
  const moved = { stations: 0, points: 0, regions: 0 };
  let plan = null;

  if (targetPid !== beforePid) {
    // 整棵树一起走：上级换主体时，下级区域的区域记录与资产都必须跟随，
    // 否则树里会同时出现两家合作方（下级那半截仍挂在旧主体上）
    const affected = R.countySubtree(d, countyId);
    const badSt = (d.stations || []).filter(s => affected.indexOf(s.countyId) > -1 && s.partnerId && s.partnerId !== targetPid);
    const badPt = (d.points || []).filter(p => affected.indexOf(p.countyId) > -1 && p.partnerId && p.partnerId !== targetPid);
    if ((badSt.length || badPt.length) && !input.moveAssets) {
      throw R.fail('REGION_IN_USE',
        '该区域（含下级）下还有 ' + badSt.length + ' 个站点、' + badPt.length + ' 个点位归属原合作方；' +
        '请勾选「同时划转站点与点位」，或先到台账迁移归属', 409);
    }
    if ((badSt.length || badPt.length) && !targetPid) {
      throw R.fail('NEED_PARTNER', '解除归属前请先迁移该区域的站点与点位', 409);
    }

    const oldP = beforePid ? (d.partners || []).find(p => p.id === beforePid) : null;
    if (oldP) {
      const rest = R.partnerCountyIds(oldP).filter(x => affected.indexOf(x) === -1);
      if (!rest.length) {
        throw R.fail('PARTNER_NO_REGION',
          '「' + oldP.short + '」只管辖这一个区域，移出后该合作方将没有任何数据范围；' +
          '请先把其站点迁走，或直接在合作方页终止合作', 409);
      }
    }
    plan = { badSt: badSt, badPt: badPt, affected: affected };
  }

  // 字段校验用副本跑：校验不过时 d 里什么都没变
  const probe = Object.assign({}, cur || { id: countyId },
    { name: name, city: city, partnerId: targetPid, parentId: parentId });
  const probeCounties = cur
    ? (d.counties || []).map(c => (c.id === countyId ? probe : c))
    : (d.counties || []).concat([probe]);
  const errs = S.validate('counties', probe, Object.assign({}, d, { counties: probeCounties }));
  if (errs.length) throw R.fail('INVALID', errs.join('；'));

  // —— 到这里全部校验通过，开始落数据 ——
  if (plan) {
    if (plan.badSt.length || plan.badPt.length) {
      plan.badSt.forEach(st => { st.partnerId = targetPid; });
      plan.badPt.forEach(pt => { pt.partnerId = targetPid; });
      moved.stations = plan.badSt.length;
      moved.points = plan.badPt.length;
    }
    // 下级区域跟着上级走：区域记录的 partnerId 与 partner.countyIds 都要同步，
    // 不然「区域说归新主体、合作方名单里还挂着旧主体」，两边统计会对不上
    plan.affected.forEach(id => {
      if (id !== countyId) {
        const sub = regionOf(d, id);
        if (sub) sub.partnerId = targetPid;
      }
      // 新建区域此时还没进 counties，regionOf 取不到 parentId，所以要显式传「是不是下级」
      syncPartnerRegions(d, id, targetPid, !!parentId || id !== countyId);
    });
    moved.regions = plan.affected.length - 1;
  }

  const rec = cur || probe;
  rec.name = name;
  rec.city = city;
  rec.partnerId = targetPid;
  rec.parentId = parentId;
  if (isNew && d.counties.indexOf(rec) === -1) d.counties.push(rec);

  const bits = [];
  if (isNew) {
    bits.push('新增区域：' + name + '（' + city + '）' + (partner ? ' → ' + partner.short : '，未分配合作方') +
      (parentId ? '，上级 ' + ((regionOf(d, parentId) || {}).name || parentId) : '，顶级区域'));
  } else {
    if (name !== oldName) bits.push('改名 ' + oldName + ' → ' + name);
    if (city !== oldCity) bits.push('城市 ' + (oldCity || '未填') + ' → ' + city);
    if (parentId !== beforeParent) {
      const pn = id => ((regionOf(d, id) || {}).name || '顶级');
      bits.push('上级 ' + pn(beforeParent) + ' → ' + pn(parentId));
    }
    if (targetPid !== beforePid) {
      const oldP2 = beforePid ? (d.partners || []).find(p => p.id === beforePid) : null;
      bits.push('归属 ' + (oldP2 ? oldP2.short : '未分配') + ' → ' + (partner ? partner.short : '未分配'));
      if (moved.regions) bits.push('下级区域 ' + moved.regions + ' 个一并跟随');
      if (moved.stations || moved.points) bits.push('一并划转站点 ' + moved.stations + ' / 点位 ' + moved.points);
    }
    if (!bits.length) bits.push('无字段变化');
  }

  pushLog(user, '区域：' + name + '（' + bits.join('；') + '）', rec.id, 'PC');
  save();
  return { region: regionView(d, rec), moved, changed: bits };
}

/** 删除区域：只允许删除「空区域」——无点位、无站点、无合作方归属，避免留下孤儿外键 */
function deleteRegion(user, id) {
  const d = load();
  guard(user, 'region.manage');
  const c = regionOf(d, id);
  if (!c) throw R.fail('NOT_FOUND', '区域不存在：' + id + '（页面数据可能已过期，请刷新后重试）', 404);

  const st = (d.stations || []).filter(s => s.countyId === id);
  const pt = (d.points || []).filter(p => p.countyId === id);
  if (st.length || pt.length) {
    throw R.fail('REGION_IN_USE',
      '该区域下还有 ' + pt.length + ' 个点位、' + st.length + ' 个站点，不能删除；请先迁移或归档', 409);
  }
  // 有下级区域时删除会留下指向空上级的孤儿节点，树就断了
  const kids = (d.counties || []).filter(c => (c.parentId || '') === id);
  if (kids.length) {
    throw R.fail('REGION_HAS_CHILDREN',
      '该区域下还有 ' + kids.length + ' 个下级区域（' + kids.map(c => c.name).join('、') + '），不能删除；' +
      '请先把下级区域移到别处或删除', 409);
  }
  if (c.partnerId) {
    throw R.fail('REGION_ASSIGNED', '该区域已归属合作方，请先解除归属再删除', 409);
  }

  d.counties = d.counties.filter(x => x.id !== id);
  pushLog(user, '删除区域：' + c.name + '（' + c.city + '）', id, 'PC');
  save();
  return { id, deleted: true };
}

/** 登出：令牌无状态，服务端不维护会话表；前端丢弃令牌即可（账号停用由每次请求回查兜底） */
function logout() { return { ok: true }; }

/* ============================ 整库备份 / 恢复 ============================
   云托管每次部署都是「新容器 + 上传整包」，包里的 data/db.json 会覆盖线上库。
   部署前后必须能整库搬运：部署前 backup 拉回本地，部署后再 restore 覆盖回去。
   两个动作都要最高权限；恢复还要显式 confirm，避免点错把线上库洗掉。
*/
function backupDb(user) {
  guard(user, '*');
  const d = load();
  const counts = {};
  S.COLLECTIONS.forEach(k => {
    counts[k] = k === 'builds'
      ? Object.keys(d[k] || {}).length
      : (Array.isArray(d[k]) ? d[k].length : 0);
  });
  return {
    at: now(),
    schema: (d.meta || {}).version || '',
    counts: counts,
    db: JSON.parse(JSON.stringify(d))
  };
}

function restoreDb(user, payload) {
  guard(user, '*');
  const body = payload || {};
  if (body.confirm !== 'RESTORE') {
    throw R.fail('NEED_CONFIRM', '恢复整库需显式确认：请求体带 confirm: "RESTORE"');
  }
  const next = body.db || body.backup || null;
  if (!next || typeof next !== 'object') throw R.fail('INVALID', '备份内容不合法：请传 { db: <备份对象> }');
  ['counties', 'users', 'partners', 'points', 'stations'].forEach(k => {
    if (!Array.isArray(next[k])) throw R.fail('INVALID', '备份内容不合法：缺少集合 ' + k);
  });
  if (!next.users.some(u => u.role === 'admin' && u.username)) {
    throw R.fail('INVALID', '备份内容不合法：没有可登录的管理员账号（role=admin 且带 username）');
  }

  const before = { counties: (load().counties || []).length, users: (load().users || []).length };
  db = next;
  if (!Array.isArray(db.logs)) db.logs = [];
  pushLog(user, '整库恢复：覆盖前 ' + before.counties + ' 区域 / ' + before.users + ' 账号 → 恢复后 ' +
    db.counties.length + ' 区域 / ' + db.users.length + ' 账号（备份时间 ' + (body.at || '未标注') + '）', 'backup');
  save();
  return { restored: true, counties: db.counties.length, users: db.users.length, at: now() };
}


/**
 * 清空业务主链：点位及其全部下游，保留组织与配置。
 *
 * 为什么不能只删 points：stations.pointId / schemes.pointId / tasks.pointId /
 * accepts.pointId 都是必填外键，只删点位会留下整片悬空引用，页面直接报「引用不存在」。
 * 所以按依赖整条清，顺序不重要（全清），重要的是——**先落一份整库备份再动手**。
 */
const BIZ_CHAIN = ['points', 'stations', 'cabinets', 'schemes', 'tasks', 'builds', 'accepts',
  'contracts', 'meters', 'bills', 'inspections', 'orders', 'photos', 'attachments'];
const BIZ_SIDE = ['messages', 'marks'];
const BIZ_KEEP = ['counties', 'partners', 'tenants', 'users', 'roles', 'params', 'logs'];

function purgeBusiness(user, payload) {
  guard(user, '*');
  const b = payload || {};
  if (b.confirm !== 'PURGE') {
    throw R.fail('NEED_CONFIRM', '清空业务数据需显式确认：请求体带 confirm: "PURGE"');
  }
  const scope = b.scope === 'chain' ? 'chain' : 'business';
  const d = load();
  const targets = scope === 'chain' ? BIZ_CHAIN.slice() : BIZ_CHAIN.concat(BIZ_SIDE);

  const before = {};
  // builds 是对象（pointId → 记录），按 key 数算条数；其余是数组，按长度算
  targets.forEach(k => {
    before[k] = k === 'builds'
      ? Object.keys(d[k] || {}).length
      : (Array.isArray(d[k]) ? d[k].length : 0);
  });
  const total = Object.values(before).reduce((a, x) => a + x, 0);
  if (!total) {
    return { cleared: before, total: 0, backup: null, kept: {}, note: '业务数据已是空的，未做任何改动' };
  }

  // 备份必须落在清理之前，且同时返回给调用方（容器重启会丢容器内文件）
  const snap = JSON.parse(JSON.stringify(d));
  // 备份落在「当前库文件所在目录」：正式环境是 data/，测试是系统临时目录，
  // 这样跑测试不会往正式 data 目录里堆一堆备份文件
  const fname = 'backup-purge-' + now().replace(/[^0-9]/g, '') + '.json';
  fs.writeFileSync(path.join(path.dirname(DB_FILE), fname), JSON.stringify(snap, null, 2), 'utf8');

  // 直接赋值：即使该集合在库里原本不存在，清空后也应存在且为空。
  // 注意 builds 是「pointId → 完工记录」的对象而不是集合，赋 [] 会让后续
  // d.builds[p.id] = {...} 挂成数组的命名属性，JSON 落盘时被丢掉。
  targets.forEach(k => { d[k] = (k === 'builds') ? {} : []; });

  const kept = {};
  BIZ_KEEP.forEach(k => { kept[k] = Array.isArray(d[k]) ? d[k].length : 0; });

  pushLog(user, '清空业务数据（' + (scope === 'chain' ? '仅主链' : '含消息与标记') + '）：' +
    Object.keys(before).filter(k => before[k]).map(k => k + ' ' + before[k]).join('、') +
    '，共 ' + total + ' 条；备份 ' + fname, '', 'PC');
  save();

  return {
    cleared: before,
    total: total,
    kept: kept,
    backup: { file: fname, at: now() },
    note: '组织数据（区域/合作方/租户/账号/角色/参数/日志）已保留'
  };
}


/* ============================ 现场照片 ============================ */
/**
 * 照片独立存 `db.photos`，不进 bootstrap。
 *
 * 为什么不把 base64 直接塞进 point.photos[].url：bootstrap 是整包下发，
 * 一张压缩后的现场照 base64 约 100–200KB，几十个点位就会让首屏变成几十 MB。
 * 所以点位里只留 `/api/photos/PIC-0001` 这样的短地址，PC 端按需取图。
 *
 * 为什么存 db.json 而不落文件：云托管每次部署都是「新容器 + 整包覆盖」，
 * 写进容器文件系统的图片会随重启消失；而 db.json 有 backup/restore 和
 * tools/sync-online.js 的搬运链路，照片跟着它走才不会丢。
 */
const PHOTO_MAX_B64 = 2 * 1024 * 1024;   // base64 字符上限，约 1.5MB 原图

function nextPhotoId(d) {
  const list = Array.isArray(d.photos) ? d.photos : [];
  let n = list.length + 1;
  while (list.some(p => p.id === 'PIC-' + String(n).padStart(4, '0'))) n++;
  return 'PIC-' + String(n).padStart(4, '0');
}

function savePhoto(user, input, origin) {
  const d = load();
  const raw = String((input && input.data) || '')
    .replace(/^data:[^;]*;base64,/, '')
    .replace(/\s/g, '');
  if (!raw) throw R.fail('INVALID', '缺少图片数据');

  if (raw.length > PHOTO_MAX_B64) {
    throw R.fail('PHOTO_TOO_LARGE',
      '照片过大（约 ' + Math.round(raw.length * 0.75 / 1024) + ' KB，上限约 1.5 MB），请重拍', 413);
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw.slice(0, 64))) {
    throw R.fail('INVALID', '图片数据不是合法的 base64');
  }

  const mime = /^image\/(jpeg|png|webp)$/.test(String((input && input.mime) || ''))
    ? String(input.mime) : 'image/jpeg';
  if (!Array.isArray(d.photos)) d.photos = [];

  // pointId 只认库里真实存在的点位 id：客户端可能传来点位编号（XJ-2026-0001）或脏值，
  // 那样照片会因「点位不存在」而谁都看不到。正常链路是上传时为空、提交点位后由
  // linkPhotos 回挂，所以这里置空不会影响真实场景。
  const pid = String((input && input.pointId) || '').trim();
  const pointId = pid && (d.points || []).some(x => x.id === pid) ? pid : '';

  const rec = {
    id: nextPhotoId(d),
    // 单图通行证：<image>/wx.previewImage 发不出 Authorization，令牌只能走 query，
    // 但老版本小程序拿到的是「带令牌的完整地址」→ 令牌过期后图又打不开。
    // 所以每张图自带一个不可猜的随机 key，长期有效、只对这 1 张图有效。
    key: crypto.randomBytes(12).toString('hex'),
    mime: mime,
    size: Math.round(raw.length * 3 / 4),
    pointId: pointId,
    cat: String((input && input.cat) || ''),
    label: String((input && input.label) || ''),
    shotAt: String((input && input.shotAt) || ''),
    place: String((input && input.place) || ''),
    at: now(),
    by: user ? user.name : '',
    byId: user ? user.id : '',
    data: raw
  };
  // 校验全过才落库：load() 返回进程内同一对象，先改后抛会留下半改状态
  d.photos.push(rec);
  save();

  const rel = '/api/photos/' + rec.id + '?k=' + rec.key;
  pushLog(user, '上传现场照片', rec.id + (rec.pointId ? ' · ' + rec.pointId : '') +
    ' · ' + Math.round(rec.size / 1024) + 'KB', '小程序');
  // url 给完整地址：调用方可能是不会拼域名的 <image src>。
  // urlPath 是站内相对地址，落库与转发都以它为准。
  return {
    id: rec.id,
    url: (origin ? String(origin).replace(/\/+$/, '') : '') + rel,
    urlPath: rel,
    key: rec.key,
    size: rec.size,
    mime: mime
  };
}

function photoOf(id) {
  const d = load();
  const key = String(id || '').trim();
  if (!key) return null;
  return (Array.isArray(d.photos) ? d.photos : []).find(p => p.id === key) || null;
}

/** 清空业务数据时一并清照片（已在 BIZ_CHAIN 里），这里给出量级供页面提示 */
function photoStats() {
  const d = load();
  const list = Array.isArray(d.photos) ? d.photos : [];
  return { count: list.length, bytes: list.reduce((a, p) => a + (p.size || 0), 0) };
}

/**
 * 照片是「先上传、后建点」，顺序天然是反的：
 * 小程序拍完就传图，点位要等填完表才生成。这里做一次回挂，
 * 把 /api/photos/PIC-xxxx 的归属补上——否则按点位裁剪数据范围时，
 * 这批图因为 pointId 为空而对任何登录用户开放。
 */
function linkPhotos(d, pointId, photos) {
  if (!Array.isArray(d.photos) || !pointId) return 0;
  let n = 0;
  (photos || []).forEach(x => {
    const m = /\/api\/photos\/([A-Za-z0-9_-]+)/.exec(String((x && x.url) || ''));
    if (!m) return;
    const rec = d.photos.find(p => p.id === m[1]);
    if (rec && rec.pointId !== pointId) { rec.pointId = pointId; n++; }
  });
  return n;
}

/* ============================ 方案附件（图片 / PDF） ============================ */
/**
 * 建设方案的图纸与效果图：图片直出缩略图，PDF 提供预览与下载。
 *
 * 为什么也存 db.json（base64）而不是落磁盘文件：云托管每次部署都是「新容器 + 整包覆盖」，
 * 写进容器文件系统的附件会随重启消失；db.json 有 backup/restore 和 tools/sync-online.js
 * 的搬运链路，附件跟着它走才不会丢。
 *
 * 为什么单开 `db.attachments`、不塞进 `db.photos`：photos 有 cat/label/shotAt 等现场语义，
 * 「照片 N 张」的计数、清空提示、按点位裁剪都按现场照口径算，混入方案 PDF 会让这些数失真。
 */
const ATT_MAX_B64 = 11 * 1024 * 1024;   // base64 字符上限，约 8 MB 原文件
/** 附件总量上限：db.json 整库读写，无限增长会拖慢每次写操作 */
const ATT_TOTAL_MAX = 60 * 1024 * 1024;
/** 只收「能直接看图 / 能直接翻页」的格式；dwg/rar 这类浏览器打不开，收进来只会变成死附件 */
const ATT_MIME = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'application/pdf': 'pdf'
};

function nextAttachmentId(d) {
  const list = Array.isArray(d.attachments) ? d.attachments : [];
  let n = list.length + 1;
  while (list.some(a => a.id === 'ATT-' + String(n).padStart(4, '0'))) n++;
  return 'ATT-' + String(n).padStart(4, '0');
}

/** 文件名清洗：去掉路径与控制字符，保留可读的中文名，长度截到 80 字 */
function cleanFileName(name) {
  const s = String(name || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/]/g, '_')
    .replace(/^\s+|\s+$/g, '');
  if (!s) return '';
  if (s.length <= 80) return s;
  const m = /\.([A-Za-z0-9]{2,5})$/.exec(s);
  const ext = m ? m[0] : '';
  return s.slice(0, 80 - ext.length) + ext;
}

/** 由 mime 或扩展名定出规范 mime 与扩展名；不在白名单返回 null */
function attType(name, mime) {
  const m = String(mime || '').toLowerCase().split(';')[0].trim();
  const norm = m === 'image/jpg' ? 'image/jpeg' : m;
  if (ATT_MIME[norm]) return { mime: norm, ext: ATT_MIME[norm] };
  const ext = (/\.([A-Za-z0-9]{2,5})$/.exec(String(name || '')) || [])[1];
  const e = ext ? ext.toLowerCase() : '';
  const hit = Object.keys(ATT_MIME).find(k => ATT_MIME[k] === (e === 'jpeg' ? 'jpg' : e));
  return hit ? { mime: hit, ext: ATT_MIME[hit] } : null;
}

function saveAttachment(user, input, origin) {
  if (!user) throw R.fail('NO_AUTH', '请先登录', 401);
  const d = load();
  const raw = String((input && input.data) || '')
    .replace(/^data:[^;]*;base64,/, '')
    .replace(/\s/g, '');
  if (!raw) throw R.fail('INVALID', '缺少文件数据');
  if (raw.length > ATT_MAX_B64) {
    throw R.fail('ATT_TOO_LARGE',
      '附件过大（约 ' + Math.round(raw.length * 0.75 / 1024 / 1024 * 10) / 10 + ' MB，单个上限 8 MB），请压缩后重试', 413);
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw.slice(0, 64))) {
    throw R.fail('INVALID', '文件数据不是合法的 base64');
  }

  const name = cleanFileName((input && input.name) || '附件');
  if (!name) throw R.fail('INVALID', '文件名不能为空');
  const t = attType(name, input && input.mime);
  if (!t) throw R.fail('ATT_TYPE', '只支持图片（JPG/PNG/WebP/GIF）与 PDF，其他格式浏览器打不开，收进来会变成死附件');

  const pid = String((input && input.pointId) || '').trim();
  const pointId = pid && (d.points || []).some(x => x.id === pid) ? pid : '';

  if (!Array.isArray(d.attachments)) d.attachments = [];

  // 总量闸门：db.json 是整库读写，附件无限增长会让每次写操作都变慢（整库序列化落盘）。
  // 60 MB 够放几十份图纸，又不会把库撑到影响其它接口。
  const size = Math.round(raw.length * 3 / 4);
  const used = d.attachments.reduce((a, x) => a + (x.size || 0), 0);
  if (used + size > ATT_TOTAL_MAX) {
    throw R.fail('ATT_QUOTA',
      '方案附件总量已达 ' + Math.round(ATT_TOTAL_MAX / 1024 / 1024) + ' MB 上限（当前 ' +
      (Math.round(used / 1024 / 1024 * 10) / 10) + ' MB），请压缩后上传或联系管理员清理历史附件', 413);
  }

  const rec = {
    id: nextAttachmentId(d),
    // 与照片同一个思路：<img>/<a> 带不上 Authorization，每份附件自带一个不可猜的长期 key
    key: crypto.randomBytes(12).toString('hex'),
    name,
    mime: t.mime,
    ext: t.ext,
    size,
    pointId,
    at: now(),
    by: user ? user.name : '',
    byId: user ? user.id : '',
    data: raw
  };
  d.attachments.push(rec);   // 校验全过才落库
  save();

  const rel = '/api/attachments/' + rec.id + '?k=' + rec.key;
  pushLog(user, '上传方案附件', rec.name + ' · ' + Math.round(rec.size / 1024) + 'KB');
  return {
    id: rec.id,
    name: rec.name,
    size: rec.size,
    mime: rec.mime,
    ext: rec.ext,
    url: (origin ? String(origin).replace(/\/+$/, '') : '') + rel,
    urlPath: rel,
    key: rec.key
  };
}

function attachmentOf(id) {
  const d = load();
  const key = String(id || '').trim();
  if (!key) return null;
  return (Array.isArray(d.attachments) ? d.attachments : []).find(a => a.id === key) || null;
}

/**
 * 方案附件归一化。
 *
 * 历史方案里的 files 是「纯文件名字符串数组」（那时只是占位文本，没有实体文件），
 * 新版是对象数组（带 id / size / mime / url）。两者必须共存：
 * 老方案一打开就报错，比附件不能下载更糟 —— 所以字符串转成 {name, legacy:true}，
 * 页面按「未上传」渲染，明确告诉人这份附件从来没传过。
 */
function normFiles(d, list) {
  return (Array.isArray(list) ? list : []).slice(0, 8).map(x => {
    if (typeof x === 'string') {
      const name = cleanFileName(x);
      return name ? { name, size: 0, mime: '', url: '', legacy: true } : null;
    }
    if (!x || typeof x !== 'object') return null;
    // 只传 id 也算：库里的记录才是权威，客户端不必把 name/size 再抄一遍
    // （早前这里先看 name，导致只传 {id} 的调用方被静默丢弃，方案里出现 0 份附件）
    const id = String(x.id || '').trim();
    const rec = id ? (Array.isArray(d.attachments) ? d.attachments : []).find(a => a.id === id) : null;
    if (rec) {
      // 只认库里真实存在的附件 id：客户端可能传别人的 id、脏值或已删除的附件
      return {
        id: rec.id, name: rec.name, size: rec.size, mime: rec.mime,
        url: '/api/attachments/' + rec.id + '?k=' + rec.key
      };
    }
    const name = cleanFileName(x.name);
    if (!name) return null;
    const url = /^\/api\/attachments\/[A-Za-z0-9_-]+\?k=[a-f0-9]{8,}$/i.test(String(x.url || ''))
      ? String(x.url) : '';
    return {
      name, size: Number(x.size) || 0, mime: String(x.mime || ''),
      url, legacy: !url
    };
  }).filter(Boolean);
}

/** 附件也是「先传、后下达方案」，下达时把归属补上，按点位裁剪才不漏 */
function linkAttachments(d, pointId, files) {
  if (!Array.isArray(d.attachments) || !pointId) return 0;
  let n = 0;
  (files || []).forEach(x => {
    const m = /\/api\/attachments\/([A-Za-z0-9_-]+)/.exec(String((x && x.url) || ''));
    if (!m) return;
    const rec = d.attachments.find(a => a.id === m[1]);
    if (rec && rec.pointId !== pointId) { rec.pointId = pointId; n++; }
  });
  return n;
}

function attachmentStats() {
  const d = load();
  const list = Array.isArray(d.attachments) ? d.attachments : [];
  return { count: list.length, bytes: list.reduce((a, x) => a + (x.size || 0), 0) };
}

/* ============================ 参数 / 合同 / 抄表 ============================ */


function saveParam(user, key, value) {
  const d = load();
  guard(user, 'billing.edit');
  const p = d.params.find(x => x.key === key);
  if (!p) throw R.fail('NO_PARAM', '参数不存在：' + key);
  if (value === null || value === '') {
    p.value = null; p.status = 'pending';
  } else {
    const n = Number(value);
    if (!Number.isFinite(n)) throw R.fail('INVALID', '参数必须为数字');
    p.value = n; p.status = 'confirmed';
  }
  pushLog(user, '参数配置：' + key + ' = ' + (p.value === null ? '待确认' : p.value), 'params', 'PC');
  save();
  return p;
}

function createContract(user, input) {
  const d = load();
  guard(user, 'contract.edit');
  const cab = d.cabinets.find(c => c.id === input.cabinetId);
  if (!cab) throw R.fail('INVALID', '柜位不存在');
  if (cab.state === '未启用') throw R.fail('INVALID', '柜位未启用，不可签约');
  if (cab.state === '已租') throw R.fail('INVALID', '柜位已租，不可重复签约');
  if (!input.start || !input.end) throw R.fail('INVALID', '起止日期必填');
  if (String(input.end) <= String(input.start)) throw R.fail('INVALID', '结束日期必须晚于开始日期');

  const ids = d.contracts.map(c => Number(String(c.id).split('-').pop()) || 0);
  const ct = {
    id: 'HT-2026-' + String(Math.max(0, ...ids) + 1).padStart(3, '0'),
    tenantId: input.tenantId, stationId: cab.stationId, cabinetId: cab.id,
    start: input.start, end: input.end, cycle: input.cycle || '季',
    deposit: input.deposit === undefined ? null : input.deposit,
    status: '生效中'
  };
  d.contracts.push(ct);
  cab.state = '已租';
  cab.tenantId = input.tenantId;
  cab.contractId = ct.id;

  pushLog(user, '新建合同：' + ct.id + '（柜位 ' + cab.code + '）', ct.id, 'PC');
  save();
  return ct;
}

function submitMeter(user, input) {
  const d = load();
  guard(user, 'billing.edit');
  if (input.end < input.start) throw R.fail('INVALID', '止读数不得小于起读数');
  const rec = {
    id: S.nextId(d, 'meters'),
    target: input.target || '', stationId: input.stationId || '', cabinetId: input.cabinetId || '',
    period: input.period, start: Number(input.start), end: Number(input.end),
    by: user.name, at: now(), source: input.source || '手工拍照'
  };
  d.meters.push(rec);
  pushLog(user, '抄表录入：' + rec.target + ' ' + rec.period + ' → 用量 ' + (rec.end - rec.start), rec.id, 'PC');
  save();
  return rec;
}

module.exports = {
  load, save, reset, raw, now,
  userOf,
  submitPoint, revisePoint, deletePoint, assignPoint, receivePoint, submitPlan, reactivatePoint, issueScheme, updateScheme,
  submitConstruction, holdPoint, resumePoint, submitSiteRecord, judgeAccept,
  createStationForPoint, activateStation, adjustStationN,
  dispatchOrder, acceptOrder, submitOrder, closeOrder,
  submitInspection, submitRepair,
  createPartner, updatePartner, createPartnerStaff, updatePartnerStaff,
  createUser, updateUser, deleteUser, restoreUser, requestLoginCode, loginByPhone, logout,
  loginByPassword, loginByWxPhone, loginByOpenid, unbindOpenid, setPassword, issueSession,
  listRegions, saveRegion, deleteRegion,
  backupDb, restoreDb, purgeBusiness,
  savePhoto, photoOf, photoStats, linkPhotos,
  saveAttachment, attachmentOf, attachmentStats, linkAttachments,
  saveParam, createContract, submitMeter,
  pushLog
};
