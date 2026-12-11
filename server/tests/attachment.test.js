'use strict';
// 自动化测试用「直传 userId」通道：线上默认关闭，只认登录令牌
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 方案附件（图片 / PDF）测试
 * 运行：node tests/attachment.test.js
 *
 * 为什么要有这个模块：建设方案原来只有一个「图纸附件（文件名）」文本框，
 * 名字写进去但文件根本不存在，详情页只能显示一串文字，施工方拿不到图纸。
 * 这里守住三件事：
 *   ① 只收浏览器打得开的格式（图片 / PDF），dwg 这类收进来就是死附件；
 *   ② 附件带自己的 k，<img src> / <a href> 不带令牌也能取；
 *   ③ 方案下达后附件 URL 能重新定位到库里的实体，老式「纯文件名」数组不炸。
 */
require('./_env');
const { server } = require('../index');
const DB = require('../lib/store');

let BASE = '';
const PIXEL = '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a' +
  'HBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAA' +
  'AAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';
// 最小的合法 PDF 头，够验证 Content-Type 与下载头
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n').toString('base64');

async function call(method, p, body, uid) {
  const res = await fetch(BASE + p, {
    method,
    headers: Object.assign({ 'Content-Type': 'application/json' }, uid ? { 'x-user-id': uid } : {}),
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, json: await res.json().catch(() => ({ ok: false, message: 'no json' })) };
}

async function raw(p) {
  const res = await fetch(BASE + p);
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, type: res.headers.get('content-type'), disp: res.headers.get('content-disposition'), buf };
}

const tests = [];
const test = (n, f) => tests.push({ name: n, fn: f });
const ok = (cond, msg) => { if (!cond) throw new Error(msg); };

/* ---------------- 上传 ---------------- */

