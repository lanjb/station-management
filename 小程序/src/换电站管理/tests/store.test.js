/**
 * 数据层自检脚本（Node 环境，模拟 wx 存储）
 * 运行：node tests/store.test.js
 */
const path = require('path');

const storage = {};
global.wx = {
  getStorageSync: k => storage[k],
  setStorageSync: (k, v) => { storage[k] = v; },
  removeStorageSync: k => { delete storage[k]; }
};
global.getApp = () => ({ globalData: {} });

const store = require(path.join(__dirname, '..', 'utils', 'store.js'));

let pass = 0;
let fail = 0;

function check(name, cond, extra) {
  if (cond) {
    pass++;
    console.log('  ✓ ' + name);
  } else {
    fail++;
    console.log('  ✗ ' + name + (extra ? '  →  ' + JSON.stringify(extra) : ''));
  }
}

const partner = {
  id: 'U1', name: '张伟', role: 'partner', roleLabel: '合作方现场人员',
  scope: { partnerId: 'P1', counties: ['萧山区'], desc: '华数（萧山）· 萧山区' }
};
const our = {
  id: 'U3', name: '王敏', role: 'our', roleLabel: '我方现场人员',
  scope: { partnerId: null, counties: null, desc: '我方' }
};
const tenant = {
  id: 'U4', name: '陈立', role: 'tenant', roleLabel: '换电柜企业（租户）',
  scope: { partnerId: null, counties: null, tenantId: 'T1', desc: '绿源换电' }
};

store.init(true);

console.log('\n[1] 数据范围与只读');
const list = store.listPoints(partner);
check('合作方仅见本合作方点位', list.every(p => p.partnerId === 'P1'), list.map(p => p.id));
check('不含余杭区点位 PT011', !list.some(p => p.id === 'PT011'));
check('越权访问 PT011 被拒绝', store.getPoint(partner, 'PT011').code === 'FORBIDDEN');
check('我方可见全部点位', store.listPoints(our).some(p => p.id === 'PT011'));
check('状态映射：PT001 = 待规划', store.pointStatus(store.db().points.find(p => p.id === 'PT001')).label === '待规划');
check('状态映射：PT005 = 替补', store.pointStatus(store.db().points.find(p => p.id === 'PT005')).label === '替补');
check('状态映射：PT006 = 无效', store.pointStatus(store.db().points.find(p => p.id === 'PT006')).label === '无效');
check('状态映射：PT009 = 整改中', store.pointStatus(store.db().points.find(p => p.id === 'PT009')).label === '整改中');

console.log('\n[2] F-102 初选上报：三类照片齐备校验');
const base = {
  name: '测试点位', address: '萧山区测试路 1 号',
  location: { lng: 120.26, lat: 30.18 },
  photos: { site: [{ url: '' }], around: [{ url: '' }] },
  token: 'tk_test_1'
};
const r1 = store.submitPoint(partner, base);
check('缺供电照片 → 阻断提交', r1.ok === false && r1.code === 'MATERIAL_INCOMPLETE', r1);
check('缺项提示含「供电照片」', (r1.missing || []).indexOf('供电照片') > -1);
const r2 = store.submitPoint(partner, Object.assign({}, base, { photos: { site: [{}], around: [{}], power: [{}] } }));
check('三类齐备 → 提交成功', r2.ok === true, r2.message);
check('新点位状态为待规划', r2.ok && r2.data.statusLabel === '待规划');
const r3 = store.submitPoint(partner, Object.assign({}, base, { photos: { site: [{}], around: [{}], power: [{}] } }));
check('同令牌重复提交至多生效一次', r3.ok && r3.duplicated === true, r3);
const r4 = store.submitPoint(partner, Object.assign({}, base, { photos: { site: [{}], around: [{}], power: [{}] }, location: null }));
check('无现场坐标 → 拒绝', r4.ok === false && r4.code === 'NO_LOCATION');
const r5 = store.submitPoint(our, Object.assign({}, base, { token: 'tk_test_2', photos: { site: [{}], around: [{}], power: [{}] } }));
check('我方现场人员可上报（9.21）', r5.ok === true, r5.message);

