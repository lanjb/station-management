'use strict';
/**
 * 线上「同现场去重」联调脚本（跑完用 restore 回滚）
 * 验证：100 米内不同名 → 新建 + nearby；同名 → 判重复并回填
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
  const lg = await fetch(BASE + '/api/auth/password-login?sharecode=' + SHARE, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account: 'Admin', password: 'Admin' })
  });
  const j = await lg.json();
  if (!j.ok) throw new Error('登录失败：' + j.message);
  const tk = j.data.token;
  const tq = 'token=' + encodeURIComponent(tk);

  const bk = await (await fetch(w('/api/admin/backup?' + tq))).json();
  fs.writeFileSync(path.resolve(__dirname, '../data/db.verify-snapshot.json'),
    JSON.stringify(bk.data.db));
  console.log('① 已备份：点位', (bk.data.db.points || []).length,
    '/ 照片', (bk.data.db.photos || []).length);

  const up = async () => (await (await fetch(w('/api/photos?' + tq), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: PIXEL, mime: 'image/jpeg', cat: 'site' })
  })).json()).data;

  const submit = async (name, lng, lat) => {
    const u = await up();
    return (await (await fetch(w('/api/points?' + tq), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name, address: '杭州市萧山区联调路 9 号', countyId: 'C-XS', lng, lat,
        photos: [{ cat: 'site', url: u.url }, { cat: 'around', url: '' }, { cat: 'power', url: '' }]
      })
    })).json());
  };

  // 距 XJ-2026-0001 约 40 米，名称不同
  const a = await submit('联调-南门换电点位', 120.21056, 30.341976);
  console.log('② 100 米内不同名 → ok=' + a.ok +
    ' duplicated=' + (a.data && a.data.duplicated) +
    ' code=' + (a.data && a.data.point && a.data.point.code) +
    ' nearby=' + JSON.stringify(a.data && a.data.nearby));

  // 同名再来一次
  const b = await submit('联调-南门换电点位', 120.21056, 30.341976);
  console.log('③ 同名重报 → ok=' + b.ok +
    ' duplicated=' + (b.data && b.data.duplicated) +
    ' 距离=' + (b.data && b.data.distance) +
    ' 回填=' + (b.data && b.data.photosRefilled));

  const c = await submit('联调-北门换电点位', 120.21060, 30.34200);
  console.log('④ 同一小区另一点位 → ok=' + c.ok +
    ' duplicated=' + (c.data && c.data.duplicated) +
    ' code=' + (c.data && c.data.point && c.data.point.code) +
    ' nearby=' + JSON.stringify(c.data && c.data.nearby));
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
