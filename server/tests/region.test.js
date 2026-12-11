'use strict';
// 自动化测试用「直传 userId」通道：线上默认关闭，只认登录令牌
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 区域管理模块测试
 * 运行：node tests/region.test.js
 * 覆盖：范围裁剪、权限、新增/改名/划转/删除、一区县一合作方、
 *       双边一致（county.partnerId ↔ partner.countyIds）、资产一并划转、
 *       原合作方零区域保护、半改不落盘、统计口径
 */
require('./_env');                  // 隔离测试库，避免 reset 把正式库抹成 seed
const { server } = require('../index');
const DB = require('../lib/store');
const R = require('../lib/rules');

let BASE = '';
async function call(method, p, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, json: await res.json().catch(() => ({ ok: false, message: 'no json' })) };
}

const tests = [];
const test = (n, f) => tests.push({ name: n, fn: f });
const ok = (cond, msg) => { if (!cond) throw new Error(msg); };

const countyById = id => DB.load().counties.find(c => c.id === id);
const countyByName = n => DB.load().counties.find(c => c.name === n);
const partnerById = id => DB.load().partners.find(p => p.id === id);

/* ---------------- 读取范围 ---------------- */
test('合作方只读到本主体管辖区域，读不到别家', async () => {
  const r = await call('GET', '/api/regions?userId=U04');   // 巧储管理员
  ok(r.status === 200 && r.json.ok, '应可读：' + JSON.stringify(r.json).slice(0, 160));
  const ids = r.json.data.list.map(x => x.id);
  ok(ids.length === 1 && ids[0] === 'C-XS', '只应看到萧山区，实际 ' + ids.join(','));
  ok(r.json.data.canManage === false, '合作方不应有区域管理权');
  ok(r.json.data.partners.length === 0, '合作方不应拿到全部合作方名单');
});

test('运营管理员读到全量区域与汇总，且带管理权', async () => {
  const r = await call('GET', '/api/regions?userId=U01');
  const d = r.json.data;
  ok(d.list.length === 3, '应有 3 个区域，实际 ' + d.list.length);
  ok(d.summary.total === 3 && d.summary.assigned === 2 && d.summary.unassigned === 1,
    '汇总不对：' + JSON.stringify(d.summary));
  ok(d.canManage === true, '管理员应可管理');
  ok(d.list.every(x => typeof x.stats.stations === 'number' && typeof x.stats.points === 'number'),
    '每个区域都要带站点/点位统计');
});

/* ---------------- 权限 ---------------- */
test('合作方身份不能新增区域（403）', async () => {
  const r = await call('POST', '/api/regions?userId=U04', { name: '越权区', city: '杭州市' });
  ok(r.status === 403 || r.json.code === 'FORBIDDEN', '应 403，实际 ' + r.status + ' ' + r.json.code);
});

/* ---------------- 新增 ---------------- */
test('新增区域：自动编码、默认未分配', async () => {
  const r = await call('POST', '/api/regions?userId=U01', { name: '滨江区', city: '杭州市' });
  ok(r.json.ok, '应成功：' + r.json.message);
  const reg = r.json.data.region;
  ok(/^C-\d{2}$/.test(reg.id), '编码应形如 C-01，实际 ' + reg.id);
  ok(reg.assigned === false && reg.partnerId === '', '新建应未分配合作方');
  ok(countyByName('滨江区'), '库里应有该区域');
});

test('区域重名被拒（409）', async () => {
  const r = await call('POST', '/api/regions?userId=U01', { name: '滨江区' });
  ok(r.status === 409 && r.json.code === 'REGION_EXISTS', '应 409 REGION_EXISTS，实际 ' + r.status + ' ' + r.json.code);
});

test('区域名称过短/为空被拒（400）', async () => {
  const a = await call('POST', '/api/regions?userId=U01', { name: '滨' });
  ok(a.status === 400 && a.json.code === 'INVALID', '单字应拒：' + a.status);
  const b = await call('POST', '/api/regions?userId=U01', { name: '   ' });
  ok(b.status === 400, '空白应拒：' + b.status);
});