console.log('\n[3] F-105 完工上传');
const four = { cabinet: [{}], power: [{}], site: [{}], meter: [{}] };
const b1 = store.submitConstruction(partner, { pointId: 'PT004', photos: { cabinet: [{}], power: [{}] }, token: 'b1' });
check('缺现场/电表照片 → 拒绝', b1.ok === false && b1.code === 'MATERIAL_INCOMPLETE', b1.missing);
const b0 = store.submitConstruction(partner, { pointId: 'PT004', photos: four, token: 'b0' });
check('不填电表度数也能提交（选填）', b0.ok === true && b0.data.stage === '验收', b0.message);
check('未抄表时读数留空', b0.ok && b0.data.buildInfo && b0.data.buildInfo.meterReading === null);
const tb = JSON.parse(JSON.stringify(store.db().points.find(p => p.id === 'PT009')));
tb.id = 'PT091'; tb.code = 'TEST-BUILD-01'; tb.name = '建设提交联调点位';
tb.stage = '建设'; tb.photos = { site: [], around: [], power: [] };
delete tb.buildInfo; delete tb.hold;
store.db().points.push(tb);
const b2 = store.submitConstruction(partner, { pointId: 'PT091', photos: four, meterReading: '128.6', token: 'b2' });
check('资料齐备 → 转待验收', b2.ok && b2.data.stage === '验收', b2.message);
check('电表首读落库', b2.ok && b2.data.buildInfo && b2.data.buildInfo.meterReading === 128.6, b2.data && b2.data.buildInfo);
const b3 = store.submitConstruction(partner, { pointId: 'PT004', photos: four, meterReading: 129, token: 'b3' });
check('非建设阶段重复上传 → 拒绝', b3.ok === false && b3.code === 'NOT_IN_BUILD');
const b4 = store.submitConstruction(our, { pointId: 'PT009', photos: four, meterReading: 210.5, token: 'b4' });
check('我方工程岗也能反馈建设结果', b4.ok === true && b4.data.stage === '验收', b4.message);

console.log('\n[3b] 站点挂起（现场条件不满足）');
const tpl = store.db().points.find(p => p.id === 'PT004');
const tmp = JSON.parse(JSON.stringify(tpl));
tmp.id = 'PT090'; tmp.code = 'TEST-HOLD-01'; tmp.name = '挂起联调点位';
tmp.stage = '建设'; tmp.photos = { site: [], around: [], power: [] };
delete tmp.buildInfo; delete tmp.hold;
store.db().points.push(tmp);
const h0 = store.holdPoint(partner, { pointId: 'PT090', reason: '', note: '现场只有单相电' });
check('挂起必须选原因', h0.ok === false && h0.code === 'INVALID', h0.message);
const h1 = store.holdPoint(partner, { pointId: 'PT090', reason: '供电容量不足', note: '无' });
check('挂起说明至少 5 字', h1.ok === false && h1.code === 'INVALID', h1.message);
const h2 = store.holdPoint(partner, { pointId: 'PT090', reason: '供电容量不足', note: '现场只有单相 220V，方案要求 380V' });
check('挂起成功并转「已挂起」', h2.ok && h2.data.statusKey === 'HOLD', h2.message || h2.data.statusKey);
check('挂起信息可读', h2.ok && h2.data.holdInfo && h2.data.holdInfo.reason === '供电容量不足');
const h3 = store.submitConstruction(partner, { pointId: 'PT090', photos: four, meterReading: 12 });
check('挂起中不能提交建设结果', h3.ok === false && h3.code === 'ON_HOLD', h3.code);
const h4 = store.holdPoint(partner, { pointId: 'PT090', reason: '其他', note: '重复挂起测试' });
check('重复挂起被拒', h4.ok === false, h4.message);

console.log('\n[4] F-106 验收现场配合');
const a1 = store.submitAcceptanceSite(partner, { pointId: 'PT007', photos: { scene: [] } });
check('无现场照片 → 拒绝', a1.ok === false);
const a2 = store.submitAcceptanceSite(partner, { pointId: 'PT007', photos: { scene: [{}] }, note: '现场配合' });
check('提交现场资料成功', a2.ok === true, a2.message);
check('小程序不改变阶段（仍为验收）', a2.ok && a2.data.stage === '验收');

