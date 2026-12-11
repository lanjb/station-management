'use strict';
/**
 * 小程序「建设任务附件可打开」自检（静态检查，无需微信环境）
 * 运行：node tests/task-attachment-page.test.js
 *
 * 背景：方案下达后，柜位布置图 / 外观效果图 / PDF 只存在于任务附件里。
 * 早前点位详情只显示「附件（可在 PC 端查看与下载）」，现场在站点上打不开，
 * 必须回电脑。本测试守住三件事：
 *   ① 详情页附件行可点，且区分图片 / PDF 的提示；
 *   ② 打开走 api.attachLocal（request 抓包写盘），不依赖 downloadFile 白名单；
 *   ③ 图片走 previewImage（同任务图片连看）、PDF 走 openDocument，失败有兜底提示。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 240))); }
};

const detailWxml = read('pages/point-detail/point-detail.wxml');
const detailJs = read('pages/point-detail/point-detail.js');
const detailWxss = read('pages/point-detail/point-detail.wxss');
const consWxml = read('pages/construction/construction.wxml');
const consJs = read('pages/construction/construction.js');
const apiJs = read('services/api.js');
const storeJs = read('utils/store.js');

console.log('\n[1] 详情页附件可点');
check('附件行绑定 onOpenFile', detailWxml.indexOf('bindtap="onOpenFile"') > -1);
check('附件行带上下标', detailWxml.indexOf('data-idx="{{index}}"') > -1);
check('去掉「只能在 PC 端查看」的旧文案',
  detailWxml.indexOf('附件（可在 PC 端查看与下载）') === -1);
check('图片附件提示「点击查看大图」', detailWxml.indexOf('点击查看大图') > -1);
check('PDF 附件提示「点击打开 PDF」', detailWxml.indexOf('点击打开 PDF') > -1);
check('未上传实体文件的行不出现查看引导',
  detailWxml.indexOf('仅登记文件名，实际未上传') > -1);
check('右侧给「查看 ›」引导', detailWxml.indexOf('file-go') > -1 && detailWxml.indexOf('查看 ›') > -1);
check('有点按态样式', detailWxss.indexOf('.file-row-hover') > -1);
check('PDF 图标与图片图标区分', detailWxss.indexOf('.file-ico.pdf') > -1 &&
  detailWxml.indexOf("item.type === 'PDF' ? 'pdf' : 'img'") > -1);

console.log('\n[2] 打开实现');
check('详情页实现 onOpenFile', detailJs.indexOf('onOpenFile(e)') > -1);
check('图片走 previewImage', detailJs.indexOf('wx.previewImage') > -1);
check('PDF 走 openDocument', detailJs.indexOf('wx.openDocument') > -1);
check('同任务多张图片一起可滑', detailJs.indexOf('urls: ok.map(o => o.url)') > -1);
check('PDF 按真实扩展名交给系统打开', detailJs.indexOf('fileType: m ? m[1].toLowerCase()') > -1);
check('没有实体文件时明确说明原因', detailJs.indexOf('这份附件没有文件') > -1);
check('加载中有遮罩提示', detailJs.indexOf("title: '加载中'") > -1 && detailJs.indexOf("title: '打开中'") > -1);
check('打开失败有提示，不静默', detailJs.indexOf('图片打不开，请检查网络后重试') > -1 &&
  detailJs.indexOf('手机打不开这个格式') > -1);

console.log('\n[3] 附件落地（绕开 downloadFile 白名单）');
check('api 暴露 attachLocal', apiJs.indexOf('attachLocal: attachLocal') > -1);
check('走 request 抓二进制', /function getBinary[\s\S]{0,400}responseType: 'arraybuffer'/.test(apiJs) &&
  /function attachLocal[\s\S]{0,400}getBinaryWithFallback/.test(apiJs));
check('写盘后用本地路径打开', /function writeBase64[\s\S]{0,600}writeFile/.test(apiJs) &&
  /function attachLocal[\s\S]{0,600}writeBase64/.test(apiJs));
check('按文件名/mime 推扩展名', apiJs.indexOf('function attExt') > -1 && apiJs.indexOf('ATT_EXT') > -1);
check('同一地址复用已下载文件', /const attCache = \{\}/.test(apiJs) && apiJs.indexOf('attCache[full]') > -1);
check('非 200 不当作成功', /statusCode === 200/.test(apiJs));
check('建设页也改用 attachLocal（不再依赖 downloadFile）',
  consJs.indexOf('api.attachLocal') > -1 && consJs.indexOf('wx.downloadFile') === -1);
check('建设页附件带 mime 便于判类型', consJs.indexOf('mime: f.mime ||') > -1);
check('建设页附件提示分图片/PDF', consWxml.indexOf('点击查看大图') > -1 && consWxml.indexOf('点击打开 PDF') > -1);

console.log('\n[3b] 换域名后的回落与超时（2026-12-11 现场「图片打不开」）');
const cfgJs = read('utils/config.js');
check('config 有回落域名与旧 sharecode',
  /apiBaseFallback:\s*'https:\/\//.test(cfgJs) && /sharecodeFallback:\s*'[A-Za-z0-9]+'/.test(cfgJs));
check('图片抓取有独立超时（别用 8 秒的接口超时）', /imgTimeout:\s*\d+/.test(cfgJs));
check('altPhotoSrc 用回落域名拼地址', /function altPhotoSrc[\s\S]{0,600}apiBaseFallback/.test(apiJs));
check('getBinaryWithFallback 先主后备', /function getBinaryWithFallback[\s\S]{0,400}altPhotoSrc/.test(apiJs));
check('抓取失败不拒绝、不悬挂（有兜底计时器）',
  /function getBinary[\s\S]{0,900}setTimeout/.test(apiJs));
check('写盘也带超时（writeFile 不回调时不卡死）',
  /function writeBase64[\s\S]{0,700}setTimeout/.test(apiJs));
check('photoFallback 也走回落', /function photoFallback[\s\S]{0,600}getBinaryWithFallback/.test(apiJs));
check('attachLocal 也走回落', /function attachLocal[\s\S]{0,500}getBinaryWithFallback/.test(apiJs));

console.log('\n[4] 数据链路：任务附件带地址');
check('任务附件归一化保留 url', /function normTaskFiles[\s\S]{0,400}url: \(f && f\.url\) \|\| ''/.test(storeJs));
check('任务附件归一化保留 mime', /function normTaskFiles[\s\S]{0,400}mime: \(f && f\.mime\) \|\| ''/.test(storeJs));
check('回灌任务带上 files', storeJs.indexOf('files: normTaskFiles(t.files)') > -1);

console.log('\n----------------------------------------');
console.log('通过 ' + pass + ' / 失败 ' + fail);
if (fail) process.exit(1);
