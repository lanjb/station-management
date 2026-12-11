/**
 * 界面按钮静态一致性审计
 *
 * 目的：找出「点了没反应」的最常见原因 —— WXML 绑定了事件，但 JS 里没有对应方法
 *      （方法名拼错、方法被删、写在组件 methods 外等）。
 *
 * 检查项：
 *   1. 每个 bind / catch 事件处理函数是否在页面 / 组件里真实定义
 *   2. 每个页面跳转路径是否在 app.json 的 pages 内（含 switchTab 必须是 tabBar 页）
 *   3. 每个 api.xxx 调用是否在 services/api.js 导出
 *   4. 每个 usingComponents 引用的组件文件是否存在
 *   5. 每个 photo-picker / status-tag 等组件的 triggerEvent 事件是否被使用方监听
 *
 * 运行：node tests/ui-audit.js
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const APP = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
const PAGES = APP.pages || [];
const TAB_PAGES = (APP.tabBar && APP.tabBar.list || []).map(x => x.pagePath);

let pass = 0;
let fail = 0;
const problems = [];

function ok(msg) { pass++; console.log('  ✓ ' + msg); }
function bad(msg) {
  fail++;
  problems.push(msg);
  console.log('  ✗ ' + msg);
}

/** 收集 wxml 里的事件绑定：{ handler, tag, type } */
function collectHandlers(wxml) {
  const out = [];
  const re = /<(?:[a-zA-Z][\w-]*)\b([^>]*)>/g;
  let m;
  while ((m = re.exec(wxml))) {
    const attrs = m[1];
    const evRe = /(bind|catch):?([a-zA-Z]+)\s*=\s*"([^"]*)"/g;
    let e;
    while ((e = evRe.exec(attrs))) {
      const handler = e[3].trim();
      // 跳过动态绑定与空绑定
      if (!handler || handler.indexOf('{{') > -1) continue;
      out.push({ handler, kind: e[1], type: e[2] });
    }
  }
  return out;
}

