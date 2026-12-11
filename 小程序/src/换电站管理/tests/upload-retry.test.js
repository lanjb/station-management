'use strict';
/**
 * 照片上传「不再一张定生死」自检（静态检查，无需微信环境）
 * 运行：node tests/upload-retry.test.js
 *
 * 背景（2026-12-11 现场）：拍完上传时弹「1 张未上传，PC 端看不到，请检查网络」，
 * 紧接着点「提交初选上报」也报错。查下来是三个原因叠在一起：
 *   ① 上传请求复用了 8 秒超时，一张 500KB 原图 base64 后约 700KB，弱网传不完；
 *   ② 上传失败会把整条链路标记成离线并冷却 60 秒，紧接着的「提交」直接拿到空响应；
 *   ③ 提交前不看照片是否真传上去了，带着 wxfile:// 本地路径就提交，PC 端只能看到占位块。
 *
 * 本测试守四件事：
 *   ① 上传有独立长超时、失败不污染全局离线判定、冷却期内也照发；
 *   ② 上传失败自动「压缩后重传」一条路，仍失败才标记；
 *   ③ 提交/保存前统一补传，补不上就明确拦下，不许静默带着本地路径提交；
 *   ④ 服务端照片接口的请求体上限够放下大图。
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

const cfg = read('utils/config.js');
const apiJs = read('services/api.js');
const pickerJs = read('components/photo-picker/photo-picker.js');
const reportJs = read('pages/report/report.js');
const reportWxml = read('pages/report/report.wxml');
const serverJs = (function () {
  // ROOT 是 小程序/src/换电站管理，服务端在 产品交付/换电站管理/server
  const p = path.resolve(ROOT, '../../../server/index.js');
  try { return fs.readFileSync(p, 'utf8'); } catch (e) { return ''; }
})();

console.log('\n[1] 上传独立超时，且不污染离线判定');
check('config 有 uploadTimeout 且 ≥30 秒',
  /uploadTimeout:\s*(\d{4,})/.test(cfg) && Number(RegExp.$1) >= 30000, (cfg.match(/uploadTimeout:[^,]*/) || [])[0]);
check('config 有 uploadQuality（压缩质量）', /uploadQuality:\s*\d+/.test(cfg));
check('wxReq 支持 opts.timeout 覆盖默认超时',
  /timeout:\s*\(opts\s*&&\s*opts\.timeout\)\s*\|\|\s*CFG\.timeout/.test(apiJs));
