'use strict';
/**
 * 微信小程序「手机号快速验证」。
 *
 * 小程序端用 <button open-type="getPhoneNumber"> 拿到 code（基础库 2.21.2+），
 * 服务端用 code 调 /wxa/business/getuserphonenumber 换取真实手机号。
 * 手机号只能由服务端换取，客户端拿不到、也伪造不了 —— 这是这套登录方式的前提。
 *
 * 配置：环境变量 WX_APPID / WX_SECRET，或 data/wx.json（{"appid":"...","secret":"..."}）。
 * 未配置时抛 NO_WX_CONFIG，由调用方决定是否允许演示环境手工输入手机号兜底。
 */
const fs = require('fs');
const path = require('path');

const CONF_FILE = path.join(__dirname, '..', 'data', 'wx.json');

function conf() {
  const appid = String(process.env.WX_APPID || '').trim();
  const secret = String(process.env.WX_SECRET || '').trim();
  if (appid && secret) return { appid, secret };
  try {
    if (fs.existsSync(CONF_FILE)) {
      const j = JSON.parse(fs.readFileSync(CONF_FILE, 'utf8'));
      if (j.appid && j.secret) return { appid: j.appid, secret: j.secret };
    }
  } catch (e) { /* 配置坏了当没配置 */ }
  return null;
}

function configured() { return !!conf(); }

let box = { token: '', exp: 0 };

/*
 * 最近一次 openid 登录尝试的现场记录。
 *
 * 真机上「登录失败，请检查网络」这种提示对排查毫无价值——分不清是
 * 请求没到服务端（request 合法域名没登记）、还是微信拒了 code（40029/40163）。
 * 这里把最后一次尝试留在内存里，由 GET /api/auth/diag 原样吐出，
 * 让现场不用连开发者工具也能说出个子午卯酉。
 */
let lastTry = null;          // { at, ok, errcode, msg, codeHead, openidMasked, appid }
let tryCount = 0;            // 自进程启动以来收到的 openid 登录请求数

function noteTry(p) {
  tryCount += 1;
  lastTry = Object.assign({ at: new Date().toISOString(), n: tryCount }, p);
}

const maskId = s => {
  const v = String(s || '');
  if (!v) return '';
  if (v.length <= 8) return v.slice(0, 2) + '****';
  return v.slice(0, 4) + '****' + v.slice(-4);
};

/** 探测微信能力：配置是否就绪、能否取到 access_token（结果缓存 60 秒，避免每次登录都打微信） */
let probeBox = { at: 0, res: null };
async function probe() {
  let base = probeBox.res;
  if (!base || Date.now() - probeBox.at >= 60000) {
    const c = conf();
    base = { configured: !!c, appid: c ? c.appid : '', tokenOk: false, tokenErr: '' };
    if (c) {
      try {
        const t = await accessToken();
        base.tokenOk = !!t;
      } catch (e) {
        base.tokenErr = e.message;
      }
    } else {
      base.tokenErr = '服务端未读到 wx.json / WX_APPID、WX_SECRET';
    }
    probeBox = { at: Date.now(), res: base };
  }
  // 登录尝试统计不进缓存：刚点完按钮就来查诊断，必须看到这一次的结果
  return Object.assign({}, base, { lastTry, tries: tryCount, at: new Date().toISOString() });
}

async function accessToken() {
  const c = conf();
  if (!c) {
    const e = new Error('服务端未配置微信手机号能力（WX_APPID / WX_SECRET），请联系管理员');
    e.code = 'NO_WX_CONFIG'; e.status = 501; throw e;
  }
  if (box.token && box.exp > Date.now()) return box.token;

  /*
   * 先用 stable_token：它和普通 access_token 相互隔离，
   * 不会被同 appid 的其他系统（例如巧换电小程序后台）刷新时顶掉。
   * 用普通接口取 token 的老问题就是「别人刷一次，我这边就 40001 失效」。
   */
  let r = null;
  try {
    r = await fetch('https://api.weixin.qq.com/cgi-bin/stable_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grant_type: 'client_credential', appid: c.appid, secret: c.secret, force_refresh: false })
    }).then(x => x.json());
  } catch (e) {
    r = null;   // 网络问题：走下面的普通接口再试一次，仍失败才报错
  }

  // 兜底：stable_token 不可用（极少数老账号/接口调整）时退回普通 access_token
  if (!r || !r.access_token) {
    const url = 'https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential' +
      '&appid=' + encodeURIComponent(c.appid) + '&secret=' + encodeURIComponent(c.secret);
    r = await fetch(url).then(x => x.json()).catch(e => {
      const err = new Error('无法连接微信服务器：' + e.message);
      err.code = 'WX_UNREACHABLE'; err.status = 502; throw err;
    });
  }
  if (!r.access_token) {
    const err = new Error('获取微信 access_token 失败：' + (r.errmsg || r.errcode || '未知错误'));
    err.code = 'WX_TOKEN_FAIL'; err.status = 502; throw err;
  }
  box = { token: r.access_token, exp: Date.now() + Math.max(60, (r.expires_in || 7200) - 300) * 1000 };
  return box.token;
}

