/**
 * 服务层（统一出口）
 *
 * 数据来源优先级：
 *   1) 统一后端（server/index.js，与 PC 端同一数据库、同一业务规则）
 *   2) 本地数据仓（utils/store.js）—— 后端不可达时降级，保证现场弱网仍能作业
 *
 * 约定：所有方法返回 Promise，resolve 结构统一为 { ok, data?, code?, message? }
 * 页面代码无需感知当前走的是哪条链路。
 */

const store = require('../utils/store');
const auth = require('../utils/auth');
const CFG = require('../utils/config');

const DELAY = 120;

let mode = 'unknown';        // unknown | online | offline
let offlineUntil = 0;        // 探测失败后的冷却截止
let hydratedFor = '';        // 本机数据仓当前回灌的是哪个账号，用于识别「切换身份后必须重拉」
let lastError = '';          // 最近一次链路失败的诊断信息（供「我的 → 数据同步」展示）
let sessionFatal = '';       // 账号被停用/删除：此时禁止降级读缓存，否则会继续看到已失效的数据
let lastPullAt = 0;          // 上次成功拉取统一库的时间，用于判断缓存是否过期

/* ---------------- 登录令牌 ----------------
   小程序登录后服务端签发 token，之后所有请求都带它。身份不再靠"传 userId"——
   传 userId 等于谁都能装成谁，服务端 would 只认 token。 */
const TOKEN_KEY = 'qs.token';
let token = '';
try { token = (typeof wx !== 'undefined' && wx.getStorageSync && wx.getStorageSync(TOKEN_KEY)) || ''; } catch (e) { token = ''; }

function setToken(t) {
  token = t || '';
  try {
    if (typeof wx !== 'undefined' && wx.setStorageSync) {
      if (token) wx.setStorageSync(TOKEN_KEY, token);
      else wx.removeStorageSync(TOKEN_KEY);
    }
  } catch (e) { /* 存储不可用时仅本进程生效 */ }
}
function getToken() { return token; }

/**
 * 账号已失效（停用或删除）时的统一处理：
 * 清登录态 → 回登录页 → 后续接口一律拒绝，不再兜底本地缓存。
 * 这是「PC 端停用即生效」在小程序侧的落点，缺了它就会出现「PC 端已经停用，手机上还能看」。
 */
function markSessionFatal(code, message) {
  sessionFatal = message || '登录态已失效，请重新登录';
  setToken('');
  hydratedFor = '';
  try { require('../utils/auth').clearSession(); } catch (e) { /* 测试环境无 auth */ }
  if (typeof wx !== 'undefined' && typeof wx.reLaunch === 'function') {
    setTimeout(() => {
      wx.showToast({ title: sessionFatal, icon: 'none', duration: 2500 });
      wx.reLaunch({ url: '/pages/login/login' });
    }, 60);
  }
  return { ok: false, code: code || 'SESSION_INVALID', message: sessionFatal, fatal: true };
}

function clearSessionFatal() { sessionFatal = ''; }

const COUNTY_MAP = { '萧山区': 'C-XS', '余杭区': 'C-YH' };

// 优先用演示身份自带的 uid（同一 role 下有管理员与现场人员，不能只按 role 映射）
const uidOf = user => (user && (CFG.userMap[user.uid] || user.uid)) || CFG.userMap[(user && user.role)] || 'U02';

/** 云托管网关要求每个请求带 sharecode，缺参数会整站返回 403 */
function withSharecode(path) {
  const sc = CFG.sharecode;
  if (!sc) return path;
  return path + (path.indexOf('?') > -1 ? '&' : '?') + 'sharecode=' + encodeURIComponent(sc);
}

/**
 * 照片短地址 → 可直接给 <image> / wx.previewImage 用的完整地址。
 *
 * 为什么必须转换：上传成功后点位里存的是 `/api/photos/PIC-0001` 这种短地址
 * （短地址才不会把 base64 灌进 bootstrap），但 <image src> 和 previewImage
 * 都不会自动拼 apiBase，也不会带请求头——直接塞相对路径，微信会当成
 * 「小程序包内的本地文件」去找，找不到就画一块空白灰块。现场看到的就是
 * 「照片丢了」，其实图早就传上去了。
 *
 * 令牌和 sharecode 只能走 query，拼法与 wx.request 保持一致。
 */
function photoSrc(u) {
  const s = String(u || '');
  if (!s) return '';
  // 已经能直接用的：完整 URL、内联图、本机临时路径（还没上传成功的那种）
  if (/^(https?:)?\/\//i.test(s) || /^data:image\//i.test(s)) return s;
  if (/^(wxfile|http:\/\/tmp|blob:)/i.test(s)) return s;
  if (s.charAt(0) !== '/') return s;
  const base = String(CFG.apiBase || '').replace(/\/api\/?$/, '');
  if (!base) return s;
  let out = base + s;
  const sep = () => (out.indexOf('?') > -1 ? '&' : '?');
  if (CFG.sharecode) out += sep() + 'sharecode=' + encodeURIComponent(CFG.sharecode);
  if (token) out += sep() + 'token=' + encodeURIComponent(token);
  return out;
}

/**
 * 回落地址：同一张图换到历史域名去取（见 utils/config.js 的 apiBaseFallback 说明）。
 *
 * 只在「新域名取不到」时用。照片与附件接口都靠 `?k=` 通行证鉴权，与哪套库无关，
 * 所以旧域名能返回同一份字节。新域名登记好之后不再触发。
 */
function altPhotoSrc(u) {
  const s = String(u || '');
  if (!s || s.charAt(0) !== '/') return '';
  const base = String(CFG.apiBaseFallback || '').replace(/\/api\/?$/, '');
  if (!base) return '';
  let out = base + s;
  const sep = () => (out.indexOf('?') > -1 ? '&' : '?');
  if (CFG.sharecodeFallback) out += sep() + 'sharecode=' + encodeURIComponent(CFG.sharecodeFallback);
  if (token) out += sep() + 'token=' + encodeURIComponent(token);
  return out;
}

/**
 * 抓二进制（图片 / 附件），任何失败都返回 null，绝不 reject、绝不留悬挂 Promise。
 * 必带超时：真机上域名没登记、网络半通时，wx.request 有概率既不 success 也不 fail。
 */
function getBinary(url, timeout) {
  if (!url) return Promise.resolve(null);
  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    const timer = setTimeout(() => finish(null), (timeout || CFG.imgTimeout || 20000) + 2000);
    wx.request({
      url,
      method: 'GET',
      responseType: 'arraybuffer',
      timeout: timeout || CFG.imgTimeout || 20000,
      success: r => {
        clearTimeout(timer);
        finish(r && r.statusCode === 200 && r.data && r.data.byteLength ? r.data : null);
      },
      fail: () => { clearTimeout(timer); finish(null); }
    });
  });
}

