'use strict';
/**
 * 线上库搬运工具（部署前后必用）
 *
 * 为什么需要：云托管每次部署都是「新容器 + 上传整包」，包里的 server/data/db.json
 * 会原样覆盖线上正在跑的库。也就是说——只要本地 db.json 比线上旧，一部署就把
 * 用户在线上建的区县、合作方、点位全冲掉，典型症状是「新增合作方报：区域不存在：C-01」。
 *
 * 正确顺序：
 *   1) node tools/sync-online.js pull      # 把线上真实库拉回本地 data/db.json
 *   2) 部署 server
 *   3) node tools/sync-online.js check     # 核对线上条数与本地一致
 *
 * 命令：
 *   pull   线上 → 本地 data/db.json（原文件存 data/db.before-pull.json）
 *   push   本地 data/db.json → 线上（覆盖式恢复，带 confirm）
 *   check  只读比对条数，不写任何东西
 *
 * 环境变量：ONLINE_HOST / SHARECODE / ADMIN_USER / ADMIN_PASS
 */
const fs = require('fs');
const path = require('path');

const BASE = process.env.ONLINE_HOST || 'https://station-management-28501.app.workbuddy.host';
const SHARE = process.env.SHARECODE || 'CKGYIV223D';
const USER = process.env.ADMIN_USER || 'Admin';
const PASS = process.env.ADMIN_PASS || 'Admin';

const DATA_DIR = path.resolve(__dirname, '../data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
/* 拉取前的快照必须落在 data/ 之外：云托管是整包上传，data/ 里的大文件会一起打进容器
   （既占空间，又把含密码散列与 openid 的整库副本带上去）。所以存到项目根目录的 备份/。 */
const SNAP_DIR = path.resolve(__dirname, '../../备份');

const withShare = p => BASE + p + (p.indexOf('?') > -1 ? '&' : '?') + 'sharecode=' + encodeURIComponent(SHARE);

async function login() {
  const r = await fetch(withShare('/api/auth/password-login'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account: USER, password: PASS })
  });
  const j = await r.json().catch(() => ({ ok: false, message: '响应不是 JSON' }));
  if (!j.ok) throw new Error('线上登录失败：' + (j.message || r.status));
  return j.data.token;
}

/** 令牌走 query：云托管网关会剥掉自定义请求头 */
async function req(tk, method, p, body) {
  const opt = { method: method, headers: { 'Content-Type': 'application/json' } };
  if (body) opt.body = JSON.stringify(body);
  const r = await fetch(withShare(p + (p.indexOf('?') > -1 ? '&' : '?') + 'token=' + encodeURIComponent(tk)), opt);
  const j = await r.json().catch(() => ({ ok: false, message: '响应不是 JSON' }));
  if (!j.ok) throw new Error((j.message || '请求失败') + '（HTTP ' + r.status + '）');
  return j.data;
}

function localCounts() {
  if (!fs.existsSync(DB_FILE)) return null;
  const d = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  // builds 是 pointId → 记录的对象，不是集合；按 key 数算，否则永远读成 0
  const pick = k => (Array.isArray(d[k]) ? d[k].length
    : (d[k] && typeof d[k] === 'object' ? Object.keys(d[k]).length : 0));
  return {
    counties: pick('counties'), partners: pick('partners'), points: pick('points'),
    stations: pick('stations'), cabinets: pick('cabinets'), users: pick('users'),
    builds: pick('builds'), logs: pick('logs')
  };
}

const fmt = c => Object.keys(c).map(k => k + '=' + c[k]).join('  ');

(async () => {
  const cmd = (process.argv[2] || 'check').toLowerCase();

  if (cmd === 'push') {
    const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    const tk = await login();
    const r = await req(tk, 'POST', '/api/admin/restore', {
      confirm: 'RESTORE',
      at: '本地 ' + new Date().toISOString().slice(0, 16).replace('T', ' '),
      db: raw
    });
    console.log('已推送到线上：区域 ' + r.counties + ' / 账号 ' + r.users + '（' + r.at + '）');
    return;
  }

  const tk = await login();
  const snap = await req(tk, 'GET', '/api/admin/backup');

  if (cmd === 'check') {
    const lc = localCounts();
    console.log('线上：' + fmt(snap.counts));
    console.log('本地：' + (lc ? fmt(lc) : '（没有 data/db.json）'));
    const keys = ['counties', 'partners', 'points', 'stations', 'cabinets', 'users', 'builds'];
    const bad = lc ? keys.filter(k => (lc[k] || 0) !== (snap.counts[k] || 0)) : [];
    if (bad.length) {
      console.log('\n⚠ 本地与线上不一致：' + bad.join('、'));
      console.log('  部署前请先 pull，否则这次部署会把这些集合覆盖成线上的「旧本地值」。');
      process.exitCode = 2;
    } else {
      console.log('\n✓ 本地与线上条数一致，可以安全部署');
    }
    return;
  }

  if (cmd === 'pull') {
    let snapFile = '';
    if (fs.existsSync(DB_FILE)) {
      fs.mkdirSync(SNAP_DIR, { recursive: true });
      const p2 = n => String(n).padStart(2, '0');
      const t = new Date();
      const stamp = t.getFullYear() + p2(t.getMonth() + 1) + p2(t.getDate()) + '-' + p2(t.getHours()) + p2(t.getMinutes()) + p2(t.getSeconds());
      snapFile = path.join(SNAP_DIR, 'backup-拉取前-' + stamp + '.json');
      fs.copyFileSync(DB_FILE, snapFile);
    }
    fs.writeFileSync(DB_FILE, JSON.stringify(snap.db, null, 2), 'utf8');
    console.log('已拉取线上库 → server/data/db.json（' + snap.at + '，schema ' + (snap.schema || '-') + '）');
    console.log('  条数：' + fmt(snap.counts));
    if (snapFile) console.log('  拉取前的本地文件已存 ' + path.relative(process.cwd(), snapFile));
    return;
  }

  console.log('用法：node tools/sync-online.js pull | push | check');
  process.exitCode = 1;
})().catch(e => {
  console.error('✗ ' + e.message);
  process.exitCode = 1;
});