/** code → 纯手机号（不含国家码），失败抛业务错误 */
async function phoneByCode(code) {
  const token = await accessToken();
  const r = await fetch('https://api.weixin.qq.com/wxa/business/getuserphonenumber?access_token=' +
    encodeURIComponent(token), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: String(code) })
  }).then(x => x.json()).catch(e => {
    const err = new Error('换取手机号失败：' + e.message);
    err.code = 'WX_UNREACHABLE'; err.status = 502; throw err;
  });

  if (r.errcode && r.errcode !== 0) {
    // 40001/42001：token 失效，清缓存让下次重取
    if (r.errcode === 40001 || r.errcode === 42001) box = { token: '', exp: 0 };
    const err = new Error('微信手机号校验失败（' + r.errcode + '）：' + (r.errmsg || '') +
      (r.errcode === 40029 ? '，请在小程序里重新点击授权' : ''));
    err.code = 'WX_PHONE_FAIL'; err.status = 400; throw err;
  }
  const info = (r.phone_info || {});
  const phone = String(info.purePhoneNumber || info.phoneNumber || '').replace(/^\+?86/, '');
  if (!phone) {
    const err = new Error('微信未返回手机号，请重试');
    err.code = 'WX_PHONE_EMPTY'; err.status = 400; throw err;
  }
  return phone;
}

/**
 * wx.login 的 code → openid（/sns/jscode2session）。
 *
 * 这是「没拿到手机号权限」时的免密登录基础：openid 只在本小程序内唯一，
 * 由管理员用一次性绑定码把它绑到某个账号上，之后打开小程序就静默登录。
 * 注意 openid 是身份凭据，等价于「这个微信号有权访问该账号」，所以绑定必须由管理员完成。
 */
async function openidByCode(code) {
  const c = conf();
  if (!c) {
    noteTry({ ok: false, errcode: 'NO_CONFIG', msg: '服务端未读到 wx.json', codeHead: '' });
    const e = new Error('服务端未配置微信能力（WX_APPID / WX_SECRET），请联系管理员');
    e.code = 'NO_WX_CONFIG'; e.status = 501; throw e;
  }
  const s = String(code || '').trim();
  if (!s) {
    noteTry({ ok: false, errcode: 'NO_CODE', msg: '未收到 code', codeHead: '' });
    const e = new Error('未取得微信登录凭证，请重新打开小程序'); e.code = 'NO_WX_CODE'; e.status = 400; throw e;
  }
  // 自动化测试用：mock:<openid> 直接给出结果，线上不设 WX_OPENID_MOCK
  if (process.env.WX_OPENID_MOCK === '1' && s.indexOf('mock:') === 0) {
    const mockId = s.slice(5);
    noteTry({ ok: true, mock: true, openidMasked: maskId(mockId), appid: c.appid, codeHead: 'mock' });
    return mockId;
  }

  const url = 'https://api.weixin.qq.com/sns/jscode2session?appid=' + encodeURIComponent(c.appid) +
    '&secret=' + encodeURIComponent(c.secret) +
    '&js_code=' + encodeURIComponent(s) + '&grant_type=authorization_code';
  const r = await fetch(url).then(x => x.json()).catch(e => {
    noteTry({ ok: false, errcode: 'UNREACHABLE', msg: e.message, codeHead: s.slice(0, 6), appid: c.appid });
    const err = new Error('无法连接微信服务器：' + e.message);
    err.code = 'WX_UNREACHABLE'; err.status = 502; throw err;
  });
  if (r.errcode && r.errcode !== 0) {
    // 40013：appid 与小程序不一致；40029/40163：code 已被使用或过期（常见于重复点击、多端同时登录）
    noteTry({ ok: false, errcode: r.errcode, msg: r.errmsg || '', codeHead: s.slice(0, 6), appid: c.appid });
    const err = new Error('微信登录校验失败（' + r.errcode + '）：' + (r.errmsg || '') +
      (r.errcode === 40029 || r.errcode === 40163 ? '，请重新打开小程序' : '') +
      (r.errcode === 40013 ? '，小程序 appid 与服务端配置不一致' : ''));
    err.code = 'WX_OPENID_FAIL'; err.status = 400; throw err;
  }
  if (!r.openid) {
    noteTry({ ok: false, errcode: 'EMPTY', msg: '微信未返回 openid', codeHead: s.slice(0, 6), appid: c.appid });
    const err = new Error('微信未返回 openid，请重试'); err.code = 'WX_OPENID_EMPTY'; err.status = 400; throw err;
  }
  noteTry({ ok: true, openidMasked: maskId(r.openid), appid: c.appid, codeHead: s.slice(0, 6) });
  return r.openid;
}

module.exports = { configured, phoneByCode, openidByCode, conf, probe, lastTry: () => lastTry };
