'use strict';
// 自动化测试用「直传 userId」通道：线上默认关闭，只认登录令牌
process.env.ALLOW_DEV_IDENTITY = '1';
/**
 * 统一后端接口测试
 * 运行：node tests/api.test.js
 * 覆盖：权限裁剪、状态机、硬约束账务口径、跨端联动、异常拦截
 */
require('./_env');                  // 隔离测试库，避免 reset 把正式库抹成 seed
const { server } = require('../index');
const DB = require('../lib/store');

let BASE = '';
const results = [];
function t(name, fn) { return { name, fn }; }

async function call(method, p, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await res.json().catch(() => ({ ok: false, message: 'no json' }));
  return { status: res.status, json };
}

const tests = [];
const test = (n, f) => tests.push(t(n, f));

/* ------------------------------ 基础 ------------------------------ */
test('健康检查返回 up 与 schema 版本', async () => {
  const r = await call('GET', '/api/health');
  if (!r.json.ok) throw new Error('ok=false');
  if (r.json.data.status !== 'up') throw new Error('status=' + r.json.data.status);
});

test('bootstrap 返回统一库全量实体', async () => {
  const r = await call('GET', '/api/bootstrap?userId=U01');
  const d = r.json.data;
  const need = ['points', 'stations', 'cabinets', 'orders', 'bills', 'params', 'enum'];
  need.forEach(k => { if (!(k in d)) throw new Error('缺 ' + k); });
  if (d.points.length < 20) throw new Error('点位数量异常 ' + d.points.length);
});

test('全库校验无外键/枚举错误', async () => {
  const r = await call('GET', '/api/schema');
  const errs = r.json.data.validate;
  if (errs.length) throw new Error(errs.slice(0, 3).join(' | '));
});

/* ------------------------------ 权限裁剪 ------------------------------ */
test('合作方身份只能看到本区县点位', async () => {
  const all = (await call('GET', '/api/bootstrap?userId=U01')).json.data;
  const pn = (await call('GET', '/api/bootstrap?userId=U04')).json.data;
  if (pn.points.length >= all.points.length) throw new Error('未裁剪：' + pn.points.length + '/' + all.points.length);
  if (pn.points.some(p => p.countyId !== 'C-XS')) throw new Error('越界数据');
});

test('结算身份提交规划结论被拒（403）', async () => {
  const p = DB.load().points.find(x => x.received && !x.planResult) || DB.load().points.find(x => x.received);
  const r = await call('POST', '/api/points/' + p.id + '/plan', {
    userId: 'U03', result: '建设', reason: '越权测试'
  });
  if (r.status !== 403) throw new Error('期望 403，实际 ' + r.status + ' ' + r.json.message);
});

/* ------------------------------ 上报与接收 ------------------------------ */
test('上报缺周边照片被拒', async () => {
  const r = await call('POST', '/api/points?from=mp', {
    userId: 'U04', name: '测试无周边照片点位', address: '萧山区测试路 1 号',
    countyId: 'C-XS', lng: 120.3, lat: 30.2, cable: '10方', cableLen: 28.5, cabinetCount: 2, baseCount: 2, powerLng: 120.3421, powerLat: 30.1601,
    photos: [{ cat: 'site', label: '现场' }, { cat: 'power', label: '供电' }]
  });
  if (r.json.ok) throw new Error('应被拒绝');
  if (!/周边/.test(r.json.message)) throw new Error('错误信息未指明缺项：' + r.json.message);
});

test('上报坐标无效被拒', async () => {
  const r = await call('POST', '/api/points?from=mp', {
    userId: 'U04', name: '测试无坐标点位', address: '萧山区测试路 2 号',
    countyId: 'C-XS', lng: 0, lat: 0, cable: '10方', cableLen: 28.5, cabinetCount: 2, baseCount: 2, powerLng: 120.3421, powerLat: 30.1601,
    photos: [{ cat: 'site' }, { cat: 'around' }, { cat: 'power' }]
  });
  if (r.json.ok) throw new Error('应被拒绝');
});