check('fail 分支有 noCooldown 早退（上传失败不 markOffline）',
  /fail:\s*e\s*=>\s*\{[\s\S]{0,400}noCooldown[\s\S]{0,200}return resolve\(null\)/.test(apiJs));
check('非 JSON 响应分支也有 noCooldown 早退',
  /opts\s*&&\s*opts\.noCooldown\)\s*\{[\s\S]{0,120}响应非 JSON/.test(apiJs));
check('uploadPhoto 带长超时 + noCooldown + forceNetwork',
  /uploadPhoto:[\s\S]{0,300}uploadTimeout[\s\S]{0,300}noCooldown:\s*true[\s\S]{0,200}forceNetwork:\s*true/.test(apiJs));

console.log('\n[2] 失败后压缩重传');
check('api 导出 compressPhoto', /compressPhoto:\s*compressPhoto/.test(apiJs));
check('compressPhoto 走 wx.compressImage', /function compressPhoto[\s\S]{0,600}wx\.compressImage/.test(apiJs));
check('compressPhoto 有超时兜底且不 reject',
  /function compressPhoto[\s\S]{0,900}setTimeout/.test(apiJs) &&
  /function compressPhoto[\s\S]{0,1200}resolve\(p \|\| s\)/.test(apiJs));
check('组件 uploadAll 改为逐张调用 uploadOne',
  /uploadAll\(list\)[\s\S]{0,260}this\.uploadOne\(item\)/.test(pickerJs));
check('uploadOne 原图失败后调用 compressPhoto 重传',
  /uploadOne\(item\)[\s\S]{0,2600}api\.compressPhoto\(hit\.path/.test(pickerJs));
check('组件 require 了 config（读 uploadQuality）',
  /require\('\.\.\/\.\.\/utils\/config'\)/.test(pickerJs));
check('readBase64 有 15 秒兜底（坏路径不会卡死）',
  /readBase64\(path\)[\s\S]{0,700}15000/.test(pickerJs));

console.log('\n[2b] 临时文件会被清理：持久副本 + broken 判定');
check('组件有 persist 方法（复制到 USER_DATA_PATH）',
  /persist\(list\)\s*\{/.test(pickerJs) && /USER_DATA_PATH/.test(pickerJs));
check('persist 用 copyFile 且失败不阻断',
  /persist\(list\)[\s\S]{0,1200}copyFile[\s\S]{0,600}resolve\(item\)/.test(pickerJs));
check('拍照链路 stampAll 之后先 persist 再 uploadAll',
  /stampAll\(list, wmPlace\)[\s\S]{0,200}this\.persist\(stamped\)[\s\S]{0,200}this\.uploadAll\(stamped\)/.test(pickerJs));
check('uploadOne 按 keep → url → local 多路径尝试',
  /\[item\.keep, item\.url, item\.local\]/.test(pickerJs));
check('三个路径都读不到时标 broken',
  /照片文件已丢失，无法上传[\s\S]{0,200}fail\(true\)/.test(pickerJs));
check('uploadOne 成功时把 local 指到持久副本',
  /local:\s*item\.keep \|\| item\.local \|\| item\.url/.test(pickerJs));
check('displaySrc 优先用 keep（临时文件没了图还能显示）',
  /function displaySrc[\s\S]{0,400}x\.keep/.test(pickerJs));
check('build 透传 keep 与 broken',
  /keep:\s*x\.keep \|\| ''/.test(pickerJs) && /broken:\s*!!x\.broken/.test(pickerJs));
check('attached 里主动 checkBroken（进页面就标红）',
  /attached\(\)[\s\S]{0,300}this\.checkBroken\(\)/.test(pickerJs));
check('checkBroken 用 access 探测文件是否存在',
  /checkBroken\(\)[\s\S]{0,1600}getFileSystemManager\(\)\.access/.test(pickerJs));
check('删除照片时清理 keep 副本',
  /onDelete\(e\)[\s\S]{0,900}unlink/.test(pickerJs));
check('wxml 有「文件已丢失·请删除重拍」标记',
  /pp-broken[\s\S]{0,120}文件已丢失/.test(read('components/photo-picker/photo-picker.wxml')));
check('wxss 有 .pp-broken 样式',
  /\.pp-broken\s*\{/.test(read('components/photo-picker/photo-picker.wxss')));
check('flushPhotos 区分 broken，提示删掉重拍而不是重试',
  /flushPhotos\(\)[\s\S]{0,2400}r\.broken[\s\S]{0,600}删掉它们，重新拍一次/.test(reportJs));

console.log('\n[3] 提交/保存前补传，补不上就拦');check('组件暴露 retryUploads', /retryUploads\(\)\s*\{/.test(pickerJs));
check('retryUploads 同时认 uploadFailed 与 wxfile:// 地址',
  /retryUploads\(\)[\s\S]{0,900}uploadFailed\s*\|\|\s*\/\^wxfile/.test(pickerJs));
check('build 透传 uploadFailed（重渲染后标记不丢）',
  /uploadFailed:\s*!!x\.uploadFailed/.test(pickerJs));
check('report.wxml 的 photo-picker 有 id="picker"',
  /<photo-picker id="picker"/.test(reportWxml));
check('report.js 有 flushPhotos', /flushPhotos\(\)\s*\{/.test(reportJs));
check('flushPhotos 用 selectComponent("#picker")',
  /selectComponent\('#picker'\)/.test(reportJs));
check('flushPhotos 把 wxfile:// 也算未上传',
  /flushPhotos\(\)[\s\S]{0,900}\^wxfile/.test(reportJs));
check('onSubmit 先 flushPhotos 再 sendSubmit',
  /this\.flushPhotos\(\)\.then\(ok\s*=>\s*\{[\s\S]{0,200}this\.sendSubmit\(\)/.test(reportJs));
check('补传仍失败时明确弹窗拦下（不当成交成功）',
  /还有 ' \+ r\.failed \+ ' 张照片没传上去/.test(reportJs));
check('saveEdit 遇到未上传先补传，不再要求删掉重拍',
  /if \(unuploaded\)\s*\{[\s\S]{0,260}this\.flushPhotos\(\)/.test(reportJs) &&
  reportJs.indexOf('请连上网后删掉这几张重拍') === -1);
check('拍完失败的提示改成「提交时自动重试」',
  pickerJs.indexOf('提交时自动重试') > -1 && pickerJs.indexOf('PC 端看不到，请检查网络') === -1);

console.log('\n[4] 服务端能收下大图');
check('POST /api/photos 请求体上限 12MB',
  /route\('POST', \/\^\\\/api\\\/photos\$\/[\s\S]{0,300}readBody\(req,\s*12 \* 1024 \* 1024\)/.test(serverJs));

console.log('\n' + (fail ? '✗ 失败 ' + fail + ' 项' : '✓ 全部通过') + '（共 ' + (pass + fail) + ' 项，通过 ' + pass + '）');
process.exit(fail ? 1 : 0);
