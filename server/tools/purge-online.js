'use strict';
/**
 * 线上清空业务数据（保留区域 / 合作方 / 租户 / 账号 / 角色 / 参数 / 日志）
 * 运行：
 *   node tools/purge-online.js            # 只体检：把线上各集合条数列出来，并备份到 备份/
 *   node tools/purge-online.js --write    # 真清空（先备份，再 purge）
 *
 * 为什么要有这个脚本：
 *   1. 清库是「不可逆」动作，必须先落一份整库备份到 `换电站管理/备份/`（容器内文件重启即丢）；
 *   2. 清完要能立刻证明「业务集合归零、账号还在」——否则下次部署又会把旧数据推上去；
 *   3. 手工点页面容易点错 scope，脚本里写死 scope=business。
 *
 * 环境变量：BASE / SHARE / ADMIN_ACCOUNT / ADMIN_PASSWORD
 */
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE || 'https://station-management-28501.app.workbuddy.host';
const SHARE = process.env.SHARE || 'CKGYIV223D';
const ACC = process.env.ADMIN_ACCOUNT || 'Admin';
const PW = process.env.ADMIN_PASSWORD || 'Admin';
const WRITE = process.argv.indexOf('--write') > -1;

const BIZ = ['points', 'stations', 'cabinets', 'schemes', 'tasks', 'builds', 'accepts',
  'contracts', 'meters', 'bills', 'inspections', 'orders', 'messages', 'markers'];
const KEEP = ['counties', 'partners', 'tenants', 'users', 'roles', 'params', 'logs'];

const withShare = p => BASE + p + (p.indexOf('?') > -1 ? '&' : '?') + 'sharecode=' + encodeURIComponent(SHARE);

async function req(tk, method, p, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (tk) headers.Authorization = 'Bearer ' + tk;
  // 令牌同时放 query：网关会转一层请求，只放请求头时服务端可能看不到（PC 端也是两处都带）
  let url = p;
  if (tk && url.indexOf('token=') === -1) {
    url = p + (p.indexOf('?') > -1 ? '&' : '?') + 'token=' + encodeURIComponent(tk);
  }
  const r = await fetch(withShare(url), { method, headers, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({ ok: false, message: 'no json' }));
  return { status: r.status, json: j };
}

const count = (d, k) => (k === 'builds'
  ? Object.keys(d[k] || {}).length
  : (Array.isArray(d[k]) ? d[k].length : 0));

(async () => {
  console.log('目标：' + BASE);
  const login = await req(null, 'POST', '/api/auth/password-login', { account: ACC, password: PW });
  if (!login.json.ok) {
    console.error('登录失败：' + JSON.stringify(login.json));
    process.exit(1);
  }
  const tk = login.json.data.token;
  console.log('登录成功：' + login.json.data.user.name + '（' + login.json.data.userId + '）');

  /* [1] 备份整库 */
  console.log('\n[1] 备份整库');
  const bk = await req(tk, 'GET', '/api/admin/backup');
  if (!bk.json.ok) {
    console.error('备份失败：' + JSON.stringify(bk.json));
    process.exit(1);
  }
  const db = bk.json.data.db;
  const dir = path.resolve(__dirname, '../../备份');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const p2 = n => String(n).padStart(2, '0');
  const t0 = new Date();
  const stamp = t0.getFullYear() + p2(t0.getMonth() + 1) + p2(t0.getDate()) + '-' + p2(t0.getHours()) + p2(t0.getMinutes());
  const file = path.join(dir, 'backup-线上清空前-' + stamp + '.json');
  fs.writeFileSync(file, JSON.stringify({ at: bk.json.data.at, counts: bk.json.data.counts, db }, null, 2), 'utf8');
  console.log('  已写入 ' + file + '（' + (fs.statSync(file).size / 1024 / 1024).toFixed(2) + ' MB）');

  /* [2] 现状 */
  const boot = await req(tk, 'GET', '/api/bootstrap');
  if (!boot.json.ok) {
    console.error('读 bootstrap 失败：' + JSON.stringify(boot.json));
    process.exit(1);
  }
  const d = boot.json.data;
  const biz = BIZ.map(k => [k, count(d, k)]).filter(x => x[1] > 0);
  const keep = KEEP.map(k => [k, count(d, k)]);
  console.log('\n[2] 现状');
  console.log('  业务集合：' + (biz.length ? biz.map(x => x[0] + '=' + x[1]).join('、') : '（全空）'));
  console.log('  保留集合：' + keep.map(x => x[0] + '=' + x[1]).join('、'));

  const total = BIZ.reduce((n, k) => n + count(d, k), 0);
  if (!total) {
    console.log('\n业务数据已经是空的，无需清理。');
    process.exit(0);
  }

  if (!WRITE) {
    console.log('\n这是体检模式：加 --write 才会真清空（共 ' + total + ' 条）。');
    process.exit(0);
  }

  /* [3] 清空 */
  console.log('\n[3] 清空业务数据');
  const pg = await req(tk, 'POST', '/api/admin/purge', { confirm: 'PURGE', scope: 'business' });
  if (!pg.json.ok) {
    console.error('清空失败：' + JSON.stringify(pg.json));
    process.exit(1);
  }
  const r = pg.json.data;
  console.log('  已清 ' + r.total + ' 条：' + Object.keys(r.cleared).filter(k => r.cleared[k])
    .map(k => k + ' ' + r.cleared[k]).join('、'));
  console.log('  容器内备份：' + ((r.backup && r.backup.file) || '（无）'));

  /* [4] 复核 */
  console.log('\n[4] 复核');
  const boot2 = await req(tk, 'GET', '/api/bootstrap');
  const d2 = boot2.json.data;
  const left = BIZ.map(k => [k, count(d2, k)]).filter(x => x[1] > 0);
  const keep2 = KEEP.map(k => [k, count(d2, k)]);
  const usersOk = count(d2, 'users') === keep.find(x => x[0] === 'users')[1];
  const ok = left.length === 0 && usersOk && keep2.every(x => x[1] > 0);
  console.log('  业务集合：' + (left.length ? left.map(x => x[0] + '=' + x[1]).join('、') : '已全部归零'));
  console.log('  保留集合：' + keep2.map(x => x[0] + '=' + x[1]).join('、'));
  console.log('  账号数未变：' + (usersOk ? '是（' + count(d2, 'users') + '）' : '否！'));
  console.log('\n' + (ok ? '✓ 清空完成，账号/区域/合作方/日志都在' : '✗ 复核未通过，请检查'));
  process.exit(ok ? 0 : 2);
})().catch(e => { console.error(e); process.exit(1); });
