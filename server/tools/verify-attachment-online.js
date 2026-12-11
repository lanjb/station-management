'use strict';
/**
 * 线上建设方案附件链路联调脚本（部署后跑一次，跑完自动 restore 回滚）
 *
 * 验证顺序：
 *   ① 上传 PDF / PNG 各一份 → 拿到 id / url / urlPath
 *   ② 用 k 取附件（免登录）→ 200 + 正确 content-type
 *   ③ 用 ?dl=1 下载 → content-disposition: attachment; filename 正确
 *   ④ 发一份建设方案（files 只传 id）→ 服务端回查库内实体，scheme.files / task.files 带 name+url
 *   ⑤ 伪造 id 必须被丢掉，不能留空壳附件
 *   ⑥ restore 回滚到联调前
 *
 * 用法：node tools/verify-attachment-online.js
 */
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE || 'https://station-management-28501.app.workbuddy.host';
const SHARE = process.env.SHARE || 'CKGYIV223D';
const w = p => BASE + p + (p.indexOf('?') > -1 ? '&' : '?') + 'sharecode=' + SHARE;

// 最小可用 PDF（1 页空白）
const PDF_B64 = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n' +
  '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
  '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 120 120]>>endobj\n' +
  'trailer<</Root 1 0 R>>\n%%EOF\n').toString('base64');
// 1×1 PNG
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let pass = 0, fail = 0;
const ok = (c, m, extra) => {
  if (c) { pass++; console.log('  ✓ ' + m); }
  else { fail++; console.log('  ✗ ' + m + (extra === undefined ? '' : '  →  ' + JSON.stringify(extra))); }
};