/** 先取主域名，失败再取回落域名；都失败返回 null */
function getBinaryWithFallback(u) {
  return getBinary(photoSrc(u), CFG.imgTimeout).then(buf => {
    if (buf) return buf;
    return getBinary(altPhotoSrc(u), CFG.imgTimeout);
  });
}

/** base64 落盘，带超时（writeFile 对坏路径既不 success 也不 fail） */
function writeBase64(b64, ext, timeout) {
  if (!b64) return Promise.resolve('');
  return new Promise(resolve => {
    let done = false;
    const finish = p => { if (!done) { done = true; resolve(p || ''); } };
    const timer = setTimeout(() => finish(''), timeout || 12000);
    const dir = (wx.env && wx.env.USER_DATA_PATH) ? wx.env.USER_DATA_PATH : '';
    const p = dir + '/att_' + (++attSeq) + '_' + Date.now() + (ext || '.bin');
    try {
      wx.getFileSystemManager().writeFile({
        filePath: p,
        data: b64,
        encoding: 'base64',
        success: () => { clearTimeout(timer); finish(p); },
        fail: () => { clearTimeout(timer); finish(''); }
      });
    } catch (e) { clearTimeout(timer); finish(''); }
  });
}

/**
 * 网络图打不开时的兜底：改用 wx.request 把图拉成 base64 内联给 <image>。
 *
 * 为什么需要：小程序里 `<image>` 加载网络图片走的是「downloadFile 合法域名」，
 * 跟 wx.request 的「request 合法域名」是两份白名单。后台只登记了 request 域名时，
 * 图会静默变空白——这个兜底只依赖 request 域名，能救回来。
 *
 * 2026-12-11 追加：新域名取不到时自动用历史域名重试（见 altPhotoSrc）。
 */
const fbCache = {};
function photoFallback(u) {
  const s = String(u || '');
  if (!s) return Promise.resolve('');
  if (/^(wxfile:\/\/|data:image\/)/.test(s)) return Promise.resolve(s);
  const full = photoSrc(s);
  if (fbCache[full]) return Promise.resolve(fbCache[full]);
  return getBinaryWithFallback(s).then(buf => {
    if (!buf) return '';
    try {
      const uri = 'data:image/jpeg;base64,' + wx.arrayBufferToBase64(buf);
      fbCache[full] = uri;
      return uri;
    } catch (e) { return ''; }
  });
}

/**
 * 压缩本机照片 —— 上传失败后的第二次机会。
 *
 * 为什么必须压缩：现场照原图 300–500KB，base64 编码后 700KB 上下，现场 4G 上行只有
 * 几百 Kbps，45 秒也未必传得完。压到 quality 60 通常只剩 100KB 左右，判读现场细节够用，
 * 而成功率高出好几倍。注意：压缩只在「原图直传失败」后才做，正常情况下传的仍是原图。
 *
 * 绝不 reject：压缩不支持的机型 / 文件坏了，都退回原路径，让调用方按原图再试。
 */
