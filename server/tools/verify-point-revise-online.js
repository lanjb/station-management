'use strict';
/**
 * 线上联调：初选资料修订（规划开始前）
 *
 * 为什么要跑：修订接口一上线就改的是「业主还没收到结论」的那批点位，
 * 一旦放开过早（已接收/已出结论也能改），规划岗手里的资料会在结论之后被换掉。
 * 这个脚本在真库上验三件事，验完立刻用整库备份复原：
 *   ① 待规划点位能改，名称/备注/照片数与修订痕迹同步；
 *   ② 已接收进入规划的点位被拒（LOCKED）；
 *   ③ 缺类照片被拒（MATERIAL_INCOMPLETE）。
 *
 * 用法：node tools/verify-point-revise-online.js
 * 环境变量：ONLINE_HOST / SHARECODE / ADMIN_USER / ADMIN_PASS
 */
const os = require('os');
const fs = require('fs');
const path = require('path');

const BASE = process.env.ONLINE_HOST || 'https://station-management-28501.app.workbuddy.host';
const SHARE = process.env.SHARECODE || 'CKGYIV223D';
const USER = process.env.ADMIN_USER || 'Admin';
const PASS = process.env.ADMIN_PASS || 'Admin';

const withShare = p => BASE + p + (p.indexOf('?') > -1 ? '&' : '?') + 'sharecode=' + encodeURIComponent(SHARE);

let pass = 0; const fails = [];
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 300))); }
};

async function login() {
  const r = await fetch(withShare('/api/auth/password-login'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account: USER, password: PASS })
  });
  const j = await r.json().catch(() => ({ ok: false, message: '响应不是 JSON' }));
  if (!j.ok) throw new Error('线上登录失败：' + (j.message || r.status));
  return j.data.token;
}

async function req(tk, method, p, body) {
  const opt = { method, headers: { 'Content-Type': 'application/json' } };
  if (body) opt.body = JSON.stringify(body);
  const url = withShare(p + (p.indexOf('?') > -1 ? '&' : '?') + 'token=' + encodeURIComponent(tk));
  const r = await fetch(url, opt);
  const j = await r.json().catch(() => ({ ok: false, message: '响应不是 JSON（HTTP ' + r.status + '）' }));
  return { status: r.status, json: j };
}

