'use strict';
/**
 * 站点建设 · 方案附件缩略图 自检
 * 运行：node tests/construction-attach-thumb.test.js
 *
 * 用户要求：附件是图片的，直接出小图，点开看大图。
 *
 * 查什么：
 *   ① 图片附件判定准（jpg/png/webp 算图；pdf、doc、无扩展名不算）；
 *   ② 缩略图走 request 落本机（不是把网络地址塞给 <image>，那会因 downloadFile 白名单静默变白）；
 *   ③ 压成小图；压不动退回原图；取图失败留痕（thumbTried）而不是一直转；
 *   ④ 只改单条 setData，且上一轮的迟到结果不写进新列表；
 *   ⑤ 点图片走 previewImage（current 是被点的那张），PDF 走 openDocument，其它格式给链接；
 *   ⑥ wxml 用 <image> + aspectFill，PDF 不出图。
 */
const path = require('path');
const fs = require('fs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 300))); }
};
const section = t => console.log('\n' + t);

const ROOT = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');

/* ---------------- 假 wx ---------------- */
const calls = { compress: [], preview: [], open: [], clipboard: [], toast: [] };
let compressOk = true;
let attachFail = false;
let openDocOk = true;

global.wx = {
  compressImage(o) {
    calls.compress.push(o);
    if (compressOk) o.success({ tempFilePath: 'wxfile://thumb-' + calls.compress.length + '.jpg' });
    else if (o.fail) o.fail({ errMsg: 'compressImage:fail' });
  },
  previewImage(o) { calls.preview.push(o); },
  openDocument(o) {
    calls.open.push(o);
    if (openDocOk) { if (o.success) o.success({}); } else if (o.fail) o.fail({ errMsg: 'openDocument:fail' });
  },
  setClipboardData(o) { calls.clipboard.push(o.data); if (o.success) o.success(); },
  showToast(o) { calls.toast.push((o && o.title) || ''); },
  showLoading() {}, hideLoading() {},
  showModal() {},
  env: { USER_DATA_PATH: '/udata' }
};

/* ---------------- api 桩 ---------------- */
const apiPath = require.resolve('../services/api');
const attachCalls = [];
let pointPayload = null;

