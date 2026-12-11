'use strict';
/**
 * 线上「完工照片分类 / 电表度数选填」链路联调（跑完自动 restore 回滚）
 * 用法：node tools/verify-photo-slots-online.js
 *
 * 背景：小程序建设页把 photos 传成扁平结构（cabinet/power/site/meter），
 * 上传前没补 label，服务端只认 cat=build 且 label 含「柜位/供电/现场」，
 * 于是「照片明明都传了却提示三类缺失」。这里验证修复后的报文口径：
 *   ① 带 cat=build + label 的四类照片 → 提交成功，转验收
 *   ② 不带 label 的报文 → 仍应被拒（说明判定依据是 label，不是张数）
 *   ③ 电表度数留空 → 不阻断提交，meterReading 落 null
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

// 与小程序 services/api.js flattenPhotos 修复后的产物一致
const labelled = [
  { cat: 'build', label: '柜位照片', url: '/api/photos/PIC-0001?k=verify0001' },
  { cat: 'build', label: '供电照片', url: '/api/photos/PIC-0002?k=verify0002' },
  { cat: 'build', label: '现场照片', url: '/api/photos/PIC-0003?k=verify0003' },
  { cat: 'build', label: '电表照片', url: '/api/photos/PIC-0004?k=verify0004' }
];
// 旧客户端：有 url 没 label，服务端应拒（证明分类靠 label）
const unlabelled = labelled.map(x => ({ cat: 'build', url: x.url }));

(async () => {
  console.log('== 线上完工照片分类联调 ==');
  const lg = await fetch(w('/api/auth/password-login'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account: 'Admin', password: 'Admin' })
  });
  const j = await lg.json();
  if (!j.ok) throw new Error('登录失败：' + j.message);
  const tq = 'token=' + encodeURIComponent(j.data.token);

  const bk = await (await fetch(w('/api/admin/backup?' + tq))).json();
  if (!bk.ok) throw new Error('备份失败：' + bk.message);
  fs.writeFileSync(path.resolve(__dirname, '../data/db.verify-photo-slots.json'), JSON.stringify(bk.data.db));
  const db = bk.data.db;
  console.log('① 已备份：点位 ' + (db.points || []).length + ' / 方案 ' + (db.schemes || []).length);

  const post = async (p, body) => {
    const r = await fetch(w(p + '?' + tq), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    return { status: r.status, json: await r.json().catch(() => ({ ok: false, message: 'no json' })) };
  };
  const restore = async () => {
    const r = await post('/api/admin/restore', { confirm: 'RESTORE', db: bk.data.db });
    console.log((r.json.ok ? '  ✓ ' : '  ✗ ') + '已回滚线上库');
  };

  try {
    const target = (db.points || []).find(p => p.stage === '建设' && !(db.builds || {})[p.id] && !(p.hold && p.hold.active));
    if (!target) {
      console.log('  · 线上没有「建设中、未提交、未挂起」的点位，跳过（不算失败）');
    } else {
      console.log('② 目标点位：' + target.code + ' ' + target.name);

      const bad = await post('/api/points/' + target.id + '/construction', { photos: unlabelled, meterReading: 1 });
      ok(!bad.json.ok && bad.json.code === 'INCOMPLETE', '无 label 的照片被拒（判定依据是类别名）', bad.json);
      ok(/柜位/.test((bad.json.message || '')), '拒绝信息指出缺柜位', bad.json.message);

      const good = await post('/api/points/' + target.id + '/construction', {
        photos: labelled, meterReading: null, meterNo: 'DD-VERIFY', deviceCount: 2, deviceNos: 'GB-V1、GB-V2',
        note: '联调：四类照片齐备，电表度数留空', source: '小程序'
      });
      ok(good.json.ok, '带类别名的四类照片 → 提交成功', good.json);
      ok(good.json.data && good.json.data.stage === '验收', '点位转入验收', good.json.data && good.json.data.stage);
      const bi = (good.json.data && good.json.data.buildInfo) || {};
      ok(bi.meterReading === null, '电表度数留空 → meterReading 落 null（选填）', bi.meterReading);
      ok(bi.meterNo === 'DD-VERIFY', '电表编号已落库', bi.meterNo);
      ok(bi.deviceNos === 'GB-V1、GB-V2', '柜体编号已落库', bi.deviceNos);

      const cats = (good.json.data.photos || []).filter(x => x.cat === 'build');
      ok(cats.length >= 4, 'build 类别照片全部入库（' + cats.length + ' 张）', cats.length);
    }
  } finally {
    await restore();
  }

  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();