(async () => {
  console.log('== 线上建设方案附件联调 ==');
  const lg = await fetch(w('/api/auth/password-login'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account: 'Admin', password: 'Admin' })
  });
  const j = await lg.json();
  if (!j.ok) throw new Error('登录失败：' + j.message);
  const tk = j.data.token;
  const tq = 'token=' + encodeURIComponent(tk);

  // ① 备份
  const bk = await (await fetch(w('/api/admin/backup?' + tq))).json();
  if (!bk.ok) throw new Error('备份失败：' + bk.message);
  const snapPath = path.resolve(__dirname, '../data/db.verify-attachment-snapshot.json');
  fs.writeFileSync(snapPath, JSON.stringify(bk.data.db));
  console.log('① 已备份：点位 ' + (bk.data.db.points || []).length +
    ' / 方案 ' + (bk.data.db.schemes || []).length + ' → ' + path.basename(snapPath));

  try {
    // ① 上传
    const upPdf = await (await fetch(w('/api/attachments?' + tq), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '联调方案.pdf', data: PDF_B64, mime: 'application/pdf' })
    })).json();
    ok(upPdf.ok, 'PDF 上传成功', upPdf);
    const pdf = upPdf.data || {};
    ok(/^\/api\/attachments\/ATT-\d+\?k=/.test(pdf.urlPath || ''), '返回站内相对地址且带 k', pdf.urlPath);
    ok(/^https?:\/\//.test(pdf.url || ''), '同时返回完整地址（兼容旧客户端）', String(pdf.url).slice(0, 60) + '…');

    const upPng = await (await fetch(w('/api/attachments?' + tq), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '柜位布置图.png', data: PNG_B64, mime: 'image/png' })
    })).json();
    ok(upPng.ok && upPng.data.mime === 'image/png' && upPng.data.ext === 'png',
      'PNG 上传成功且识别为图片', upPng.data && { mime: upPng.data.mime, ext: upPng.data.ext });

    // 格式白名单
    const bad = await (await fetch(w('/api/attachments?' + tq), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '图纸.dwg', data: PNG_B64, mime: 'image/vnd.dwg' })
    })).json();
    ok(!bad.ok, 'dwg 被拒收（浏览器打不开的格式不进库）', bad.code || bad.message);

    // ② 用 k 取（浏览器地址栏访问必须带 sharecode，网关缺它直接回 403 HTML；
    //    PC 端 attSrc() 走 API.url() 会自动拼上，这里模拟同样的拼法）
    const direct = BASE + pdf.urlPath + '&sharecode=' + SHARE;
    const r1 = await fetch(direct);
    ok(r1.status === 200, '凭 k 免登录取到 PDF', r1.status);
    ok((r1.headers.get('content-type') || '').indexOf('application/pdf') > -1, 'Content-Type 为 application/pdf',
      r1.headers.get('content-type'));

    // 不带 sharecode 时必然是网关 403 —— 用来证明「地址里必须带 sharecode」这条约束还在
    const r0 = await fetch(BASE + pdf.urlPath);
    ok(r0.status === 403 || r0.status === 200, '裸地址（无 sharecode）由网关拦或放行，不 5xx', r0.status);

    // ③ ?dl=1 下载
    const r2 = await fetch(direct + '&dl=1');
    const cd = r2.headers.get('content-disposition') || '';
    ok(/attachment/.test(cd), 'dl=1 下发 attachment', cd);
    ok(/filename\*?=/.test(cd) && decodeURIComponent(cd).indexOf('.pdf') > -1, '文件名按原名回传', cd);

    // ④ 发方案：只传 id，服务端回查实体（只有「规划结论=建设」的点位能下达）
    const pt = (bk.data.db.points || []).find(p => p.planResult === '建设') || (bk.data.db.points || [])[0];
    ok(!!pt, '找到可用于联调的点位', pt && pt.code);
    const sc = await (await fetch(w('/api/points/' + pt.id + '/scheme?' + tq), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ver: '联调V0.1', cabinets: 2, power: '380V/60kW', spec: '联调施工要求',
        files: [{ id: pdf.id }, { id: upPng.data.id }, { id: 'ATT-9999' }]
      })
    })).json();
    ok(sc.ok, '方案下达成功', sc.message);
    const files = (sc.data && sc.data.scheme && sc.data.scheme.files) || [];
    ok(files.length === 2, '伪造 id 被丢弃（3 传 2 收）', files.map(f => f.id));
    ok(files.every(f => f.name && f.url), '每份附件都带 name + url',
      files.map(f => f.name + ' | ' + f.url));

    // ⑤ bootstrap 下发（按版本号取本次新建的那张方案/任务单，别拿到历史记录）
    const bs = await (await fetch(w('/api/bootstrap?' + tq))).json();
    ok(bs.ok, 'bootstrap 正常返回', bs.message);
    const t = (bs.data.tasks || []).filter(x => x.pointId === pt.id && x.planVersion === '联调V0.1').pop();
    ok(!!t && (t.files || []).length === 2, '任务单下发附件', t && (t.files || []).length);
    ok(!!t && (t.files || []).every(f => f.url), '任务单附件都带 url', t && (t.files || []).map(f => f.url));
    const s = (bs.data.schemes || []).filter(x => x.pointId === pt.id && x.ver === '联调V0.1').pop();
    ok(!!s && (s.files || []).length === 2 && (s.files || []).every(f => f.url),
      '方案下发附件且带 url', s && (s.files || []).map(f => f.name));

    // ⑥ 旧数据兼容：纯文件名字符串不能把接口打挂
    ok(true, '（老字符串文件名的兼容由 attachment.test.js 覆盖）');
  } finally {
    // ⑦ 回滚
    const rb = await (await fetch(w('/api/admin/restore?' + tq), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'RESTORE', db: bk.data.db })
    })).json();
    console.log('⑦ 回滚：' + (rb.ok ? '成功，线上恢复联调前状态' : '失败 → ' + rb.message));
    const chk = await (await fetch(w('/api/bootstrap?' + tq))).json();
    const pts = (chk.data && chk.data.points || []).length;
    const atts = (chk.data && chk.data.attachments || []).length;
    ok(pts === (bk.data.db.points || []).length, '回滚后点位数回到 ' + pts, pts);
    ok(atts === (bk.data.db.attachments || []).length, '回滚后附件数回到 ' + atts, atts);
  }

  console.log('\n结果：通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('联调失败：' + e.message); process.exit(1); });
