'use strict';
/**
 * 线上统一库连通性自检（不打本机、不写脏数据）
 * 运行：node tests/online-link.test.js
 *
 * 目的：验证小程序 services/api.js 在「线上 https 统一库 + sharecode」配置下
 *      真的能读到 PC 端那份数据，而不是静默降级到本机缓存。
 *
 * 只做读 + 一次「注定被拒绝」的写（缺必填参数），因此不会污染线上库。
 */
const path = require('path');

const CFG = require('../utils/config');
const store = require('../utils/store');

const reqLog = [];
global.wx = {
  request(opt) {
    const method = (opt.method || 'GET').toUpperCase();
    reqLog.push(method + ' ' + opt.url);
    const init = { method, headers: opt.header || {} };
    if (method !== 'GET' && opt.data !== undefined) init.body = JSON.stringify(opt.data);
    fetch(opt.url, init)
      .then(async r => {
        const text = await r.text();
        let data = text;
        try { data = JSON.parse(text); } catch (e) { /* 保留原始文本，便于诊断 403 页面 */ }
        opt.success && opt.success({ data, statusCode: r.status });
      })
      .catch(e => opt.fail && opt.fail({ errMsg: String((e && e.message) || e) }));
  },
  getStorageSync: () => '',
  setStorageSync: () => {},
  showToast() {},
  showModal() {}
};

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else {
    fail++;
    console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra).slice(0, 300)));
  }
}

const api = require('../services/api');
const auth = require('../utils/auth');

/**
 * 线上登录：小程序真实通道是微信 code 换手机号，自动化造不出 code，
 * 因此这里走 PC 端「手机号+密码」通道拿令牌，再注入给小程序的请求层。
 * 令牌与身份同源，后续所有读写的裁剪范围与小程序真实登录完全一致。
 */
const PW = process.env.DEFAULT_PASSWORD || 'Qs@123456';
async function loginByPassword(phone) {
  const q = CFG.sharecode ? '?sharecode=' + encodeURIComponent(CFG.sharecode) : '';
  const r = await fetch(CFG.apiBase + '/auth/password-login' + q, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: phone, password: PW })
  }).then(x => x.json()).catch(e => ({ ok: false, message: String((e && e.message) || e) }));
  if (r && r.ok && r.data && r.data.token) {
    api.setToken(r.data.token);
    api.clearSessionFatal();
  }
  return r || { ok: false, message: '无响应' };
}

async function main() {
  console.log('\n目标：' + CFG.apiBase + '  sharecode=' + (CFG.sharecode || '(空)'));
  const user = auth.DEMO_USERS.find(u => u.role === 'partner' && u.partnerRole === 'staff');

  console.log('\n[0] 线上登录（身份由令牌决定）');
  const lg = await loginByPassword(user.phone);
  check('登录成功并拿到令牌', lg.ok === true && !!api.getToken(), lg.message);
  if (!lg.ok) {
    console.log('\n登录未通过，后续断言跳过。若线上仍跑旧后端，请先重新部署。');
    console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
    process.exit(1);
  }
  // 身份以登录返回为准（含服务端裁剪后的 counties）：DEMO 样例里写死的范围只是演示值。
  // 2026-12-30 起杭州巧储（PA-01）是平台最高方，该账号 counties 下发为空 = 全域可选。
  const loginUser = (lg.data && lg.data.user) || {};
  const realUser = Object.assign({}, user, {
    scope: Object.assign({}, user.scope, {
      partnerId: loginUser.partnerId || null,
      counties: loginUser.counties || [],
      isPlatform: !!loginUser.isPlatform
    })
  });
  const isPlatform = !!loginUser.isPlatform;

  console.log('\n[1] 链路连通');
  const linked = await api.refresh(realUser, true);
  check('连上线上统一库', linked === true, api.linkInfo());
  check('链路状态 online', api.linkState() === 'online', api.linkInfo());
  check('请求 URL 已带 sharecode', reqLog.length > 0 && reqLog[0].indexOf('sharecode=') > -1, reqLog.slice(0, 1));

  if (!linked) {
    console.log('\n链路未打通，后续断言跳过。诊断：' + api.linkInfo().error);
    console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
    process.exit(1);
  }

  console.log('\n[2] 读到的是线上统一库（与 PC 端同一份）');
  const pts = await api.listPoints(realUser, {});
  check('点位列表可读', pts && pts.ok === true, pts && pts.code);
  const rows = (pts && pts.data && (pts.data.list || pts.data.rows)) || (pts && pts.data) || [];
  const list = Array.isArray(rows) ? rows : [];
  const localDb = store.db();
  // 平台最高方（杭州巧储）默认全域；普通合作方仍按主体 + 区域裁剪
  if (isPlatform) {
    check('平台最高方身份：默认全域点位（不按本主体/区域裁剪）',
      list.length === localDb.points.length, { local: localDb.points.length, remote: list.length });
  } else {
    check('合作方身份只看到本方点位（数据范围生效）', list.length <= 22, list.length);
  }

  // 关键证据：回灌后本机数据仓里的点位应与该身份在服务端可见的点位一致，
  // 说明小程序拿到的不是自己那套演示数据，而是 PC 端同一个库（差异仅来自按身份裁剪）。
  check('本机视图层已回灌统一库数据（同身份点数一致）',
    localDb.points.length === list.length,
    { local: localDb.points.length, remote: list.length });

  // 换我方规划身份，范围应不小于合作方（裁剪来自服务端而非本机残留）
  const partnerCount = list.length;
  const planner = auth.DEMO_USERS.find(u => u.role === 'our');
  const plg = await loginByPassword(planner.phone);
  // 账号软删除上线后，演示账号也可能被人在线上删掉：这不是代码回归，
  // 明确报「跳过」而不是红掉整个联调，恢复该账号后再跑即可完整校验
  if (!plg.ok && (/已删除/.test(plg.message || '') || plg.code === 'USER_DELETED')) {
    console.log('  ! 我方演示账号（' + planner.phone + '）已在线上被软删除，跳过「我方全量可见」比对；恢复该账号后重跑可完整验证');
  } else {
    check('换我方账号登录成功', plg.ok === true, plg.message);
    await api.refresh(planner, true);
    const all = await api.listPoints(planner, {});
    const allRows = (all && all.data && (all.data.list || all.data.rows)) || (all && all.data) || [];
    check('我方同库同源看到全量点位（不少于合作方可见数）',
      Array.isArray(allRows) && allRows.length >= partnerCount,
      { mine: (allRows && allRows.length) || 0, partner: partnerCount });
  }

  const stations = await api.listStations(realUser, '');
  check('站点列表可读', stations && stations.ok === true, stations && stations.code);

  const orders = await api.listWorkorders(realUser, 'todo');
  check('工单列表可读', orders && orders.ok === true, orders && orders.code);

  console.log('\n[3] 写通路可达（缺参请求应被服务端以 JSON 拒绝，而不是 403 网关页）');
  const bad = await api.submitPoint(realUser, { name: '', address: '' });
  check('写接口返回业务化拒绝', bad && bad.ok === false && !!bad.code, bad);
  check('链路仍判定为 online（业务拒绝不等于离线）', api.linkState() === 'online', api.linkInfo());

  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(e => { console.error(e); process.exit(1); });
