'use strict';
/* 库文件隔离：本测试会 require 后端 store 并 DB.reset()。
   不指到临时文件，就会把 server/data/db.json 抹成 seed —— 下次部署再推上线，
   线上真实数据被冲掉（2026-12-08 已踩过一次）。 */
process.env.DATA_FILE = require('path').join(require('os').tmpdir(),
  'qs-wx-test-db-' + process.pid + '-' + Date.now().toString(36) + '.json');
/**
 * 登录端到端测试（小程序微信手机号 / PC 手机号+密码 / 令牌）
 * 运行：node tests/login-flow.test.js
 *
 * 做法与 remote-link 相同：把 wx.request 转发到统一后端，走真实 HTTP。
 * 验证重点（用户诉求「两端数据一致 + PC 端管人 + 小程序免密登录」）：
 *   1. 微信手机号未开通 → 给出可理解的原因，且不留下登录态
 *   2. PC 端注册的账号，小程序立刻能用该微信手机号登录（不要密码、不发短信）
 *   3. 登录后拿到的身份与服务端裁剪后的范围一致（不是前端自己猜的）
 *   4. 改负责站点后，小程序重登即按新范围裁剪
 *   5. PC 端停用账号后：小程序再登录被拒，已登录的会话也被踢
 *   6. 角色映射（合作方 / 我方 / 租户）正确
 *   7. 退出登录清干净令牌，不留可复用的凭据
 */
const path = require('path');

/* 本机联调：允许直接用手机号模拟「微信已返回手机号」。
   与 WX_APPID/WX_SECRET 是否配置无关；线上环境不会设这个开关。 */
process.env.WX_PHONE_MOCK = '1';

const storage = {};
let BASE = '';

global.wx = {
  request(opt) {
    const method = (opt.method || 'GET').toUpperCase();
    const init = { method, headers: opt.header || {} };
    if (method !== 'GET' && opt.data !== undefined) init.body = JSON.stringify(opt.data);
    fetch(opt.url, init)
      .then(r => r.json())
      .then(d => opt.success && opt.success({ data: d, statusCode: 200 }))
      .catch(e => opt.fail && opt.fail({ errMsg: String((e && e.message) || e) }));
  },
  getStorageSync: k => (storage[k] === undefined ? '' : storage[k]),
  setStorageSync: (k, v) => { storage[k] = v; },
  removeStorageSync: k => { delete storage[k]; },
  showToast() {},
  showModal() {},
  showActionSheet() {},
  reLaunch() {}
};

// auth.setSession 会通过 getApp() 同步全局登录态，Node 下给个空壳
global.getApp = () => ({ globalData: {} });

const { server } = require(path.resolve(__dirname, '../../../../server/index'));
const DB = require(path.resolve(__dirname, '../../../../server/lib/store'));
const api = require('../services/api');
const auth = require('../utils/auth');
const CFG = require('../utils/config');

const PW = process.env.DEFAULT_PASSWORD || 'Qs@123456';

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else {
    fail++;
    failures.push(name + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra)));
    console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra)));
  }
}