require.cache[apiPath] = {
  id: apiPath, filename: apiPath, loaded: true, exports: {
    attachLocal(u, n, m) {
      attachCalls.push({ u: u, n: n, m: m });
      if (attachFail) return Promise.resolve('');
      return Promise.resolve('/udata/att_' + attachCalls.length + (/\.pdf$/i.test(n || '') ? '.pdf' : '.jpg'));
    },
    photoSrc(u) { return /^\//.test(String(u || '')) ? 'https://x' + u : String(u || ''); },
    photoFallback() { return Promise.resolve(''); },
    photoFile() { return Promise.resolve(''); },
    getPoint() { return Promise.resolve(pointPayload); },
    holdPoint() { return Promise.resolve({ ok: true }); }
  }
};

/* 页面共用工具也桩掉：它背后挂着 auth → api，测这个页面不需要整条链 */
const pagePath = require.resolve('../utils/page');
require.cache[pagePath] = {
  id: pagePath, filename: pagePath, loaded: true, exports: {
    requireUser: () => ({ id: 'U1', role: 'partner', name: '现场' }),
    toast() {}, showError() {}, denyTo() {}, setTab() {}, back() {}, loading() {}
  }
};

let captured = null;
global.Page = cfg => { captured = cfg; };

const C = require('../pages/construction/construction');

/* ---------------- 实例与 setData ---------------- */
const setPaths = [];
function setPath(obj, key, val) {
  // 小程序 setData 支持 'files[0].thumb' 这种路径写法
  const m = /^(\w+)\[(\d+)\]\.(\w+)$/.exec(key);
  if (m) {
    const arr = obj[m[1]] = obj[m[1]] || [];
    const it = arr[Number(m[2])] = arr[Number(m[2])] || {};
    it[m[3]] = val;
    return;
  }
  obj[key] = val;
}
function mkInst() {
  const inst = Object.assign({}, captured);
  inst.data = JSON.parse(JSON.stringify(captured.data));
  inst.data.user = { id: 'U1', role: 'partner', name: '现场' };
  inst.data.pointId = 'PT1';
  inst.setData = function (patch, cb) {
    Object.keys(patch).forEach(k => { setPaths.push(k); setPath(this.data, k, patch[k]); });
    if (cb) cb();
  };
  return inst;
}
const wait = ms => new Promise(r => setTimeout(r, ms));

function mkPoint(files) {
  return {
    ok: true,
    data: {
      id: 'PT1', name: '南浔换电站', code: 'PT001', stage: '建设',
      task: { planVersion: 'V1.0', cabinetCount: 2, powerCondition: '220V', requirement: '按图施工', files: files },
      buildInfo: null, lastAccept: null, holdInfo: null
    }
  };
}
const PH = '/api/attachments/ATT-1?k=abcdef12';

const FILES = [
  { name: '现场效果图.jpg', mime: 'image/jpeg', url: PH + '&i=1', size: 300000 },
  { name: '施工平面图.png', mime: '', url: PH + '&i=2', size: 200000 },
  { name: '施工图纸.pdf', mime: 'application/pdf', url: PH + '&i=3', size: 900000 },
  { name: '老图纸.PDF', mime: '', url: PH + '&i=4', size: 800000 },
  { name: '物料清单.docx', mime: '', url: PH + '&i=5', size: 50000 },
  { name: '只有文件名.jpg', mime: 'image/jpeg', url: '', size: 0 }
];

/* ==================================================================== */
(async function run() {
  section('[1] 图片判定');
  check('jpg + image/jpeg 算图片', C.isImageAtt({ name: 'a.jpg', mime: 'image/jpeg' }) === true);
  check('png 只有扩展名也算图片', C.isImageAtt({ name: 'a.png', mime: '' }) === true);
  check('webp 算图片', C.isImageAtt({ name: 'a.webp', mime: 'image/webp' }) === true);
  check('mime 是 image/* 即使没扩展名也算', C.isImageAtt({ name: '截图', mime: 'image/png' }) === true);
  check('PDF（mime）不算图片', C.isImageAtt({ name: '图.pdf', mime: 'application/pdf' }) === false);
  check('只有 .PDF 扩展名也不算', C.isImageAtt({ name: '图.PDF', mime: '' }) === false);
  check('Word 文档不算图片', C.isImageAtt({ name: '清单.docx', mime: 'application/msword' }) === false);
  check('空值不炸', C.isImageAtt(null) === false && C.isImageAtt({}) === false);

  section('[2] 列表字段：哪些带缩略图');
  pointPayload = mkPoint(FILES);
  let inst = mkInst();
  inst.load();
  await wait(60);
  const fl = inst.data.files;
  check('附件全部保留（6 份）', fl.length === 6, fl.length);
  check('图片附件标了 img', fl[0].img === true && fl[1].img === true, fl[0].img + '/' + fl[1].img);
  check('PDF 不标 img', fl[2].img === false && fl[3].img === false);
  check('docx 不标 img', fl[4].img === false);
  check('没有地址的图片也标 img（只是不拉图）', fl[5].img === true && fl[5].hasUrl === false);
  check('每条都带 thumb / thumbTried 两个槽位', 'thumb' in fl[0] && 'thumbTried' in fl[0]);
  check('附件名与地址照旧下发', fl[0].name === '现场效果图.jpg' && fl[0].url.indexOf('/api/attachments/') === 0);

  section('[3] 缩略图：走 request 落本机 + 压缩');
  await wait(80);
  check('只为「有地址的图片」取图（3 张：两组图片 + 无地址那张跳过）',
    attachCalls.length === 2, attachCalls.length + ' :: ' + attachCalls.map(x => x.n).join(','));
  check('PDF 没有被当缩略图下载', attachCalls.every(x => !/\.pdf$/i.test(x.n)), attachCalls.map(x => x.n).join(','));
  check('取图走 attachLocal（request 白名单，不用 <image> 直连）', attachCalls.length > 0 && attachCalls[0].u.indexOf('/api/attachments/') === 0);
  check('压缩过（96rpx 不需要原图分辨率）', calls.compress.length === 2, calls.compress.length);
  check('压缩参数带 quality', calls.compress.every(o => o.quality === 45));
  check('thumb 用压缩后的本机路径', /^wxfile:\/\/thumb-\d+\.jpg$/.test(fl[0].thumb) && /^wxfile:\/\/thumb-\d+\.jpg$/.test(fl[1].thumb), fl[0].thumb);
  check('缩略图完成后 thumbTried 转真', fl[0].thumbTried === true && fl[1].thumbTried === true);
  check('无地址那张始终没有 thumb', fl[5].thumb === '');
  check('每次 load 换一代（防止旧结果按旧索引串位）', inst.thumbGen === 1, inst.thumbGen);

  section('[4] 压缩失败 / 取图失败');
  compressOk = false; calls.compress.length = 0; attachCalls.length = 0;
  inst = mkInst(); inst.load(); await wait(90);
  check('压缩失败退回原图（功能优先）', /^\/udata\/att_/.test(inst.data.files[0].thumb), inst.data.files[0].thumb);

  compressOk = true; attachFail = true; attachCalls.length = 0; calls.compress.length = 0;
  inst = mkInst(); inst.load(); await wait(90);
  check('取图失败时 thumb 为空', inst.data.files[0].thumb === '');
  check('取图失败留痕，页面能区分「还在转」和「打不开」', inst.data.files[0].thumbTried === true);
  check('取图失败不做无意义的压缩', calls.compress.length === 0, calls.compress.length);
  attachFail = false;

  section('[5] setData 粒度与竞态');
  // 直接喂 files 给 loadThumbs，把「首次铺列表」那次整表 setData 排除在外
  setPaths.length = 0;
  inst = mkInst();
  inst.thumbGen = 3;
  inst.data.files = FILES.map(f => ({
    name: f.name, mime: f.mime, url: f.url, hasUrl: !!f.url,
    img: C.isImageAtt(f), type: '图片', thumb: '', thumbTried: false
  }));
  inst.loadThumbs(inst.data.files, inst.thumbGen);
  await wait(90);
  check('缩略图只写单条路径，不整表重设',
    setPaths.some(k => k === 'files[0].thumb') && !setPaths.some(k => k === 'files'),
    setPaths.join(','));

  // 迟到的上一轮结果：换成新一代后必须丢弃
  const oldGen = inst.thumbGen;
  inst.thumbGen = oldGen + 1;
  inst.data.files[0].thumb = '';
  inst.markThumb(0, 'wxfile://stale.jpg', oldGen);
  check('上一轮的迟到缩略图不写进新列表', inst.data.files[0].thumb === '', inst.data.files[0].thumb);
  inst.markThumb(0, 'wxfile://fresh.jpg', inst.thumbGen);
  check('当前代的结果正常写入', inst.data.files[0].thumb === 'wxfile://fresh.jpg');

  section('[6] 点开看大图');
  pointPayload = mkPoint(FILES);
  inst = mkInst(); inst.load(); await wait(90);
  calls.preview.length = 0; calls.open.length = 0; calls.clipboard.length = 0;
  inst.onFile({ currentTarget: { dataset: { i: 1 } } });
  await wait(60);
  check('点图片走 previewImage', calls.preview.length === 1, calls.preview.length);
  const pv = calls.preview[0] || { urls: [], current: '' };
  check('大图放在本机路径（downloadFile 白名单之外也能开）', pv.urls.length === 2 && pv.urls.every(u => /^\/udata\/att_/.test(u)), JSON.stringify(pv.urls));
  check('current 指向被点的那张，不是永远第一张', /att_2|att_\d+/.test(pv.current) && pv.current === pv.urls[1], pv.current);
  check('PDF 没混进大图列表', pv.urls.length === 2);

  calls.open.length = 0;
  inst.onFile({ currentTarget: { dataset: { i: 2 } } });
  await wait(60);
  check('点 PDF 走 openDocument', calls.open.length === 1 && calls.open[0].fileType === 'pdf', JSON.stringify(calls.open[0] || {}));

  calls.open.length = 0; calls.clipboard.length = 0;
  inst.onFile({ currentTarget: { dataset: { i: 4 } } });
  await wait(30);
  check('docx 不硬塞给 previewImage / openDocument，改为复制链接', calls.open.length === 0 && calls.clipboard.length === 1, calls.clipboard[0]);
  check('并给出明确提示', calls.toast.some(t => t.indexOf('打不开') > -1), calls.toast.join('|'));

  calls.preview.length = 0; calls.clipboard.length = 0;
  inst.onFile({ currentTarget: { dataset: { i: 5 } } });
  await wait(30);
  check('只有文件名的附件弹说明，不假装能看', calls.preview.length === 0 && calls.clipboard.length === 0);

  section('[7] wxml / wxss');
  const wxml = read('pages/construction/construction.wxml');
  const wxss = read('pages/construction/construction.wxss');
  check('图片用 <image class="att-thumb">', /<image[^>]*class="att-thumb"/.test(wxml));
  check('缩略图 aspectFill（不拉伸变形）', /class="att-thumb"[^>]*mode="aspectFill"/.test(wxml));
  check('PDF 分支不出图', /wx:else>PDF<\/view>/.test(wxml));
  check('图片没 thumb 时退回方块占位', wxml.indexOf('thumbTried') > -1);
  check('整行仍可点开（bindtap="onFile"）', wxml.indexOf('bindtap="onFile"') > -1);
  check('缩略图样式与方块同尺寸（96rpx）', /\.att-thumb\s*\{[^}]*width:\s*96rpx/.test(wxss) && /\.att-thumb\s*\{[^}]*height:\s*96rpx/.test(wxss));
  check('缩略图有底色，加载时不闪白', /\.att-thumb\s*\{[^}]*background:/.test(wxss));

  console.log('\n────────────────────────────────────');
  console.log('方案附件缩略图：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();