function compressPhoto(src, quality) {
  return new Promise(resolve => {
    const s = String(src || '');
    if (!s || !/^wxfile:\/\//.test(s)) return resolve(s);
    let done = false;
    const finish = p => { if (!done) { done = true; resolve(p || s); } };
    // 个别机型 compressImage 既不 success 也不 fail，兜底 8 秒按原图继续
    const timer = setTimeout(() => finish(s), 8000);
    try {
      wx.compressImage({
        src: s,
        quality: Number(quality) > 0 ? Number(quality) : 60,
        success: r => { clearTimeout(timer); finish((r && r.tempFilePath) || s); },
        fail: () => { clearTimeout(timer); finish(s); }
      });
    } catch (e) { clearTimeout(timer); finish(s); }
  });
}

/**
 * 把任意照片地址落成本机文件路径（previewImage 只认网络地址或本地路径）。
 * 网络图先走 request 抓回来再写盘，同样绕开 downloadFile 域名限制。
 */
const fileCache = {};
function photoFile(u) {
  const s = String(u || '');
  if (!s) return Promise.resolve('');
  if (/^(wxfile:\/\/|http:\/\/tmp)/.test(s)) return Promise.resolve(s);
  const full = photoSrc(s);
  if (fileCache[full]) return Promise.resolve(fileCache[full]);
  return photoFallback(s).then(uri => {
    if (!uri) return '';
    return writeBase64(uri.replace(/^data:[^;]+;base64,/, ''), '.jpg');
  }).then(p => {
    if (p) fileCache[full] = p;
    return p;
  });
}

/**
 * 方案附件（图纸 / 效果图 / PDF）落地成本机文件，供 previewImage / openDocument 直接打开。
 *
 * 为什么不直接 wx.downloadFile：小程序 <image> / previewImage / openDocument 加载网络
 * 地址走的是「downloadFile 合法域名」白名单，与 wx.request 的「request 合法域名」是
 * 两份名单。后台通常只登记了 request 域名，走 downloadFile 会静默失败（现场看到的就是
 * 「附件在手机上打不开，只能回 PC 端看」）。这里改走 request 抓 binary 再写盘。
 */
const attCache = {};
let attSeq = 0;
const ATT_EXT = ['pdf', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'zip', 'dwg'];
function attExt(name, mime) {
  const m1 = /\.([A-Za-z0-9]{1,5})$/.exec(String(name || ''));
  let ext = m1 ? m1[1].toLowerCase() : '';
  if (ATT_EXT.indexOf(ext) === -1) {
    const m = String(mime || '').toLowerCase();
    if (/pdf/.test(m)) ext = 'pdf';
    else if (/png/.test(m)) ext = 'png';
    else if (/jpe?g/.test(m)) ext = 'jpg';
    else if (/webp/.test(m)) ext = 'webp';
    else if (/word/.test(m)) ext = 'docx';
    else if (/excel|sheet/.test(m)) ext = 'xlsx';
    else if (/powerpoint|presentation/.test(m)) ext = 'pptx';
    else ext = 'bin';
  }
  // 手机按扩展名决定用哪个应用打开，写错扩展名会被系统当成未知文件
  return '.' + ext;
}
function attachLocal(u, name, mime) {
  const s = String(u || '');
  if (!s) return Promise.resolve('');
  if (/^(wxfile:\/\/|http:\/\/tmp)/.test(s)) return Promise.resolve(s);
  const full = photoSrc(s);
  if (attCache[full]) return Promise.resolve(attCache[full]);
  const ext = attExt(name, mime);
  // 主域名取不到就换历史域名重试；两处都失败才返回空（页面据此提示「打不开」）
  return getBinaryWithFallback(s).then(buf => {
    if (!buf || !buf.byteLength) return '';
    let b64 = '';
    try { b64 = wx.arrayBufferToBase64(buf); } catch (e) { return ''; }
    return writeBase64(b64, ext);
  }).then(p => {
    if (p) attCache[full] = p;
    return p || '';
  });
}

/**
 * 身份同时放进 query。
 *
 * 云托管网关会剥掉自定义请求头（X-User-Id），线上只靠报文头传身份会导致
 * 所有写操作报「身份无效」；query 是确定会透传的通道，因此以 query 为准、请求头保留兜底。
 */
/** token 同时放 query：云托管网关会剥掉自定义请求头，只有 query 是确定透传的 */
function withToken(path) {
  if (!token || /(\?|&)token=/.test(path)) return path;
  return path + (path.indexOf('?') > -1 ? '&' : '?') + 'token=' + encodeURIComponent(token);
}

function withIdentity(path, uid) {
  if (/(\?|&)userId=/.test(path)) return path;   // 已带的不重复拼，重复参数会解析成数组
  return path + (path.indexOf('?') > -1 ? '&' : '?') + 'userId=' + encodeURIComponent(uid);
}

function markOffline(reason) {
  mode = 'offline';
  offlineUntil = Date.now() + (CFG.offlineCooldown || 60000);
  lastError = reason || '';
}

/** 数据仓里单对象接口自带 ok，列表接口返回裸数组/裸对象，这里统一补齐 */
function normalize(res) {
  if (res && typeof res === 'object' && !Array.isArray(res) && typeof res.ok === 'boolean') {
    return res;
  }
  return { ok: true, data: res };
}

function local(fn, args) {
  return new Promise(resolve => {
    setTimeout(() => {
      try {
        resolve(normalize(fn.apply(null, args)));
      } catch (e) {
        console.error('[api]', e);
        resolve({ ok: false, code: 'CLIENT_ERROR', message: e.message || '操作失败' });
      }
    }, DELAY);
  });
}

/* ============================ 远程链路 ============================ */

/** 当前链路的目标域名（去掉 /api 尾巴），报错文案里直接给用户看这个 */
function apiHost() {
  return String(CFG.apiBase || '').replace(/\/api\/?$/, '');
}

/**
 * 把 wx.request 的原始 errMsg 翻译成「现场能照做」的一句话
 *
 * 2026-12-11 现场截图：卡片上写着「请求失败：request:fail url not in domain list
 * （检查 request 合法域名与 apiBase）」。这句话对开发有用，对现场人员等于没说——
 * 他既不知道 url 是哪个，也不知道「合法域名」在哪填，更不知道自己改不了。
 *
 * 实际情况是：这不是网络问题、不是手机问题、更不是代码问题，而是小程序后台
 * 「服务器域名」里没登记新域名。把域名原文和菜单路径直接写进错误里，
 * 现场截图发管理员就能照抄，省掉「报错→问→再截图→再解释」的来回。
 */
function explainFail(errMsg) {
  const msg = String(errMsg || '网络不可达');
  const host = apiHost();
  if (/url not in domain list/i.test(msg)) {
    return '服务器域名未登记：请让管理员在小程序后台「开发管理 → 开发设置 → 服务器域名」'
      + '把 ' + host + ' 同时加入 request 与 downloadFile 合法域名（保存后杀掉小程序重进）';
  }
  if (/timeout|timed out/i.test(msg)) {
    return '请求超时（' + host + '）：现场信号弱，换个位置再点「刷新」';
  }
  if (/ssl|certificate/i.test(msg)) {
    return '证书校验失败（' + host + '）：请检查手机系统时间是否正确';
  }
  if (/abort/i.test(msg)) {
    return '请求被中断（' + host + '）：多为网络切换，重试即可';
  }
  return '请求失败：' + msg + '（目标 ' + host + '）';
}

function wxReq(method, path, data, user, opts) {
  return new Promise(resolve => {
    if (!CFG.enabled || !CFG.apiBase) { lastError = '未启用远程链路（config.enabled/apiBase 为空）'; return resolve(null); }
    if (!(opts && opts.forceNetwork) && mode === 'offline' && Date.now() < offlineUntil) return resolve(null);

    wx.request({
      url: withToken(withSharecode(CFG.apiBase + path)),
      method: method,
      data: data || {},
      // 上传类请求要单独放宽：base64 大图在弱网上 8 秒必超（见 config.uploadTimeout）
      timeout: (opts && opts.timeout) || CFG.timeout,
      header: {
        'content-type': 'application/json',
        'Authorization': token ? 'Bearer ' + token : ''
      },
      success: r => {
        const code = r && r.statusCode ? r.statusCode : 0;
        const d = r && r.data;
        // 只要是 JSON 就说明请求已达业务层（含 400/403 的业务化拒绝），链路本身是通的。
        // 业务拒绝必须原样上抛给页面，不能被当成网络故障降级到本机缓存。
        if (d && typeof d === 'object') {
          mode = 'online';
          lastError = '';
          // 账号被停用 / 已不存在：这不是「业务拒绝」，而是登录态失效，必须踢回登录页
          if (user && (d.code === 'USER_DISABLED' || d.code === 'NO_USER')) {
            return resolve(markSessionFatal(d.code, d.message));
          }
          /*
           * 令牌被服务端判失效（过期 / 签名不对 / 根本没带上）：先静默续一次再重试一次。
           *
           * 为什么必须在这里兜：令牌 7 天到期，而读接口失败后会静默回落到本机缓存——
           * 界面一切正常，直到现场提交才蹦出一句「登录已过期」，而且此时人已经在点位上，
           * 重填一遍表单的成本全落在现场。续期用的还是同一个微信，用户完全无感。
           */
          if (user && !(opts && opts.noRenew) &&
              (d.code === 'BAD_TOKEN' || (d.code === 'NO_TOKEN' && !!token))) {
            return resolve(retryWithFreshToken(method, path, data, user, opts));
          }
          return resolve(d);
        }
        // 非 JSON 响应才视为链路问题：403 多为 sharecode 缺失/失效，其余多为域名未登记或网关拦截
        // 上传类请求（noCooldown）不在这里判离线：单张图被网关掐掉不代表整站不可达，
        // 一旦进冷却，紧接着点「提交」会直接拿到空响应，现场看到的就是「提交报错」。
        if (opts && opts.noCooldown) {
          lastError = '服务端返回 ' + code + '（响应非 JSON）';
          return resolve(null);
        }
        if (code === 403) markOffline('服务端返回 403：sharecode 缺失或已失效，请更新 utils/config.js');
        else if (code === 404) markOffline('服务端返回 404：接口路径或部署版本不匹配');
        else markOffline('服务端返回 ' + code + '，响应非 JSON（目标 ' + apiHost() + '）');
        resolve(null);
      },
      fail: e => {
        // 同上：上传失败只记错误，不把整条链路打成离线
        if (opts && opts.noCooldown) {
          lastError = explainFail(e && e.errMsg);
          return resolve(null);
        }
        // 一次失败即进入冷却，避免每屏都卡在超时上
        markOffline(explainFail(e && e.errMsg));
        resolve(null);
      }
    });
  });
}

/**
 * 静默续期：用 wx.login 换一个新的 code，服务端按 openid 重新签发令牌。
 *
 * 不需要手机号、不需要用户点任何按钮——微信还是那个微信，账号还是那个账号，
 * 只是把「7 天就作废」的旧凭证换成新的。并发的多个请求共用同一次续期，
 * 避免一次失败触发一串 wx.login（code 是一次性的，重复换必失败）。
 */
let renewing = null;
function renewToken() {
  if (renewing) return renewing;
  renewing = new Promise(resolve => {
    if (typeof wx === 'undefined' || typeof wx.login !== 'function') return resolve('');
    wx.login({
      success: r => {
        const code = r && r.code;
        if (!code) return resolve('');
        // noRenew：续期请求自己失败时不再递归续期
        wxReq('POST', '/auth/wx-openid', { code: code }, null, { forceNetwork: true, noRenew: true })
          .then(res => {
            if (res && res.ok && res.data && res.data.token) {
              setToken(res.data.token);
              sessionFatal = '';
              return resolve(res.data.token);
            }
            resolve('');
          })
          .catch(() => resolve(''));
      },
      fail: () => resolve('')
    });
  });
  // 无论成败都放开锁，下一次真失效还能再续
  renewing.then(() => { renewing = null; }, () => { renewing = null; });
  return renewing;
}

/**
 * 令牌失效后的恢复：清掉旧令牌 → 静默续期 → 用新令牌把原请求重放一次。
 * 续不到（微信没匹配到账号 / 账号被停用 / 断网）才踢回登录页——
 * 这时是真的需要人重新登录，而不是我们没试过。
 */
function retryWithFreshToken(method, path, data, user, opts) {
  setToken('');    // 先清掉：续期失败时别继续拿坏令牌打服务端
  return renewToken().then(fresh => {
    if (!fresh) return markSessionFatal('BAD_TOKEN', '登录已过期，请重新登录');
    return wxReq(method, path, data, user, Object.assign({}, opts, { noRenew: true })).then(r2 => {
      if (r2 && (r2.code === 'BAD_TOKEN' || r2.code === 'NO_TOKEN')) {
        return markSessionFatal('BAD_TOKEN', '登录已过期，请重新登录');
      }
      return r2;
    });
  });
}

/** 拉取统一库并按当前身份回灌本地视图层 */
function pull(user, force) {
  // 手动刷新必须真的重试，不能被离线冷却挡住
  if (force) { mode = 'unknown'; offlineUntil = 0; lastError = ''; }
  const uid = uidOf(user);
  return wxReq('GET', '/bootstrap', null, user).then(r => {
    if (r && r.ok && r.data) {
      store.__hydrateFromUnified(r.data);
      // 身份以服务端为准：PC 端改了角色 / 所属主体后，手机上的旧快照会让过滤按旧范围判，
      // 表现就是「PC 看着能看全部，小程序一条数据都没有」，且退出重进也好不了
      const sync = auth.syncViewer(r.data.viewer);
      if (sync.changed) {
        wx.showToast({ title: '账号权限已更新', icon: 'none', duration: 1800 });
      }
      mode = 'online';
      hydratedFor = uid;
      lastError = '';
      lastPullAt = Date.now();
      sessionFatal = '';        // 能拉到数据说明登录态有效
      return true;
    }
    return false;
  });
}

/** 当前本机数据仓是否为该身份回灌过（切换身份后为 false，需重拉） */
function needsPull(user) {
  // 超过 TTL 也视为需要重拉：否则 PC 端停用账号、改动范围后，手机上会一直用旧缓存
  const stale = Date.now() - lastPullAt > (CFG.pullTtl || 30000);
  return mode !== 'online' || hydratedFor !== uidOf(user) || stale;
}

/**
 * 写操作：优先服务端。
 *  - 服务端接受 → 回灌权威数据 → 用本地视图函数取展示对象
 *  - 服务端明确拒绝 → 直接返回拒绝原因（不再本地放行，避免两端数据分叉）
 *  - 服务端不可达 → 本地兜底
 */
function write(user, method, path, body, localFn, localArgs, after) {
  if (sessionFatal) return Promise.resolve({ ok: false, code: 'SESSION_INVALID', message: sessionFatal, fatal: true });
  return wxReq(method, path, Object.assign({ source: '小程序' }, body || {}), user).then(r => {
    if (r && r.ok) {
      return pull(user).then(() => {
        if (after) {
          const v = after(r.data);
          // 服务端已接受，但本地视图层可能因数据范围取不到该对象（如跨合作方工单），
          // 这种情况不能把成功的写入报成失败
          if (v && v.ok !== false) return normalize(v);
        }
        return { ok: true, data: r.data, remote: true };
      });
    }
    if (r && r.ok === false) {
      return { ok: false, code: r.code || 'REMOTE_REJECT', message: r.message || '服务端拒绝该操作' };
    }
    return local(localFn, localArgs);
  });
}

/**
 * 取「当前最新身份」，用于替换调用方手里的旧快照。
 *
 * pull 会按服务端 viewer 校正身份（PC 端改了角色/主体），但页面传进来的 user 是
 * onShow 那一刻取的旧对象——不换掉的话，数据是新的、判范围用的还是旧 role，
 * 依旧一条看不到。同一账号才替换，跨账号宁可用旧的（那种情况 synViewer 已拦下）。
 */
function meOf(user) {
  const me = auth.currentUser();
  if (!me) return user;
  const a = (me.uid || me.id) || '';
  const b = (user && (user.uid || user.id)) || '';
  return a && a === b ? me : user;
}

/** 读操作：首次进入、切换身份或强制刷新时先拉统一库，之后读本地视图层 */
function read(user, localFn, localArgs, force) {
  // 登录态已失效就不许再读缓存：缓存是上一个身份的可见数据，读了等于越权展示
  if (sessionFatal) return Promise.resolve({ ok: false, code: 'SESSION_INVALID', message: sessionFatal, fatal: true });
  if (force || needsPull(user)) {
    return pull(user).then(() => {
      // 拉取过程中发现账号被停用：同样不能再回落到本地缓存
      if (sessionFatal) return { ok: false, code: 'SESSION_INVALID', message: sessionFatal, fatal: true };
      // 用 pull 校正后的身份去读，否则本次仍按旧范围判
      const me = meOf(user);
      const args = Array.isArray(localArgs) ? [me].concat(localArgs.slice(1)) : localArgs;
      return local(localFn, args);
    });
  }
  return local(localFn, localArgs);
}

/* ============================ 入参转换 ============================ */

/** 小程序照片对象（site/around/power 分组）→ 统一库扁平数组 [{cat,label,time,place,url}] */
const BUILD_SLOT_LABEL = {
  cabinet: '柜位照片', power: '供电照片', site: '现场照片', meter: '电表照片', device: '设备照片'
};

function flattenPhotos(grouped, fallbackPlace) {
  const out = [];
  const push = (cat, arr, slotLabel) => (arr || []).forEach(x => {
    out.push({
      cat: cat,
      // label 是服务端判定「柜位/供电/现场」齐备的唯一依据，组件没带就按类别兜底
      label: x.label || slotLabel || '',
      time: x.shotAtText || x.shotAt || '',
      place: x.placeText || fallbackPlace || '',
      url: x.url || ''
    });
  });
  if (!grouped) return out;
  if (grouped.build) {
    // 固定顺序先出三类齐备照片，再出电表 / 设备照片，最后兜底遍历未知分组
    const order = ['cabinet', 'power', 'site', 'meter', 'device'];
    order.forEach(k => push('build', grouped.build[k], BUILD_SLOT_LABEL[k]));
    Object.keys(grouped.build).forEach(k => { if (order.indexOf(k) < 0) push('build', grouped.build[k]); });
  } else if (['cabinet', 'meter', 'device'].some(k => (grouped[k] || []).length)) {
    // 兼容扁平结构：建设页 photos 直接就是 cabinet/power/site/meter/device
    ['cabinet', 'power', 'site', 'meter', 'device'].forEach(k => push('build', grouped[k], BUILD_SLOT_LABEL[k]));
  } else {
    push('site', grouped.site);
    push('around', grouped.around);
    push('power', grouped.power);
  }
  push('proof', grouped.proof);
  push('inspect', grouped.scene);
  return out;
}

function toRemotePoint(payload, user) {
  const p = payload || {};
  return {
    name: p.name,
    address: p.address,
    // 以页面选的区县 id 为准；兼容老调用方只传中文名（COUNTY_MAP 只有两个区的历史映射）
    countyId: p.countyId || COUNTY_MAP[p.county] || '',
    lng: p.location ? p.location.lng : p.lng,
    lat: p.location ? p.location.lat : p.lat,
    acc: p.location ? p.location.accuracy : p.acc,
    reporter: user ? user.name : '',
    reporterRole: user ? user.roleLabel : '',
    // 现场备注：以前这里漏了，PC 端自然一直是空的（库里连字段都没有）
    remark: p.remark || '',
    // 施工参数只带线上字段名，别让页面结构泄漏到协议里：
    // 少带一个就是「现场填了、库里没有、PC 端一片空白」这类最难查的问题。
    cable: p.cable || '',
    cableLen: (p.cableLen === 0 || p.cableLen) ? Number(p.cableLen) : '',
    cabinetCount: (p.cabinetCount === 0 || p.cabinetCount) ? Number(p.cabinetCount) : '',
    baseCount: (p.baseCount === 0 || p.baseCount) ? Number(p.baseCount) : '',
    // 供电接入点坐标（供电照片要能按坐标找到配电箱）
    powerLng: (p.powerLng === 0 || p.powerLng) ? Number(p.powerLng) : '',
    powerLat: (p.powerLat === 0 || p.powerLat) ? Number(p.powerLat) : '',
    powerAcc: Number(p.powerAcc) || 0,
    photos: flattenPhotos(p.photos, p.address)
  };
}

/* ============================ 对外接口 ============================ */

module.exports = {
  /** 手动刷新（页面下拉刷新时调用），返回是否连上统一库。force=true 时绕过离线冷却 */
  refresh: (user, force) => pull(user, force !== false),
  /** 当前链路状态：online / offline / unknown */
  linkState: () => mode,
  /** 登录态是否已失效（账号被停用/删除）：为 true 时所有读写都被拒绝，需重新登录 */
  sessionInvalid: () => !!sessionFatal,
  clearSessionFatal,
  /** 链路诊断：供「我的 → 数据同步」展示，便于现场判断是否真的在读写统一库 */
  linkInfo: () => ({ mode, error: lastError, apiBase: CFG.apiBase, sharecode: !!CFG.sharecode }),

  /** 目标域名（不含 /api），供「我的 → 数据同步」一键复制后去后台登记 */
  apiHost: apiHost,

  // F-103 / F-101
  listPoints: (user, filter) => read(user, store.listPoints, [user, filter]),

  /**
   * 上传一张现场照片，返回 { id, url }，url 形如 /api/photos/PIC-0001。
   *
   * 为什么必须传：拍照拿到的是 wxfile:// 临时路径，只在那台手机、那次会话里有效，
   * PC 端拿到它只能画个占位块。上传后点位里存的是短地址，两端都能取图。
   * 离线时会立刻返回 null（走冷却判断），由调用方保留本地路径，不阻断上报。
   */
  /**
   * 上传一张现场照（base64 走 POST，不依赖 uploadFile 合法域名）。
   *
   * 三个参数缺一不可，都是「提交时报 1 张未上传」那次事故换来的：
   *   timeout      —— 大图在弱网下 8 秒传不完，单独给 45 秒；
   *   noCooldown   —— 单张失败不能把整条链路标记成离线，否则紧接着点「提交」也会拿到空响应；
   *   forceNetwork —— 就算已判定离线，上传仍要真发一次（判断可能是别的接口造成的）。
   */
  uploadPhoto: payload => wxReq('POST', '/photos', payload || {}, null, {
    timeout: CFG.uploadTimeout || 45000,
    noCooldown: true,
    forceNetwork: true
  }),

  /** 压缩本机照片（上传重试用，失败返回原路径） */
  compressPhoto: compressPhoto,

  /** 照片短地址 → <image>/previewImage 可用的完整地址（见 photoSrc 注释） */
  photoSrc: photoSrc,
  /** 图打不开时的兜底（走 request 域名，返回 data:image 内联地址） */
  photoFallback: photoFallback,
  /** 照片 → 本机文件路径（previewImage 用，网络图先抓回本地） */
  photoFile: photoFile,
  /** 方案附件 → 本机文件路径（图纸/效果图/PDF，走 request 域名，不依赖 downloadFile） */
  attachLocal: attachLocal,
  getPoint: (user, id) => read(user, store.getPoint, [user, id]),

  // F-102 初选上报
  submitPoint: (user, payload) => write(
    user, 'POST', '/points', toRemotePoint(payload, user),
    store.submitPoint, [user, payload],
    d => {
      const p = store.getPoint(user, d.point.id);
      if (!p || !p.ok) return null;
      // duplicated / photosRefilled 挂到点位对象上，页面读 res.data.xxx 就够
      return Object.assign({}, p, {
        data: Object.assign({}, p.data, {
          duplicated: !!d.duplicated,
          photosRefilled: d.photosRefilled || 0,
          remarkFilled: !!d.remarkFilled,
          distance: d.distance || 0,
          // 附近已有别的点位（名称不同 → 按新点位收录），只做提醒不拦截
          nearby: d.nearby || null
        })
      });
    }
  ),

  // F-102b 初选资料修订（仅「待规划、未接收」点位）
  revisePoint: (user, payload) => write(
    user, 'POST', '/points/' + payload.pointId + '/basic',
    toRemotePoint(payload, user),
    store.revisePoint, [user, payload],
    () => store.getPoint(user, payload.pointId)
  ),

  /**
   * 删除初选点位：只给「已上报、我方还没接收」这一段用。
   *
   * 走 POST /points/:id/delete；成功后 write() 会整库 pull 一次，
   * 本地点位缓存随之少一条，列表与工作台待办自然就不显示它了。
   */
  deletePoint: (user, payload) => write(
    user, 'POST', '/points/' + payload.pointId + '/delete',
    { reason: payload.reason || '' },
    store.deletePoint, [user, payload]
  ),

  // F-104 建设任务
  listTasks: user => read(user, store.listTasks, [user]),
  getTask: (user, pointId) => read(user, store.getTask, [user, pointId]),

  // F-105 建设完工提交
  submitConstruction: (user, payload) => {
    // 本地校验用的是扁平结构（cabinet/power/site/meter/device），上传给服务端的是带 cat 的数组
    const flat = payload.photos && payload.photos.build ? payload.photos.build : payload.photos;
    return write(
      user, 'POST', '/points/' + payload.pointId + '/construction',
      {
        note: payload.note || '',
        powerOk: payload.powerOk !== false,
        // 完工实际用料：与上报计划值同名，含义是「实际用的」，验收按它对方案
        cable: payload.cable || '',
        cableLen: payload.cableLen === '' || payload.cableLen == null ? null : payload.cableLen,
        baseCount: payload.baseCount === '' || payload.baseCount == null ? null : payload.baseCount,
        meterReading: payload.meterReading === '' || payload.meterReading == null ? null : payload.meterReading,
        meterNo: payload.meterNo || '',
        deviceCount: payload.deviceCount === '' || payload.deviceCount == null ? null : payload.deviceCount,
        deviceNos: payload.deviceNos || '',
        photos: flattenPhotos(payload.photos, '')
      },
      store.submitConstruction, [user, Object.assign({}, payload, { photos: flat })],
      d => store.getPoint(user, payload.pointId)
    );
  },


  // F-105b 站点挂起：现场无法满足建设方案，先不建设
  holdPoint: (user, payload) => write(
    user, 'POST', '/points/' + payload.pointId + '/hold',
    { reason: payload.reason || '', note: payload.note || '' },
    store.holdPoint, [user, payload],
    d => store.getPoint(user, payload.pointId)
  ),

  // F-106 验收现场配合（不判定结论，结论由平台出）
  submitAcceptanceSite: (user, payload) => write(
    user, 'POST', '/points/' + payload.pointId + '/site-record',
    { note: payload.note || '', photos: flattenPhotos(payload.photos, '') },
    store.submitAcceptanceSite, [user, payload],
    d => store.getPoint(user, payload.pointId)
  ),

  // F-107 站点 / 柜位
  listStations: (user, keyword) => read(user, store.listStations, [user, keyword]),
  getStation: (user, id) => read(user, store.getStation, [user, id]),

  // F-108 巡检
  listInspections: user => read(user, store.listInspections, [user]),
  getInspection: (user, stationId) => read(user, store.getInspection, [user, stationId]),
  submitInspection: (user, payload) => write(
    user, 'POST', '/inspections',
    {
      stationId: payload.stationId,
      period: payload.month || payload.period,
      items: (payload.items || []).map(x => ({
        key: x.key, name: x.name, result: x.result, note: x.note || ''
      })),
      abnormal: payload.abnormal || '',
      photos: flattenPhotos(payload.photos, '')
    },
    store.submitInspection, [user, payload],
    d => store.getInspection(user, payload.stationId)
  ),

  // F-109 工单
  listWorkorders: (user, tab) => read(user, store.listWorkorders, [user, tab]),
  getWorkorder: (user, id) => read(user, store.getWorkorder, [user, id]),
  acceptOrder: (user, id) => write(
    user, 'POST', '/orders/' + id + '/accept', {},
    store.acceptOrder, [user, id],
    () => store.getWorkorder(user, id)
  ),
  submitOrder: (user, id, payload) => write(
    user, 'POST', '/orders/' + id + '/submit',
    {
      result: (payload && payload.result) || '',
      proof: (payload && payload.photos && payload.photos.proof ? payload.photos.proof.length : 0),
      photos: flattenPhotos(payload && payload.photos, '')
    },
    store.submitOrder, [user, id, payload],
    () => store.getWorkorder(user, id)
  ),

  // F-110 消息
  listMessages: user => read(user, store.listMessages, [user]),

  // F-111 租户
  tenantView: user => read(user, store.tenantView, [user]),
  submitRepair: (user, payload) => write(
    user, 'POST', '/repairs',
    {
      stationId: payload.stationId,
      desc: payload.desc || '',
      type: payload.type || '柜体故障',
      cabinetId: payload.cabinetId || '',
      photos: flattenPhotos(payload.photos, '')
    },
    store.submitRepair, [user, payload],
    () => store.listWorkorders(user, 'todo')
  ),

  // 工作台
  dashboard: user => read(user, store.dashboard, [user]),

  /* ---------------- 合作方与人员（管理员管人） ----------------
     人员管理必须读写统一库：本机缓存没有其他人员的权威数据，
     因此这两个接口不做本地降级，失败时返回明确原因。 */
  partnerDetail: (user, partnerId) =>
    wxReq('GET', '/partners/' + partnerId, null, user).then(r =>
      (r && r.ok) ? { ok: true, data: r.data }
        : { ok: false, code: (r && r.code) || 'REMOTE_ONLY', message: (r && r.message) || '人员管理需要连接统一库' }),

  createStaff: (user, partnerId, payload) =>
    wxReq('POST', '/partners/' + partnerId + '/staff', payload, user).then(r =>
      (r && r.ok) ? { ok: true, data: r.data }
        : { ok: false, code: (r && r.code) || 'REMOTE_ONLY', message: (r && r.message) || '新增人员失败' }),

  setStaffStatus: (user, userId, status) =>
    wxReq('POST', '/users/' + userId + '/status', { status: status }, user).then(r =>
      (r && r.ok) ? { ok: true, data: r.data }
        : { ok: false, code: (r && r.code) || 'REMOTE_ONLY', message: (r && r.message) || '状态变更失败' }),

  /* ---------------- 登录（微信手机号一键验证） ----------------
     不发短信、不要密码：小程序按钮给出 code，服务端凭 appid/secret 向微信换手机号。
     这两个接口绝不做本地降级：本机没有账号表，伪造登录态比登录失败更危险。 */
  getToken: getToken,

  /**
   * 启动时静默续期：把上次留下的令牌换成新的。
   * 成功返回 true；续不到（断网 / 这个微信还没匹配账号）返回 false，
   * 调用方不要因此报错——真失效时请求层还会再兜一次。
   */
  renewSession: () => renewToken().then(t => !!t),

  /**
   * 直接注入令牌。小程序页面不调用它（登录一律走 wxLogin 换令牌），
   * 仅供自动化测试在无法构造微信 code 时，用 PC 端密码通道换取令牌后回填。
   */
  setToken: setToken,

  authMethods: () =>
    wxReq('GET', '/auth/methods', null, null, { forceNetwork: true }).then(r =>
      (r && r.ok) ? { ok: true, data: r.data }
        : { ok: false, code: (r && r.code) || 'NO_REMOTE', message: (r && r.message) || '无法连接统一库' }),

  /**
   * 登录诊断（免登录）：服务端返回微信配置、token 探测、最近一次登录请求的原始错误码。
   * 「登录失败，请检查网络」这句话本身没有任何信息量，真机上必须靠它才能分清
   * 是请求没发出去，还是微信拒了 code。
   */
  authDiag: () =>
    wxReq('GET', '/auth/diag', null, null, { forceNetwork: true }).then(r =>
      (r && r.ok) ? { ok: true, data: r.data }
        : { ok: false, code: (r && r.code) || 'NO_REMOTE', message: (r && r.message) || (lastError || '无法连接统一库') }),

  /** 本机侧最近一次链路失败原因（域名未登记、超时等都在这里） */
  lastLinkError: () => lastError,

  /**
   * 小程序登录（微信 openid + 手机号匹配）。
   * 不需要手机号权限、不需要密码：wx.login 拿 code，服务端换 openid。
   *   已有绑定 → 直接返回令牌（打开即进）
   *   未绑定   → 第一次带 { code, phone }，服务端按手机号匹配账号并记下这个微信
   *   没给手机号 → 返回 { needPhone:true }，登录页据此给出输入框
   */
  openidLogin: payload => new Promise(resolve => {
    if (typeof wx === 'undefined' || typeof wx.login !== 'function') {
      return resolve({ ok: false, code: 'NO_WX_LOGIN', message: '当前环境不支持微信登录' });
    }
    const p = payload || {};
    const body = {};
    if (p.phone) body.phone = p.phone;
    wx.login({
      success: r => {
        const code = r && r.code;
        if (!code) return resolve({ ok: false, code: 'NO_WX_CODE', message: '未取得微信登录凭证，请重新打开小程序' });
        body.code = code;
        wxReq('POST', '/auth/wx-openid', body, null, { forceNetwork: true }).then(res => {
          if (res && res.ok && res.data && res.data.token) {
            setToken(res.data.token);
            sessionFatal = '';
            return resolve({ ok: true, data: res.data });
          }
          /* 这个微信还没匹配账号：不是错误，是「要手机号」 */
          if (res && res.ok && res.data && (res.data.needPhone || res.data.needBind)) {
            return resolve({ ok: true, needPhone: true, data: res.data });
          }
          resolve({
            ok: false,
            code: (res && res.code) || 'NO_REMOTE',
            // 网络层失败时 res 为空，光说「请检查网络」现场没法判断，
            // 把 wx.request 的 errMsg（如 url not in domain list）一并带出来
            message: ((res && res.message) || '登录失败，请检查网络后重试') + (lastError ? '（' + lastError + '）' : '')
          });
        });
      },
      fail: e => resolve({
        ok: false, code: 'WX_LOGIN_FAIL',
        message: '微信登录失败：' + ((e && e.errMsg) || '请重试')
      })
    });
  }),

  /** payload = { code }（微信授权）或 { phone }（仅演示环境：服务端未配置微信能力时允许） */
  wxLogin: payload =>
    wxReq('POST', '/auth/wx-phone', payload, null, { forceNetwork: true }).then(r => {
      if (r && r.ok && r.data && r.data.token) {
        setToken(r.data.token);
        sessionFatal = '';
        return { ok: true, data: r.data };
      }
      return {
        ok: false, code: (r && r.code) || 'NO_REMOTE',
        message: ((r && r.message) || '登录失败，请检查网络') + (lastError ? '（' + lastError + '）' : '')
      };
    }),

  logout: () => {
    setToken('');
    // 退出后禁止再读本机缓存：缓存里是上一个账号的可见数据，换人登录前不该还能翻
    sessionFatal = '已退出登录，请重新登录';
    hydratedFor = '';
    mode = 'unknown';
    lastPullAt = 0;
    return { ok: true };
  },

  // 演示数据管理：本地重置且不触碰统一库，避免误清共享数据
  resetDemo: () => local(store.reset, [])
};