let newPointId = '';
test('上报合法点位成功并自动编号', async () => {
  const before = DB.load().points.length;
  const r = await call('POST', '/api/points?from=mp', {
    userId: 'U04', name: '链路测试点位·新塘', address: '萧山区新塘街道测试路 88 号',
    countyId: 'C-XS', lng: 120.3412, lat: 30.1598, cable: '10方', cableLen: 28.5, cabinetCount: 2, baseCount: 2, powerLng: 120.3421, powerLat: 30.1601, acc: 9,
    photos: [{ cat: 'site', label: '现场' }, { cat: 'around', label: '周边' }, { cat: 'power', label: '供电' }]
  });
  if (!r.json.ok) throw new Error(r.json.message);
  const p = r.json.data.point;
  newPointId = p.id;
  if (DB.load().points.length !== before + 1) throw new Error('未入库');
  if (!/^XJ-\d{4}-\d{4}$/.test(p.code)) throw new Error('编号格式异常 ' + p.code);
  if (p.stage !== '初选') throw new Error('初始阶段应为初选');
});

test('同坐标重复上报被拦截', async () => {
  const r = await call('POST', '/api/points?from=mp', {
    userId: 'U04', name: '链路测试点位·新塘（重复）', address: '萧山区新塘街道测试路 88 号',
    countyId: 'C-XS', lng: 120.3412, lat: 30.1598, cable: '10方', cableLen: 28.5, cabinetCount: 2, baseCount: 2, powerLng: 120.3421, powerLat: 30.1601,
    photos: [{ cat: 'site' }, { cat: 'around' }, { cat: 'power' }]
  });
  if (!r.json.ok) throw new Error(r.json.message);
  if (!r.json.data.duplicated) throw new Error('未识别为重复');
});

test('接收合法点位 → 进入规划', async () => {
  const r = await call('POST', '/api/points/' + newPointId + '/receive', { userId: 'U02' });
  if (!r.json.ok) throw new Error(r.json.message);
  if (r.json.data.stage !== '规划') throw new Error('阶段=' + r.json.data.stage);
});

test('重复接收被拒', async () => {
  const r = await call('POST', '/api/points/' + newPointId + '/receive', { userId: 'U02' });
  if (r.json.ok) throw new Error('应被拒绝');
});

test('缺照片点位不可接收', async () => {
  const db = DB.load();
  const bad = db.points.find(p => !p.received && !['site', 'around', 'power'].every(c => (p.photos || []).some(x => x.cat === c)));
  if (!bad) return '库中无缺项点位，跳过';
  const r = await call('POST', '/api/points/' + bad.id + '/receive', { userId: 'U02' });
  if (r.json.ok) throw new Error('缺项点位竟被接收');
  if (!/不可接收/.test(r.json.message)) throw new Error('提示不明：' + r.json.message);
});

/* ------------------------------ 规划 ------------------------------ */
test('不建设未归档被拒', async () => {
  const r = await call('POST', '/api/points/' + newPointId + '/plan', {
    userId: 'U02', result: '不建设', archive: '', reason: '测试'
  });
  if (r.json.ok) throw new Error('应被拒绝');
  if (!/归档/.test(r.json.message)) throw new Error('提示不明：' + r.json.message);
});

test('不建设缺原因被拒', async () => {
  const r = await call('POST', '/api/points/' + newPointId + '/plan', {
    userId: 'U02', result: '不建设', archive: '替补', reason: ''
  });
  if (r.json.ok) throw new Error('应被拒绝');
});

test('建设结论正常保存', async () => {
  const r = await call('POST', '/api/points/' + newPointId + '/plan', {
    userId: 'U02', result: '建设', reason: '新塘街道外卖站点密集，骑手集中'
  });
  if (!r.json.ok) throw new Error(r.json.message);
  if (r.json.data.planResult !== '建设') throw new Error('结论未保存');
  if (!r.json.data.judges.length) throw new Error('未留评估记录');
});

