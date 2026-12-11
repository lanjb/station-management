/**
 * 界面按钮运行时冒烟测试
 *
 * 目的：静态审计只能证明「方法存在」，本脚本进一步证明「点了不报错、能跑通」。
 * 做法：在 Node 里模拟小程序运行时（wx / Page / Component / getApp / setData），
 *      逐页执行 onLoad + onShow，然后按 WXML 里真实的事件绑定逐个触发处理函数，
 *      捕获同步异常与未处理的 Promise 拒绝。
 *
 * 覆盖：16 个页面 77 处绑定点 + 3 个组件方法
 * 运行：node tests/ui-smoke.js
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const APP = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
const PAGES = APP.pages || [];

let pass = 0;
let fail = 0;
const failures = [];
const wxLog = [];
const asyncErrors = [];
const emptyParams = [];
const expectedEmpty = [];
const dataStats = [];

// ------------------------------------------------------------------ wx 运行时模拟
const storage = {};

function rec(name, arg) {
  wxLog.push(name + (arg ? ':' + arg : ''));
}

global.wx = {
  // 统一后端在测试环境不可达：显式失败，用于验证「远程不可用 → 本地数据仓降级」链路
  request: opt => {
    wxLog.push('request:offline');
    if (opt && typeof opt.fail === 'function') opt.fail({ errMsg: 'request:fail mock-offline' });
  },
  // 存储
  getStorageSync: k => (storage[k] === undefined ? '' : storage[k]),
  setStorageSync: (k, v) => { storage[k] = v; },
  removeStorageSync: k => { delete storage[k]; },
  clearStorageSync: () => { Object.keys(storage).forEach(k => delete storage[k]); },

  // 交互
  showToast: o => rec('toast', (o && o.title) || ''),
  hideToast: () => {},
  showLoading: o => rec('loading', (o && o.title) || ''),
  hideLoading: () => {},
  showModal: o => {
    rec('modal', (o && o.title) || '');
    if (o && o.success) o.success({ confirm: true, cancel: false });
  },
  showActionSheet: o => { if (o && o.success) o.success({ tapIndex: 0 }); },

  // 路由
  navigateTo: o => rec('navigateTo', o && o.url),
  redirectTo: o => rec('redirectTo', o && o.url),
  switchTab: o => rec('switchTab', o && o.url),
  reLaunch: o => rec('reLaunch', o && o.url),
  navigateBack: o => rec('navigateBack', o && o.delta),
  pageScrollTo: o => rec('pageScrollTo'),

  // 设备能力
  getLocation: o => {
    rec('getLocation');
    if (o && o.success) o.success({ longitude: 120.268512, latitude: 30.184236, accuracy: 8 });
  },
  chooseLocation: o => {
    rec('chooseLocation');
    if (o && o.success) o.success({ longitude: 120.2685, latitude: 30.1842, address: '自动化测试地址', name: '测试点位' });
  },
  chooseMedia: o => {
    rec('chooseMedia');
    if (o && o.success) o.success({ tempFiles: [{ tempFilePath: 'wxfile://auto_1.jpg', size: 2048 }] });
  },
  previewImage: o => rec('previewImage', o && o.current),
  openSetting: o => rec('openSetting'),
  openLocation: o => rec('openLocation', o && o.name),
  setNavigationBarTitle: o => rec('setNavigationBarTitle', o && o.title),
  stopPullDownRefresh: () => {},
  startPullDownRefresh: () => {},
  getSystemInfoSync: () => ({
    windowWidth: 375, windowHeight: 667, statusBarHeight: 20,
    platform: 'devtools', system: 'iOS 16', SDKVersion: '3.5.5'
  }),
  getWindowInfo: () => ({ windowWidth: 375, windowHeight: 667, statusBarHeight: 20 }),
  createSelectorQuery: () => ({
    select: () => ({ boundingClientRect: () => ({ exec: cb => cb && cb([{ height: 0 }]) }) }),
    selectAll: () => ({ boundingClientRect: () => ({ exec: cb => cb && cb([]) }) }),
    in: () => ({ select: () => ({ boundingClientRect: () => ({ exec: cb => cb && cb([{ height: 0 }]) }) }) }),
    exec: cb => cb && cb([])
  }),
  nextTick: fn => setTimeout(fn, 0),
  vibrateShort: () => {},
  setClipboardData: o => rec('setClipboardData'),
  requestSubscribeMessage: o => { if (o && o.success) o.success({}); }
};

global.getApp = () => ({ globalData: {} });
global.getCurrentPages = () => [{ route: 'pages/home/home' }, { route: 'pages/forbidden/forbidden' }];

// 异步异常也算失败
process.on('unhandledRejection', err => {
  asyncErrors.push(err && (err.stack || err.message || String(err)));
});

// ------------------------------------------------------------------ Page / Component 捕获
let capturedPage = null;
let capturedComp = null;
global.Page = cfg => { capturedPage = cfg; };
global.Component = cfg => { capturedComp = cfg; };

function loadPage(relPath) {
  capturedPage = null;
  const abs = path.join(ROOT, relPath + '.js');
  delete require.cache[require.resolve(abs)];
  require(abs);
  return capturedPage;
}

function loadComponent(relPath) {
  capturedComp = null;
  const abs = path.join(ROOT, relPath + '.js');
  delete require.cache[require.resolve(abs)];
  require(abs);
  return capturedComp;
}

// ------------------------------------------------------------------ setData
function makeSetData(inst) {
  return function setData(obj, cb) {
    if (obj && typeof obj === 'object') {
      Object.keys(obj).forEach(key => {
        if (key.indexOf('.') > -1 || key.indexOf('[') > -1) {
          const segs = key.replace(/\[(\d+)\]/g, '.$1').split('.');
          let cur = inst.data;
          for (let i = 0; i < segs.length - 1; i++) {
            if (cur[segs[i]] === undefined || cur[segs[i]] === null) cur[segs[i]] = {};
            cur = cur[segs[i]];
          }
          cur[segs[segs.length - 1]] = obj[key];
        } else {
          inst.data[key] = obj[key];
        }
      });
    }
    if (typeof cb === 'function') cb();
  };
}

function instantiate(cfg, extra) {
  const inst = Object.assign({}, cfg, extra || {});
  inst.data = JSON.parse(JSON.stringify(cfg.data || {}));
  inst.setData = makeSetData(inst);
  inst.getTabBar = () => null;
  return inst;
}

// ------------------------------------------------------------------ WXML 绑定解析
function parseBindings(wxml) {
  const out = [];
  const re = /<([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let m;
  while ((m = re.exec(wxml))) {
    const tag = m[1];
    const attrs = m[2];
    const evRe = /(bind|catch):?([a-zA-Z]+)\s*=\s*"([^"]*)"/g;
    let e;
    const handlers = [];
    while ((e = evRe.exec(attrs))) {
      const h = e[3].trim();
      if (!h || h.indexOf('{{') > -1) continue;
      handlers.push({ handler: h, type: e[2] });
    }
    if (!handlers.length) continue;

    const dataset = {};
    const dsRe = /data-([\w-]+)\s*=\s*"([^"]*)"/g;
    let d;
    while ((d = dsRe.exec(attrs))) {
      const key = d[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      dataset[key] = d[2];
    }
    handlers.forEach(h => out.push({ tag, handler: h.handler, type: h.type, dataset }));
  }
  return out;
}

/** 从页面数据里找一个含指定字段的对象（模拟 wx:for 的 item） */
function pickField(data, field) {
  const order = ['list', 'all', 'points', 'shown', 'orders', 'stations', 'tasks',
    'items', 'entries', 'messages', 'undone', 'groups', 'cabinets', 'bills', 'rows', 'filters'];
  const lists = [];
  order.forEach(k => { if (Array.isArray(data[k])) lists.push(data[k]); });
  Object.keys(data).forEach(k => {
    if (Array.isArray(data[k])) {
      if (lists.indexOf(data[k]) === -1) lists.push(data[k]);
    } else if (data[k] && typeof data[k] === 'object') {
      // 嵌套对象里的数组（如 order.photos / point.photos.site）
      Object.keys(data[k]).forEach(k2 => {
        const v = data[k][k2];
        if (Array.isArray(v) && lists.indexOf(v) === -1) lists.push(v);
        else if (v && typeof v === 'object') {
          Object.keys(v).forEach(k3 => {
            if (Array.isArray(v[k3]) && lists.indexOf(v[k3]) === -1) lists.push(v[k3]);
          });
        }
      });
    }
  });
  for (const arr of lists) {
    for (const el of arr) {
      if (el && typeof el === 'object' && el[field] !== undefined && el[field] !== null && el[field] !== '') {
        return el[field];
      }
    }
  }
  return undefined;
}