test('只改归属时不必带 name（部分更新沿用原名）', async () => {
  const bj = countyByName('滨江区');
  const r = await call('PUT', '/api/regions/' + bj.id + '?userId=U01', { partnerId: 'PA-01' });
  ok(r.json.ok, '应成功：' + r.json.message);
  ok(r.json.data.region.name === '滨江区', '名称应沿用，实际 ' + r.json.data.region.name);
  ok(partnerById('PA-01').countyIds.indexOf(bj.id) > -1, '合作方管辖集合未同步');
});

/* ---------------- 划转：资产确认 ---------------- */
test('区域内有别家资产时，未确认划转被拒（409 REGION_IN_USE）', async () => {
  const before = {
    st: DB.load().stations.filter(s => s.countyId === 'C-XS' && s.partnerId === 'PA-01').length,
    pt: DB.load().points.filter(p => p.countyId === 'C-XS' && p.partnerId === 'PA-01').length
  };
  const r = await call('PUT', '/api/regions/C-XS?userId=U01', { partnerId: 'PA-02' });
  ok(r.status === 409 && r.json.code === 'REGION_IN_USE', '应 409 REGION_IN_USE，实际 ' + r.status + ' ' + r.json.code);
  ok(/站点/.test(r.json.message) && /点位/.test(r.json.message), '提示要说清冲突数量：' + r.json.message);
  const after = {
    st: DB.load().stations.filter(s => s.countyId === 'C-XS' && s.partnerId === 'PA-01').length,
    pt: DB.load().points.filter(p => p.countyId === 'C-XS' && p.partnerId === 'PA-01').length
  };
  ok(before.st === after.st && before.pt === after.pt, '被拒时不应改动任何资产归属');
  ok(countyById('C-XS').partnerId === 'PA-01', '被拒时区域归属不应变化');
});

test('确认后一并划转：站点与点位跟着换合作方', async () => {
  const before = DB.load().stations.filter(s => s.countyId === 'C-XS').length;
  const r = await call('PUT', '/api/regions/C-XS?userId=U01', { partnerId: 'PA-02', moveAssets: true });
  ok(r.json.ok, '应成功：' + r.json.message);
  ok(r.json.data.moved.stations === before, '应报告划转站点数 ' + before + '，实际 ' + r.json.data.moved.stations);
  const d = DB.load();
  ok(d.stations.filter(s => s.countyId === 'C-XS').every(s => s.partnerId === 'PA-02'), '站点归属未跟随');
  ok(d.points.filter(p => p.countyId === 'C-XS').every(p => p.partnerId === 'PA-02'), '点位归属未跟随');
});

test('一区县一合作方：区域归属与合作方管辖集合双边一致', async () => {
  const d = DB.load();
  ok(d.counties.find(c => c.id === 'C-XS').partnerId === 'PA-02', 'county.partnerId 未更新');
  ok(R.partnerCountyIds(partnerById('PA-01')).indexOf('C-XS') === -1, '原合作方仍留着该区域');
  ok(R.partnerCountyIds(partnerById('PA-02')).indexOf('C-XS') > -1, '新合作方未拿到该区域');
  // 任何区域都不能同时出现在两家名下
  const dup = d.counties.filter(c => c.partnerId &&
    d.partners.filter(p => R.partnerCountyIds(p).indexOf(c.id) > -1).length > 1);
  ok(dup.length === 0, '出现跨主体重复归属：' + dup.map(c => c.name).join(','));
});

test('原合作方唯一区域不能移出（409 PARTNER_NO_REGION，且不留半改）', async () => {
  // 此时巧储只剩「滨江区」一个区域
  const bjId = countyByName('滨江区').id;
  ok(R.partnerCountyIds(partnerById('PA-01')).length === 1, '前置条件不成立：巧储应只剩一个区域');
  const r = await call('PUT', '/api/regions/' + bjId + '?userId=U01', { partnerId: 'PA-02' });
  ok(r.status === 409 && r.json.code === 'PARTNER_NO_REGION', '应 409 PARTNER_NO_REGION，实际 ' + r.status + ' ' + r.json.code);
  ok(countyById(bjId).partnerId === 'PA-01', '被拒后归属不应变化');
  ok(R.partnerCountyIds(partnerById('PA-01')).indexOf(bjId) > -1, '被拒后管辖集合不应被摘除');
});

