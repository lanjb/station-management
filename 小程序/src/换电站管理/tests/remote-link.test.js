'use strict';
/* 库文件隔离：本测试会 require 后端 store 并 DB.reset()。
   不指到临时文件，就会把 server/data/db.json 抹成 seed（2026-12-08 踩到）。 */
process.env.DATA_FILE = require('path').join(require('os').tmpdir(),
  'qs-wx-test-db-' + process.pid + '-' + Date.now().toString(36) + '.json');
/**
 * 两端一致性联调测试
 * 运行：node tests/remote-link.test.js
 *
 * 做法：把小程序的 wx.request 直接转发到统一后端（Node fetch），
 * 于是小程序 services/api.js 走的是真实 HTTP 链路，而不是本地数据仓。
 * 验证重点：
 *   1. 小程序读到的是统一库数据（不是各自的演示数据）
 *   2. 小程序写入后，PC 端账号（U01）能看到
 *   3. PC 端写入后，小程序能看到
 *   4. 两端业务规则一致（回单不闭环、缺照片不收、缺凭证不闭环）
 */
const path = require('path');

/* 本机联调：允许直接用手机号模拟「微信已返回手机号」。
   与 WX_APPID/WX_SECRET 是否配置无关；线上环境不会设这个开关。 */
process.env.WX_PHONE_MOCK = '1';
const store = require('../utils/store');

/* ---------------- 模拟 wx（request 转发到真实后端） ---------------- */
const storage = {};
let BASE = '';
const reqLog = [];

global.wx = {
  request(opt) {
    const method = (opt.method || 'GET').toUpperCase();
    reqLog.push(method + ' ' + opt.url.replace(BASE, ''));
    const init = { method, headers: opt.header || {} };
    if (method !== 'GET' && opt.data !== undefined) init.body = JSON.stringify(opt.data);
    fetch(opt.url, init)
      .then(r => r.json())
      .then(d => opt.success && opt.success({ data: d, statusCode: 200 }))
      .catch(e => opt.fail && opt.fail({ errMsg: String(e && e.message || e) }));
  },
  getStorageSync: k => (storage[k] === undefined ? '' : storage[k]),
  setStorageSync: (k, v) => { storage[k] = v; },
  showToast() {},
  showModal() {}
};

/* ---------------- 启动后端 ---------------- */
const { server } = require(path.resolve(__dirname, '../../../../server/index'));
const DB = require(path.resolve(__dirname, '../../../../server/lib/store'));

/* ---------------- 测试框架 ---------------- */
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

const api = require('../services/api');
const auth = require('../utils/auth');