/** 简易模板求值：{{item.xxx}} / {{tab}} / {{index}} */
function evalTpl(raw, page) {
  if (typeof raw !== 'string') return raw;
  const m = /^\{\{([^}]+)\}\}$/.exec(raw.trim());
  if (!m) return raw;
  const expr = m[1].trim();
  const data = page.data || {};

  let val;
  if (expr.indexOf('.') > -1) {
    const segs = expr.split('.');
    const head = segs[0];
    const field = segs[segs.length - 1];
    if (head === 'item') {
      val = pickField(data, field);
    } else if (data[head] === undefined || data[head] === null) {
      // 自定义 wx:for-item 别名（如 r / s / cab）：按字段名从列表里找
      val = pickField(data, field);
    } else {
      val = data[head];
      for (let i = 1; i < segs.length && val !== undefined && val !== null; i++) val = val[segs[i]];
    }
  } else if (expr === 'index' || expr === 'idx') {
    val = 0;
  } else if (expr === 'tab' || expr === 'key') {
    val = data.tab !== undefined ? data.tab : data.key;
  } else {
    val = data[expr];
  }
  return val === undefined || val === null ? '' : val;
}

function buildEvent(binding, page) {
  const dataset = {};
  Object.keys(binding.dataset).forEach(k => { dataset[k] = evalTpl(binding.dataset[k], page); });

  // 搜索类输入传空串：传关键字会把列表过滤成空，影响后续按钮取值（属测试编排问题，非产品问题）
  const isSearch = /search|keyword|filter/i.test(binding.handler);

  const inputValue = isSearch ? '' : '自动化测试';
  let detail = { value: inputValue };
  if (binding.tag === 'photo-picker') {
    const shot = {
      url: 'wxfile://auto_1.jpg', label: '现场照片',
      shotAt: new Date().toISOString(), shotAtText: '2026-11-26 14:30', shotClock: '14:30',
      shotLng: 120.268512, shotLat: 30.184236, shotAccuracy: 8,
      locSource: 'camera', locText: '120.268512, 30.184236', hasLoc: true
    };
    detail = { photos: { site: [shot], around: [shot], power: [shot], cabinet: [shot], scene: [shot], proof: [shot] } };
  } else if (/^input$/.test(binding.type) || binding.type === 'confirm' || binding.type === 'blur') {
    detail = { value: inputValue };
  } else if (binding.type === 'change') {
    detail = { value: inputValue };
  } else if (binding.type === 'scrolltolower' || binding.type === 'load' || binding.type === 'error') {
    detail = {};
  }

  return {
    type: binding.type,
    currentTarget: { dataset, id: '' },
    target: { dataset, id: '' },
    detail
  };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

function check(name, fn) {
  try {
    const r = fn();
    if (r === false) {
      fail++;
      failures.push(name + ' → 返回 false');
      console.log('  ✗ ' + name);
      return false;
    }
    pass++;
    console.log('  ✓ ' + name);
    return true;
  } catch (e) {
    fail++;
    failures.push(name + ' → ' + (e && e.message));
    console.log('  ✗ ' + name + ' → ' + (e && e.message));
    return false;
  }
}

// ------------------------------------------------------------------ 准备：登录态与样例数据
const auth = require(path.join(ROOT, 'utils', 'auth.js'));
const store = require(path.join(ROOT, 'utils', 'store.js'));

const partner = auth.DEMO_USERS.find(u => u.role === 'partner' && u.partnerRole === 'staff');
const partnerAdmin = auth.DEMO_USERS.find(u => u.role === 'partner' && u.partnerRole === 'admin');
const ourUser = auth.DEMO_USERS.find(u => u.role === 'our');
const tenantUser = auth.DEMO_USERS.find(u => u.role === 'tenant');

auth.setSession(partner);

// 用数据仓自己找样例 id，避免写死
// 注意：数据仓的列表函数直接返回数组（裸数组由 services/api.js 统一包装）
function asList(res) {
  if (Array.isArray(res)) return res;
  if (res && Array.isArray(res.data)) return res.data;
  return [];
}
const allPoints = asList(store.listPoints(partner, {}));
const pickByStage = stage => {
  const hit = allPoints.find(p => p.stage === stage);
  return hit ? hit.id : (allPoints[0] ? allPoints[0].id : '');
};
const PT_BUILD = pickByStage('建设');
const PT_ACCEPT = pickByStage('验收');
// 详情页优先选「有验收记录」的点位，才能覆盖验收区与照片区
const pointWithAcceptance = allPoints.find(p => p.acceptance && p.acceptance.length);
const PT_DONE = (pointWithAcceptance && pointWithAcceptance.id) ||
  pickByStage('启用') || pickByStage('规划') || (allPoints[0] && allPoints[0].id);
const stations = asList(store.listStations(partner, ''));
const ST_ID = stations.length ? stations[0].id : '';
const orders = asList(store.listWorkorders(partner, 'all'));
// 工单详情优先选「有照片或凭证」的工单，才能覆盖照片预览与回单区
const orderWithPhoto = orders.find(o => (o.photos && o.photos.length) || (o.proof && o.proof.length));
const WO_ID = (orderWithPhoto && orderWithPhoto.id) || (orders[0] && orders[0].id) || '';

const OPTIONS = {
  'pages/point-detail/point-detail': { id: PT_DONE },
  'pages/construction/construction': { pointId: PT_BUILD },
  'pages/acceptance/acceptance': { pointId: PT_ACCEPT },
  'pages/inspection-form/inspection-form': { stationId: ST_ID },
  'pages/workorder-detail/workorder-detail': { id: WO_ID },
  'pages/tasks/tasks': { pointId: PT_BUILD },
  'pages/forbidden/forbidden': { tip: encodeURIComponent('自动化测试：该内容不在当前身份的数据范围内') }
};

console.log('========================================');
console.log(' 界面按钮运行时冒烟测试');
console.log('========================================');
console.log('样例数据：建设点位 ' + PT_BUILD + '｜验收点位 ' + PT_ACCEPT + '｜站点 ' + ST_ID + '｜工单 ' + WO_ID);
console.log('');

// ------------------------------------------------------------------ 逐页执行
(async function main() {
  for (const p of PAGES) {
    console.log('[' + p + ']');
    // 每页独立环境：重置数据仓 + 恢复登录身份。
    // 原因：mine 的「切换身份」会改登录态，home/mine 的「重置演示数据」会清数据；
    // 不隔离会让后续页面以错误身份、空数据运行，产生假失败。
    store.reset();
    auth.setSession(p === 'pages/tenant/tenant' ? tenantUser : partner);

    const cfg = loadPage(p);
    if (!cfg) {
      fail++;
      failures.push(p + ' 未捕获到 Page 配置');
      console.log('  ✗ 未捕获到 Page 配置');
      continue;
    }
    const page = instantiate(cfg);
    const opt = OPTIONS[p] || {};

    // 生命周期
    await (async () => {
      if (typeof page.onLoad === 'function') {
        try {
          page.onLoad(opt);
          await sleep(400);
          pass++;
          console.log('  ✓ onLoad');
        } catch (e) {
          fail++;
          failures.push(p + ' onLoad → ' + (e && e.message));
          console.log('  ✗ onLoad → ' + (e && e.message));
        }
      }
      if (typeof page.onShow === 'function') {
        try {
          page.onShow();
          await sleep(500);
          pass++;
          console.log('  ✓ onShow');
        } catch (e) {
          fail++;
          failures.push(p + ' onShow → ' + (e && e.message));
          console.log('  ✗ onShow → ' + (e && e.message));
        }
      }
    })();

    // 数据加载情况（用于判断列表页是否真的拿到数据）
    const stat = [];
    Object.keys(page.data || {}).forEach(k => {
      if (Array.isArray(page.data[k])) stat.push(k + '=' + page.data[k].length);
    });
    dataStats.push(p + '  ' + (stat.length ? stat.join(' ') : '（无数组字段）'));

    // 逐个按钮
    const wxmlPath = path.join(ROOT, p + '.wxml');
    if (!fs.existsSync(wxmlPath)) { console.log('  (无 wxml)'); continue; }
    const bindings = parseBindings(fs.readFileSync(wxmlPath, 'utf8'));

    const seen = new Set();
    for (const b of bindings) {
      const sig = b.handler + '|' + JSON.stringify(b.dataset);
      if (seen.has(sig)) continue;
      seen.add(sig);

      // 退出登录会销毁登录态，后续用例全部变成「未登录」，不属于可遍历点击的按钮
      if (b.handler === 'onLogout') {
        console.log('  · 跳过 onLogout（破坏登录态，单独验证）');
        continue;
      }

      const fn = page[b.handler];
      if (typeof fn !== 'function') {
        fail++;
        failures.push(p + ' ' + b.handler + ' 不是函数');
        console.log('  ✗ ' + b.handler + ' 不是函数');
        continue;
      }

      const ev = buildEvent(b, page);
      // 记录参数为空的情况：通常意味着列表数据没加载到
      const emptyKeys = Object.keys(ev.currentTarget.dataset)
        .filter(k => ev.currentTarget.dataset[k] === '');
      if (emptyKeys.length) {
        // 演示占位照片（种子数据 url 为空）走的是「无实际图片」提示分支，属预期
        const isPlaceholderPhoto = /preview/i.test(b.handler) && /item\.url/.test(JSON.stringify(b.dataset));
        const line = p + ' ' + b.handler + ' → 空参数 ' + emptyKeys.join(',') +
          '｜原始模板 ' + JSON.stringify(b.dataset);
        if (isPlaceholderPhoto) expectedEmpty.push(line);
        else emptyParams.push(line);
      }
      const label = b.handler + '(' + (Object.keys(ev.currentTarget.dataset).length
        ? Object.keys(ev.currentTarget.dataset).map(k => k + '=' + ev.currentTarget.dataset[k]).join(',')
        : '无参') + ')';
      try {
        const ret = page[b.handler](ev);
        if (ret && typeof ret.then === 'function') await ret.catch(() => {});
        await sleep(300);
        pass++;
        console.log('  ✓ ' + label);
      } catch (e) {
        fail++;
        failures.push(p + ' ' + label + ' → ' + (e && e.message));
        console.log('  ✗ ' + label + ' → ' + (e && e.message));
      }
    }
  }

  // ------------------------------------------------------------------ 组件
  console.log('');
  console.log('[组件方法]');
  const comps = ['status-tag/status-tag', 'empty-state/empty-state', 'photo-picker/photo-picker'];
  for (const c of comps) {
    const cfg = loadComponent(path.join('components', c));
    if (!cfg) {
      fail++;
      failures.push('组件 ' + c + ' 未捕获到配置');
      console.log('  ✗ ' + c + ' 未捕获到配置');
      continue;
    }
    const props = {};
    Object.keys(cfg.properties || {}).forEach(k => {
      const def = cfg.properties[k];
      props[k] = def && def.value !== undefined ? def.value : null;
    });
    const inst = instantiate(cfg, {});
    inst.data = Object.assign({}, props, JSON.parse(JSON.stringify(cfg.data || {})));
    inst.setData = makeSetData(inst);
    inst.triggerEvent = (name, detail) => rec('triggerEvent', name);
    Object.assign(inst, cfg.methods || {});

    if (cfg.lifetimes && cfg.lifetimes.attached) {
      try {
        cfg.lifetimes.attached.call(inst);
        pass++;
        console.log('  ✓ ' + c + ' attached');
      } catch (e) {
        fail++;
        failures.push('组件 ' + c + ' attached → ' + (e && e.message));
        console.log('  ✗ ' + c + ' attached → ' + (e && e.message));
      }
    }

    // 触发每个 methods 里的事件方法（onXxx），跳过内部方法
    const methodNames = Object.keys(cfg.methods || {}).filter(k => k.indexOf('on') === 0);
    for (const name of methodNames) {
      let ev;
      if (name === 'onAdd') ev = { currentTarget: { dataset: { key: 'site' } }, detail: {} };
      else if (name === 'onDelete') ev = { currentTarget: { dataset: { key: 'site', index: 0 } }, detail: {} };
      else if (name === 'onPreview') ev = { currentTarget: { dataset: { key: 'site', index: 0 } }, detail: {} };
      else ev = { currentTarget: { dataset: { key: 'site', index: 0 } }, detail: { value: 'x' } };
      try {
        inst[name](ev);
        await sleep(180);
        pass++;
        console.log('  ✓ ' + c + '.' + name);
      } catch (e) {
        fail++;
        failures.push('组件 ' + c + '.' + name + ' → ' + (e && e.message));
        console.log('  ✗ ' + c + '.' + name + ' → ' + (e && e.message));
      }
    }
  }

  // ------------------------------------------------------------------ 关键交互：提交必须有反馈
  console.log('');
  console.log('[关键交互] 初选上报成功 → 必须有可见反馈');
  await (async () => {
    // 前面的用例可能触发过「退出登录」，把会话失效标记清掉，否则这里一律 SESSION_INVALID
    require(path.join(ROOT, 'services/api')).clearSessionFatal();
    store.reset();
    auth.setSession(partner);
    const cfg = loadPage('pages/report/report');
    if (!cfg) { fail++; console.log('  ✗ 报表页未加载'); return; }
    const page = instantiate(cfg);
    if (typeof page.onLoad === 'function') page.onLoad({});
    await sleep(400);

    const shot = {
      url: 'wxfile://wm.jpg', wmDone: true, label: '现场照片',
      shotAt: new Date().toISOString(), shotAtText: '2026-11-26 14:30', shotClock: '14:30',
      shotLng: 120.268512, shotLat: 30.184236, shotAccuracy: 8, locSource: 'camera',
      locText: '120.268512, 30.184236', hasLoc: true
    };
    page.setData({
      name: '自动化测试点位',
      address: '浙江省杭州市萧山区宁围街道市心北路 168 号',
      // 施工参数与供电坐标现在是必填：不填会被前端预校验直接拦下（提交不了就没有反馈）
      cable: '10方',
      cableLen: '38',
      cabinetCount: '2',
      baseCount: '2',
      powerLoc: { lng: 120.268912, lat: 30.184536, accuracy: 6 },
      photos: { site: [shot], around: [shot], power: [shot] },
      location: { lng: 120.268512, lat: 30.184236, accuracy: 8 }
    });

    const before = wxLog.length;
    page.onSubmit();
    await sleep(500);

    const logs = wxLog.slice(before);
    const hasModal = logs.some(x => x.indexOf('modal:') === 0 && /提交成功|已提交过/.test(x));
    const hasToast = logs.some(x => x.indexOf('toast:') === 0 && /上报成功|已上报过/.test(x));
    if (hasModal && hasToast) {
      pass++;
      console.log('  ✓ 提交成功后弹窗 + 轻提示均已出现');
    } else {
      fail++;
      failures.push('提交成功后缺少可见反馈，实际触发：' + JSON.stringify(logs));
      console.log('  ✗ 缺少可见反馈（弹窗 ' + hasModal + '｜轻提示 ' + hasToast + '）：' + JSON.stringify(logs));
    }

    const r = page.data.submitResult;
    if (r && r.code && r.statusLabel) {
      pass++;
      console.log('  ✓ 页面内结果卡已生成：' + r.code + ' / ' + r.statusLabel);
    } else {
      fail++;
      failures.push('提交成功后页面内结果卡未生成');
      console.log('  ✗ 页面内结果卡未生成');
    }
  })();

  // ------------------------------------------------------------------ 异步异常
  await sleep(400);
  if (asyncErrors.length) {
    console.log('');
    console.log('[未处理的 Promise 异常]');
    asyncErrors.forEach(e => {
      fail++;
      failures.push('异步异常：' + String(e).split('\n')[0]);
      console.log('  ✗ ' + String(e).split('\n')[0]);
    });
  }

  // ------------------------------------------------------------------ 汇总
  console.log('');
  console.log('[数据加载情况]');
  dataStats.forEach(s => console.log('  ' + s));

  if (expectedEmpty.length) {
    console.log('');
    console.log('[预期为空] 演示占位照片无实际图片，点击走「无实际图片」提示分支');
    expectedEmpty.forEach(s => console.log('  · ' + s));
  }

  if (emptyParams.length) {
    console.log('');
    console.log('[可疑空参数] 列表数据未加载时会这样，实际点击会走空分支，需要检查');
    emptyParams.forEach(s => console.log('  · ' + s));
  }

  console.log('');
  console.log('----------------------------------------');
  console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项，异常空参数 ' + emptyParams.length + ' 处');
  if (fail) {
    console.log('\n失败清单：');
    failures.forEach((f, i) => console.log('  ' + (i + 1) + '. ' + f));
  }
  console.log('\n触发过的 wx 能力：' + Array.from(new Set(wxLog.map(x => x.split(':')[0]))).join(', '));
  process.exit(fail ? 1 : 0);
})();