test('已终止合作的合作方不能再划入区域（409 PARTNER_CLOSED）', async () => {
  const bjId = countyByName('滨江区').id;
  const p2 = partnerById('PA-02');
  const keep = p2.status;
  p2.status = '已终止';
  const r = await call('PUT', '/api/regions/' + bjId + '?userId=U01', { partnerId: 'PA-02' });
  p2.status = keep;
  ok(r.status === 409 && r.json.code === 'PARTNER_CLOSED', '应 409 PARTNER_CLOSED，实际 ' + r.status + ' ' + r.json.code);
});

test('归属不存在的合作方被拒（400 NO_PARTNER）', async () => {
  const bjId = countyByName('滨江区').id;
  const r = await call('PUT', '/api/regions/' + bjId + '?userId=U01', { partnerId: 'PA-99' });
  ok(r.status === 400 && r.json.code === 'NO_PARTNER', '应 400 NO_PARTNER，实际 ' + r.status + ' ' + r.json.code);
});

/* ---------------- 删除 ---------------- */
test('有站点的区域不能删除（409）', async () => {
  const r = await call('DELETE', '/api/regions/C-YH?userId=U01');
  ok(r.status === 409 && r.json.code === 'REGION_IN_USE', '应 409，实际 ' + r.status + ' ' + r.json.code);
  ok(!!countyById('C-YH'), '区域不应被删');
});

test('已归属合作方的空区域不能直接删除（409 REGION_ASSIGNED）', async () => {
  const bjId = countyByName('滨江区').id;
  const r = await call('DELETE', '/api/regions/' + bjId + '?userId=U01');
  ok(r.status === 409 && r.json.code === 'REGION_ASSIGNED', '应 409 REGION_ASSIGNED，实际 ' + r.status + ' ' + r.json.code);
});

test('解除归属后空区域可删除，且从合作方管辖集合里摘掉', async () => {
  const bjId = countyByName('滨江区').id;
  // 巧储此刻只剩滨江区一个区域，直接划走会触发零区域保护 —— 先给它补一个区域
  const add = await call('POST', '/api/regions?userId=U01', { name: '拱墅区', partnerId: 'PA-01' });
  ok(add.json.ok, '新增并归属应成功：' + add.json.message);
  ok(R.partnerCountyIds(partnerById('PA-01')).length === 2, '巧储此时应有两个区域');

  // 解除归属（partnerId 置空）：仍有拱墅区兜底，允许
  const off = await call('PUT', '/api/regions/' + bjId + '?userId=U01', { partnerId: '' });
  ok(off.json.ok, '解除归属应成功：' + off.json.message);
  ok(countyById(bjId).partnerId === '', '归属应已清空');
  ok(R.partnerCountyIds(partnerById('PA-01')).indexOf(bjId) === -1, '合作方管辖集合应已摘除');

  const del = await call('DELETE', '/api/regions/' + bjId + '?userId=U01');
  ok(del.json.ok, '空区域应可删：' + del.json.message);
  ok(!countyById(bjId), '库里应已删除');
  ok(R.partnerCountyIds(partnerById('PA-02')).indexOf(bjId) === -1, '删除后各方管辖集合都不应再出现该区域');
});

test('删除不存在的区域给 404', async () => {
  const r = await call('DELETE', '/api/regions/C-99?userId=U01');
  ok(r.status === 404 && r.json.code === 'NOT_FOUND', '应 404，实际 ' + r.status + ' ' + r.json.code);
});

