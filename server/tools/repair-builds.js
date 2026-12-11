'use strict';
/**
 * 完工记录（builds）抢救工具 —— 部署前必跑一次
 *
 * 背景（真实数据事故）：清库动作曾把 `builds` 写成 `[]`，而它是「pointId → 完工记录」的
 * 对象。于是 `d.builds[PT007] = {...}` 变成往数组上挂命名属性：进程内读得到（bootstrap
 * 用 Object.keys 恰好也能遍历到，页面照常显示「完工 4 张 / 10 kWh」），但 JSON.stringify
 * 只序列化下标项——save()、整库备份、容器重启全都会把这条记录丢掉。
 *
 * 后果：本地 pull 回来的库里 builds 是空的，一旦部署整包覆盖，线上那条完工记录就没了，
 * 点位还停在「验收」，区 A 却显示「完工资料缺」。
 *
 * 这个工具从**线上正在跑的内存**里把每条完工记录抓回来，写进本地 db.json 的 builds 对象；
 * 对「已进入验收但记录已丢」的点位，用 point.buildInfo（提交当时写的，字段同源）重建。
 *
 * 用法：
 *   node tools/repair-builds.js            # 只体检，列出线上/本地各有什么
 *   node tools/repair-builds.js --write    # 写回本地 data/db.json（会先备份原文件）
 *
 * 顺序：sync-online.js pull → repair-builds --write → 部署 server → sync-online.js check
 */
const fs = require('fs');
const path = require('path');

const BASE = process.env.ONLINE_HOST || 'https://station-management-28501.app.workbuddy.host';
const SHARE = process.env.SHARECODE || 'CKGYIV223D';
const USER = process.env.ADMIN_USER || 'Admin';
const PASS = process.env.ADMIN_PASS || 'Admin';
const WRITE = process.argv.indexOf('--write') > -1;

const DATA_DIR = path.resolve(__dirname, '../data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const withShare = p => BASE + p + (p.indexOf('?') > -1 ? '&' : '?') + 'sharecode=' + encodeURIComponent(SHARE);

/** 本地时间（与库里的 'YYYY-MM-DD HH:mm' 口径一致；toISOString 是 UTC，会差 8 小时） */
const nowLocal = () => {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
    ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
};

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
async function get(tk, p) {
  const r = await fetch(withShare(p + (p.indexOf('?') > -1 ? '&' : '?') + 'token=' + encodeURIComponent(tk)));
  const j = await r.json().catch(() => ({ ok: false, message: '响应不是 JSON' }));
  if (!j.ok) throw new Error((j.message || '请求失败') + '（HTTP ' + r.status + '）');
  return j.data;
}

/** 从 point.buildInfo 重建（字段同源：提交建设结果时同时写进 point 和 builds） */
function rebuildFrom(rec) {
  if (!rec || !rec.buildInfo) return null;
  const bi = rec.buildInfo;
  return {
    pointId: rec.id,
    finished: String(bi.at || '').slice(0, 10),
    submittedAt: bi.at || '',
    photos: (rec.photos || []).filter(q => q.cat === 'build').length,
    powerOk: true,
    note: bi.note || '',
    meterReading: bi.meterReading === undefined ? null : bi.meterReading,
    meterNo: bi.meterNo || '',
    deviceCount: bi.deviceCount === undefined ? null : bi.deviceCount,
    deviceNos: bi.deviceNos || '',
    by: bi.by || '',
    rebuiltAt: nowLocal(),
    rebuiltFrom: 'point.buildInfo'
  };
}

(async () => {
  if (!fs.existsSync(DB_FILE)) throw new Error('本地没有 data/db.json，先跑 sync-online.js pull');
  const local = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  const tk = await login();
  const boot = await get(tk, '/api/bootstrap');

  const pts = (boot.points || []).filter(p => p.stage === '建设' || p.stage === '验收' || p.stage === '启用');
  const found = {};      // 线上内存里真实存在的记录
  const rebuilt = {};    // 记录已丢、用 buildInfo 重建的
  const missing = [];    // 都没有的

  for (const p of pts) {
    const d = await get(tk, '/api/points/' + p.id);
    const rec = d.build || null;
    if (rec) { found[p.id] = rec; continue; }
    const rb = rebuildFrom(p);
    if (rb) { rebuilt[p.id] = rb; continue; }
    missing.push(p.code + '（' + p.stage + '）');
  }

  const inLocal = local.builds && !Array.isArray(local.builds) ? Object.keys(local.builds) : [];
  console.log('本地 db.json 里的 builds：' + (inLocal.length ? inLocal.join('、') : '（空）') +
    (Array.isArray(local.builds) ? '  ← 是数组，类型不对' : ''));
  console.log('线上内存里的完工记录：' + (Object.keys(found).length ? Object.keys(found).join('、') : '（无）'));
  if (Object.keys(rebuilt).length) {
    console.log('可按 point.buildInfo 重建：' + Object.keys(rebuilt).join('、') + '（原记录已丢，非本次造成）');
  }
  if (missing.length) console.log('已进入建设态但没有完工记录：' + missing.join('、'));

  if (!WRITE) {
    console.log('\n（体检模式，未写文件；确认无误后加 --write 写回本地）');
    return;
  }

  const next = {};
  // 1) 线上内存的为准
  Object.keys(found).forEach(k => { next[k] = found[k]; });
  // 2) 已丢的按 buildInfo 重建（已有真实记录的不覆盖）
  Object.keys(rebuilt).forEach(k => { if (!next[k]) next[k] = rebuilt[k]; });
  // 3) 本地已存在的对象记录补位（pull 之后通常为空）
  if (local.builds && typeof local.builds === 'object' && !Array.isArray(local.builds)) {
    Object.keys(local.builds).forEach(k => { if (!next[k]) next[k] = local.builds[k]; });
  }
  // 4) 点位已不存在的孤儿记录丢掉（下游页面按 pointId 关联）
  const ids = (local.points || []).map(p => p.id);
  Object.keys(next).forEach(k => { if (ids.indexOf(k) === -1) delete next[k]; });

  if (fs.existsSync(DB_FILE)) {
    // 备份放 data/ 之外：云托管整包上传，data/ 里的副本会被一起打进容器
    const bakDir = path.resolve(__dirname, '../../备份');
    fs.mkdirSync(bakDir, { recursive: true });
    const bak = path.join(bakDir, 'backup-修复前-' + path.basename(DB_FILE).replace(/\.json$/, '') + '-' + Date.now() + '.json');
    fs.copyFileSync(DB_FILE, bak);
    console.log('原文件已备份 → ' + path.basename(bak));
  }
  local.builds = next;
  fs.writeFileSync(DB_FILE, JSON.stringify(local, null, 2), 'utf8');
  console.log('\n✓ 已写回本地：builds = ' + (Object.keys(next).length ? Object.keys(next).join('、') : '（空）'));
  console.log('  下一步：部署 server → node tools/sync-online.js check');
})().catch(e => {
  console.error('✗ ' + e.message);
  process.exitCode = 1;
});
