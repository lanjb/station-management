'use strict';
// 自动化测试用「直传 userId」通道：线上默认关闭，只认登录令牌
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 点位重复上报判定（同现场 = 100 米内 + 名称对得上）
 * 运行：node tests/point-dedup.test.js
 *
 * 为什么要有这个模块：原来只按 100 米距离去重，同一小区里两个不同点位
 * （南门充电棚 / 北门驿站）后一个会被静默吞掉，现场表现为
 * 「提交成功了，小程序和 PC 都找不到这条数据」。
 */
require('./_env');
const { server } = require('../index');
const DB = require('../lib/store');

let BASE = '';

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

// 1x1 像素的最小合法 JPEG（三类照片齐备才能建档）
const PIXEL = '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a' +
  'HBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAA' +
  'AAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';

/** 造一条带三类照片的点位（U06 是合作方管理员，报自有区域 C-XS） */
async function makePoint(name, lng, lat, address, remark) {
  const up = await call('POST', '/api/photos', { data: PIXEL, mime: 'image/jpeg', cat: 'site' }, 'U06');
  const url = up.json.data.url;
  const r = await call('POST', '/api/points', {
    userId: 'U06', name, address: address || '萧山区测试路 1 号', countyId: 'C-XS',
    lng, lat, remark,
    cable: '6方', cableLen: 22, cabinetCount: 1, baseCount: 1,
    powerLng: lng + 0.0008, powerLat: lat + 0.0006,
    photos: [
      { cat: 'site', url },
      { cat: 'around', url: '' },
      { cat: 'power', url: '' }
    ]
  });
  return r;
}

/* ---------------- 判定规则 ---------------- */

test('100 米内同名 → 判为重复上报', async () => {
  const r = await makePoint('去重测试点位甲', 120.61, 30.31);
  ok(r.json.ok, '首报失败：' + JSON.stringify(r.json).slice(0, 200));
  ok(!r.json.data.duplicated, '首报不应判重复');
  const r2 = await makePoint('去重测试点位甲', 120.6103, 30.3103);  // 约 40 米
  ok(r2.json.ok, '重报失败：' + JSON.stringify(r2.json).slice(0, 200));
  ok(r2.json.data.duplicated === true, '同名同现场应判重复');
  ok(r2.json.data.point.code === r.json.data.point.code, '应命中同一条点位');
  ok(r2.json.data.distance > 0 && r2.json.data.distance < 100, '应回传距离：' + r2.json.data.distance);
});

test('100 米内名称不同 → 按新点位收录，并回传附近提示', async () => {
  const r = await makePoint('去重测试点位乙-南门', 120.62, 30.32);
  ok(r.json.ok, '首报失败：' + JSON.stringify(r.json).slice(0, 200));
  const r2 = await makePoint('去重测试点位乙-北门', 120.6203, 30.3203);  // 约 40 米
  ok(r2.json.ok, '应允许新建：' + JSON.stringify(r2.json).slice(0, 200));
  ok(r2.json.data.duplicated === false, '名称不同不应判重复');
  ok(r2.json.data.point.code !== r.json.data.point.code, '应是新编号');
  ok(r2.json.data.nearby && r2.json.data.nearby.code === r.json.data.point.code,
    '应提示附近已有点位：' + JSON.stringify(r2.json.data.nearby));
});

test('超出 100 米 → 新建且无附近提示', async () => {
  const r1 = await makePoint('去重测试点位丙', 120.63, 30.33);
  ok(r1.json.ok, '首报失败');
  const r2 = await makePoint('去重测试点位丙', 120.70, 30.40);   // 约 10 公里
  ok(r2.json.ok, '应允许新建');
  ok(!r2.json.data.duplicated, '距离远不应判重复');
  ok(!r2.json.data.nearby, '不该有附近提示');
});

