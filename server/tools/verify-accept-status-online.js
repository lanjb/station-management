'use strict';
/**
 * 线上「验收合格后状态同步」链路联调（跑完自动 restore 回滚）
 * 用法：node tools/verify-accept-status-online.js
 *
 * 验证：
 *   GET  /api/bootstrap              点位下发 acceptedAt / acceptedBy / acceptedRound
 *   POST /api/points/:id/accept      已合格再判 → ALREADY（不再堆重复结论）
 *   POST /api/points/:id/accept      判不合格 → 清空合格落点、回建设态、任务单回待施工
 *   POST /api/points/:id/accept      清空后再判合格 → 允许，按第 2 轮记账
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
  console.log('== 线上验收状态同步联调 ==');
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
  fs.writeFileSync(path.resolve(__dirname, '../data/db.verify-accept-status.json'), JSON.stringify(bk.data.db));
  const db = bk.data.db;
  console.log('① 已备份：点位 ' + (db.points || []).length + ' / 验收 ' + (db.accepts || []).length);

  const post = async (p, body) => {
    const r = await fetch(w(p + '?' + tq), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    return { status: r.status, json: await r.json().catch(() => ({ ok: false, message: 'no json' })) };
  };
  const boot = () => fetch(w('/api/bootstrap?' + tq)).then(r => r.json());

  let target = null;
  try {
    // 找一个已判定合格的点位（线上真实数据）
    const passed = (db.points || []).filter(p => p.stage === '验收' && p.acceptedAt);
    target = passed[0] || null;
    ok(!!target, '线上存在已判定合格的点位', passed.map(p => p.id));
    if (!target) throw new Error('没有已合格点位，无法联调');

    /* ---- ① 下发字段 ---- */
    let b = await boot();
    ok(b.ok, 'bootstrap 可用', b.message);
    const bp = (b.data.points || []).find(p => p.id === target.id) || {};
    ok(!!bp.acceptedAt, '下发 acceptedAt：' + (bp.acceptedAt || '空'));
    ok(bp.acceptedBy === target.acceptedBy, '下发 acceptedBy：' + bp.acceptedBy);
    ok(Number(bp.acceptedRound) === Number(target.acceptedRound), '下发 acceptedRound：' + bp.acceptedRound);
    const btask = (b.data.tasks || []).find(t => t.pointId === target.id) || {};
    ok(btask.status === '已验收', '任务单状态已验收：' + btask.status);

    /* ---- ② 重复判定被拒 ---- */
    const again = await post('/api/points/' + target.id + '/accept', { result: '合格', items: '重复点一次' });
    ok(!again.json.ok, '已合格再判 → 被拒', again.json);
    ok(again.json.code === 'ALREADY' || String(again.json.message).indexOf('已判定合格') > -1,
      '拒绝原因指明已判定合格', again.json);

    const b2 = await boot();
    const accs2 = ((await (await fetch(w('/api/admin/backup?' + tq))).json()).data.db.accepts || [])
      .filter(a => a.pointId === target.id);
    ok(accs2.length === (db.accepts || []).filter(a => a.pointId === target.id).length,
      '拒绝后没有新增验收记录（' + accs2.length + ' 条）');
    ok(!!(b2.data.points || []).find(p => p.id === target.id).acceptedAt, '拒绝后合格落点仍在');

    /* ---- ③ 判不合格：回退 ---- */
    const bad = await post('/api/points/' + target.id + '/accept', { result: '不合格', items: '联调：接地不达标' });
    ok(bad.json.ok, '可判不合格（复验入口正常）', bad.json);
    ok(!bad.json.data.point.acceptedAt, '不合格后清空 acceptedAt');
    ok(bad.json.data.point.stage === '建设', '不合格回到建设态：' + bad.json.data.point.stage);
    const b3 = await boot();
    const t3 = (b3.data.tasks || []).find(t => t.pointId === target.id) || {};
    ok(t3.status === '待施工', '任务单回待施工：' + t3.status);

    /* ---- ④ 清空后再判合格：允许且按第 2 轮 ---- */
    // 不合格已把点位推回建设态，直接走「现场重提建设结果」这条真实链路
    const re = await post('/api/points/' + target.id + '/construction', {
      note: '联调：整改后重提',
      photos: [
        { cat: 'build', label: '柜位照片', url: '' },
        { cat: 'build', label: '供电照片', url: '' },
        { cat: 'build', label: '现场照片', url: '' }
      ],
      meterReading: 131.5
    });
    ok(re.json.ok, '整改后重提建设结果成功', re.json);
    const second = await post('/api/points/' + target.id + '/accept', { result: '合格', items: '联调：复验通过' });
    ok(second.json.ok, '重提后可再判合格', second.json);
    // 轮次按该点位的验收记录累加：历史 + 本次不合格 + 本次合格
    const hist = (db.accepts || []).filter(a => a.pointId === target.id).length;
    ok(second.json.ok && second.json.data.point.acceptedRound === hist + 2,
      'acceptedRound 按历史累加（应为 ' + (hist + 2) + '）：' + (second.json.data && second.json.data.point.acceptedRound));
  } catch (e) {
    fail += 1;
    console.log('  ✗ 联调中断：' + e.message);
  } finally {
    /* ---- 回滚 ---- */
    const rs = await post('/api/admin/restore', { confirm: 'RESTORE', db: db });
    ok(rs.json.ok, '已 restore 回滚线上数据', rs.json && rs.json.message);
    const after = (await (await fetch(w('/api/admin/backup?' + tq))).json()).data.db;
    const back = (after.points || []).find(p => target && p.id === target.id);
    ok(!!back && (back.acceptedAt || '') === (target ? target.acceptedAt || '' : ''),
      '回滚后合格落点与备份一致：' + (back && back.acceptedAt));
    ok((after.accepts || []).length === (db.accepts || []).length, '回滚后验收记录条数一致：' + (after.accepts || []).length);
    fs.writeFileSync(path.resolve(__dirname, '../data/db.verify-accept-status.after.json'), JSON.stringify(after));
  }

  console.log('\n线上验收状态同步联调：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();