/* ---------------- 脏数据防护 ---------------- */
test('校验失败不留脏数据：库里不新增、不占编码', async () => {
  const before = DB.load().counties.length;
  const longName = '这是一个超过二十个字的区域名称用于校验边界情况测试';
  const r = await call('POST', '/api/regions?userId=U01', { name: longName, city: '南昌市' });
  ok(r.status === 400, '超长名称应被拒，实际 ' + r.status + '：' + JSON.stringify(r.json).slice(0, 160));

  const d = DB.load();
  ok(d.counties.length === before, '失败后不应新增区域：' + d.counties.length + ' vs ' + before);
  ok(!d.counties.some(c => c.name === longName), '失败的区域不应留在库里');

  // 编码没有被失败的那次占掉：紧接着新建一个合法区域，编码应从 C-01 起（seed 只有 C-XS/C-YH/C-LP）
  const ok2 = await call('POST', '/api/regions?userId=U01', { name: '脏数据校验区', city: '杭州市' });
  ok(ok2.status === 200 && ok2.json.data.region.id === 'C-01',
    '失败不应占用编码，新区域应拿到 C-01，实际 ' + (ok2.json.data && ok2.json.data.region && ok2.json.data.region.id));
  await call('DELETE', '/api/regions/C-01?userId=U01');
});

test('划转被拒时两侧归属都不被提前改写', async () => {
  const beforeIds = JSON.stringify(partnerById('PA-02').countyIds);
  const beforePid = countyById('C-YH').partnerId;

  // C-YH 下还有 PA-02 的资产，未确认划转应被 REGION_IN_USE 拒绝
  const r = await call('PUT', '/api/regions/C-YH?userId=U01', { partnerId: '' });
  ok(r.status === 409 && r.json.code === 'REGION_IN_USE', '应被资产保护拒绝：' + JSON.stringify(r.json));

  ok(JSON.stringify(partnerById('PA-02').countyIds) === beforeIds,
    '被拒后 PA-02 管辖集合变了：' + JSON.stringify(partnerById('PA-02').countyIds) + ' vs ' + beforeIds);
  ok(countyById('C-YH').partnerId === beforePid, '被拒后 C-YH 归属变了：' + countyById('C-YH').partnerId);

  const d = DB.load();
  const moved = d.stations.filter(s => s.countyId === 'C-YH' && s.partnerId !== beforePid);
  ok(moved.length === 0, '被拒时站点不应被改主体：' + moved.map(s => s.id).join(','));
});

/* ---------------- 统计口径 ---------------- */
test('区域统计按外键实时算，不取前端传值', async () => {
  const r = await call('GET', '/api/regions?userId=U01');
  const xs = r.json.data.list.find(x => x.id === 'C-XS');
  const d = DB.load();
  const stIds = d.stations.filter(s => s.countyId === 'C-XS').map(s => s.id);
  const cabs = d.cabinets.filter(c => stIds.indexOf(c.stationId) > -1);
  ok(xs.stats.stations === stIds.length, '站点数不符：' + xs.stats.stations + ' vs ' + stIds.length);
  ok(xs.stats.cabinets === cabs.length, '柜位数不符：' + xs.stats.cabinets + ' vs ' + cabs.length);
  ok(xs.stats.points === d.points.filter(p => p.countyId === 'C-XS').length, '点位数不符');
});

/* ============================ 执行 ============================ */
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port;
  DB.reset();

  let pass = 0, fail = 0;
  const fails = [];
  for (const tc of tests) {
    try {
      await tc.fn();
      pass++;
      console.log('  PASS  ' + tc.name);
    } catch (e) {
      fail++;
      fails.push({ name: tc.name, msg: e.message });
      console.log('  FAIL  ' + tc.name + '  :: ' + e.message);
    }
  }
  console.log('\n────────────────────────────────────');
  console.log('区域管理测试：' + pass + ' 通过 / ' + fail + ' 失败 / 共 ' + tests.length + ' 项');
  if (fail) fails.forEach(f => console.log('   ✗ ' + f.name + ' — ' + f.msg));

  DB.reset();
  server.close();
  process.exit(fail ? 1 : 0);
})();
