'use strict';
/**
 * 建设方案附件（图片 / PDF）渲染自检（无需浏览器 / 无需 jsdom）
 * 运行：node tests/scheme-attachment.test.js
 *
 * 守住三件事：
 *   ① 编制方案的抽屉里真的有文件选择器（不是让用户手打文件名）；
 *   ② 详情页图片出缩略图能点开、PDF 有预览与下载，下载地址带 dl=1；
 *   ③ 历史方案只有文件名（没有实体文件）时写明「未上传」，不画一个点不开的按钮。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = path.resolve(__dirname, '../index.html');
const html = fs.readFileSync(FILE, 'utf8');
const m = html.match(/<script>([\s\S]*?)<\/script>/);
if (!m) { console.error('未找到 script'); process.exit(1); }
let code = m[1].replace(/\/\* 启动 \*\/[\s\S]*$/, '');

function makeEl() {
  return {
    innerHTML: '', textContent: '', value: '', scrollTop: 0, style: {}, dataset: {}, children: [], onclick: null,
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    appendChild(n) { this.children.push(n); }, remove() {}, setAttribute() {}, focus() {},
    querySelector() { return makeEl(); }, querySelectorAll() { return []; },
    addEventListener() {}, closest() { return null; }
  };
}
const cache = {};
const cached = sel => (cache[sel] = cache[sel] || makeEl());
global.document = {
  querySelector: sel => cached(sel),
  getElementById: id => cached('#' + id),
  createElement: () => makeEl(),
  addEventListener() {},
  body: { dataset: {} },
  hidden: false
};
global.window = { addEventListener() {}, scrollTo() {}, open() { return {}; } };
global.location = { hash: '', protocol: 'http:', search: '', href: 'http://x/' };
try { Object.defineProperty(global, 'navigator', { value: { userAgent: 'node' }, configurable: true }); } catch (e) {}
global.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve({ ok: false }) });
global.setTimeout = fn => { try { fn && fn(); } catch (e) {} return 0; };

code += '\n;globalThis.__T = { schemeFilesHTML, attSummary, attSrc, attDownload, fmtSize, isPdfAtt, openDrawer, API, esc };';
try { vm.runInThisContext(code, { filename: 'pc-inline.js' }); }
catch (e) { console.error('脚本执行失败：', e.message); process.exit(1); }

const T = globalThis.__T;
let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? ' :: ' + String(extra).slice(0, 400) : '')); }
};

const IMG = { id: 'ATT-0001', name: '柜位布置图.jpg', size: 320 * 1024, mime: 'image/jpeg', url: '/api/attachments/ATT-0001?k=' + 'a'.repeat(24) };
const PDF = { id: 'ATT-0002', name: '文新站建设方案V1.0.pdf', size: 2.4 * 1024 * 1024, mime: 'application/pdf', url: '/api/attachments/ATT-0002?k=' + 'b'.repeat(24) };

/* ---------------- 附件展示块 ---------------- */

const empty = T.schemeFilesHTML([]);
check('没有附件时给明确空态', empty.indexOf('未上传附件') > -1, empty);

const imgHtml = T.schemeFilesHTML([IMG]);
check('图片附件出缩略图容器', imgHtml.indexOf('class="att-img"') > -1, imgHtml);
check('图片点击走大图查看', imgHtml.indexOf('data-act="zoomPhoto"') > -1);
check('图片 src 指向附件地址', imgHtml.indexOf('/api/attachments/ATT-0001') > -1);
check('图片附件不被当成 PDF 塞进下载卡', imgHtml.indexOf('class="att-doc"') === -1);

const pdfHtml = T.schemeFilesHTML([PDF]);
check('PDF 走文档卡', pdfHtml.indexOf('class="att-doc"') > -1, pdfHtml);
check('PDF 有预览按钮', pdfHtml.indexOf('data-act="attPreview"') > -1);
check('PDF 有下载按钮', pdfHtml.indexOf('data-act="attDownload"') > -1);
check('下载地址带 dl=1（浏览器才会另存为原文件名）', pdfHtml.indexOf('dl=1') > -1, pdfHtml);
check('PDF 卡片显示可读大小', pdfHtml.indexOf('2.4 MB') > -1, pdfHtml);