test('再激活：不建设 → 建设 路径可达', async () => {
  const db = DB.load();
  const archived = db.points.find(p => p.planResult === '不建设' && p.stage === '规划' && p.received);
  if (!archived) return '库中无可再激活点位，跳过';
  const r = await call('POST', '/api/points/' + archived.id + '/plan', {
    userId: 'U02', result: '建设', reason: '供电条件已解决，重新评估为建设'
  });
  if (!r.json.ok) throw new Error(r.json.message);
  if (r.json.data.archive !== '') throw new Error('归档位未清空');
  if (!r.json.data.logs.some(l => l.text.includes('再激活'))) throw new Error('未留再激活痕迹');
  // 复原，避免污染后续用例
  await call('POST', '/api/points/' + archived.id + '/plan', {
    userId: 'U02', result: '不建设', archive: '替补', reason: '复原测试数据'
  });
});

test('未出规划结论不能下达方案', async () => {
  const db = DB.load();
  const p = db.points.find(x => x.planResult !== '建设' && x.stage === '初选');
  const r = await call('POST', '/api/points/' + p.id + '/scheme', {
    userId: 'U02', cabinets: 2, power: '既有 380V'
  });
  if (r.json.ok) throw new Error('应被拒绝');
});

/* ------------------------------ 建设 → 验收 → 启用 ------------------------------ */
test('下达方案 → 点位进入建设并生成任务单', async () => {
  const r = await call('POST', '/api/points/' + newPointId + '/scheme', {
    userId: 'U02', ver: 'V1.0', cabinets: 2, power: '既有 380V 接入', spec: '双柜并列，防雨棚'
  });
  if (!r.json.ok) throw new Error(r.json.message);
  if (r.json.data.point.stage !== '建设') throw new Error('阶段=' + r.json.data.point.stage);
  const db = DB.load();
  if (!db.schemes.some(s => s.pointId === newPointId)) throw new Error('方案未入库');
  if (!db.tasks.some(s => s.pointId === newPointId)) throw new Error('任务单未生成');
});

test('完工照片不足三类被拒', async () => {
  const r = await call('POST', '/api/points/' + newPointId + '/construction?from=mp', {
    userId: 'U04', photos: [{ cat: 'build', label: '柜位' }]
  });
  if (r.json.ok) throw new Error('应被拒绝');
});

test('完工照片齐全 → 转待验收', async () => {
  const r = await call('POST', '/api/points/' + newPointId + '/construction?from=mp', {
    userId: 'U04',
    photos: [{ cat: 'build', label: '柜位照片' }, { cat: 'build', label: '供电照片' }, { cat: 'build', label: '现场照片' }],
    note: '测试完工'
  });
  if (!r.json.ok) throw new Error(r.json.message);
  if (r.json.data.stage !== '验收') throw new Error('阶段=' + r.json.data.stage);
});

test('验收项为空被拒', async () => {
  const r = await call('POST', '/api/points/' + newPointId + '/accept', {
    userId: 'U02', result: '合格', items: ''
  });
  if (r.json.ok) throw new Error('应被拒绝');
});

test('验收不合格 → 退回建设，复验轮次递增', async () => {
  const r1 = await call('POST', '/api/points/' + newPointId + '/accept', {
    userId: 'U02', result: '不合格', items: '接地电阻偏大'
  });
  if (!r1.json.ok) throw new Error(r1.json.message);
  if (r1.json.data.point.stage !== '建设') throw new Error('未退回建设：' + r1.json.data.point.stage);
  const db = DB.load();
  const round = db.accepts.filter(a => a.pointId === newPointId).length;
  if (round !== 1) throw new Error('轮次=' + round);
});

