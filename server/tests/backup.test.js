'use strict';
// 自动化测试用「直传 userId」通道：线上默认关闭，只认登录令牌
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 整库备份 / 恢复测试
 * 运行：node tests/backup.test.js
 * 覆盖：权限（只有最高权限能导整库）、恢复必须显式确认、非法备份被拒、
 *       正常恢复能回滚到备份时的条数
 *
 * 为什么要有这个模块：云托管每次部署都是「新容器 + 整包」，
 * 包里的 data/db.json 会覆盖线上库。部署前 pull、部署后 push 是唯一安全姿势，
 * 所以这两个接口必须有测试兜着，不能失效。
 */
require('./_env');                  // 隔离测试库，避免 reset 把正式库抹成 seed
const { server } = require('../index');
const DB = require('../lib/store');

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

/* ---------------- 权限 ---------------- */
test('合作方身份不能导出整库（403）', async () => {
  const r = await call('GET', '/api/admin/backup?userId=U04');
  ok(r.status === 403 && r.json.code === 'FORBIDDEN', '合作方应被拒：' + JSON.stringify(r.json));
  ok(!r.json.data, '被拒时不应带任何数据');
});

test('未登录不能导出整库（401）', async () => {
  const r = await call('GET', '/api/admin/backup');
  ok(r.status === 401, '应要求登录，实际 ' + r.status);
});

/* ---------------- 导出 ---------------- */
test('最高权限可导出整库，含账号原始字段（密码散列、openid）', async () => {
  const r = await call('GET', '/api/admin/backup?userId=U01');
  ok(r.status === 200 && r.json.ok, '导出失败：' + JSON.stringify(r.json).slice(0, 200));
  const d = r.json.data;
  ok(d.db && Array.isArray(d.db.counties) && Array.isArray(d.db.users), '备份结构不对');
  ok(typeof d.counts.counties === 'number' && d.counts.counties === d.db.counties.length, '条数对不上');
  // 整库导出是「搬库」用的，必须带密码散列，否则恢复后所有人都登录不了
  ok(d.db.users.some(u => !!u.passwordHash), '备份里必须保留 passwordHash');
  ok(d.at && d.schema, '备份应带时间与 schema 版本');
});

/* ---------------- 恢复的前置校验 ---------------- */
test('恢复不合法备份被拒（缺集合 / 没有可登录管理员）', async () => {
  let r = await call('POST', '/api/admin/restore?userId=U01', { confirm: 'RESTORE', db: { counties: [] } });
  ok(r.status === 400, '缺集合应被拒：' + JSON.stringify(r.json));

  const small = {
    counties: [], users: [{ id: 'U99', name: '无用户名管理员', role: 'admin' }],
    partners: [], points: [], stations: []
  };
  r = await call('POST', '/api/admin/restore?userId=U01', { confirm: 'RESTORE', db: small });
  ok(r.status === 400 && /管理员/.test(r.json.message), '没有可登录管理员应被拒：' + JSON.stringify(r.json));
});

test('恢复必须显式确认（缺 confirm 直接拒绝，不动库）', async () => {
  const snap = await call('GET', '/api/admin/backup?userId=U01');
  const before = DB.load().counties.length;
  const r = await call('POST', '/api/admin/restore?userId=U01', { db: snap.json.data.db });
  ok(r.status === 400 && r.json.code === 'NEED_CONFIRM', '应要求 confirm：' + JSON.stringify(r.json));
  ok(DB.load().counties.length === before, '被拒时不能动库');
});

/* ---------------- 恢复 ---------------- */
test('按备份恢复：备份之后的新增被回滚，条数回到备份时', async () => {
  const snap = (await call('GET', '/api/admin/backup?userId=U01')).json.data;
  const baseCounties = snap.db.counties.length;

  const add = await call('POST', '/api/regions?userId=U01', { name: '恢复测试区', city: '杭州市' });
  ok(add.status === 200, '新增区域失败：' + JSON.stringify(add.json));
  ok(DB.load().counties.length === baseCounties + 1, '新增后条数应 +1');

  const r = await call('POST', '/api/admin/restore?userId=U01', {
    confirm: 'RESTORE', at: snap.at, db: snap.db
  });
  ok(r.status === 200 && r.json.data.restored, '恢复失败：' + JSON.stringify(r.json).slice(0, 200));
  ok(r.json.data.counties === baseCounties, '恢复后区域数应回到 ' + baseCounties + '，实际 ' + r.json.data.counties);
  ok(!DB.load().counties.some(c => c.name === '恢复测试区'), '备份之后新增的区域应被回滚掉');
});

