'use strict';
// 自动化测试用「直传 userId」通道：线上默认关闭，只认登录令牌
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 现场照片上传 / 取图测试
 * 运行：node tests/photo.test.js
 *
 * 为什么要有这个模块：小程序拍照拿到的是 wxfile:// 本机临时路径，
 * 不上传的话 PC 端永远只能画「示意色块」。照片必须真正落到服务端，
 * 且不能把 base64 塞进 bootstrap（首屏会被几十 MB 图片压垮）。
 */
require('./_env');                  // 隔离测试库，避免 reset 把正式库抹成 seed
const { server } = require('../index');
const DB = require('../lib/store');

let BASE = '';
// 1x1 像素的最小合法 JPEG，用于验证 base64 解码与 Content-Type
const PIXEL = '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a' +
  'HBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAA' +
  'AAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';

async function call(method, p, body, uid) {
  const res = await fetch(BASE + p, {
    method,
    headers: Object.assign({ 'Content-Type': 'application/json' }, uid ? { 'x-user-id': uid } : {}),
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, json: await res.json().catch(() => ({ ok: false, message: 'no json' })) };
}

const tests = [];
const test = (n, f) => tests.push({ name: n, fn: f });
const ok = (cond, msg) => { if (!cond) throw new Error(msg); };

/* ---------------- 上传 ---------------- */

test('上传照片返回 id 与可访问地址', async () => {
  const r = await call('POST', '/api/photos', {
    data: PIXEL, mime: 'image/jpeg', pointId: 'PT001', cat: 'site',
    label: '现场照片', shotAt: '2026-11-27 16:00', place: '拱墅区杭玻街'
  }, 'U01');
  ok(r.status === 200 && r.json.ok, '上传失败：' + JSON.stringify(r.json));
  const d = r.json.data;
  ok(/^PIC-\d{4}$/.test(d.id), '照片编号格式不对：' + d.id);
  // 地址必须是完整 URL（小程序 <image src> 不会拼域名），且带这张图自己的 k
  ok(d.url.indexOf('/api/photos/' + d.id) > -1, '返回地址不对：' + d.url);
  ok(/^https?:\/\//.test(d.url), '返回地址必须是完整 URL：' + d.url);
  ok(/[?&]k=[0-9a-f]{16,}/.test(d.url), '地址里应带单图通行证 k：' + d.url);
  ok(d.url.indexOf('sharecode=') > -1, '地址里应带 sharecode（网关缺它会直接 403）：' + d.url);
  ok(d.urlPath && d.urlPath.indexOf('/api/photos/' + d.id) === 0, '应同时给站内相对地址');
  ok(d.size > 0, '应回传图片字节数');
});

test('只带 k、不带任何登录态也能取图（<image src> 发不出请求头）', async () => {
  const up = await call('POST', '/api/photos', { data: PIXEL, mime: 'image/jpeg' }, 'U01');
  const u = up.json.data;
  const r = await fetch(BASE + u.urlPath);
  ok(r.status === 200, '带 k 取图被拒：' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  ok(buf.length > 0 && buf[0] === 0xFF && buf[1] === 0xD8, '不是 JPEG 字节');
  const bad = await fetch(BASE + '/api/photos/' + u.id + '?k=deadbeef');
  ok(bad.status === 403 || bad.status === 401, '错误的 k 必须被拒绝，实际 ' + bad.status);
});

test('照片不会进 bootstrap（否则首屏被图片压垮）', async () => {
  const r = await call('GET', '/api/bootstrap?userId=U01');
  ok(r.status === 200 && r.json.ok, 'bootstrap 失败');
  ok(!('photos' in r.json.data), 'bootstrap 不应下发 photos 集合');
  const raw = JSON.stringify(r.json.data);
  ok(raw.indexOf(PIXEL.slice(0, 40)) === -1, 'bootstrap 里不应出现图片 base64');
});

test('取图返回真正的 JPEG 字节', async () => {
  const up = await call('POST', '/api/photos', { data: PIXEL, mime: 'image/jpeg', pointId: 'PT001' }, 'U01');
  const id = up.json.data.id;
  const r = await fetch(BASE + '/api/photos/' + id + '?userId=U01');
  ok(r.status === 200, '取图状态应 200，实际 ' + r.status);
  ok((r.headers.get('content-type') || '').indexOf('image/jpeg') > -1,
    'Content-Type 应为 image/jpeg，实际 ' + r.headers.get('content-type'));
  const buf = Buffer.from(await r.arrayBuffer());
  ok(buf.length > 0 && buf[0] === 0xFF && buf[1] === 0xD8, '返回的不是 JPEG（缺 FFD8 头）');
});

/* ---------------- 鉴权 ---------------- */

test('未登录不能上传', async () => {
  const r = await call('POST', '/api/photos', { data: PIXEL });
  ok(r.status === 401, '未登录上传应 401，实际 ' + r.status + ' ' + JSON.stringify(r.json));
});

test('未登录不能取图', async () => {
  const up = await call('POST', '/api/photos', { data: PIXEL, pointId: 'PT001' }, 'U01');
  const r = await fetch(BASE + '/api/photos/' + up.json.data.id);
  ok(r.status === 401, '未登录取图应 401，实际 ' + r.status);
});

test('合作方看不到别家点位的照片', async () => {
  // PT004 属于 PA-02，U04 是 PA-01 的合作方管理员
  const up = await call('POST', '/api/photos', { data: PIXEL, pointId: 'PT004' }, 'U01');
  const id = up.json.data.id;
  const mine = await fetch(BASE + '/api/photos/' + id + '?userId=U04');
  ok(mine.status === 403, 'PA-01 不应看到 PA-02 的照片，实际 ' + mine.status);
  const ours = await fetch(BASE + '/api/photos/' + id + '?userId=U01');
  ok(ours.status === 200, '我方应能看，实际 ' + ours.status);
});

/* ---------------- 校验 ---------------- */

test('非 base64 数据被拒', async () => {
  const r = await call('POST', '/api/photos', { data: '<img src=x onerror=alert(1)>' }, 'U01');
  ok(r.status === 400 && r.json.code === 'INVALID', '应判非法图片：' + JSON.stringify(r.json));
});

test('空数据被拒', async () => {
  const r = await call('POST', '/api/photos', { data: '' }, 'U01');
  ok(r.status === 400, '空数据应 400，实际 ' + r.status);
});

test('超过上限的照片被拒并说明原因', async () => {
  const big = Buffer.alloc(2.2 * 1024 * 1024).toString('base64');
  const r = await call('POST', '/api/photos', { data: big }, 'U01');
  ok(r.status === 413 && r.json.code === 'PHOTO_TOO_LARGE', '应判过大：' + JSON.stringify(r.json).slice(0, 200));
  ok(/上限/.test(r.json.message || ''), '错误信息应说明上限');
});

test('客户端传点位编号（非 id）时不留脏归属', async () => {
  // 小程序/接口调用方容易把点位编号 XJ-2026-0001 当成 id 传上来，
  // 若原样落库，这张图会因为「点位不存在」而谁都看不到
  const r = await call('POST', '/api/photos', { data: PIXEL, pointId: 'XJ-2026-0001' }, 'U01');
  ok(r.json.ok, '上传应成功：' + JSON.stringify(r.json).slice(0, 150));
  const rec = DB.photoOf(r.json.data.id);
  ok(rec.pointId === '', '无效点位 id 应被忽略，实际 ' + rec.pointId);
  const g = await fetch(BASE + '/api/photos/' + r.json.data.id + '?userId=U01');
  ok(g.status === 200, '暂无归属的照片应对登录用户可见，实际 ' + g.status);
});

test('不存在的照片返回 404', async () => {
  const r = await fetch(BASE + '/api/photos/PIC-9999?userId=U01');
  ok(r.status === 404, '应 404，实际 ' + r.status);
});

test('照片记录带点位与拍摄信息，便于追溯', async () => {
  const r = await call('POST', '/api/photos', {
    data: PIXEL, pointId: 'PT002', cat: 'around', label: '周边照片',
    shotAt: '2026-11-27 10:30', place: '萧山区金城路'
  }, 'U02');
  const rec = DB.photoOf(r.json.data.id);
  ok(rec.pointId === 'PT002', 'pointId 未落库');
  ok(rec.cat === 'around' && rec.label === '周边照片', '类别/标签未落库');
  ok(rec.shotAt === '2026-11-27 10:30' && rec.place === '萧山区金城路', '拍摄时间/地点未落库');
  ok(rec.by === '周颖', '上传人未记录：' + rec.by);
});

/* ---------------- 与点位的关联 ---------------- */

test('未归属的中间态照片，别人取不到', async () => {
  // 「拍完上传了但表单没提交」留在库里的图，没有点位可依据数据范围，
  // 若不额外限制，任何登录用户都能翻到别人没提交的现场照
  const up = await call('POST', '/api/photos', { data: PIXEL }, 'U01');
  const id = up.json.data.id;
  const mine = await fetch(BASE + '/api/photos/' + id + '?userId=U01');
  ok(mine.status === 200, '上传者本人应能看，实际 ' + mine.status);
  const other = await fetch(BASE + '/api/photos/' + id + '?userId=U07');
  ok(other.status === 403, '他人不应看到未归属照片，实际 ' + other.status);
});

test('上传后提交点位：点位存短地址，照片回挂，PC 端能取到真图', async () => {
  // 这就是现场的真实顺序：拍一张传一张（此时还没有点位），填完表才提交点位
  const up = await call('POST', '/api/photos', {
    data: PIXEL, mime: 'image/jpeg', cat: 'site', label: '现场照片',
    shotAt: '2026-11-27 16:18', place: '萧山区测试路 9 号'
  }, 'U06');
  ok(up.json.ok, '上传失败：' + JSON.stringify(up.json).slice(0, 150));
  // 上传接口给完整地址（老版本小程序 <image> 不拼域名），库里只留站内相对地址
  const short = up.json.data.urlPath;

  const r = await call('POST', '/api/points', {
    userId: 'U06', name: '拍照即上传联调点位', address: '萧山区测试路 9 号', countyId: 'C-XS',
    lng: 120.3001, lat: 30.1801, cable: '10方', cableLen: 28.5, cabinetCount: 2, baseCount: 2, powerLng: 120.3421, powerLat: 30.1601,
    photos: [
      { cat: 'site', label: '现场照片', url: short },
      { cat: 'around', label: '周边照片', url: '' },
      { cat: 'power', label: '供电照片', url: '' }
    ]
  });
  ok(r.json.ok, '提交点位失败：' + JSON.stringify(r.json).slice(0, 200));
  const pt = r.json.data.point;
  ok(pt.photos[0].url === short, '点位里应存站内相对地址，实际 ' + pt.photos[0].url);
  ok(DB.photoOf(up.json.data.id).pointId === pt.id, '照片未回挂到点位');

  // 提交后短地址拼上 host + 令牌，就是 <image src> 用的地址
  const img = await fetch(BASE + short + '&userId=U06');
  ok(img.status === 200, '提交后应能取图，实际 ' + img.status);
  ok((img.headers.get('content-type') || '').indexOf('image/jpeg') > -1, '取图应为 JPEG');
});

test('照片归属能回挂到点位（数据范围鉴权依赖它）', async () => {
  const up = await call('POST', '/api/photos', { data: PIXEL }, 'U01');
  const rec = DB.photoOf(up.json.data.id);
  ok(!rec.pointId, '前置：新上传的照片还没归属');
  const n = DB.linkPhotos(DB.load(), 'PT001', [{ url: up.json.data.url }]);
  ok(n === 1, '应回挂 1 条，实际 ' + n);
  ok(DB.photoOf(up.json.data.id).pointId === 'PT001', '归属未写入：' + DB.photoOf(up.json.data.id).pointId);
  // 回挂后该图受点位数据范围保护：PA-01 的合作方看不到 PA-02 点位的图
  const other = await call('POST', '/api/photos', { data: PIXEL }, 'U01');
  DB.linkPhotos(DB.load(), 'PT004', [{ url: other.json.data.url }]);
  const denied = await fetch(BASE + '/api/photos/' + other.json.data.id + '?userId=U04');
  ok(denied.status === 403, 'PA-01 不应看到 PA-02 点位的照片，实际 ' + denied.status);
});

test('客户端把完整地址带回来时，库里只留站内相对地址', async () => {
  // 老版本小程序拿到的 url 是完整地址（含域名 + sharecode），提交点位时会原样带回来。
  // 库里若存了域名，换环境/换分享码就全失效，所以落库前必须归一化。
  const up = await call('POST', '/api/photos', { data: PIXEL, cat: 'site' }, 'U06');
  const full = up.json.data.url + '&sharecode=WMI54BQMLH';
  const r = await call('POST', '/api/points', {
    userId: 'U06', name: '完整地址回传点位', address: '萧山区测试路 88 号', countyId: 'C-XS',
    lng: 120.42, lat: 30.42, cable: '10方', cableLen: 28.5, cabinetCount: 2, baseCount: 2, powerLng: 120.3421, powerLat: 30.1601,
    photos: [{ cat: 'site', url: full }, { cat: 'around', url: '' }, { cat: 'power', url: '' }]
  });
  ok(r.json.ok, '提交失败：' + JSON.stringify(r.json).slice(0, 200));
  const url = r.json.data.point.photos[0].url;
  ok(url.indexOf('/api/photos/' + up.json.data.id) === 0, '应归一化为站内地址：' + url);
  ok(url.indexOf('sharecode') === -1, '不应把 sharecode 写进库：' + url);
  ok(url.indexOf('k=') > -1, '应保留单图通行证：' + url);
});

/* ---------------- 重复上报：新照片不能丢 ---------------- */

test('同一点位重复上报时，把新照片补到原点位而不是丢掉', async () => {
  // 现场真实场景：上次提交时照片没传上去（point.photos 里是 wxfile:// 死链），
  // 人到现场重拍再报一次。旧实现走「100 米去重」直接 return，新照片被静默丢弃，
  // PC 端永远停在「未上传」。
  const r1 = await call('POST', '/api/points', {
    userId: 'U06', name: '重报回填点位', address: '萧山区测试路 77 号', countyId: 'C-XS',
    lng: 120.41, lat: 30.41, cable: '10方', cableLen: 28.5, cabinetCount: 2, baseCount: 2, powerLng: 120.3421, powerLat: 30.1601,
    photos: [
      { cat: 'site', url: 'wxfile://tmp_a.jpg' },
      { cat: 'around', url: 'wxfile://tmp_b.jpg' },
      { cat: 'power', url: 'wxfile://tmp_c.jpg' }
    ]
  });
  ok(r1.json.ok, '首报失败：' + JSON.stringify(r1.json).slice(0, 200));
  const pt = r1.json.data.point;

  const up = await call('POST', '/api/photos', { data: PIXEL, cat: 'site', label: '现场照片' }, 'U06');
  const r2 = await call('POST', '/api/points', {
    userId: 'U06', name: '重报回填点位', address: '萧山区测试路 77 号', countyId: 'C-XS',
    lng: 120.41, lat: 30.41, cable: '10方', cableLen: 28.5, cabinetCount: 2, baseCount: 2, powerLng: 120.3421, powerLat: 30.1601,
    photos: [{ cat: 'site', label: '现场照片', url: up.json.data.url }]
  });
  ok(r2.json.ok, '重报应成功：' + JSON.stringify(r2.json).slice(0, 200));
  ok(r2.json.data.duplicated === true, '应判为重复上报');
  ok(r2.json.data.photosRefilled === 1, '应回填 1 张，实际 ' + r2.json.data.photosRefilled);

  const site = r2.json.data.point.photos.find(p => p.cat === 'site');
  ok(site && site.url === up.json.data.urlPath, '同类别的死链应被新照片替换，实际 ' + JSON.stringify(site));
  ok(r2.json.data.point.photos.filter(p => p.cat === 'site').length === 1, '同类别不应堆两张');
  ok(DB.photoOf(up.json.data.id).pointId === pt.id, '新照片应回挂到原点位');
  ok(r2.json.data.point.updatedAt >= pt.createdAt, '补照片后应刷新更新时间，PC 端才会重绘');
});

test('重复上报但类别已有可用图时不重复堆图', async () => {
  const pt = DB.load().points.find(p => p.name === '重报回填点位');
  const before = pt.photos.length;
  const up = await call('POST', '/api/photos', { data: PIXEL, cat: 'site', label: '现场照片' }, 'U06');
  const r = await call('POST', '/api/points', {
    userId: 'U06', name: '重报回填点位', address: '萧山区测试路 77 号', countyId: 'C-XS',
    lng: 120.41, lat: 30.41, cable: '10方', cableLen: 28.5, cabinetCount: 2, baseCount: 2, powerLng: 120.3421, powerLat: 30.1601,
    photos: [{ cat: 'site', url: up.json.data.url }]
  });
  ok(r.json.ok, '重报应成功');
  ok(r.json.data.photosRefilled === 0, '同类别已有可用图，不应回填');
  ok(r.json.data.point.photos.length === before, '照片数量不应变化');
});

/* ---------------- 与清空动作的关系 ---------------- */

test('清空业务数据会一并清掉照片', async () => {
  const before = DB.photoStats().count;
  ok(before > 0, '前置：应已有照片');
  const r = await call('POST', '/api/admin/purge', { confirm: 'PURGE', scope: 'business' }, 'U01');
  ok(r.status === 200 && r.json.ok, '清空失败：' + JSON.stringify(r.json));
  ok(r.json.data.cleared.photos === before, '清理条数应含照片：' + JSON.stringify(r.json.data.cleared));
  ok(DB.photoStats().count === 0, '照片集合应被清空');
});

(async () => {
  server.listen(0);
  await new Promise(r => server.once('listening', r));
  BASE = 'http://127.0.0.1:' + server.address().port;
  DB.reset();
  console.log('\n现场照片上传 / 取图\n' + '-'.repeat(52));
  let fail = 0;
  for (const t of tests) {
    try { await t.fn(); console.log('  ✓ ' + t.name); }
    catch (e) { fail++; console.log('  ✗ ' + t.name + '\n      ' + e.message); }
  }
  DB.reset();
  server.close();
  console.log('-'.repeat(52));
  console.log('通过 ' + (tests.length - fail) + ' / ' + tests.length + (fail ? '　失败 ' + fail : ''));
  process.exit(fail ? 1 : 0);
})();