console.log('\n[5] F-108 巡检打卡');
const i0 = store.listInspections(partner);
check('本月巡检列表含 2 个站点', i0.length === 2, i0.length);
check('ST002 本月未打卡', i0.find(x => x.stationId === 'ST002').status === '未打卡');
const i1 = store.submitInspection(partner, { stationId: 'ST002', items: [], executor: '李强', time: new Date().toISOString(), photos: { scene: [{}] } });
check('无检查项 → 拒绝', i1.ok === false && i1.code === 'NO_ITEMS');
const i2 = store.submitInspection(partner, { stationId: 'ST002', items: [{ key: 'power', name: '供电箱与线缆', result: '正常' }], executor: '', time: '', photos: { scene: [{}] } });
check('缺执行人 → 不计入完成', i2.ok === false && i2.code === 'NEED_EXECUTOR');
const i3 = store.submitInspection(partner, {
  stationId: 'ST002',
  items: [{ key: 'power', name: '供电箱与线缆', result: '异常', note: '空开过热' }],
  executor: '李强', time: new Date().toISOString(), photos: { scene: [{}] }
});
check('打卡成功并计入完成', i3.ok === true, i3.message);
check('异常上报生成工单线索', store.listWorkorders(partner, 'todo').some(o => o.source === '巡检异常'));

console.log('\n[6] F-109 工单闭环');
const w1 = store.submitOrder(partner, 'WO002', { result: '', photos: {} });
check('缺处理结果 → 拒绝闭环', w1.ok === false && w1.code === 'MISSING_PROOF');
check('工单保持处理中', store.getWorkorder(partner, 'WO002').data.status === '处理中');
const w2 = store.acceptOrder(partner, 'WO001');
check('接单成功', w2.ok && w2.data.status === '处理中', w2.message);
const w3 = store.submitOrder(partner, 'WO001', { result: '更换空开并复测', photos: { proof: [{}] } });
// 与 PC 端对齐：回单只到「已回单」，闭环由我方平台执行，不再一端直接闭环
check('结果 + 凭证齐全 → 已回单（待平台闭环）', w3.ok && w3.data.status === '已回单', w3.message);
const w4 = store.submitOrder(partner, 'WO003', { result: 'x', photos: { proof: [{}] } });
check('已回单工单不可重复回单', w4.ok === false);
const wo1 = store.getWorkorder(partner, 'WO001');
check('回单后停在「已回单」，小程序不自行闭环', wo1.ok && wo1.data.status === '已回单' && !wo1.data.closedAt);

console.log('\n[7] F-107 站点柜位');
const st = store.listStations(partner);
check('站点数 = 2', st.length === 2, st.length);
const st1 = store.getStation(partner, 'ST001');
check('ST001 柜位 3 / 已租 2 / 空置 1', st1.ok && st1.data.total === 3 && st1.data.rented === 2 && st1.data.idle === 1, st1.data && { t: st1.data.total, r: st1.data.rented, i: st1.data.idle });
check('未启用柜位标注不产生基本电费', st1.data.cabinets.every(c => c.powerNote));

console.log('\n[8] F-111 租户侧与数据隔离');
const tv = store.tenantView(tenant);
check('租户视图可取', tv.ok === true, tv.message);
check('仅见本人柜位（1 个）', tv.ok && tv.data.cabinets.length === 1, tv.ok && tv.data.cabinets.length);
check('账单按三类独立分组（不合并）', tv.ok && tv.data.groups.length === 3, tv.ok && tv.data.groups.map(g => g.type));
check('合作方访问租户视图被拒', store.tenantView(partner).ok === false);
const rp = store.submitRepair(tenant, { cabinetId: 'C001', desc: '柜体离线', photos: { proof: [{}] } });
check('租户报修成功', rp.ok === true, rp.message);
const rp2 = store.submitRepair(tenant, { cabinetId: 'C003', desc: '越权柜位', photos: { proof: [{}] } });
check('报修非本人柜位被拒', rp2.ok === false);

console.log('\n[9] 工作台汇总');
const dash = store.dashboard(partner);
check('工作台返回关键计数', typeof dash.totalPoints === 'number' && typeof dash.pendingOrders === 'number', dash);
const dashT = store.dashboard(tenant);
check('租户工作台走租户口径', dashT.isTenant === true && dashT.cabinets === 1, dashT);