test('名称是包含关系（去掉区名/括注后）也算同一现场', async () => {
  const r = await makePoint('拱墅区春和云境(杭玻街南50米)', 120.64, 30.34);
  ok(r.json.ok, '首报失败');
  const r2 = await makePoint('春和云境', 120.6402, 30.3402);
  ok(r2.json.ok, '重报失败');
  ok(r2.json.data.duplicated === true, '包含关系应判重复，实际 nearby=' + JSON.stringify(r2.json.data.nearby));
});

test('100 米内同名但类照片齐全时，仍走重复分支且不重复堆图', async () => {
  const pt = DB.load().points.find(p => p.name === '去重测试点位甲');
  const before = pt.photos.length;
  const r = await makePoint('去重测试点位甲', 120.61, 30.31);
  ok(r.json.ok, '重报失败');
  ok(r.json.data.duplicated === true, '应判重复');
  ok(r.json.data.point.photos.length === before, '照片数量不应变化');
});

/* ---------------- 现场备注（PC 端接收时要看得到） ---------------- */

test('现场备注随点位落库，并在 bootstrap 里下发到 PC 端', async () => {
  const note = '商铺配电箱在左侧 15 米\n市场管理方口头同意，需补书面确认';
  const r = await makePoint('备注测试点位', 120.66, 30.36, '萧山区备注路 3 号', note);
  ok(r.json.ok, '上报失败：' + JSON.stringify(r.json).slice(0, 200));
  const id = r.json.data.point.id;
  const stored = DB.load().points.find(p => p.id === id);
  ok(stored && stored.remark === note, '库里应原样保存备注（含换行），实际 ' + JSON.stringify(stored && stored.remark));
  const bs = await call('GET', '/api/bootstrap?userId=U01', null, 'U01');
  const inBoot = (bs.json.data.points || []).find(p => p.id === id);
  ok(inBoot && inBoot.remark === note, 'bootstrap 应下发备注，实际 ' + JSON.stringify(inBoot && inBoot.remark));
});

test('重复上报时，原点位没有备注就补记，已有备注不覆盖', async () => {
  const r = await makePoint('补记备注点位', 120.67, 30.37, '萧山区补记路 1 号', '');
  ok(r.json.ok, '首报失败');
  const first = DB.load().points.find(p => p.id === r.json.data.point.id);
  ok(!first.remark, '首报没填备注，库里应为空');

  const r2 = await makePoint('补记备注点位', 120.6702, 30.3702, '萧山区补记路 1 号', '现场补记：门卫不同意落柜');
  ok(r2.json.ok, '重报失败');
  ok(r2.json.data.duplicated === true, '应判重复');
  ok(r2.json.data.remarkFilled === true, '应回传备注已补记');
  const after = DB.load().points.find(p => p.id === first.id);
  ok(after.remark === '现场补记：门卫不同意落柜', '备注应被补记，实际 ' + JSON.stringify(after.remark));

  // 原点位已有备注：不能被第二次填的内容冲掉
  const r3 = await makePoint('补记备注点位', 120.6702, 30.3702, '萧山区补记路 1 号', '第二次写的另一句话');
  ok(r3.json.ok && r3.json.data.duplicated === true, '重报失败');
  ok(r3.json.data.remarkFilled === false, '已有备注不应回填');
  ok(DB.load().points.find(p => p.id === first.id).remark === '现场补记：门卫不同意落柜',
    '已有备注不得被覆盖');
});

test('超长备注截到 200 字，不留控制字符', async () => {
  const long = '甲'.repeat(260) + '\u0007';
  const r = await makePoint('超长备注点位', 120.68, 30.38, '萧山区超长路 1 号', long);
  ok(r.json.ok, '上报失败');
  const p = DB.load().points.find(x => x.id === r.json.data.point.id);
  ok(p.remark.length === 200, '应截到 200 字，实际 ' + p.remark.length);
  ok(p.remark.indexOf('\u0007') === -1, '控制字符应被去掉');
});

(async () => {
  server.listen(0);
  await new Promise(r => server.once('listening', r));
  BASE = 'http://127.0.0.1:' + server.address().port;
  DB.reset();
  console.log('\n点位重复上报判定\n' + '-'.repeat(52));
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