const legacy = T.schemeFilesHTML(['北干金城路站建设方案V1.0.pdf', '柜位布置图.dwg']);
check('老式纯文件名单独说明', legacy.indexOf('att-legacy') > -1 && legacy.indexOf('从未上传实体文件') > -1, legacy);
check('老式附件不产生点不开的链接', legacy.indexOf('attDownload') === -1 && legacy.indexOf('attPreview') === -1);
check('老式附件名照样列出来', legacy.indexOf('柜位布置图.dwg') > -1);

const mixed = T.schemeFilesHTML([IMG, PDF, '旧方案.pdf']);
check('混合附件三类都能同时出现',
  mixed.indexOf('att-img') > -1 && mixed.indexOf('att-doc') > -1 && mixed.indexOf('att-legacy') > -1);

const evil = T.schemeFilesHTML([{ name: '<img src=x onerror=alert(1)>.pdf', size: 1, mime: 'application/pdf', url: '/api/attachments/ATT-0009?k=' + 'c'.repeat(24) }]);
check('附件名里的 HTML 被转义（存储型 XSS）', evil.indexOf('<img src=x') === -1 && evil.indexOf('&lt;img') > -1, evil);

/* ---------------- 摘要与地址 ---------------- */

check('摘要：未上传', T.attSummary([]).indexOf('未上传') > -1);
check('摘要：2 份含图片与 PDF',
  /2.*份/.test(T.attSummary([IMG, PDF])) && /图片 1/.test(T.attSummary([IMG, PDF])) && /PDF 1/.test(T.attSummary([IMG, PDF])),
  T.attSummary([IMG, PDF]));
check('摘要：只有文件名时说明未上传实体文件',
  T.attSummary(['a.pdf']).indexOf('未上传实体文件') > -1, T.attSummary(['a.pdf']));

check('attSrc 只认站内附件与外链，wxfile 本机路径一律拒绝',
  T.attSrc('/api/attachments/ATT-0001?k=x').indexOf('/api/attachments/') > -1 &&
  T.attSrc('') === '' && T.attSrc('wxfile://tmp') === '' && T.attSrc('http://x/a.pdf') === 'http://x/a.pdf',
  [T.attSrc('/api/attachments/ATT-0001?k=x'), T.attSrc('wxfile://tmp')].join(' | '));
check('attDownload 追加 dl=1 且不重复加 ?',
  T.attDownload('/api/attachments/ATT-0002?k=x').indexOf('&dl=1') > -1, T.attDownload('/api/attachments/ATT-0002?k=x'));

check('fmtSize 分档', T.fmtSize(900) === '900 B' && T.fmtSize(320 * 1024) === '320 KB' && T.fmtSize(2.4 * 1024 * 1024) === '2.4 MB',
  [T.fmtSize(900), T.fmtSize(320 * 1024), T.fmtSize(2.4 * 1024 * 1024)].join(' / '));
check('isPdfAtt 认 mime 也认扩展名', T.isPdfAtt({ mime: 'application/pdf' }) && T.isPdfAtt({ name: 'x.PDF' }) && !T.isPdfAtt(IMG));

/* ---------------- 编制方案抽屉 ---------------- */

T.openDrawer({
  title: '编制建设方案',
  fields: [
    { k: 'ver', label: '方案版本', value: 'V1.0' },
    { k: 'files', label: '方案附件', type: 'file' }
  ],
  onSubmit: () => true
});
const root = cache['#drawerRoot'];
const wrap = root.children[root.children.length - 1];
const html2 = wrap ? wrap.innerHTML : '';
check('抽屉里出现附件字段容器', html2.indexOf('data-file="files"') > -1, html2.slice(0, 300));
check('抽屉里有文件输入且可多选', html2.indexOf('type="file"') > -1 && html2.indexOf('multiple') > -1);
check('文件输入接收图片与 PDF', html2.indexOf('image/') > -1 && html2.indexOf('application/pdf') > -1);
check('有「选择图片或 PDF」的按钮文案', html2.indexOf('选择图片或 PDF') > -1);
check('不再让用户手打文件名', html2.indexOf('图纸附件（文件名）') === -1 && html2.indexOf('placeholder="方案.pdf') === -1);

console.log('\n方案附件渲染：' + pass + ' 通过 / ' + fail + ' 失败（共 ' + (pass + fail) + '）');
process.exit(fail ? 1 : 0);