test('上传 PDF 返回编号、大小与可下载地址', async () => {
  const r = await call('POST', '/api/attachments', {
    name: '西湖区文新站建设方案V1.0.pdf', mime: 'application/pdf', data: PDF, pointId: 'PT001'
  }, 'U01');
  ok(r.status === 200 && r.json.ok, '上传失败：' + JSON.stringify(r.json));
  const d = r.json.data;
  ok(/^ATT-\d{4}$/.test(d.id), '附件编号格式不对：' + d.id);
  ok(d.name.indexOf('建设方案') > -1, '文件名要保留中文原名：' + d.name);
  ok(d.mime === 'application/pdf', 'mime 应为 pdf：' + d.mime);
  ok(d.size > 0, '大小应大于 0：' + d.size);
  ok(/\/api\/attachments\/ATT-\d{4}\?k=[a-f0-9]{24}/.test(d.urlPath), '站内地址要带这张附件自己的 k：' + d.urlPath);
  ok(/^https?:\/\//.test(d.url), 'url 要是完整地址（<a href> 不会拼域名）：' + d.url);
});

test('上传图片按扩展名兜底识别 mime（小程序不传 type 的情况）', async () => {
  const r = await call('POST', '/api/attachments', {
    name: '柜位布置图.PNG', mime: '', data: PIXEL
  }, 'U01');
  ok(r.status === 200 && r.json.ok, '上传失败：' + JSON.stringify(r.json));
  ok(r.json.data.mime === 'image/png', '缺 mime 时应按扩展名认出 png：' + r.json.data.mime);
});

test('文件名里的路径分隔符与控制字符会被清掉', async () => {
  const r = await call('POST', '/api/attachments', {
    name: '../../etc/pass\x01wd.pdf', mime: 'application/pdf', data: PDF
  }, 'U01');
  ok(r.status === 200 && r.json.ok, '上传失败：' + JSON.stringify(r.json));
  const n = r.json.data.name;
  ok(n.indexOf('/') === -1 && n.indexOf('\\') === -1, '文件名不该带路径分隔符：' + n);
  ok(n.indexOf('\x01') === -1, '文件名不该带控制字符：' + n);
});

test('dwg / exe 等浏览器打不开的格式直接拒绝', async () => {
  for (const name of ['柜位布置图.dwg', '方案.zip', 'setup.exe']) {
    const r = await call('POST', '/api/attachments', { name, mime: 'application/octet-stream', data: PDF }, 'U01');
    ok(r.status === 400 && !r.json.ok, name + ' 不该被接收：' + JSON.stringify(r.json));
    ok(/只支持图片|格式/.test(r.json.message || ''), '拒绝原因要说清格式限制：' + r.json.message);
  }
});

test('超出大小上限给出明确提示而不是静默失败', async () => {
  const big = Buffer.alloc(9 * 1024 * 1024, 1).toString('base64');
  const r = await call('POST', '/api/attachments', { name: '超大方案.pdf', mime: 'application/pdf', data: big }, 'U01');
  ok(r.status === 413, '应返回 413：' + r.status);
  ok(/8 MB|过大/.test(r.json.message || ''), '提示里要写清上限：' + r.json.message);
});

test('未登录不能上传附件', async () => {
  const r = await call('POST', '/api/attachments', { name: 'x.pdf', mime: 'application/pdf', data: PDF });
  ok(r.status === 401 || r.status === 403, '应拒绝未登录上传：' + r.status);
});

/* ---------------- 读取 ---------------- */

test('带 k 可以直接取到文件，Content-Type 正确', async () => {
  const up = await call('POST', '/api/attachments', { name: '现场效果图.jpg', mime: 'image/jpeg', data: PIXEL, pointId: 'PT001' }, 'U01');
  const r = await raw(up.json.data.urlPath);
  ok(r.status === 200, '取附件失败：' + r.status);
  ok(r.type.indexOf('image/jpeg') === 0, 'Content-Type 不对：' + r.type);
  ok(r.buf.length > 0, '内容不该为空');
});

test('dl=1 时下发 attachment，带原文件名', async () => {
  const up = await call('POST', '/api/attachments', { name: '北干金城路站建设方案.pdf', mime: 'application/pdf', data: PDF, pointId: 'PT001' }, 'U01');
  const r = await raw(up.json.data.urlPath + '&dl=1');
  ok(r.status === 200, '下载失败：' + r.status);
  ok(/^attachment/.test(r.disp || ''), 'dl=1 应是 attachment：' + r.disp);
  ok(/filename\*=UTF-8''/.test(r.disp || ''), '要带 UTF-8 文件名：' + r.disp);
  const plain = await raw(up.json.data.urlPath);
  ok(/^inline/.test(plain.disp || ''), '不带 dl 时应 inline，便于浏览器预览：' + plain.disp);
});

test('k 不对又没有登录身份 → 拿不到文件', async () => {
  const up = await call('POST', '/api/attachments', { name: 'a.pdf', mime: 'application/pdf', data: PDF }, 'U01');
  const r = await raw('/api/attachments/' + up.json.data.id + '?k=' + 'f'.repeat(24));
  ok(r.status === 401 || r.status === 403, '错误 k 不该放行：' + r.status);
});

test('不存在的附件返回 404', async () => {
  const r = await raw('/api/attachments/ATT-9999?k=abcdefabcdefabcdefabcdef');
  ok(r.status === 404, '应 404：' + r.status);
});

/* ---------------- 与建设方案联动 ---------------- */

test('下达方案后附件落库并回挂到点位', async () => {
  const d = DB.load();
  const p = d.points.find(x => (x.planResult === '建设') && x.stage !== '验收' && x.stage !== '启用');
  ok(!!p, '测试库里需要一个已判建设的点位');

  const up = await call('POST', '/api/attachments', {
    name: '施工图.pdf', mime: 'application/pdf', data: PDF
  }, 'U01');
  ok(up.json.ok, '上传失败：' + JSON.stringify(up.json));

  const r = await call('POST', '/api/points/' + p.id + '/scheme', {
    ver: 'V9.9', cabinets: 2, power: '既有 380V', spec: '落地双柜',
    files: [up.json.data]
  }, 'U01');
  ok(r.status === 200 && r.json.ok, '下达方案失败：' + JSON.stringify(r.json));

  const sch = r.json.data.scheme;
  ok(Array.isArray(sch.files) && sch.files.length === 1, '方案应带 1 个附件');
  const f = sch.files[0];
  ok(f.id === up.json.data.id, '附件 id 应保留：' + f.id);
  ok(/^\/api\/attachments\/ATT-\d{4}\?k=/.test(f.url), '附件地址应是站内相对地址：' + f.url);
  ok(f.size > 0 && f.mime === 'application/pdf', '大小与类型要带上');

  const rec = DB.attachmentOf(f.id);
  ok(rec && rec.pointId === p.id, '附件应回挂到点位，按点位裁剪才不漏');
});

test('只传附件 id（不带 name）也能落进方案——库里的记录才是权威', async () => {
  const d = DB.load();
  const p = d.points.find(x => x.planResult === '建设' && x.stage !== '验收' && x.stage !== '启用' && !d.schemes.some(s => s.pointId === x.id));
  if (!p) return;
  const up = await call('POST', '/api/attachments', { name: '只传id.pdf', data: PDF, mime: 'application/pdf' }, 'U01');
  ok(up.json.ok, '上传失败：' + JSON.stringify(up.json));

  const r = await call('POST', '/api/points/' + p.id + '/scheme', {
    ver: 'V9.8', cabinets: 2, power: 'x', files: [{ id: up.json.data.id }]
  }, 'U01');
  ok(r.json.ok, '下达失败：' + JSON.stringify(r.json));
  const f = r.json.data.scheme.files[0];
  ok(!!f, '只传 id 不该被静默丢弃（早前就因为先看 name 而丢成 0 份）');
  ok(f && f.name === '只传id.pdf' && /^\/api\/attachments\/ATT-\d{4}\?k=/.test(f.url),
    '名称与地址应从库里回填：' + JSON.stringify(f));
});

test('客户端伪造的附件 id 不会写进方案', async () => {
  const d = DB.load();
  const p = d.points.find(x => x.planResult === '建设' && x.stage !== '验收' && x.stage !== '启用' && !d.schemes.some(s => s.pointId === x.id));
  if (!p) return;   // 库里没有可下达的点位就跳过（空库是正常状态）
  const r = await call('POST', '/api/points/' + p.id + '/scheme', {
    ver: 'V1.0', cabinets: 2, power: 'x', files: [{ id: 'ATT-9999', name: '伪造.pdf' }]
  }, 'U01');
  ok(r.status === 200 && r.json.ok, '下达失败：' + JSON.stringify(r.json));
  const f = r.json.data.scheme.files[0];
  ok(f.url === '' && f.legacy === true, '库中不存在的附件应退成「未上传」，不能给一个 404 地址：' + JSON.stringify(f));
});

test('老式纯文件名数组仍能存能读（历史方案不炸）', async () => {
  const d = DB.load();
  const p = d.points.find(x => x.planResult === '建设' && x.stage !== '验收' && x.stage !== '启用' && !d.schemes.some(s => s.pointId === x.id));
  if (!p) return;
  const r = await call('POST', '/api/points/' + p.id + '/scheme', {
    ver: 'V1.0', cabinets: 2, power: 'x', files: ['北干金城路站建设方案V1.0.pdf', '柜位布置图.dwg']
  }, 'U01');
  ok(r.status === 200 && r.json.ok, '下达失败：' + JSON.stringify(r.json));
  const files = r.json.data.scheme.files;
  ok(files.length === 2 && files[0].name.indexOf('建设方案') > -1, '字符串附件应转成对象：' + JSON.stringify(files));
  ok(files.every(f => f.legacy === true && !f.url), '老附件没有实体文件，应标 legacy 且无 url');
});

/* ---------------- 运行 ---------------- */

(async () => {
  const srv = server.listen(0);
  await new Promise(r => srv.once('listening', r));
  BASE = 'http://127.0.0.1:' + srv.address().port;
  let pass = 0; const fails = [];
  for (const t of tests) {
    try { await t.fn(); pass++; console.log('  ✓ ' + t.name); }
    catch (e) { fails.push(t.name + ' → ' + e.message); console.log('  ✗ ' + t.name + '\n      ' + e.message); }
  }
  console.log('\n附件测试：' + pass + ' 通过 / ' + fails.length + ' 失败（共 ' + tests.length + '）');
  srv.close();
  process.exit(fails.length ? 1 : 0);
})();