/** 从 js 源码里粗提顶层方法名（Page 对象 / Component methods） */
function collectMethods(js, isComponent) {
  const names = new Set();

  if (isComponent) {
    // Component({ methods: { ... } })
    const mi = js.indexOf('methods:');
    if (mi > -1) names.add('__HAS_METHODS__');
    // methods 块内的方法名：行首缩进的 name( 或 name: function
    const re = /^\s{2,}([a-zA-Z_$][\w$]*)\s*(?:\(|:\s*function)/gm;
    let m;
    while ((m = re.exec(js))) names.add(m[1]);
    return names;
  }

  // Page({ ... })：顶层缩进 2 的方法
  const re = /^ {2}([a-zA-Z_$][\w$]*)\s*(?:\(|:\s*function|:\s*\()/gm;
  let m;
  while ((m = re.exec(js))) names.add(m[1]);
  return names;
}

/** 收集 js 里字符串形式的页面路径 */
function collectRoutes(js) {
  const out = new Set();
  const re = /['"](\/pages\/[\w\-/]+)(?:\?[^'"]*)?['"]/g;
  let m;
  while ((m = re.exec(js))) out.add(m[1]);
  return out;
}

/** 收集 js 里 api.xxx 调用 */
function collectApiCalls(js) {
  const out = new Set();
  const re = /\bapi\.([a-zA-Z_$][\w$]*)\s*\(/g;
  let m;
  while ((m = re.exec(js))) out.add(m[1]);
  return out;
}

const apiSrc = fs.readFileSync(path.join(ROOT, 'services', 'api.js'), 'utf8');
const apiExports = new Set();
{
  const re = /^\s{2}([a-zA-Z_$][\w$]*)\s*:/gm;
  let m;
  while ((m = re.exec(apiSrc))) apiExports.add(m[1]);
}

console.log('========================================');
console.log(' 界面按钮静态一致性审计');
console.log('========================================');
console.log('页面数：' + PAGES.length + '｜tabBar 页：' + TAB_PAGES.length);
console.log('');

// ---------------------------------------------------------------- 页面
console.log('[1] 页面事件绑定 → JS 方法');
let totalHandlers = 0;
const handlerReport = [];

PAGES.forEach(p => {
  const wxmlPath = path.join(ROOT, p + '.wxml');
  const jsPath = path.join(ROOT, p + '.js');
  if (!fs.existsSync(wxmlPath) || !fs.existsSync(jsPath)) {
    bad(p + ' 缺文件');
    return;
  }
  const wxml = fs.readFileSync(wxmlPath, 'utf8');
  const js = fs.readFileSync(jsPath, 'utf8');
  const handlers = collectHandlers(wxml);
  const methods = collectMethods(js, false);

  const uniq = [];
  handlers.forEach(h => { if (uniq.indexOf(h.handler) === -1) uniq.push(h.handler); });
  totalHandlers += handlers.length;

  const missing = uniq.filter(h => !methods.has(h));
  handlerReport.push({ page: p, count: uniq.length, missing });

  if (missing.length) {
    bad(p + ' 缺方法：' + missing.join('、'));
  } else {
    ok(p + '  ' + uniq.length + ' 个事件处理函数全部存在（绑定点 ' + handlers.length + ' 处）');
  }
});
console.log('  合计可交互绑定点：' + totalHandlers + ' 处');

// ---------------------------------------------------------------- 组件
console.log('');
console.log('[2] 组件事件绑定 → methods');
const compDir = path.join(ROOT, 'components');
if (fs.existsSync(compDir)) {
  fs.readdirSync(compDir).forEach(name => {
    const dir = path.join(compDir, name);
    if (!fs.statSync(dir).isDirectory()) return;
    const wxmlPath = path.join(dir, 'index.wxml');
    const wxmlAlt = path.join(dir, name + '.wxml');
    const jsPath = path.join(dir, name + '.js');
    const wxmlFile = fs.existsSync(wxmlAlt) ? wxmlAlt : (fs.existsSync(wxmlPath) ? wxmlPath : null);
    if (!wxmlFile || !fs.existsSync(jsPath)) {
      bad('组件 ' + name + ' 缺 wxml 或 js');
      return;
    }
    const handlers = collectHandlers(fs.readFileSync(wxmlFile, 'utf8'));
    const methods = collectMethods(fs.readFileSync(jsPath, 'utf8'), true);
    const uniq = [];
    handlers.forEach(h => { if (uniq.indexOf(h.handler) === -1) uniq.push(h.handler); });
    const missing = uniq.filter(h => !methods.has(h));
    if (missing.length) bad('组件 ' + name + ' 缺方法：' + missing.join('、'));
    else ok('组件 ' + name + '  ' + uniq.length + ' 个处理函数全部存在');
  });
}

// ---------------------------------------------------------------- 路由
console.log('');
console.log('[3] 跳转路径 → app.json pages');
const pageSet = new Set(PAGES);
let routeCount = 0;
const missingRoutes = new Set();
PAGES.forEach(p => {
  const jsPath = path.join(ROOT, p + '.js');
  if (!fs.existsSync(jsPath)) return;
  const js = fs.readFileSync(jsPath, 'utf8');
  collectRoutes(js).forEach(r => {
    routeCount++;
    const clean = r.replace(/^\//, '');
    if (!pageSet.has(clean)) missingRoutes.add(p + ' → ' + r);
  });
});
// 组件里也可能跳转
if (fs.existsSync(compDir)) {
  fs.readdirSync(compDir).forEach(name => {
    const jsPath = path.join(compDir, name, name + '.js');
    if (!fs.existsSync(jsPath)) return;
    collectRoutes(fs.readFileSync(jsPath, 'utf8')).forEach(r => {
      const clean = r.replace(/^\//, '');
      if (!pageSet.has(clean)) missingRoutes.add('components/' + name + ' → ' + r);
    });
  });
}
if (missingRoutes.size) {
  missingRoutes.forEach(x => bad('路径不在 pages：' + x));
} else {
  ok('全部 ' + routeCount + ' 处页面路径均已在 app.json pages 注册');
}

// ---------------------------------------------------------------- switchTab 合法性
console.log('');
console.log('[4] switchTab 目标必须是 tabBar 页');
let tabCheckFail = 0;
PAGES.forEach(p => {
  const jsPath = path.join(ROOT, p + '.js');
  if (!fs.existsSync(jsPath)) return;
  const js = fs.readFileSync(jsPath, 'utf8');
  const re = /switchTab\s*\(\s*\{\s*url:\s*['"]\/?([\w\-/]+)['"]/g;
  let m;
  while ((m = re.exec(js))) {
    const target = m[1];
    if (TAB_PAGES.indexOf(target) === -1) {
      bad(p + ' switchTab 指向非 tabBar 页：' + target);
      tabCheckFail++;
    }
  }
});
if (!tabCheckFail) ok('switchTab 调用全部指向 tabBar 页（' + TAB_PAGES.length + ' 个）');

// ---------------------------------------------------------------- 接口
console.log('');
console.log('[5] api.xxx 调用 → services/api.js 导出');
const missingApi = new Set();
let apiCallCount = 0;
PAGES.concat(PAGES.map(p => p)).forEach(() => {});
PAGES.forEach(p => {
  const jsPath = path.join(ROOT, p + '.js');
  if (!fs.existsSync(jsPath)) return;
  collectApiCalls(fs.readFileSync(jsPath, 'utf8')).forEach(fn => {
    apiCallCount++;
    if (!apiExports.has(fn)) missingApi.add(p + ' → api.' + fn);
  });
});
if (missingApi.size) missingApi.forEach(x => bad('接口未导出：' + x));
else ok('全部 ' + apiCallCount + ' 处接口调用均有导出（共 ' + apiExports.size + ' 个接口）');

// ---------------------------------------------------------------- 组件引用
console.log('');
console.log('[6] usingComponents 引用文件存在');
const missingComp = new Set();
PAGES.forEach(p => {
  const jsonPath = path.join(ROOT, p + '.json');
  if (!fs.existsSync(jsonPath)) return;
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(jsonPath, 'utf8')); } catch (e) { bad(p + '.json 解析失败'); return; }
  const uc = cfg.usingComponents;
  if (!uc || typeof uc !== 'object') return;
  Object.keys(uc).forEach(k => {
    const ref = uc[k];
    const base = ref.startsWith('/') ? path.join(ROOT, ref.slice(1)) : path.join(ROOT, path.dirname(p), ref);
    if (!fs.existsSync(base + '.js')) missingComp.add(p + ' → ' + k);
  });
});
if (missingComp.size) missingComp.forEach(x => bad('组件缺失：' + x));
else ok('所有组件引用均存在');

// ---------------------------------------------------------------- 组件自定义事件是否被监听
console.log('');
console.log('[7] 组件自定义事件 → 使用方监听');
// photo-picker 会 triggerEvent('change')，使用它的页面必须 bind:change
let changeMiss = 0;
PAGES.forEach(p => {
  const wxmlPath = path.join(ROOT, p + '.wxml');
  if (!fs.existsSync(wxmlPath)) return;
  const wxml = fs.readFileSync(wxmlPath, 'utf8');
  if (wxml.indexOf('<photo-picker') === -1) return;
  // 允许只读用法（editable=false）不监听
  const blocks = wxml.split('<photo-picker').slice(1);
  blocks.forEach(b => {
    const tag = b.slice(0, b.indexOf('>') + 1);
    const isEditable = !/editable\s*=\s*"\{\{\s*false\s*\}\}"/.test(tag);
    const hasChange = /bind:?change\s*=/.test(tag);
    if (isEditable && !hasChange) {
      bad(p + ' 的 photo-picker 可编辑但未监听 bind:change，拍照后页面拿不到照片');
      changeMiss++;
    }
  });
});
if (!changeMiss) ok('可编辑的 photo-picker 均已监听 bind:change');

// ---------------------------------------------------------------- 弹窗按钮文案长度
console.log('');
console.log('[8] showModal 按钮文案 ≤ 4 字（微信硬限制）');
// 微信 wx.showModal / wx.showActionSheet 的 confirmText、cancelText 最多 4 个汉字，
// 超出时弹窗不会报错，而是静默失败 —— 表现就是「点了提交，成功却没任何提示」。
let btnChecked = 0;
let btnBad = 0;
const scanJs = [];
PAGES.forEach(p => {
  const jsPath = path.join(ROOT, p + '.js');
  if (fs.existsSync(jsPath)) scanJs.push({ name: p, src: fs.readFileSync(jsPath, 'utf8') });
});
if (fs.existsSync(compDir)) {
  fs.readdirSync(compDir).forEach(name => {
    const jsPath = path.join(compDir, name, name + '.js');
    if (fs.existsSync(jsPath)) {
      scanJs.push({ name: 'components/' + name, src: fs.readFileSync(jsPath, 'utf8') });
    }
  });
}
scanJs.forEach(f => {
  const re = /\b(confirmText|cancelText)\s*:\s*(['"])([^'"]*)\2/g;
  let m;
  while ((m = re.exec(f.src))) {
    btnChecked++;
    const txt = m[3];
    if (/[+{}]/.test(txt)) continue; // 动态拼接，静态审计放过
    if (txt.length > 4) {
      bad(f.name + ' 的 ' + m[1] + " '" + txt + "' 为 " + txt.length + ' 字，超过 4 字，弹窗会静默失败');
      btnBad++;
    }
  }
});
if (!btnBad) ok('全部 ' + btnChecked + ' 处弹窗按钮文案均在 4 字以内');

// ---------------------------------------------------------------- 汇总
console.log('');
console.log('----------------------------------------');
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) {
  console.log('\n问题清单：');
  problems.forEach((p, i) => console.log('  ' + (i + 1) + '. ' + p));
}
process.exit(fail ? 1 : 0);