console.log('\n[10] 消息通知');
const msgs = store.listMessages(partner);
check('通知含发送失败记录', msgs.some(m => m.failed), msgs.length);
check('发送失败不影响业务状态（账单仍存在）', store.db().bills.length > 0);

console.log('\n[11] 照片拍摄时间与位置');
const metaPhoto = {
  url: 'wxfile://tmp_meta.jpg', label: '现场照片',
  shotAt: '2026-11-26T02:12:00.000Z', shotAtText: '2026-11-26 10:12', shotClock: '10:12',
  shotLng: 120.268512, shotLat: 30.184236, shotAccuracy: 8,
  locSource: 'camera', locText: '120.268512, 30.184236', hasLoc: true
};
const rm = store.submitPoint(partner, Object.assign({}, base, {
  token: 'tk_meta_test',
  photos: { site: [metaPhoto], around: [metaPhoto], power: [metaPhoto] }
}));
check('带元信息照片可正常提交', rm.ok === true, rm.message);
const savedMeta = store.getPoint(partner, rm.data.id);
const sp = savedMeta.ok && savedMeta.data.photos.site[0];
check('拍摄时间已落库', !!sp && sp.shotAt === metaPhoto.shotAt && sp.shotAtText === '2026-11-26 10:12', sp);
check('拍摄位置已落库', !!sp && sp.shotLng === 120.268512 && sp.shotLat === 30.184236, sp);
check('定位来源与精度已落库', !!sp && sp.locSource === 'camera' && sp.shotAccuracy === 8, sp);
const metaPoint = savedMeta.ok ? savedMeta.data : null;
check('照片元信息统计正确', !!metaPoint && metaPoint.photoSummary.total === 3 &&
  metaPoint.photoSummary.withShotInfo === 3 && metaPoint.photoSummary.withShotLoc === 3, metaPoint && metaPoint.photoSummary);
check('日志记录照片元信息摘要', !!metaPoint && /含拍摄位置 3 张/.test(metaPoint.logs[0].text), metaPoint && metaPoint.logs[0].text);

console.log('\n[12] 验收结论状态推导（合格与待验收要分开）');
const accPoint = store.db().points[0];
accPoint.stage = '验收';
accPoint.planResult = '建设';
accPoint.acceptedAt = '';
accPoint.acceptedBy = '';
accPoint.acceptedRound = 0;
accPoint.acceptance = [];
check('待验收仍显示待验收', store.pointStatus(accPoint).key === 'TO_ACCEPT', store.pointStatus(accPoint));

accPoint.acceptedAt = '2026-11-30 18:21';
accPoint.acceptedBy = 'Admin';
accPoint.acceptedRound = 1;
accPoint.acceptance = [{ result: '合格', round: 1, by: 'Admin', time: '2026-11-30 18:21', reason: '通过' }];
const passedStatus = store.pointStatus(accPoint);
check('合格后显示「验收合格」', passedStatus.key === 'PASSED' && passedStatus.label === '验收合格', passedStatus);

// 历史数据没有 acceptedAt，只能靠验收记录兜底；并且必须取最后一条
accPoint.acceptedAt = '';
accPoint.acceptedBy = '';
accPoint.acceptedRound = 0;
check('无 acceptedAt 时按验收记录兜底', store.pointStatus(accPoint).key === 'PASSED');

accPoint.acceptance = [
  { result: '不合格', round: 1, by: 'Admin', time: '2026-11-29 10:00', reason: '柜体未固定' },
  { result: '合格', round: 2, by: 'Admin', time: '2026-11-30 18:21', reason: '复测通过' }
];
check('多次判定取最后一条（先不合格后合格）', store.pointStatus(accPoint).key === 'PASSED');

accPoint.acceptance = [
  { result: '合格', round: 1, by: 'Admin', time: '2026-11-29 10:00', reason: '通过' },
  { result: '不合格', round: 2, by: 'Admin', time: '2026-11-30 18:21', reason: '复验不达标' }
];
check('最新一轮不合格 → 不再算已验收', store.pointStatus(accPoint).key !== 'PASSED', store.pointStatus(accPoint));

