'use strict';
/**
 * 线上「方案修改」链路联调（跑完自动 restore 回滚）
 * 用法：node tools/verify-scheme-edit-online.js
 *
 * 验证：PUT /api/schemes/:id 能改柜位/施工要求、任务单同步、锁定条件生效。
 */
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE || 'https://station-management-28501.app.workbuddy.host';
const SHARE = process.env.SHARE || 'CKGYIV223D';
const w = p => BASE + p + (p.indexOf('?') > -1 ? '&' : '?') + 'sharecode=' + SHARE;

let pass = 0, fail = 0;
const ok = (c, m, extra) => {
  if (c) { pass++; console.log('  ✓ ' + m); }
  else { fail++; console.log('  ✗ ' + m + (extra === undefined ? '' : '  →  ' + JSON.stringify(extra))); }
};

(async () => {
  console.log('== 线上方案修改联调 ==');
  const lg = await fetch(w('/api/auth/password-login'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account: 'Admin', password: 'Admin' })
  });
  const j = await lg.json();
  if (!j.ok) throw new Error('登录失败：' + j.message);
  const tk = j.data.token;
  const tq = 'token=' + encodeURIComponent(tk);

  const bk = await (await fetch(w('/api/admin/backup?' + tq))).json();
  if (!bk.ok) throw new Error('备份失败：' + bk.message);
  fs.writeFileSync(path.resolve(__dirname, '../data/db.verify-scheme-edit.json'), JSON.stringify(bk.data.db));
  const db = bk.data.db;
  console.log('① 已备份：点位 ' + (db.points || []).length + ' / 方案 ' + (db.schemes || []).length);

  try {
    const point = id => (db.points || []).find(p => p.id === id) || {};
    const latest = pid => (db.schemes || []).filter(s => s.pointId === pid).pop();
    // 找一个可以改的目标：建设阶段、没提交建设结果、没验收
    const target = (db.schemes || []).map(s => ({ s, p: point(s.pointId) }))
      .filter(x => x.p && x.p.stage === '建设' && !(db.builds || {})[x.p.id] &&
        !(db.accepts || []).some(a => a.pointId === x.p.id) && latest(x.p.id).id === x.s.id)
      .pop();

    if (!target) {
      console.log('  · 线上没有处于可改窗口的方案，跳过修改校验（不算失败）');
    } else {
      const before = target.s.cabinets;
      const next = before === 3 ? 4 : 3;
      const r = await (await fetch(w('/api/schemes/' + target.s.id + '?' + tq), {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cabinets: next, spec: '联调施工要求-改', power: '联调供电' })
      })).json();
      ok(r.ok, '修改成功（' + target.s.ver + '：' + before + ' → ' + next + ' 柜）', r.message);
      ok(r.data && r.data.scheme && r.data.scheme.cabinets === next, '柜位数已更新', r.data && r.data.scheme && r.data.scheme.cabinets);
      ok(r.data && r.data.scheme && r.data.scheme.spec === '联调施工要求-改', '施工要求已更新');
      ok(r.data && r.data.scheme && !!r.data.scheme.editedAt, '记录了修改时间');

      const bs = await (await fetch(w('/api/bootstrap?' + tq))).json();
      const t = (bs.data.tasks || []).filter(x => x.pointId === target.p.id).pop();
      ok(t && t.cabinetCount === next, '任务单柜位数同步', t && t.cabinetCount);
      ok(t && t.requirement === '联调施工要求-改', '任务单施工要求同步', t && t.requirement);

      // 不传 files 时附件保持不变
      const beforeFiles = (r.data.scheme.files || []).length;
      const r2 = await (await fetch(w('/api/schemes/' + target.s.id + '?' + tq), {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cabinets: next })
      })).json();
      ok(r2.ok && (r2.data.scheme.files || []).length === beforeFiles, '不传 files 时附件保持原样（' + beforeFiles + ' 份）');

      // 非法柜位数被拒
      const bad = await (await fetch(w('/api/schemes/' + target.s.id + '?' + tq), {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cabinets: 0 })
      })).json();
      ok(!bad.ok, '柜位数 0 被拒绝', bad.code);
    }

    // 不存在的方案 → 404
    const nf = await fetch(w('/api/schemes/SC-9999?' + tq), {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cabinets: 2 })
    });
    ok(nf.status === 404, '不存在的方案返回 404', nf.status);
  } finally {
    const rb = await (await fetch(w('/api/admin/restore?' + tq), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'RESTORE', db })
    })).json();
    console.log('⑦ 回滚：' + (rb.ok ? '成功，线上恢复联调前状态' : '失败 → ' + rb.message));
    const chk = await (await fetch(w('/api/bootstrap?' + tq))).json();
    ok((chk.data.schemes || []).length === (db.schemes || []).length, '回滚后方案数回到 ' + (db.schemes || []).length);
  }

  console.log('\n结果：通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('联调失败：' + e.message); process.exit(1); });