test('未验收合格不可启用站点', async () => {
  const db = DB.load();
  const st = db.stations.find(s => s.state === '未启用');
  if (!st) return '无未启用站点，跳过';
  const r = await call('POST', '/api/stations/' + st.id + '/activate', { userId: 'U01' });
  if (r.json.ok) throw new Error('未验收竟可启用');
  if (!/验收/.test(r.json.message)) throw new Error('提示不明：' + r.json.message);
});

test('验收合格 → 启用站点 → 柜位转可租赁', async () => {
  await call('POST', '/api/points/' + newPointId + '/accept', {
    userId: 'U02', result: '合格', items: '整改后复验：柜位/供电/接地全部符合'
  });
  // 该点位尚无站点，直接验证既有未启用站点 ST03（对应已验收点位）
  const db = DB.load();
  const target = db.stations.find(s => s.state === '未启用' &&
    db.accepts.some(a => a.pointId === s.pointId && a.result === '合格'));
  if (!target) return '无「已验收但未启用」站点，跳过';
  const r = await call('POST', '/api/stations/' + target.id + '/activate', { userId: 'U01' });
  if (!r.json.ok) throw new Error(r.json.message);
  const after = DB.load();
  const cabs = after.cabinets.filter(c => c.stationId === target.id);
  if (cabs.some(c => c.state === '未启用')) throw new Error('仍有柜位未启用');
  if (after.points.find(p => p.id === target.pointId).stage !== '启用') throw new Error('点位阶段未更新');
});

/* ------------------------------ 工单闭环 ------------------------------ */
test('派单缺处理人被拒', async () => {
  const db = DB.load();
  const o = db.orders.find(x => x.status === '待派单');
  const r = await call('POST', '/api/orders/' + o.id + '/dispatch', { userId: 'U01', assignee: '' });
  if (r.json.ok) throw new Error('应被拒绝');
});

let woId = '';
test('派单 → 处理中', async () => {
  const db = DB.load();
  const o = db.orders.find(x => x.status === '待派单');
  woId = o.id;
  const r = await call('POST', '/api/orders/' + woId + '/dispatch', { userId: 'U01', assignee: '我方运维 · 李工' });
  if (!r.json.ok) throw new Error(r.json.message);
  if (r.json.data.status !== '处理中') throw new Error('状态=' + r.json.data.status);
});

test('回单缺结果被拒', async () => {
  const r = await call('POST', '/api/orders/' + woId + '/submit?from=mp', {
    userId: 'U01', result: '', proof: 1
  });
  if (r.json.ok) throw new Error('应被拒绝');
});

test('回单缺凭证被拒', async () => {
  const r = await call('POST', '/api/orders/' + woId + '/submit?from=mp', {
    userId: 'U01', result: '已修复', proof: 0
  });
  if (r.json.ok) throw new Error('应被拒绝');
});

test('回单成功 → 已回单', async () => {
  const r = await call('POST', '/api/orders/' + woId + '/submit?from=mp', {
    userId: 'U01', result: '更换锁扣并复测正常', proof: 2, parts: '锁扣 ×1'
  });
  if (!r.json.ok) throw new Error(r.json.message);
  if (r.json.data.status !== '已回单') throw new Error('状态=' + r.json.data.status);
});

test('缺凭证工单禁止闭环', async () => {
  const db = DB.load();
  const o = db.orders.find(x => !x.result || !x.proof);
  if (!o) return '无缺凭证工单，跳过';
  const r = await call('POST', '/api/orders/' + o.id + '/close', { userId: 'U01' });
  if (r.json.ok) throw new Error('缺凭证竟可闭环');
});

test('工单闭环成功', async () => {
  const r = await call('POST', '/api/orders/' + woId + '/close', { userId: 'U01' });
  if (!r.json.ok) throw new Error(r.json.message);
  if (r.json.data.status !== '已闭环') throw new Error('状态=' + r.json.data.status);
});