(async () => {
  const tk = await login();
  console.log('已登录线上：' + BASE);

  console.log('\n[1] 取待规划点位');
  const list = await req(tk, 'GET', '/api/points');
  if (!list.json.ok) throw new Error('取点位失败：' + JSON.stringify(list.json));
  const all = list.json.data || [];
  const pending = all.find(p => p.stage === '初选' && !p.received && !p.planResult);
  const planned = all.find(p => p.received || p.planResult || p.stage === '规划');
  ok('线上存在待规划点位', !!pending, pending && pending.code);
  ok('线上存在已接收点位（用于验锁定）', !!planned, planned && planned.code);
  if (!pending) { console.log('\n没有可改的点位，联调中止（未改动任何数据）'); process.exit(1); }
  console.log('  待规划：' + pending.code + ' ' + pending.name);

  console.log('\n[2] 整库备份（验完复原）');
  const bk = await req(tk, 'GET', '/api/admin/backup');
  if (!bk.json.ok) throw new Error('备份失败：' + JSON.stringify(bk.json));
  const snap = bk.json.data;
  const tmp = path.join(os.tmpdir(), 'qs-online-backup-' + Date.now() + '.json');
  fs.writeFileSync(tmp, JSON.stringify(snap));
  console.log('  备份 ' + (fs.statSync(tmp).size / 1024 / 1024).toFixed(2) + ' MB → ' + tmp);

  try {
    console.log('\n[3] 死链照片不能冒充「已具备」');
    // 线上这条点位有两张照片只留在上报手机上（wxfile://），PC 端本来就看是空白。
    // 编辑时原样回传必须被拒，否则「保存成功但 PC 还是空白」会再来一次。
    const raw = (pending.photos || []).map(x => ({
      cat: x.cat, label: x.label, time: x.time, place: x.place, url: x.url
    }));
    const dead = raw.filter(x => !/^(\/api\/photos\/|https?:\/\/|data:image\/)/i.test(String(x.url || '')));
    if (dead.length) {
      const rd = await req(tk, 'POST', '/api/points/' + pending.id + '/basic', {
        name: pending.name, address: pending.address, remark: pending.remark || '',
        lng: pending.lng, lat: pending.lat, photos: raw, source: '联调脚本'
      });
      ok('原样回传未上传成功的照片 → 被拒', !rd.json.ok && rd.json.code === 'MATERIAL_INCOMPLETE',
        JSON.stringify(rd.json).slice(0, 200));
    } else {
      console.log('  该点位没有死链照片，跳过此项');
    }

    console.log('\n[4] 重拍补齐后修订待规划点位');
    const alive = u => /^(\/api\/photos\/|https?:\/\/|data:image\/)/i.test(String(u || ''));
    const LABEL = { site: '现场照片', around: '周边照片', power: '供电照片' };
    const byCat = {};
    raw.forEach(x => { if (alive(x.url) && !byCat[x.cat]) byCat[x.cat] = x; });

    // 缺哪类就现场「重拍」哪类：这里用一张 1x1 测试图走真实上传接口，拿到合法短地址
    const tiny = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AH+2xQAAAAASUVORK5CYII=';
    const need = ['site', 'around', 'power'].filter(c => !byCat[c]);
    for (const cat of need) {
      const up = await req(tk, 'POST', '/api/photos', {
        data: tiny, mime: 'image/png', cat, label: LABEL[cat], shotAt: '', place: pending.address
      });
      if (!up.json.ok) throw new Error('测试图上传失败：' + JSON.stringify(up.json).slice(0, 200));
      byCat[cat] = { cat, label: LABEL[cat], time: '', place: pending.address, url: up.json.data.url };
    }
    const photos = ['site', 'around', 'power'].map(c => ({
      cat: c, label: byCat[c].label || LABEL[c], time: byCat[c].time || '',
      place: byCat[c].place || pending.address, url: byCat[c].url
    }));

    const beforeName = pending.name;
    const beforeCount = pending.revisedCount || 0;
    const r1 = await req(tk, 'POST', '/api/points/' + pending.id + '/basic', {
      name: beforeName + '（联调修订）',
      address: pending.address,
      remark: '联调验证：' + new Date().toISOString(),
      lng: pending.lng, lat: pending.lat,
      photos,
      source: '联调脚本'
    });
    ok('重拍补齐后可修订', r1.json.ok, r1.json.message);
    const p1 = r1.json.data || {};
    ok('名称已更新', String(p1.name).indexOf('联调修订') > -1, p1.name);
    ok('备注已更新', String(p1.remark).indexOf('联调验证') > -1, p1.remark);
    ok('修订次数 +1', (p1.revisedCount || 0) === beforeCount + 1, p1.revisedCount);
    ok('留痕记录修订人', !!p1.revisedBy, p1.revisedBy);
    ok('点位轨迹有修订记录', (p1.logs || []).some(l => String(l.text).indexOf('修订初选资料') > -1));
    ok('修订后三类照片都是可访问地址', (p1.photos || []).length === 3 &&
      (p1.photos || []).every(x => alive(x.url)), JSON.stringify((p1.photos || []).map(x => x.url)).slice(0, 200));

    const d1 = await req(tk, 'GET', '/api/points/' + pending.id);
    ok('详情读回仍是新名称', d1.json.ok && String(d1.json.data.point.name).indexOf('联调修订') > -1,
      d1.json.data && d1.json.data.point.name);
    ok('点位仍是待规划（未被推进阶段）', d1.json.ok && d1.json.data.point.stage === '初选' &&
      !d1.json.data.point.received);

    console.log('\n[5] 拒绝场景');
    if (planned) {
      const r2 = await req(tk, 'POST', '/api/points/' + planned.id + '/basic', {
        name: planned.name, address: planned.address, lng: planned.lng, lat: planned.lat, photos
      });
      ok('已接收点位被锁定（LOCKED）', !r2.json.ok && r2.json.code === 'LOCKED', JSON.stringify(r2.json));
    }
    const r3 = await req(tk, 'POST', '/api/points/' + pending.id + '/basic', {
      name: beforeName, address: pending.address, lng: pending.lng, lat: pending.lat,
      photos: photos.filter(x => x.cat !== 'around')
    });
    ok('缺周边照片被拒（MATERIAL_INCOMPLETE）',
      !r3.json.ok && r3.json.code === 'MATERIAL_INCOMPLETE' &&
      String(r3.json.message).indexOf('周边') > -1, JSON.stringify(r3.json));
  } finally {
    console.log('\n[6] 复原整库');
    const rs = await req(tk, 'POST', '/api/admin/restore', { confirm: 'RESTORE', db: snap.db, at: snap.at });
    ok('整库恢复成功', rs.json.ok, JSON.stringify(rs.json).slice(0, 200));
    const back = await req(tk, 'GET', '/api/points/' + pending.id);
    ok('点位名称已复原', back.json.ok && back.json.data.point.name === pending.name,
      back.json.data && back.json.data.point.name);
    ok('修订痕迹已复原', back.json.ok && (back.json.data.point.revisedCount || 0) === (pending.revisedCount || 0),
      back.json.data && back.json.data.point.revisedCount);
    try { fs.unlinkSync(tmp); } catch (e) { /* 备份文件已删或占用，忽略 */ }
  }

  console.log('\n线上联调：' + pass + ' 通过 / ' + fails.length + ' 失败');
  process.exit(fails.length ? 1 : 0);
})().catch(e => {
  console.error('\n联调异常：' + e.message);
  process.exit(1);
});
