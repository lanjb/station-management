'use strict';
/**
 * 线上「站点挂起 / 恢复 / 建设实测」链路联调（跑完自动 restore 回滚）
 * 用法：node tools/verify-build-hold-online.js
 *
 * 验证：
 *   POST /api/points/:id/hold        现场挂起（原因 + 说明落库、任务单转「已挂起」）
 *   POST /api/points/:id/construction 挂起中提交 → ON_HOLD
 *   POST /api/points/:id/resume      平台恢复（任务单回施工中）
 *   POST /api/points/:id/construction 恢复后提交 → 电表首读与柜体信息落库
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

const buildPhotos = [
  { cat: 'build', label: '柜位照片', url: '/api/photos/PIC-0001?k=verify0001' },
  { cat: 'build', label: '供电照片', url: '/api/photos/PIC-0002?k=verify0002' },
  { cat: 'build', label: '现场照片', url: '/api/photos/PIC-0003?k=verify0003' }
];

(async () => {
  console.log('== 线上站点建设联调 ==');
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
  fs.writeFileSync(path.resolve(__dirname, '../data/db.verify-build-hold.json'), JSON.stringify(bk.data.db));
  const db = bk.data.db;
  console.log('① 已备份：点位 ' + (db.points || []).length + ' / 方案 ' + (db.schemes || []).length + ' / 验收 ' + (db.accepts || []).length);

  const post = async (p, body) => {
    const r = await fetch(w(p + '?' + tq), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    return { status: r.status, json: await r.json().catch(() => ({ ok: false, message: 'no json' })) };
  };

  try {
    const point = id => (db.points || []).find(p => p.id === id) || {};
    // 找一个还能挂起的点位：建设阶段、尚未提交建设结果
    const target = (db.points || []).find(p => p.stage === '建设' && !(db.builds || {})[p.id]);
    if (!target) {
      console.log('  · 线上当前没有「建设中且未提交结果」的点位，跳过链路校验（不算失败）');
    } else {
      console.log('② 目标点位：' + target.code + ' ' + target.name);

      const h = await post('/api/points/' + target.id + '/hold', {
        reason: '供电容量不足', note: '联调：现场只有单相 220V，方案要求 380V', source: '小程序'
      });
      ok(h.json.ok, '挂起成功', h.json);
      ok(h.json.data && h.json.data.hold && h.json.data.hold.active === true, 'hold.active 已落库');
      ok(h.json.data && h.json.data.hold && h.json.data.hold.reason === '供电容量不足', '挂起原因已落库');

      const bad = await post('/api/points/' + target.id + '/construction', { photos: buildPhotos, meterReading: 12 });
      ok(!bad.json.ok && bad.json.code === 'ON_HOLD', '挂起中提交建设结果被拒（ON_HOLD）', bad.json);

      const rs = await post('/api/points/' + target.id + '/resume', { note: '联调恢复' });
      ok(rs.json.ok, '恢复建设成功', rs.json);
      ok(rs.json.data && rs.json.data.hold && rs.json.data.hold.active === false, '挂起已关闭');

      const c = await post('/api/points/' + target.id + '/construction', {
        photos: buildPhotos, meterReading: 123.4, meterNo: 'DD-VERIFY',
        deviceCount: 2, deviceNos: 'GB-V1、GB-V2', note: '联调提交', source: '小程序'
      });
      ok(c.json.ok, '恢复后提交建设结果成功', c.json);
      ok(c.json.data && c.json.data.stage === '验收', '点位转入待验收');
      ok(c.json.data && c.json.data.buildInfo && c.json.data.buildInfo.meterReading === 123.4, '电表首读已落库',
        c.json.data && c.json.data.buildInfo);
      ok(c.json.data && c.json.data.buildInfo && c.json.data.buildInfo.deviceNos === 'GB-V1、GB-V2', '柜体编号已落库');
    }
  } finally {
    console.log('③ 回滚线上数据…');
    const rs = await fetch(w('/api/admin/restore?' + tq), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'RESTORE', db })
    });
    const rj = await rs.json().catch(() => ({ ok: false }));
    ok(rj.ok, '线上数据已回滚到联调前快照', rj.message);
  }

  console.log('\n线上站点建设联调：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();