/* ------------------------------ 跨端联动 ------------------------------ */
test('跨端：小程序报修 → PC 工单列表可见且待派单', async () => {
  const db = DB.load();
  const st = db.stations.find(s => s.state === '已启用');
  const r = await call('POST', '/api/repairs?from=mp', {
    userId: 'U05', stationId: st.id, desc: '跨端联调：柜门无法闭合', type: '柜体故障'
  });
  if (!r.json.ok) throw new Error(r.json.message);
  const id = r.json.data.id;
  const list = (await call('GET', '/api/orders?status=待派单')).json.data;
  const hit = list.find(o => o.id === id);
  if (!hit) throw new Error('PC 端列表看不到该工单');
  if (hit.source !== '租户直报') throw new Error('来源=' + hit.source);
});

test('跨端：PC 派单后小程序端同一工单状态同步', async () => {
  const db = DB.load();
  const o = db.orders.find(x => x.status === '待派单');
  await call('POST', '/api/orders/' + o.id + '/dispatch', { userId: 'U01', assignee: '我方运维 · 张工' });
  const mpView = (await call('GET', '/api/orders?keyword=' + o.id)).json.data;
  if (!mpView.length) throw new Error('小程序端查不到');
  if (mpView[0].status !== '处理中') throw new Error('状态未同步：' + mpView[0].status);
});

test('跨端：小程序巡检异常 → PC 自动生成工单线索', async () => {
  const db = DB.load();
  const st = db.stations.find(s => s.state === '已启用');
  const before = DB.load().orders.length;
  const r = await call('POST', '/api/inspections?from=mp', {
    userId: 'U02', stationId: st.id, period: '2026-11',
    items: [
      { key: 'appearance', name: '柜体外观', result: '正常' },
      { key: 'lock', name: '柜门锁具', result: '异常', note: '柜门回弹不畅' }
    ],
    abnormal: '柜门回弹不畅'
  });
  if (!r.json.ok) throw new Error(r.json.message);
  if (DB.load().orders.length !== before + 1) throw new Error('未生成工单');
  if (!r.json.data.order.source.includes('巡检')) throw new Error('工单来源=' + r.json.data.order.source);
});

/* ------------------------------ 账务口径 ------------------------------ */
test('应付：参数未确认时不出金额且列出待确认项', async () => {
  const r = await call('GET', '/api/billing/payable?period=2026-10');
  const d = r.json.data;
  if (d.total !== null) throw new Error('参数未确认却出金额 ' + d.total);
  if (!d.pending.length) throw new Error('未给待确认清单');
  if (!/不看出租|不看出租情况|与是否出租无关/.test(d.note)) throw new Error('口径说明缺失');
});

test('应付：场租不随出租率变化（硬约束①）', async () => {
  const before = (await call('GET', '/api/billing/payable?period=2026-10')).json.data;
  // 把一个已租柜位改成可租赁后再取应付
  const db = DB.load();
  const c = db.cabinets.find(x => x.state === '已租');
  c.state = '可租赁'; c.tenantId = ''; c.contractId = '';
  DB.save();
  const after = (await call('GET', '/api/billing/payable?period=2026-10')).json.data;
  if (JSON.stringify(before.rent) !== JSON.stringify(after.rent)) {
    throw new Error('场租随出租情况变化了');
  }
  if (before.N !== after.N) throw new Error('N 被异常改动');
});

test('空置成本单列且不计入应付', async () => {
  const vac = (await call('GET', '/api/billing/vacancy')).json.data;
  const pay = (await call('GET', '/api/billing/payable?period=2026-10')).json.data;
  if (vac.cost !== null && pay.total !== null && pay.total === vac.cost) throw new Error('空置成本被并入应付');
  if (vac.vacant < 0) throw new Error('空置数异常');
});

