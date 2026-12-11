'use strict';
/**
 * 线上现场备注链路联调脚本（部署后跑一次，跑完用 restore 回滚）
 * 验证：提交时备注落库 → bootstrap 下发给 PC 端 → 重复上报补记备注且不覆盖已有备注
 */
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE || 'https://station-management-28501.app.workbuddy.host';
const SHARE = process.env.SHARE || 'CKGYIV223D';
const w = p => BASE + p + (p.indexOf('?') > -1 ? '&' : '?') + 'sharecode=' + SHARE;

const PIXEL = '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a' +
  'HBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAA' +
  'AAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';

(async () => {
  const lg = await fetch(w('/api/auth/password-login'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account: 'Admin', password: 'Admin' })
  });
  const j = await lg.json();
  if (!j.ok) throw new Error('登录失败：' + j.message);
  const tk = j.data.token;
  const tq = 'token=' + encodeURIComponent(tk);

  const bk = await (await fetch(w('/api/admin/backup?' + tq))).json();
  const snapPath = path.resolve(__dirname, '../data/db.verify-snapshot.json');
  fs.writeFileSync(snapPath, JSON.stringify(bk.data.db));
  console.log('① 已备份：点位 ' + (bk.data.db.points || []).length + ' / 照片 ' + (bk.data.db.photos || []).length);

  const up = await (await fetch(w('/api/photos?' + tq), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: PIXEL, mime: 'image/jpeg', cat: 'site' })
  })).json();
  if (!up.ok) throw new Error('上传失败：' + up.message);
  const url = up.data.urlPath;

  // 用「名称带时间戳」保证是同名重复上报，不会被 100 米去重的名称判定干扰
  const name = '备注联调点位-' + Date.now();
  const body = n => ({
    name, address: '萧山区联调路 9 号', countyId: 'C-XS', lng: 120.6123, lat: 30.3123,
    remark: n,
    photos: [{ cat: 'site', url }, { cat: 'around', url: '' }, { cat: 'power', url: '' }]
  });

  const NOTE = '配电箱在左侧 15 米\n门卫口头同意，需补书面确认';
  const c1 = await (await fetch(w('/api/points?' + tq), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body(NOTE))
  })).json();
  if (!c1.ok) throw new Error('提交失败：' + c1.message);
  console.log('② 新建点位 ' + c1.data.point.code + '，回传备注：' + JSON.stringify(c1.data.point.remark));

  const bs = await (await fetch(w('/api/bootstrap?' + tq))).json();
  const inBoot = (bs.data.points || []).find(p => p.id === c1.data.point.id);
  console.log('③ bootstrap 下发备注：' + JSON.stringify(inBoot && inBoot.remark) +
    (inBoot && inBoot.remark === NOTE ? '　✓ 与提交一致（含换行）' : '　✗ 不一致'));

  // 同名同现场再报一次：原点位已有备注，不能被覆盖
  const c2 = await (await fetch(w('/api/points?' + tq), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body('第二次写的另一句话'))
  })).json();
  console.log('④ 重报：duplicated=' + c2.data.duplicated + ' remarkFilled=' + c2.data.remarkFilled +
    ' 点位备注=' + JSON.stringify(c2.data.point.remark) +
    (c2.data.point.remark === NOTE ? '　✓ 未被覆盖' : '　✗ 被覆盖了'));

  // 原点位没备注 → 应补记
  const name2 = '备注补记点位-' + Date.now();
  const mk = n => ({
    name: name2, address: '萧山区联调路 11 号', countyId: 'C-XS', lng: 120.6145, lat: 30.3145,
    remark: n,
    photos: [{ cat: 'site', url }, { cat: 'around', url: '' }, { cat: 'power', url: '' }]
  });
  const c3 = await (await fetch(w('/api/points?' + tq), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(mk(''))
  })).json();
  const c4 = await (await fetch(w('/api/points?' + tq), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(mk('现场补记：门卫不同意落柜'))
  })).json();
  console.log('⑤ 先空后补：duplicated=' + c4.data.duplicated + ' remarkFilled=' + c4.data.remarkFilled +
    ' 点位备注=' + JSON.stringify(c4.data.point.remark) +
    (c4.data.point.remark === '现场补记：门卫不同意落柜' ? '　✓ 已补记' : '　✗ 未补记'));
  void c3;

  // 回滚
  const db = JSON.parse(fs.readFileSync(snapPath, 'utf8'));
  const rs = await fetch(w('/api/admin/restore?' + tq), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: 'RESTORE', db })
  });
  const rj = await rs.json();
  console.log('⑥ 回滚：' + rs.status + ' ' + JSON.stringify(rj).slice(0, 120));
  const after = await (await fetch(w('/api/admin/backup?' + tq))).json();
  const d2 = after.data.db;
  console.log('   回滚后：点位 ' + (d2.points || []).length + ' / 照片 ' + (d2.photos || []).length +
    '　残留联调点位：' + (d2.points || []).filter(p => String(p.name).indexOf('备注') === 0).length);
  fs.unlinkSync(snapPath);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