test('恢复会写一条留痕，说明覆盖前后条数', async () => {
  const logs = DB.load().logs || [];
  ok(logs.some(l => /整库恢复/.test(l.action || '')), '恢复动作应留痕');
});

/* ---------------- 清空业务数据（点位及其下游） ---------------- */
test('清空业务数据：非最高权限被拒（403）', async () => {
  const r = await call('POST', '/api/admin/purge?userId=U04', { confirm: 'PURGE' });
  ok(r.status === 403 && r.json.code === 'FORBIDDEN', '合作方应被拒：' + JSON.stringify(r.json));
  ok(DB.load().points.length > 0, '被拒时不能动库');
});

test('清空业务数据必须显式确认（缺 confirm 直接拒绝，不动库）', async () => {
  const before = DB.load().points.length;
  const r = await call('POST', '/api/admin/purge?userId=U01', {});
  ok(r.status === 400 && r.json.code === 'NEED_CONFIRM', '应要求 confirm：' + JSON.stringify(r.json));
  ok(DB.load().points.length === before, '被拒时不能动库');
});

test('清空业务数据：点位与全部下游归零，组织数据原样保留', async () => {
  const before = DB.load();
  const keep = {
    counties: before.counties.length,
    partners: before.partners.length,
    tenants: before.tenants.length,
    users: before.users.length,
    roles: before.roles.length
  };
  ok(keep.users >= 1 && keep.counties >= 1, '前置：库里应有账号与区域');
  const pointsBefore = before.points.length;
  ok(pointsBefore > 0, '前置：库里应有点位');

  const r = await call('POST', '/api/admin/purge?userId=U01', { confirm: 'PURGE' });
  ok(r.status === 200 && r.json.ok, '清空失败：' + JSON.stringify(r.json).slice(0, 200));
  const res = r.json.data;
  const sum = Object.values(res.cleared).reduce((a, x) => a + x, 0);
  ok(res.total === sum, '清空条数与分项对不上：total=' + res.total + ' sum=' + sum);
  ok(res.cleared.points === pointsBefore, '点位条数应对上：' + res.cleared.points);
  ok(typeof res.cleared.messages === 'number' && typeof res.cleared.marks === 'number',
    '默认范围应含消息与地图标记：' + JSON.stringify(res.cleared));
  ok(res.backup && /^backup-purge-/.test(res.backup.file || ''), '清理前必须落备份：' + JSON.stringify(res));

  const after = DB.load();
  ['points', 'stations', 'cabinets', 'schemes', 'tasks', 'accepts',
    'contracts', 'meters', 'bills', 'inspections', 'orders'].forEach(k => {
    ok(Array.isArray(after[k]) && after[k].length === 0, k + ' 应被清空，实际 ' + (after[k] || []).length);
  });
  // builds 是 pointId → 记录的对象：清空后必须是 {}，写成 [] 会让后续提交的记录在落盘时消失
  ok(after.builds && !Array.isArray(after.builds) && Object.keys(after.builds).length === 0,
    'builds 应被清空为空对象，实际 ' + JSON.stringify(after.builds).slice(0, 80));
  ok(after.counties.length === keep.counties, '区域不能被清：' + after.counties.length);
  ok(after.partners.length === keep.partners, '合作方不能被清：' + after.partners.length);
  ok(after.users.length === keep.users, '账号不能被清：' + after.users.length);
  ok(after.tenants.length === keep.tenants, '租户不能被清：' + after.tenants.length);
  ok(after.roles.length === keep.roles, '角色不能被清：' + after.roles.length);
  ok((after.logs || []).some(l => /清空业务数据/.test(l.action || '')), '清空动作必须留痕');
});

test('清空后是空操作：再清一次不报错、不再产生备份', async () => {
  const r = await call('POST', '/api/admin/purge?userId=U01', { confirm: 'PURGE' });
  ok(r.status === 200 && r.json.data.total === 0, '空库再清应为 0 条：' + JSON.stringify(r.json));
  ok(r.json.data.backup === null, '空库不应再写备份文件');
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
  console.log('整库备份/恢复测试：' + pass + ' 通过 / ' + fail + ' 失败 / 共 ' + tests.length + ' 项');
  if (fail) fails.forEach(f => console.log('   ✗ ' + f.name + ' — ' + f.msg));

  DB.reset();
  server.close();
  process.exit(fail ? 1 : 0);
})();