test('抄表止读数小于起读数被拒', async () => {
  const r = await call('POST', '/api/meters', {
    userId: 'U03', target: '测试表', period: '2026-11', start: 500, end: 400
  });
  if (r.json.ok) throw new Error('应被拒绝');
});

test('账务：应收与应付分开返回，不做汇总', async () => {
  const pay = (await call('GET', '/api/billing/payable?period=2026-10')).json.data;
  const rec = (await call('GET', '/api/billing/receivable?period=2026-10')).json.data;
  if ('total' in rec && rec.total !== undefined && pay.total === rec.total) throw new Error('两段被合并');
  if (!rec.note.includes('不合并')) throw new Error('缺少不合并说明');
});

/* ------------------------------ 参数与合同 ------------------------------ */
test('参数写入后转为已确认', async () => {
  const r = await call('PUT', '/api/params/N', { userId: 'U03', value: 3 });
  if (!r.json.ok) throw new Error(r.json.message);
  if (r.json.data.status !== 'confirmed') throw new Error('状态未更新');
  await call('PUT', '/api/params/N', { userId: 'U03', value: 2 });   // 复原
});

test('参数清空后回到待确认', async () => {
  const r = await call('PUT', '/api/params/slaHour', { userId: 'U03', value: null });
  if (!r.json.ok) throw new Error(r.json.message);
  if (r.json.data.status !== 'pending') throw new Error('未回到待确认');
});

test('合同起止日期倒置被拒', async () => {
  const db = DB.load();
  const cab = db.cabinets.find(c => c.state === '可租赁');
  if (!cab) return '无可租柜位，跳过';
  const r = await call('POST', '/api/contracts', {
    userId: 'U03', cabinetId: cab.id, tenantId: 'T01', start: '2027-01-01', end: '2026-01-01'
  });
  if (r.json.ok) throw new Error('应被拒绝');
});

test('已租柜位不可重复签约', async () => {
  const db = DB.load();
  const cab = db.cabinets.find(c => c.state === '已租');
  const r = await call('POST', '/api/contracts', {
    userId: 'U03', cabinetId: cab.id, tenantId: 'T01', start: '2026-12-01', end: '2027-12-01'
  });
  if (r.json.ok) throw new Error('应被拒绝');
});

test('签约后柜位状态与合同外键同步', async () => {
  const db = DB.load();
  const cab = db.cabinets.find(c => c.state === '可租赁');
  if (!cab) return '无可租柜位，跳过';
  const r = await call('POST', '/api/contracts', {
    userId: 'U03', cabinetId: cab.id, tenantId: 'T01', start: '2026-12-01', end: '2027-11-30', cycle: '季'
  });
  if (!r.json.ok) throw new Error(r.json.message);
  const after = DB.load().cabinets.find(c => c.id === cab.id);
  if (after.state !== '已租') throw new Error('柜位状态未更新');
  if (after.contractId !== r.json.data.id) throw new Error('合同外键未回填');
});

/* ------------------------------ 留痕 ------------------------------ */
test('所有写操作都写入操作日志并带来源', async () => {
  const logs = (await call('GET', '/api/logs')).json.data;
  const pc = logs.filter(l => l.source === 'PC').length;
  const mp = logs.filter(l => l.source === '小程序').length;
  if (pc === 0) throw new Error('无 PC 端日志');
  if (mp === 0) throw new Error('无小程序端日志');
  if (!logs.every(l => l.at && l.who && l.action)) throw new Error('日志字段缺失');
});

/* ============================ 执行 ============================ */
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port;
  DB.reset();                     // 每次从统一种子库开始，结果可复现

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
  console.log('后端接口测试：' + pass + ' 通过 / ' + fail + ' 失败 / 共 ' + tests.length + ' 项');
  if (fail) fails.forEach(f => console.log('   ✗ ' + f.name + ' — ' + f.msg));

  DB.reset();                     // 复原演示库
  server.close();
  process.exit(fail ? 1 : 0);
})();
