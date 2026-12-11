'use strict';
/**
 * 线上联调：点位验收合格 → 建站并启用
 *
 * 为什么要跑：2026-12-02 现场反馈「站点核验通过、点了启用，启用页一条数据都没有」。
 * 真因是线上 stations 表是空的 —— 验收合格只代表可以建站，建站是另一张表的另一件事，
 * 而启用页只列站点表。这个脚本在真库上验：
 *   ① 线上确实有「已验收合格但没有站点」的点位（复现现场那个空页面）；
 *   ② 建站并启用后，站点、柜位、点位阶段、bootstrap 四处都有数据；
 *   ③ 同一点位重复建站被拒、未合格点位建站被拒。
 * 验完立刻用整库备份复原（含柜位），不给线上留测试站点。
 *
 * 用法：node tools/verify-station-create-online.js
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

  console.log('\n[1] 复现：已验收合格但没有站点');
  const boot = await req(tk, 'GET', '/api/bootstrap');
  if (!boot.json.ok) throw new Error('取 bootstrap 失败：' + JSON.stringify(boot.json));
  const d0 = boot.json.data;
  const st0 = d0.stations || [];
  const passed = (d0.points || []).filter(p => p.acceptedAt);
  const pending = passed.filter(p => !st0.some(s => s.pointId === p.id));
  console.log('  站点 ' + st0.length + ' 个 / 已验收合格点位 ' + passed.length + ' 个 / 待建站 ' + pending.length + ' 个');
  ok('线上有已验收合格的点位', passed.length > 0, passed.length);
  ok('其中存在「合格但未建站」的点位（这就是空页面的根因）', pending.length > 0, pending.map(p => p.code).join(','));
  if (!pending.length) {
    console.log('\n没有待建站点位（可能已全部建站），无需联调'); process.exit(0);
  }
  const target = pending[0];
  console.log('  用于联调：' + target.code + ' ' + target.name);

  console.log('\n[2] 整库备份（验完复原）');
  const bk = await req(tk, 'GET', '/api/admin/backup');
  if (!bk.json.ok) throw new Error('备份失败：' + JSON.stringify(bk.json));
  const snap = bk.json.data;
  const tmp = path.join(os.tmpdir(), 'qs-online-backup-st-' + Date.now() + '.json');
  fs.writeFileSync(tmp, JSON.stringify(snap));
  console.log('  备份 ' + (fs.statSync(tmp).size / 1024 / 1024).toFixed(2) + ' MB → ' + tmp);

  try {
    console.log('\n[3] 建站并启用');
    const r1 = await req(tk, 'POST', '/api/points/' + target.id + '/station', { N: 2, activate: true, source: '联调脚本' });
    ok('建站成功', r1.json.ok, JSON.stringify(r1.json).slice(0, 300));
    if (!r1.json.ok) throw new Error('建站失败，后续校验跳过');
    const st = r1.json.data.station || {};
    ok('站点已启用', st.state === '已启用', st.state);
    ok('站点挂在点位上', st.pointId === target.id, st.pointId);
    ok('编码按区县生成', /^ST-[A-Z0-9]+-\d{3}$/.test(String(st.code)), st.code);
    ok('站名沿用点位名', st.name === target.name, st.name);
    ok('地址/坐标继承点位', st.address === target.address && Number(st.lng) === Number(target.lng), st.address);
    const cabs = r1.json.data.cabinets || [];
    ok('柜位建了 2 个', cabs.length === 2, cabs.length);
    ok('柜位编码跟着站点走', cabs.every(c => String(c.code).indexOf(st.code) === 0), cabs.map(c => c.code).join(','));
    ok('柜位为可租赁', cabs.every(c => c.state === '可租赁'), cabs.map(c => c.state).join(','));

    console.log('\n[4] 读回：点位与启用页数据源');
    const d1 = await req(tk, 'GET', '/api/points/' + target.id);
    ok('点位阶段推进到启用', d1.json.ok && d1.json.data.point.stage === '启用', d1.json.data && d1.json.data.point.stage);
    ok('点位回写 stationId', d1.json.ok && d1.json.data.point.stationId === st.id);
    const b1 = await req(tk, 'GET', '/api/bootstrap');
    const liveSt = (b1.json.data.stations || []).find(s => s.id === st.id);
    ok('启用页数据源（bootstrap.stations）里有这个站点', !!liveSt, liveSt && liveSt.code);
    ok('bootstrap 带出对应柜位', (b1.json.data.cabinets || []).filter(c => c.stationId === st.id).length === 2);

    console.log('\n[5] 拒绝场景');
    const r2 = await req(tk, 'POST', '/api/points/' + target.id + '/station', { N: 2 });
    ok('同一点位重复建站被拒（ALREADY）', !r2.json.ok && r2.json.code === 'ALREADY', JSON.stringify(r2.json).slice(0, 200));
    const notPassed = (d0.points || []).find(p => !p.acceptedAt);
    if (notPassed) {
      const r3 = await req(tk, 'POST', '/api/points/' + notPassed.id + '/station', { N: 2 });
      ok('未验收合格的点位建站被拒（NOT_ACCEPTED）',
        !r3.json.ok && r3.json.code === 'NOT_ACCEPTED', JSON.stringify(r3.json).slice(0, 200));
    }
  } finally {
    console.log('\n[6] 复原整库');
    const rs = await req(tk, 'POST', '/api/admin/restore', { confirm: 'RESTORE', db: snap.db, at: snap.at });
    ok('整库恢复成功', rs.json.ok, JSON.stringify(rs.json).slice(0, 200));
    const b2 = await req(tk, 'GET', '/api/bootstrap');
    ok('站点数已复原', (b2.json.data.stations || []).length === st0.length,
      (b2.json.data.stations || []).length + ' vs ' + st0.length);
    const p2 = await req(tk, 'GET', '/api/points/' + target.id);
    ok('点位阶段已复原', p2.json.ok && p2.json.data.point.stage === target.stage,
      p2.json.data && p2.json.data.point.stage);
    ok('点位 stationId 已复原', p2.json.ok && !p2.json.data.point.stationId);
    try { fs.unlinkSync(tmp); } catch (e) { /* 已删或占用，忽略 */ }
  }

  console.log('\n线上联调：' + pass + ' 通过 / ' + fails.length + ' 失败');
  process.exit(fails.length ? 1 : 0);
})().catch(e => {
  console.error('\n联调异常：' + e.message);
  process.exit(1);
});