accPoint.acceptance = [{ result: '合格', round: 1, by: 'Admin', time: '2026-11-30 18:21', reason: '通过' }];
const accView = store.getPoint(our, accPoint.id);
check('点位详情带验收合格信息', !!(accView.ok && accView.data.acceptPassed && accView.data.acceptedInfo &&
  accView.data.acceptedInfo.by === 'Admin' && accView.data.acceptedInfo.round === 1), accView.data && accView.data.acceptedInfo);
check('点位详情带最后一轮结论', !!(accView.ok && accView.data.lastAccept && accView.data.lastAccept.result === '合格'));

console.log('\n[13] 初选资料修订（规划开始前）');
const pending = store.listPoints(our).find(p => p.stage === '初选' && !p.received && !p.planResult);
check('存在待规划点位可测', !!pending, pending && pending.id);

const newPhotos = {
  site: [{ url: '/api/photos/PIC-101?k=a', label: '现场照片' }],
  around: [{ url: '/api/photos/PIC-102?k=b', label: '周边照片' }],
  power: [{ url: '/api/photos/PIC-103?k=c', label: '供电照片' }]
};
const rv = store.revisePoint(our, {
  pointId: pending.id,
  name: '上城区天桥下（修订）',
  address: '大农港路 88 号',
  remark: '现场重新核对：北侧有配电箱',
  location: { lng: 120.2161, lat: 30.3507 },
  photos: newPhotos
});
check('待规划点位可修订', rv.ok, rv);
check('原地更新不新建记录', store.listPoints(our).filter(p => p.id === pending.id).length === 1);
check('名称/地址/备注已更新', rv.ok && rv.data.name === '上城区天桥下（修订）' &&
  rv.data.address === '大农港路 88 号' && rv.data.remark === '现场重新核对：北侧有配电箱', rv.data && rv.data.name);
check('坐标已更新', rv.ok && Math.abs(rv.data.lng - 120.2161) < 1e-6);
check('修订次数为 1', rv.ok && rv.data.revisedCount === 1, rv.data && rv.data.revisedCount);
check('点位轨迹留痕', rv.ok && (rv.data.logs || []).some(l => String(l.text).indexOf('修订初选资料') > -1));
check('详情能带出修订痕迹', (() => {
  const d = store.getPoint(our, pending.id);
  return d.ok && d.data.revisedCount === 1 && !!d.data.revisedAtText && d.data.revisedBy === our.name;
})());

const rvNoPhoto = store.revisePoint(our, {
  pointId: pending.id, name: 'x', address: 'y',
  location: { lng: 120.2, lat: 30.3 },
  photos: { site: newPhotos.site, around: [], power: newPhotos.power }
});
check('缺一类照片 → 拒绝并指出缺类', !rvNoPhoto.ok && rvNoPhoto.code === 'MATERIAL_INCOMPLETE' &&
  String(rvNoPhoto.message).indexOf('周边') > -1, rvNoPhoto);

const rvDead = store.revisePoint(our, {
  pointId: pending.id, name: 'x', address: 'y',
  location: { lng: 120.2, lat: 30.3 },
  photos: Object.assign({}, newPhotos, { site: [{ url: 'wxfile://tmp_1.jpg', label: '现场照片' }] })
});
check('wxfile:// 临时路径不算有效图', !rvDead.ok && rvDead.code === 'MATERIAL_INCOMPLETE', rvDead);

const rvTenant = store.revisePoint(tenant, {
  pointId: pending.id, name: 'x', address: 'y',
  location: { lng: 120.2, lat: 30.3 }, photos: newPhotos
});
check('租户无权修订', !rvTenant.ok && rvTenant.code === 'FORBIDDEN', rvTenant);

// 我方接收后即进入规划，资料锁定
store.db().points.find(p => p.id === pending.id).received = true;
store.db().points.find(p => p.id === pending.id).stage = '规划';
const rvLocked = store.revisePoint(our, {
  pointId: pending.id, name: 'x', address: 'y',
  location: { lng: 120.2, lat: 30.3 }, photos: newPhotos
});
check('已接收进入规划 → 锁定', !rvLocked.ok && rvLocked.code === 'LOCKED', rvLocked);

console.log('\n----------------------------------------');
console.log(`通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