async function main() {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port;
  CFG.apiBase = BASE + '/api';
  CFG.sharecode = '';
  DB.reset();

  /* PC 端：手机号 + 密码换令牌（服务端已不接受直接传 userId） */
  const pcTokens = {};
  async function pcTokenOf(id) {
    if (pcTokens[id]) return pcTokens[id];
    const u = DB.load().users.find(x => x.id === id);
    const r = await fetch(BASE + '/api/auth/password-login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: u.phone, password: PW })
    }).then(x => x.json());
    if (!r.ok) throw new Error('PC 账号登录失败（' + id + '）：' + r.message);
    pcTokens[id] = r.data.token;
    return pcTokens[id];
  }
  async function pcCall(method, p, body, asId) {
    const t = await pcTokenOf(asId || 'U01');
    const r = await fetch(BASE + p, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: r.status, json: await r.json().catch(() => ({})) };
  }

  /* ---------- 1. 未开通 ---------- */
  console.log('\n[1] 微信手机号未开通');
  const noAcc = await api.wxLogin({ phone: '13900009999' });
  check('未开通手机号给出可理解的原因', noAcc.ok === false && /尚未开通/.test(noAcc.message || ''), noAcc.message);
  check('未开通时不留登录态', !api.getToken());

  /* ---------- 2. PC 建号 → 小程序登录 ---------- */
  console.log('\n[2] PC 端建号 → 小程序用该手机号登录');
  const created = await pcCall('POST', '/api/users', {
    name: '联调小王', phone: '13866667777', role: 'partner_staff',
    partnerId: 'PA-01', title: '选址员', password: 'Init@2026'
  }, 'U01');
  check('PC 端建号成功', created.json.ok, created.json.message);
  const uid = created.json.data && created.json.data.id;

  const lg = await api.wxLogin({ phone: '13866667777' });
  check('小程序微信手机号登录成功', lg.ok === true && !!api.getToken(), lg.message);
  check('令牌落到本机存储（重启免登录）', !!storage['qs.token']);
  const user = auth.fromServer(lg.data.user);
  check('身份映射为合作方现场人员',
    !!user && user.role === 'partner' && user.partnerRole === 'staff', user && user.role);
  check('登录后不需要密码（本机不存密码）', !/password/i.test(JSON.stringify(storage)), Object.keys(storage));

  /* ---------- 3. 范围与 PC 端一致 ---------- */
  console.log('\n[3] 登录后范围与 PC 端一致');
  const pulled = await api.refresh(user, true);
  check('拉取统一库成功', pulled === true);
  const myPts = await api.listPoints(user);
  check('能看到点位列表', myPts.ok && Array.isArray(myPts.data), myPts.message);
  const dbNow = DB.load();
  const partnerPts = dbNow.points.filter(p => p.partnerId === 'PA-01');
  check('可见点位不越出本合作方', myPts.data.every(p => p.partnerId === 'PA-01'),
    { 可见: myPts.data.length, 本合作方: partnerPts.length });
  // 同一账号用 PC 端的令牌读，数量必须一样——两端同库同裁剪
  const same = await fetch(BASE + '/api/bootstrap', {
    headers: { Authorization: 'Bearer ' + api.getToken() }
  }).then(r => r.json());
  check('同一账号在 PC 端读到同样多的点位',
    same.ok && same.data.points.length === myPts.data.length,
    { 小程序: myPts.data.length, PC同令牌: same.ok ? same.data.points.length : 'x' });

  /* ---------- 4. 改参与站点不影响可见范围（2026-12-08 口径） ---------- */
  console.log('\n[4] 改参与站点 → 可见范围不变，只影响派单');
  const st1 = dbNow.stations.find(s => s.partnerId === 'PA-01').id;
  const upd = await pcCall('PUT', '/api/users/' + uid, { stationIds: [st1] }, 'U01');
  check('PC 端改参与站点成功', upd.json.ok, upd.json.message);
  const lg2 = await api.wxLogin({ phone: '13866667777' });
  const user2 = auth.fromServer(lg2.data.user);
  await api.refresh(user2, true);
  const pts2 = await api.listPoints(user2);
  check('改参与站点后可见点位数量不变（范围只跟主体）',
    pts2.data.length === myPts.data.length,
    { 改前: myPts.data.length, 改后: pts2.data.length });
  check('参与站点已写到账号上（派单依据）',
    (lg2.data.user.stationIds || []).indexOf(st1) > -1, lg2.data.user.stationIds);

  /* ---------- 5. 停用即生效 ---------- */
  console.log('\n[5] PC 端停用 → 登录被拒、会话被踢');
  await pcCall('PUT', '/api/users/' + uid, { status: '停用' }, 'U01');
  const denied = await api.wxLogin({ phone: '13866667777' });
  check('停用后小程序登录被拒', denied.ok === false && /停用/.test(denied.message || ''), denied.message);
  const relinked = await api.refresh(user2, true);
  check('强制刷新被服务端拒绝（账号已停用）', relinked === false);
  const after = await api.listStations(user2);
  check('被踢后不再读本机缓存（直接 SESSION_INVALID）',
    after.ok === false && (after.code === 'SESSION_INVALID' || after.fatal === true), after.code);
  await pcCall('PUT', '/api/users/' + uid, { status: '启用' }, 'U01');

  /* ---------- 6. 角色映射 ---------- */
  console.log('\n[6] 角色映射');
  const tenantPhone = DB.load().users.find(u => u.id === 'U05').phone;
  const tl = await api.wxLogin({ phone: tenantPhone });
  const tu = auth.fromServer(tl.data.user);
  check('租户账号映射为 tenant', !!tu && tu.role === 'tenant', tu && tu.role);
  const ourPhone = DB.load().users.find(u => u.id === 'U02').phone;
  const ol = await api.wxLogin({ phone: ourPhone });
  const ou = auth.fromServer(ol.data.user);
  check('我方账号映射为 our', !!ou && ou.role === 'our', ou && ou.role);
  check('我方账号带能力项（决定页面按钮）', Array.isArray(ou.caps) && ou.caps.length > 0, ou && ou.caps && ou.caps.length);

  /* ---------- 7. 退出 ---------- */
  console.log('\n[7] 退出登录');
  api.logout();
  check('令牌清空', !api.getToken() && !storage['qs.token']);
  const out = await api.listPoints(user2);
  check('退出后不再能取数（不读上一个人的缓存）', out.ok === false && out.code === 'SESSION_INVALID', out.code);

  console.log('\n----------------------------------------');
  console.log('登录端到端：' + pass + ' 通过 / ' + fail + ' 失败');
  if (fail) failures.forEach(f => console.log('   ✗ ' + f));

  DB.reset();
  server.close();
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('测试异常：', e); DB.reset(); server.close(); process.exit(1); });
