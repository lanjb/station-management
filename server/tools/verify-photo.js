'use strict';
/**
 * 线上照片链路联调脚本（部署后跑一次，跑完用 restore 回滚）
 * 验证：上传返回完整地址 + 单图 k → 只带 k 取图 → 提交点位后库里存相对地址且能取图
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
  fs.writeFileSync(path.resolve(__dirname, '../data/db.verify-snapshot.json'),
    JSON.stringify(bk.data.db));
  console.log('① 已备份：点位', (bk.data.db.points || []).length,
    '/ 照片', (bk.data.db.photos || []).length);

  const upRes = await fetch(w('/api/photos?' + tq), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: PIXEL, mime: 'image/jpeg', cat: 'site', label: '联调图' })
  });
  const up = await upRes.json();
  if (!up.ok) throw new Error('上传失败：' + up.message);
  const u = up.data;
  console.log('② 上传返回 url：' + u.url);
  console.log('   完整地址? ' + /^https:\/\//.test(u.url) +
    ' | 带 k? ' + /[?&]k=[0-9a-f]{16,}/.test(u.url) +
    ' | urlPath ' + u.urlPath);

  console.log('   带 sharecode? ' + (u.url.indexOf('sharecode=') > -1));
  const g = await fetch(u.url);
  console.log('③ 用接口给的完整地址取图：' + g.status + ' ' + g.headers.get('content-type'));
  const bad = await fetch(BASE + '/api/photos/' + u.id + '?k=deadbeefdeadbeefdeadbeef&sharecode=' + SHARE);
  console.log('   错误 k 取图：' + bad.status);

  const sub = await (await fetch(w('/api/points?' + tq), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: '联调临时点位', address: '杭州市萧山区联调路 1 号', countyId: 'C-XS',
      lng: 120.55, lat: 30.28,
      photos: [
        { cat: 'site', label: '现场照片', url: u.url },
        { cat: 'around', url: '' }, { cat: 'power', url: '' }
      ]
    })
  })).json();
  console.log('④ 提交点位：' + sub.ok + (sub.message ? ' ' + sub.message : ''));
  if (sub.ok) {
    const pt = sub.data.point;
    const url = (pt.photos[0] || {}).url || '';
    console.log('   点位里存的地址：' + url);
    console.log('   是站内相对地址? ' + (url.indexOf('/api/photos/' + u.id) === 0 && !/^https?:/.test(url)));
    // 库里存的是站内相对地址，显示时由客户端补域名与 sharecode
    const g2 = await fetch(BASE + url + '&sharecode=' + SHARE);
    console.log('   按点位地址取图：' + g2.status + ' ' + g2.headers.get('content-type'));
  }
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