async function main() {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port;
  const CFG = require('../utils/config');
  CFG.apiBase = BASE + '/api';
  DB.reset();

  // 小程序侧的演示身份（合作方现场 / 租户）
  /**
   * 以某身份登录（走服务端 /auth/wx-phone，未配置微信能力时允许直接传手机号）。
   * 身份现在由令牌决定：切换身份 = 重新登录，不再靠传 userId。
   */
  async function loginAs(u) {
    const r = await api.wxLogin({ phone: u.phone });
    if (!r.ok) throw new Error('登录失败（' + u.name + '）：' + r.message);
    return r.data;
  }

  /** PC 端模拟：手机号 + 密码登录换令牌，再用令牌调接口（服务端已不接受直接传 userId） */
  const pcTokens = {};
  async function pcToken(asId) {
    if (pcTokens[asId]) return pcTokens[asId];
    const u = DB.load().users.find(x => x.id === asId);
    const r = await fetch(BASE + '/api/auth/password-login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: u.phone, password: process.env.DEFAULT_PASSWORD || 'Qs@123456' })
    }).then(x => x.json());
    if (!r.ok) throw new Error('PC 账号登录失败（' + asId + '）：' + r.message);
    pcTokens[asId] = r.data.token;
    return pcTokens[asId];
  }
  async function pcCall(method, p, body, asId) {
    const t = await pcToken(asId || 'U01');
    return fetch(BASE + p, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
      body: body ? JSON.stringify(body) : undefined
    }).then(r => r.json());
  }

  const partner = auth.DEMO_USERS.find(u => u.role === 'partner' && u.partnerRole === 'staff');
  const partnerAdmin = auth.DEMO_USERS.find(u => u.role === 'partner' && u.partnerRole === 'admin');
  const tenant = auth.DEMO_USERS.find(u => u.role === 'tenant');

  console.log('\n[1] 链路连通');
  await loginAs(partner);
  const linked = await api.refresh(partner);
  check('小程序连上统一后端', linked === true);
  check('链路状态 online', api.linkState() === 'online', api.linkState());
  check('请求确实走 HTTP，不是本地仓',
    reqLog.some(x => x.indexOf('/bootstrap') > -1) && reqLog.some(x => x.indexOf('/auth/wx-phone') > -1),
    reqLog.slice(0, 3));

  console.log('\n[2] 读到的是统一库数据');
  const db0 = DB.load();
  const pts = await api.listPoints(partner);
  check('点位列表可读', pts.ok && Array.isArray(pts.data), pts.message);
  const unifiedCount = db0.points.filter(p => p.partnerId === 'PA-01').length;
  // 2026-12-08 口径：可见范围只跟所属主体，现场人员与管理员同范围（不再按负责站点裁剪）
  check('现场人员可见点位 = 本合作方全量（与角色无关）',
    pts.data.length > 0 && pts.data.length === unifiedCount,
    { 现场人员: pts.data.length, 合作方全量: unifiedCount });
  check('现场人员看到的点位全部归属本主体',
    pts.data.every(p => p.partnerId === 'PA-01'),
    pts.data.filter(p => p.partnerId !== 'PA-01').map(p => p.name));
  await loginAs(partnerAdmin);
  const adminPts = await api.listPoints(partnerAdmin);
  check('合作方管理员可见该合作方全部点位', adminPts.data.length === unifiedCount,
    { 管理员: adminPts.data.length, 统一库: unifiedCount });
  check('包含小程序独有的临浦/瓜沥点位',
    pts.data.some(p => p.name.indexOf('临浦') > -1) || pts.data.some(p => p.name.indexOf('瓜沥') > -1),
    pts.data.map(p => p.name).slice(0, 5));
  check('点位带拍摄时间与地点（水印信息）',
    pts.data.every(p => (p.photos.site || []).every(x => x.shotAtText !== undefined)));

  console.log('\n[3] 小程序上报 → PC 端可见');
  const before = DB.load().points.length;
  await loginAs(partner);
  const submitted = await api.submitPoint(partner, {
    name: '联调测试点位·北干',
    address: '萧山区北干街道联调路 9 号',
    county: '萧山区',
    location: { lng: 120.27123, lat: 30.19876, accuracy: 8 },
    cable: '10方', cableLen: 42, cabinetCount: 2, baseCount: 2,
    powerLng: 120.27188, powerLat: 30.19831, powerAcc: 7,
    photos: {
      site: [{ label: '现场照片', shotAtText: '2026-11-26 16:20', placeText: '萧山区北干街道', url: '' }],
      around: [{ label: '周边照片', shotAtText: '2026-11-26 16:21', placeText: '萧山区北干街道', url: '' }],
      power: [{ label: '供电照片', shotAtText: '2026-11-26 16:22', placeText: '萧山区北干街道', url: '' }]
    },
    remark: '联调'
  });
  check('小程序上报成功', submitted.ok, submitted.message);
  const after = DB.load().points.length;
  check('统一库新增 1 条点位', after === before + 1, { before, after });
  const newP = DB.load().points.find(p => p.name === '联调测试点位·北干');
  check('后端已生成业务编号', !!(newP && /^XJ-\d{4}-\d{4}$/.test(newP.code)), newP && newP.code);
  check('照片三元信息已落库（time/place）',
    !!(newP && newP.photos.length >= 3 && newP.photos[0].time && newP.photos[0].place));
  check('来源标记为小程序', !!(newP && newP.logs.some(l => l.source === '小程序')));

  // PC 端账号视角
  const pcView = await pcCall('GET', '/api/bootstrap', null, 'U01');
  check('PC 端（运营）能看到小程序上报的点位',
    pcView.ok && pcView.data.points.some(p => p.name === '联调测试点位·北干'));

  console.log('\n[4] PC 端操作 → 小程序可见');
  await pcCall('POST', '/api/points/' + newP.id + '/receive', {}, 'U02');
  await api.refresh(partner);
  const mine = await api.getPoint(partner, newP.id);
  check('小程序看到 PC 端接收后的状态', mine.ok && mine.data.stage === '规划', mine.data && mine.data.stage);

  console.log('\n[5] 两端规则一致');
  // 缺照片上报
  const bad = await api.submitPoint(partner, {
    name: '缺周边照片点位', address: '萧山区测试路 1 号', county: '萧山区',
    location: { lng: 120.35, lat: 30.25, accuracy: 10 },
    cable: '6方', cableLen: 20, cabinetCount: 1, baseCount: 1,
    powerLng: 120.3506, powerLat: 30.2504, powerAcc: 9,
    photos: { site: [{ label: '现场' }], power: [{ label: '供电' }] }
  });
  check('缺类照片上报被拒（服务端拦）', bad.ok === false, bad.message);

  // 工单：小程序回单只到「已回单」，不自闭环
  const db1 = DB.load();
  const paStations = db1.stations.filter(s => s.partnerId === 'PA-01').map(s => s.id);
  const wo = db1.orders.find(o => o.status === '待派单' && paStations.indexOf(o.stationId) > -1)
    || db1.orders.find(o => o.status === '待派单');
  await pcCall('POST', '/api/orders/' + wo.id + '/dispatch', { assignee: '我方运维 · 李工' }, 'U01');
  await api.refresh(partner);
  const sub = await api.submitOrder(partner, wo.id, {
    result: '联调：更换锁扣并复测', photos: { proof: [{ label: '修复后照片' }] }
  });
  check('小程序回单成功', sub.ok, sub.message);
  check('回单后状态为「已回单」而非「已闭环」',
    sub.ok && sub.data.status === '已回单', sub.data && sub.data.status);
  const afterWo = DB.load().orders.find(o => o.id === wo.id);
  check('统一库中该工单同样停在「已回单」', afterWo.status === '已回单', afterWo.status);

  // PC 端闭环 → 小程序看到
  await pcCall('POST', '/api/orders/' + wo.id + '/close', {}, 'U01');
  await api.refresh(partner);
  const closed = await api.getWorkorder(partner, wo.id);
  check('PC 端闭环后小程序显示已闭环', closed.ok && closed.data.status === '已闭环',
    closed.data && closed.data.status);

  console.log('\n[6] 租户端');
  await loginAs(tenant);
  await api.refresh(tenant);
  const tv = await api.tenantView(tenant);
  check('租户视图可读', tv.ok, tv.message);
  const rep = await api.submitRepair(tenant, {
    stationId: DB.load().stations.find(s => s.state === '已启用').id,
    desc: '联调：柜门无法闭合',
    type: '柜体故障',
    photos: {}
  });
  check('租户报修成功进入统一库', rep.ok, rep.message);
  const created = DB.load().orders.filter(o => o.source === '租户直报' && o.desc.indexOf('联调') > -1);
  check('统一库生成租户直报工单', created.length > 0, created.length);
  check('租户报修工单状态为待派单', created.every(o => o.status === '待派单'));

  console.log('\n[7] 巡检异常联动');
  await loginAs(partner);
  const st = DB.load().stations.find(s => s.state === '已启用');
  const insp = await api.submitInspection(partner, {
    stationId: st.id, month: '2026-11',
    items: [
      { key: 'appearance', name: '柜体外观与固定', result: '正常' },
      { key: 'lock', name: '柜门锁具与照明', result: '异常', note: '照明不亮' }
    ],
    abnormal: '柜内照明不亮',
    photos: { scene: [{ label: '巡检照片' }] }
  });
  check('巡检提交成功', insp.ok, insp.message);
  const inspOrder = DB.load().orders.filter(o => o.source === '月巡检异常' && o.desc.indexOf('柜内照明') > -1);
  check('巡检异常自动生成工单', inspOrder.length > 0, inspOrder.length);

  console.log('\n[8] 离线降级');
  CFG.apiBase = 'http://127.0.0.1:1/api';   // 不可达
  CFG.offlineCooldown = 0;
  // 强制重新探测
  const far = await api.refresh(partner);
  check('后端不可达时可降级（refresh 返回 false）', far === false);
  check('链路状态转为 offline', api.linkState() === 'offline', api.linkState());
  const offlineList = await api.listPoints(partner);
  check('离线时仍能读列表（走本地数据仓）', offlineList.ok && offlineList.data.length > 0,
    offlineList.data && offlineList.data.length);

  console.log('\n[9] 链路失败的错误文案（现场能照做）');
  /*
   * 2026-12-11 现场截图：卡片上写着「请求失败：request:fail url not in domain list
   * （检查 request 合法域名与 apiBase）」。现场人员既不知道 url 是哪个，也不知道去哪填。
   * 这里锁死「翻译后必须含域名 + 菜单路径，且不再出现原始 errMsg」。
   */
  const realRequest = global.wx.request;
  CFG.apiBase = 'https://station-management-28501.app.workbuddy.host/api';
  global.wx.request = opt => { opt.fail({ errMsg: 'request:fail url not in domain list' }); };
  await api.refresh(partner);
  const domainErr = api.lastLinkError();
  check('域名未登记被翻译成「服务器域名未登记」', domainErr.indexOf('服务器域名未登记') > -1, domainErr);
  check('文案直接给出要登记的域名',
    domainErr.indexOf('station-management-28501.app.workbuddy.host') > -1, domainErr);
  check('文案指明后台菜单路径', domainErr.indexOf('开发管理') > -1, domainErr);
  check('文案要求同时登记 request 与 downloadFile',
    domainErr.indexOf('request') > -1 && domainErr.indexOf('downloadFile') > -1, domainErr);
  check('不再把原始 errMsg 甩给现场', domainErr.indexOf('url not in domain list') === -1, domainErr);
  check('apiHost 去掉 /api 尾巴',
    api.apiHost() === 'https://station-management-28501.app.workbuddy.host', api.apiHost());

  global.wx.request = opt => { opt.fail({ errMsg: 'request:fail timeout' }); };
  await api.refresh(partner);
  check('超时提示指向信号弱', api.lastLinkError().indexOf('请求超时') > -1, api.lastLinkError());

  global.wx.request = opt => { opt.fail({ errMsg: 'request:fail ssl hand shake error' }); };
  await api.refresh(partner);
  check('证书错误提示检查系统时间', api.lastLinkError().indexOf('证书校验失败') > -1, api.lastLinkError());

  global.wx.request = realRequest;

  console.log('\n----------------------------------------');
  console.log('两端一致性测试：' + pass + ' 通过 / ' + fail + ' 失败');
  if (fail) failures.forEach(f => console.log('   ✗ ' + f));
  console.log('HTTP 请求 ' + reqLog.length + ' 次，样例：' + reqLog.slice(0, 5).join(' | '));

  DB.reset();
  server.close();
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('测试异常：', e); DB.reset(); server.close(); process.exit(1); });
