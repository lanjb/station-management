'use strict';
// 自动化测试用「直传 userId」通道：线上默认关闭，只认登录令牌
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 合作方模块测试
 * 运行：node tests/partner.test.js
 * 覆盖：合作方建档与管理员开通、一区县一合作方、人员管理、数据范围裁剪、
 *       越权拦截、终止合作联动停用、停用账号兜底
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

/** 不带任何身份请求头，用于验证「身份只走 query/body」这条通道 */
async function callRaw(opts) {
  const res = await fetch(BASE + opts.path, {
    method: opts.method,
    headers: { 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, json: await res.json().catch(() => ({ ok: false, message: 'no json' })) };
}

const tests = [];
const test = (n, f) => tests.push({ name: n, fn: f });
const ok = (cond, msg) => { if (!cond) throw new Error(msg); };

/* ---------------- 建档 ---------------- */
test('非我方身份不能新建合作方（403）', async () => {
  const r = await call('POST', '/api/partners', {
    userId: 'U04', name: '越权公司', short: '越权', countyIds: ['C-LP'], adminName: '张三', adminPhone: '13000000001'
  });
  ok(r.status === 403 || r.json.code === 'FORBIDDEN', '应拒绝，实际 ' + r.status + ' ' + JSON.stringify(r.json));
});

test('一个区县唯一合作方：萧山区已有合作方，建档被拒', async () => {
  const r = await call('POST', '/api/partners', {
    userId: 'U01', name: '重复公司', short: '重复', countyIds: ['C-XS'],
    adminName: '张三', adminPhone: '13000000001'
  });
  ok(r.status === 400, '应 400，实际 ' + r.status);
  ok(/一个区县唯一合作方/.test(r.json.message), '提示应含唯一合作方：' + r.json.message);
});

test('缺管理员不能建档（管理员随合作方一起开通）', async () => {
  const r = await call('POST', '/api/partners', {
    userId: 'U01', name: '无管理员公司', short: '无管', countyIds: ['C-LP'], adminName: '', adminPhone: ''
  });
  ok(r.status === 400 && /管理员/.test(r.json.message), '应因缺管理员被拒：' + r.json.message);
});

test('新建合作方成功，并自动开通管理员账号', async () => {
  const r = await call('POST', '/api/partners', {
    userId: 'U01', name: '临平城投能源有限公司', short: '临平城投',
    countyIds: ['C-LP'], contact: '吴刚', phone: '13300001111',
    adminName: '吴刚', adminPhone: '13300001111', status: '合作中'
  });
  ok(r.json.ok, '建档失败：' + JSON.stringify(r.json));
  const { partner, admin } = r.json.data;
  ok(partner.id.startsWith('PA-'), '合作方编号异常：' + partner.id);
  ok(partner.adminUserId === admin.id, '未回写管理员账号');
  ok(admin.role === 'partner_admin' && admin.partnerRole === 'admin', '管理员角色错误：' + admin.role);
  ok(admin.status === '启用', '管理员应为启用');
  const c = DB.load().counties.find(x => x.id === 'C-LP');
  ok(c.partnerId === partner.id, '区县未反写合作方');
  global.__LP = partner.id;
  global.__LPADMIN = admin.id;
});

test('手机号重复不能开通第二个账号', async () => {
  const r = await call('POST', '/api/partners', {
    userId: 'U01', name: '另一家公司', short: '另一家', countyIds: [],
    adminName: '李四', adminPhone: '13300001111'
  });
  ok(r.status === 400 && /手机号/.test(r.json.message), '应因手机号重复被拒：' + r.json.message);
});

/* ---------------- 管理员自助管人 ---------------- */
test('合作方管理员可给本主体新增人员', async () => {
  const r = await call('POST', '/api/partners/' + global.__LP + '/staff', {
    userId: global.__LPADMIN, name: '孙磊', phone: '13300002222', title: '选址员', stationIds: []
  });
  ok(r.json.ok, '新增人员失败：' + JSON.stringify(r.json));
  const s = r.json.data;
  ok(s.role === 'partner_staff' && s.partnerId === global.__LP, '人员主体绑定错误');
  ok(s.status === '启用' && s.partnerRole === 'staff', '人员状态/内部角色错误');
  global.__LPSTAFF = s.id;
});

test('合作方管理员不能给别家合作方加人', async () => {
  const r = await call('POST', '/api/partners/PA-02/staff', {
    userId: global.__LPADMIN, name: '越界人员', phone: '13300003333', title: '施工员'
  });
  ok(r.status === 403 || r.json.code === 'FORBIDDEN', '应拒绝跨主体建号：' + JSON.stringify(r.json));
});

test('新增人员手机号重复被拒', async () => {
  const r = await call('POST', '/api/partners/' + global.__LP + '/staff', {
    userId: global.__LPADMIN, name: '孙磊二号', phone: '13300002222', title: '选址员'
  });
  ok(r.status === 400 && /手机号/.test(r.json.message), '应因手机号重复被拒：' + r.json.message);
});

test('负责站点必须属于本合作方', async () => {
  const r = await call('POST', '/api/partners/' + global.__LP + '/staff', {
    userId: global.__LPADMIN, name: '站点越界', phone: '13300004444', title: '维保员', stationIds: ['ST01']
  });
  ok(r.status === 400 && /不属于本合作方/.test(r.json.message), '应拒绝跨主体站点：' + r.json.message);
});

test('管理员不能停用自己', async () => {
  const r = await call('PUT', '/api/users/' + global.__LPADMIN, {
    userId: global.__LPADMIN, status: '停用'
  });
  ok(r.status === 400 && /停用自己/.test(r.json.message), '应拒绝停用自己：' + r.json.message);
});

test('管理员可停用本主体人员', async () => {
  const r = await call('PUT', '/api/users/' + global.__LPSTAFF, {
    userId: global.__LPADMIN, status: '停用'
  });
  ok(r.json.ok && r.json.data.status === '停用', '停用失败：' + JSON.stringify(r.json));
});

test('停用账号不能继续调用接口（403）', async () => {
  const r = await call('GET', '/api/bootstrap?userId=' + global.__LPSTAFF);
  ok(r.status === 403, '应 403，实际 ' + r.status);
});

/* ---------------- 数据范围 ---------------- */
test('合作方管理员 bootstrap 只看到本主体与本人区域', async () => {
  const r = await call('GET', '/api/bootstrap?userId=' + global.__LPADMIN);
  const d = r.json.data;
  ok(d.partners.length === 1 && d.partners[0].id === global.__LP, '合作方未裁剪：' + d.partners.length);
  ok(d.counties.length === 1 && d.counties[0].id === 'C-LP', '区县未裁剪：' + d.counties.map(c => c.id));
  ok(d.users.every(u => u.partnerId === global.__LP), '人员越界');
  ok(d.viewer.caps.indexOf('partner.staff.manage') > -1, '管理员能力缺失');
  ok(d.points.length === 0, '新合作方不应有点位，实际 ' + d.points.length);
});

test('合作方管理员看不到别家合作方详情（403）', async () => {
  const r = await call('GET', '/api/partners/PA-02?userId=' + global.__LPADMIN);
  ok(r.status === 403, '应 403，实际 ' + r.status);
});

test('现场人员与管理员同范围：本主体全部数据（不按角色裁剪）', async () => {
  const all = (await call('GET', '/api/bootstrap?userId=U01')).json.data;
  const staff = (await call('GET', '/api/bootstrap?userId=U06')).json.data;
  const admin = (await call('GET', '/api/bootstrap?userId=U04')).json.data;

  // 范围只跟主体走：同一主体下两种角色拿到的点位/站点/人员数量必须一致
  ok(staff.points.length === admin.points.length,
    '现场人员与管理员点位数量应一致：' + staff.points.length + ' vs ' + admin.points.length);
  ok(staff.stations.length === admin.stations.length,
    '站点数量应一致：' + staff.stations.length + ' vs ' + admin.stations.length);
  ok(staff.points.length < all.points.length, '仍未越出本主体：' + staff.points.length + '/' + all.points.length);
  ok(staff.points.every(p => p.partnerId === 'PA-01'), '出现别家点位');
  ok(staff.users.every(u => u.partnerId === 'PA-01'), '人员越界到别家');
  ok(staff.partners.length === 1 && staff.partners[0].id === 'PA-01', '合作方未裁剪');
});

test('现场人员不能给同主体加人（无管理能力）', async () => {
  const r = await call('POST', '/api/partners/PA-01/staff', {
    userId: 'U06', name: '自建号', phone: '13800009999', title: '选址员'
  });
  ok(r.status === 403, '应 403，实际 ' + r.status);
});

test('现场人员不能接收点位（接收是我方专属）', async () => {
  const db = DB.load();
  const p = db.points.find(x => !x.received && x.partnerId === 'PA-01');
  if (!p) return '无可测点位';
  const r = await call('POST', '/api/points/' + p.id + '/receive', { userId: 'U06' });
  ok(r.status === 403, '应 403，实际 ' + r.status);
});

test('只读对账账号不能上报点位', async () => {
  const p = DB.load().points[0];
  const r = await call('POST', '/api/points', {
    userId: 'U10', name: '对账越权点', address: '测试地址', countyId: 'C-XS',
    lng: 120.27, lat: 30.18, cable: '10方', cableLen: 28.5, cabinetCount: 2, baseCount: 2, powerLng: 120.3421, powerLat: 30.1601, photos: [{ cat: 'site' }, { cat: 'around' }, { cat: 'power' }]
  });
  ok(r.status === 403, '应 403，实际 ' + r.status + ' ' + JSON.stringify(r.json));
});

test('现场人员上报本区域点位自动带本人账号与主体', async () => {
  const r = await call('POST', '/api/points', {
    userId: 'U06', name: '张伟实测点位', address: '萧山区测试路 1 号', countyId: 'C-XS',
    lng: 120.2911, lat: 30.1711, cable: '10方', cableLen: 28.5, cabinetCount: 2, baseCount: 2, powerLng: 120.3421, powerLat: 30.1601, reporterRole: '选址员',
    photos: [{ cat: 'site' }, { cat: 'around' }, { cat: 'power' }]
  });
  ok(r.json.ok, '上报失败：' + JSON.stringify(r.json));
  const p = r.json.data.point;
  ok(p.reporterId === 'U06' && p.partnerId === 'PA-01', '未带上报人与主体：' + p.reporterId + '/' + p.partnerId);
  global.__NEWPT = p.id;
});

test('新建点位对本主体全部人员可见（不再按负责站点裁剪）', async () => {
  const mine = (await call('GET', '/api/bootstrap?userId=U06')).json.data;
  ok(mine.points.some(p => p.id === global.__NEWPT), '上报人应能看到自己上报的点位');
  const other = (await call('GET', '/api/bootstrap?userId=U07')).json.data;
  ok(other.points.some(p => p.id === global.__NEWPT),
    'U07 与 U06 同属 PA-01，应看到同一点位（覆盖「负责站点 ST01」的旧口径）');
  const outsider = (await call('GET', '/api/bootstrap?userId=U08')).json.data;
  ok(!outsider.points.some(p => p.id === global.__NEWPT), '别家主体不该看到');
});

test('现场人员不能上报非本区域点位', async () => {
  const r = await call('POST', '/api/points', {
    userId: 'U06', name: '越界区县点位', address: '余杭区某处', countyId: 'C-YH',
    lng: 120.04, lat: 30.28, cable: '10方', cableLen: 28.5, cabinetCount: 2, baseCount: 2, powerLng: 120.3421, powerLat: 30.1601, photos: [{ cat: 'site' }, { cat: 'around' }, { cat: 'power' }]
  });
  ok(r.status === 403 || r.status === 400, '应拒绝，实际 ' + r.status);
});

/* ---------------- 主体变更 ---------------- */
test('终止合作联动停用该主体全部账号', async () => {
  const r = await call('PUT', '/api/partners/' + global.__LP, { userId: 'U01', status: '已终止' });
  ok(r.json.ok && r.json.data.disabled >= 1, '未联动停用：' + JSON.stringify(r.json));
  const u = DB.load().users.find(x => x.id === global.__LPADMIN);
  ok(u.status === '停用', '管理员未停用');
});

test('已终止合作方不能新增人员', async () => {
  const r = await call('POST', '/api/partners/' + global.__LP + '/staff', {
    userId: 'U01', name: '新来的人', phone: '13300005555', title: '选址员'
  });
  ok(r.status === 400, '应被拒，实际 ' + r.status);
});

test('恢复合作后账号不自动启用（需人工确认）', async () => {
  await call('PUT', '/api/partners/' + global.__LP, { userId: 'U01', status: '合作中' });
  const u = DB.load().users.find(x => x.id === global.__LPADMIN);
  ok(u.status === '停用', '不应自动启用');
});

test('区域调整同样受一个区县一合作方约束', async () => {
  const r = await call('PUT', '/api/partners/PA-02', { userId: 'U01', countyIds: ['C-YH', 'C-XS'] });
  ok(r.status === 400 && /一个区县唯一合作方/.test(r.json.message), '应拒绝抢占已占用区县：' + r.json.message);
});

test('多区域合作方：可同时管两个空置区县', async () => {
  await call('POST', '/api/counties', { userId: 'U01', name: '富阳区', city: '杭州市', partnerId: '' });
  const fy = DB.load().counties.find(c => c.name === '富阳区');
  const r = await call('PUT', '/api/partners/' + global.__LP, {
    userId: 'U01', status: '合作中', countyIds: ['C-LP', fy.id]
  });
  ok(r.json.ok, '区域调整失败：' + JSON.stringify(r.json));
  ok(r.json.data.partner.countyIds.length === 2, '区域数量不对');
});

test('合作方详情聚合返回人员、站点与统计', async () => {
  const r = await call('GET', '/api/partners/PA-01?userId=U01');
  const d = r.json.data;
  ok(d.partner.id === 'PA-01' && d.admin && d.admin.role === 'partner_admin', '管理员信息缺失');
  ok(d.staff.length >= 3, '人员数量异常：' + d.staff.length);
  ok(d.stats.stations >= 4 && d.stats.points >= 15, '统计异常：' + JSON.stringify(d.stats));
  ok(d.counties.length >= 1 && d.counties[0].id === 'C-XS', '区域信息异常');
});

/* ---------------- 纯函数 ---------------- */
test('规则层：合作方人员范围不越出本主体（不按角色裁剪）', async () => {
  const db = DB.load();
  const staff = db.users.find(x => x.id === 'U06');
  const admin = db.users.find(x => x.id === 'U04');
  const stIds = R.partnerStationIds(db, staff);
  const own = db.stations.filter(s => R.ownerPartnerId(db, s) === 'PA-01').map(s => s.id);
  ok(stIds.length === own.length && own.every(id => stIds.indexOf(id) > -1),
    '站点范围应为本主体全部：' + stIds.join(','));
  ok(R.partnerStationIds(db, admin).length === stIds.length, '管理员与现场人员站点范围应一致');

  const p = R.scopedPoints(db, staff);
  ok(p.every(x => R.ownerPartnerId(db, x) === 'PA-01'), '点位越界到别家');
  ok(p.length === R.scopedPoints(db, admin).length, '同主体两种角色点位数量应一致');
});

test('规则层：管理员范围覆盖本主体全部站点', async () => {
  const db = DB.load();
  const u = db.users.find(x => x.id === 'U04');
  const ids = R.partnerStationIds(db, u);
  const own = db.stations.filter(s => s.partnerId === 'PA-01').map(s => s.id);
  ok(ids.length === own.length, '管理员站点范围应为本主体全部：' + ids.length + '/' + own.length);
});

/* ---------------- 身份传递通道（云托管网关会剥自定义请求头） ---------------- */
test('身份只放在 query 里也能写入（网关剥掉 X-User-Id 的场景）', async () => {
  const before = DB.load().users.find(u => u.id === 'U07');
  const r = await callRaw({
    method: 'POST',
    path: '/api/users/U07/status?userId=U04',
    body: { status: '停用' }        // body 与请求头都不带身份
  });
  ok(r.json.ok, '应为成功，实际 ' + r.status + ' ' + JSON.stringify(r.json));
  ok(DB.load().users.find(u => u.id === 'U07').status === '停用', '状态未变更');
  await call('POST', '/api/users/U07/status', { userId: 'U04', status: '启用' });   // 复原
  ok(DB.load().users.find(u => u.id === 'U07').status === before.status, '复原失败');
});

test('完全不带身份时直接拒绝（401），不兜底成超管', async () => {
  const r = await callRaw({
    method: 'POST',
    path: '/api/points',
    body: { name: '匿名点位', countyId: 'C-XS', address: '萧山区匿名路 1 号' }
  });
  ok(r.status === 401, '应 401（未登录），实际 ' + r.status + ' ' + JSON.stringify(r.json));
  ok(r.json.code === 'NO_TOKEN', '应 NO_TOKEN（未登录），实际 ' + r.json.code);
  ok(!DB.load().points.some(p => p.name === '匿名点位'), '匿名请求不应写入任何点位');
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
      const skip = await tc.fn();
      pass++;
      console.log('  PASS  ' + tc.name + (typeof skip === 'string' ? '  [' + skip + ']' : ''));
    } catch (e) {
      fail++;
      fails.push({ name: tc.name, msg: e.message });
      console.log('  FAIL  ' + tc.name + '  :: ' + e.message);
    }
  }
  console.log('\n────────────────────────────────────');
  console.log('合作方模块测试：' + pass + ' 通过 / ' + fail + ' 失败 / 共 ' + tests.length + ' 项');
  if (fail) fails.forEach(f => console.log('   ✗ ' + f.name + ' — ' + f.msg));

  DB.reset();
  server.close();
  process.exit(fail ? 1 : 0);
})();
