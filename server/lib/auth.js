'use strict';
/**
 * 登录凭据：密码哈希 + 访问令牌。
 *
 * 密码：scrypt(salt) 存为 `scrypt$salt$hash`，不存明文、不可逆。
 * 令牌：HMAC-SHA256 无状态签名，格式 `v1.<userId>.<exp>.<sig>`，默认 7 天。
 *      签名密钥优先取环境变量 AUTH_SECRET，否则落在 data/.authkey（首次自动生成）。
 *
 * 之所以不用 JWT 库：本项目零依赖直跑 Node，HMAC 足够，且令牌可被服务端即时作废
 * （改密钥即全体失效；单账号作废靠 users.status 每次请求回查）。
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
// 文件名不带点：部分上传通道会跳过 dotfile，密钥丢了就会变成「每次请求一个新密钥」，
// 表现是登录拿到令牌、下一个请求却判过期（多实例时尤其明显）。
const KEY_FILE = path.join(DATA_DIR, 'auth.key');

const TOKEN_TTL = 7 * 24 * 60 * 60 * 1000;   // 7 天
const MIN_PW = 4;   // 内部管理账号允许短口令（如 Admin）；弱口令黑名单仍生效
const MAX_PW = 32;

let cachedSecret = '';

function secret() {
  if (cachedSecret) return cachedSecret;
  const fromEnv = String(process.env.AUTH_SECRET || '').trim();
  if (fromEnv) { cachedSecret = fromEnv; return cachedSecret; }
  try {
    if (fs.existsSync(KEY_FILE)) {
      const s = fs.readFileSync(KEY_FILE, 'utf8').trim();
      if (s) { cachedSecret = s; return cachedSecret; }
    }
    const s = crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(KEY_FILE, s, { mode: 0o600 });
    cachedSecret = s;
    return cachedSecret;
  } catch (e) {
    // 只读容器等场景：进程内随机，重启后令牌全失效（用户重新登录，不泄露）
    cachedSecret = crypto.randomBytes(32).toString('hex');
    return cachedSecret;
  }
}

/* ---------------- 密码 ---------------- */

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 32);
  return 'scrypt$' + salt.toString('hex') + '$' + hash.toString('hex');
}

function verifyPassword(pw, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  let want, got;
  try {
    want = Buffer.from(parts[2], 'hex');
    got = crypto.scryptSync(String(pw), Buffer.from(parts[1], 'hex'), want.length);
  } catch (e) {
    return false;
  }
  if (!want.length || want.length !== got.length) return false;
  return crypto.timingSafeEqual(want, got);
}

/** 密码强度：只做长度与字符集的基本约束，不强制大小写混排（内部系统，别制造重置成本） */
function passwordProblem(pw) {
  const s = String(pw == null ? '' : pw);
  if (!s) return '请输入密码';
  if (s.length < MIN_PW) return '密码至少 ' + MIN_PW + ' 位';
  if (s.length > MAX_PW) return '密码不超过 ' + MAX_PW + ' 位';
  if (/^\s|\s$/.test(s)) return '密码首尾不能有空格';
  if (s === '123456' || s === '000000' || s === '888888') return '该密码过于简单，请换一个';
  return '';
}

/* ---------------- 令牌 ---------------- */

function sign(userId, ttl) {
  const exp = Date.now() + (ttl || TOKEN_TTL);
  const body = 'v1.' + userId + '.' + exp;
  const sig = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  return { token: body + '.' + sig, exp: exp };
}

/**
 * 令牌体检：把「过期」和「签名不对」分开。
 *
 * 现场只看得到一句「登录已过期」，但两者的处置完全不同：
 *   expired   —— 用户放太久（默认 7 天），重新登录即可；
 *   signature —— 令牌不是本服务签的：密钥被换过、或多实例各带一份随机密钥，
 *                此时重新登录能好一阵，换个实例又会复发，必须查部署。
 * 缺了这个区分，排查只能靠猜。
 */
function explain(token) {
  if (!token || typeof token !== 'string') return { uid: '', reason: 'empty', exp: 0 };
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return { uid: '', reason: 'malformed', exp: 0 };
  const body = parts.slice(0, 3).join('.');
  const want = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  const exp = Number(parts[2]);
  let sigOk = false;
  try {
    sigOk = want.length === parts[3].length &&
      crypto.timingSafeEqual(Buffer.from(want), Buffer.from(parts[3]));
  } catch (e) { sigOk = false; }
  if (!sigOk) return { uid: '', reason: 'signature', exp: exp };
  if (!Number.isFinite(exp) || exp < Date.now()) return { uid: '', reason: 'expired', exp: exp };
  return { uid: parts[1], reason: 'ok', exp: exp };
}

/** 校验令牌，返回 userId；无效/过期返回 '' */
function verify(token) {
  return explain(token).uid;
}

/**
 * 从请求里取令牌：body.token → query.token → Authorization 头。
 * 顺序不能反：云托管网关可能自带 Authorization，若优先取头，客户端带的正确令牌会被顶掉。
 * 只认 `v1.` 开头的值，避免把网关的别的凭据当成我们的令牌。
 */
function pick(v) {
  const s = String(v == null ? '' : v).trim().replace(/^Bearer\s+/i, '');
  return s.indexOf('v1.') === 0 ? s : '';
}

function tokenOf(req, body) {
  const fromBody = body && pick(body.token);
  if (fromBody) return fromBody;
  const fromQuery = req && req.__q && pick(req.__q.token);
  if (fromQuery) return fromQuery;
  const h = req && req.headers ? req.headers.authorization || req.headers.Authorization : '';
  return pick(h);
}

module.exports = {
  hashPassword, verifyPassword, passwordProblem,
  sign, verify, explain, tokenOf,
  TOKEN_TTL, MIN_PW, MAX_PW
};
