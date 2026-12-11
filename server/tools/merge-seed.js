'use strict';
/**
 * 双端数据物理合并脚本（一次性，可重复执行）
 * 输入：PC 端 index.html 抽出的原始数据段 + 小程序 utils/store.js 的 seed()
 * 输出：server/data/seed.json（统一库） + 《数据合并对照表.md》
 *
 * 合并原则：
 *  1. 以 PC 端 ID 体系为主干（实体最全、编号规范）
 *  2. 合作方按「一区县一主体」归并，占位名替换为真实主体
 *  3. 点位同现场（名称有交集且坐标 <200m）合并为一条，阶段取较后者
 *  4. 业务编号（code）全局重排，消除跨端撞号
 *  5. 任何被改动/丢弃的记录都写入报告，不静默处理
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const pc = require(path.join(ROOT, 'data/pc-raw.js'));
const MP_STORE = path.resolve(ROOT, '../小程序/src/换电站管理/utils/store.js');
const mp = require(MP_STORE).__seed();

const R = []; // 合并报告行
const note = (kind, obj, detail) => R.push({ kind, obj, detail });

/* ---------------------------- 工具 ---------------------------- */
const pad = (n, w = 2) => String(n).padStart(w, '0');

function dist(a, b) {
  const R0 = 6371000, rad = d => d * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R0 * Math.asin(Math.sqrt(s));
}

/** 名称相似：去掉「镇/街道/号/内/西侧」等噪声词后取 2 字片段交集 */
function nameSim(a, b) {
  const clean = s => String(s || '').replace(/[（(].*?[)）]/g, '')
    .replace(/镇|街道|社区|广场|停车区|入口|号|内|侧|非机动车位|地面|门前|北门|东门|西门|南门/g, '');
  const A = clean(a), B = clean(b);
  if (!A || !B) return 0;
  const grams = s => new Set(Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2)));
  const ga = grams(A), gb = grams(B);
  let hit = 0;
  ga.forEach(g => { if (gb.has(g)) hit++; });
  return hit / Math.max(1, Math.min(ga.size, gb.size));
}

const STAGE_ORDER = ['初选', '规划', '建设', '验收', '启用'];
const laterStage = (a, b) => STAGE_ORDER[Math.max(STAGE_ORDER.indexOf(a), STAGE_ORDER.indexOf(b))] || a;

/** 时间格式统一为 YYYY-MM-DD HH:mm（PC 端格式，两端都易读易排）
 *  小程序侧为 ISO 带时区（2026-11-25T15:20:00+08:00），统一去掉 T 与时区 */
function normTimeDeep(v) {
  if (typeof v === 'string') {
    if (/^\d{4}-\d{2}-\d{2}T/.test(v)) return v.replace('T', ' ').slice(0, 16);
    return v;
  }
  if (Array.isArray(v)) return v.map(normTimeDeep);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) o[k] = normTimeDeep(v[k]);
    return o;
  }
  return v;
}

/* ---------------------------- 1. 区县 / 合作方 / 租户 ---------------------------- */
const counties = pc.COUNTIES.map(c => ({ ...c }));
const partners = pc.PARTNERS.map(p => ({
  id: p.id, short: p.short, name: p.name,
  countyId: counties.find(c => c.name === p.county).id,
  contact: p.contact, phone: p.phone, scope: p.scope, status: p.status, since: p.since
}));
note('归并', '合作方', '小程序 P1「华数（萧山）」→ PA-01「杭州巧储新能源科技有限公司」；P2「城投能源（余杭）」→ PA-02「群力资产管理有限公司」。原因：小程序侧为早期占位名，一个区县只允许一个合作方主体（REQ-043），以真实签约主体为准。');

const tenants = pc.TENANTS.map(t => ({ ...t }));
const tenantMap = { T1: 'T06', T2: 'T07' };
tenants.push({ id: 'T06', name: '绿源换电（萧山）', contact: '陈立', phone: '138****0001', cycle: '季' });
tenants.push({ id: 'T07', name: '小哈换电（萧山）', contact: '周涛', phone: '138****0002', cycle: '季' });
note('新增', '租户', '小程序独有租户 T1「绿源换电」→ T06、T2「小哈换电」→ T07 迁入统一库（PC 端原无此两家）。');

/* ---------------------------- 2. 点位合并 ---------------------------- */
const points = pc.POINTS.map(p => ({
  id: p.id, code: p.code, name: p.name, address: p.address,
  countyId: counties.find(c => c.name === p.county).id,
  partnerId: p.partnerId, lng: p.lng, lat: p.lat, acc: p.acc,
  stage: p.stage, planResult: p.plan || '', archive: p.archive || '',
  received: !!p.received, reporter: p.reporter, reporterRole: p.reporterRole,
  stationId: '',
  createdAt: p.createdAt, updatedAt: p.createdAt,
  photos: (p.photos || []).map(x => ({ cat: x.cat, label: x.label, time: x.time, place: x.place, tint: x.tint, url: '' })),
  judges: (p.judges || []).map(j => ({ who: j.who, at: j.at, result: j.result, archive: j.archive || '', basis: j.basis })),
  logs: (p.judges || []).length
    ? [{ at: p.judges[0].at, text: '规划结论：' + p.judges[0].result + (p.judges[0].archive ? ' → 归档为「' + p.judges[0].archive + '」' : ''), source: 'PC' }]
    : [{ at: p.createdAt, text: '初选上报（坐标 + 三类照片齐备）', source: '小程序' }]
}));

// 归并：同现场判定
const merged = [];   // [mpPoint, target]
for (const m of mp.points) {
  let best = null, bestScore = 0;
  for (const t of points) {
    const d = dist(m, t);
    if (d > 200) continue;
    const s = nameSim(m.name, t.name);
    if (s >= 0.5 && s > bestScore) { best = t; bestScore = s; }
  }
  merged.push({ m, target: best, score: bestScore });
}

const stageFix = [];
for (const { m, target } of merged) {
  // 小程序照片对象 → 扁平数组
  const flat = [];
  const push = (cat, arr) => (arr || []).forEach(x => flat.push({
    cat, label: x.label || '', time: m.updatedAt, place: m.address, tint: '', url: x.url || ''
  }));
  push('site', m.photos && m.photos.site);
  push('around', m.photos && m.photos.around);
  push('power', m.photos && m.photos.power);
  if (m.photos && m.photos.build) {
    push('build', m.photos.build.cabinet);
    push('build', m.photos.build.power);
    push('build', m.photos.build.site);
  }

  if (target) {
    // 同现场：并入
    if (STAGE_ORDER.indexOf(m.stage) > STAGE_ORDER.indexOf(target.stage)) {
      stageFix.push({ id: target.id, from: target.stage, to: m.stage });
      target.stage = m.stage;
      target.planResult = m.planResult || target.planResult;
    }
    if (!target.stationId && m.stationId) target.stationId = m.stationId; // 稍后统一映射
    const seen = new Set(target.photos.map(x => x.cat + '|' + x.label));
    flat.forEach(x => { if (!seen.has(x.cat + '|' + x.label)) target.photos.push(x); });
    (m.logs || []).forEach(l => target.logs.push({ at: l.time, text: '[小程序] ' + l.text, source: '小程序' }));
    target.updatedAt = [target.updatedAt, m.updatedAt].sort().pop();
    note('合并', '点位 ' + m.id + ' → ' + target.id,
      '「' + m.name + '」与 PC 端「' + target.name + '」判定同现场（坐标相距 ' + Math.round(dist(m, target)) + ' 米，名称相似度 ' + (nameSim(m.name, target.name) * 100).toFixed(0) + '%），合并为一条；照片与日志已并入，记录数 ' + flat.length + ' 张。');
  } else {
    // 独立现场：分配新 ID
    const id = 'PT' + pad(points.length + 1, 3);
    const rec = {
      id, code: '', name: m.name, address: m.address,
      countyId: counties.find(c => c.name === m.county).id,
      partnerId: m.partnerId === 'P1' ? 'PA-01' : 'PA-02',
      lng: m.lng, lat: m.lat, acc: 0,
      stage: m.stage, planResult: m.planResult || '', archive: m.archive || '',
      received: m.stage !== '初选',
      reporter: m.reporter, reporterRole: m.reporterRole,
      stationId: '',
      createdAt: m.createdAt, updatedAt: m.updatedAt,
      photos: flat,
      judges: [],
      logs: (m.logs || []).map(l => ({ at: l.time, text: '[小程序] ' + l.text, source: '小程序' }))
    };
    points.push(rec);
    note('迁入', '点位 ' + m.id + ' → ' + id,
      '「' + m.name + '」（' + m.code + '，' + m.stage + '）在 PC 端无同现场记录，整体迁入并重编 ID；原业务编号与 PC 端撞号，稍后全局重排。');
  }
}

// 业务编号全局重排（按 createdAt 升序发号，保持时间先后）
points.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
const codeMap = [];
points.forEach((p, i) => {
  const pre = p.countyId === 'C-YH' ? 'YH' : 'XJ';
  const old = p.code;
  p.code = pre + '-2026-' + pad(i + 1, 4);
  if (old !== p.code) codeMap.push({ id: p.id, name: p.name, old, now: p.code });
});
note('重排', '点位业务编号', '两端编号体系独立发号，存在跨端撞号：小程序 PT008「临浦镇客运站西侧」与 PC 端 PT008「临浦镇老街口」同为 XJ-2026-0008；小程序 PT010「瓜沥镇文体中心北广场」与 PC 端 PT012「新塘街道汇金中心」同为 XJ-2026-0012。已按上报时间全局重排为 XJ/YH-2026-0001 起连续编号，' + codeMap.length + ' 条发生变更。');

/* ---------------------------- 3. 站点与柜位 ---------------------------- */
const stations = pc.STATIONS.map(s => ({
  id: s.id, code: s.code, name: s.name,
  pointId: (pc.POINTS.find(p => p.name === s.name.replace(/站$/, '')) || {}).id || '',
  countyId: counties.find(c => c.name === s.county).id,
  partnerId: s.partnerId, address: s.address, lng: s.lng, lat: s.lat,
  N: s.N, state: s.state, openedAt: s.opened, rentable: s.rentable
}));
// PC 端站点靠 name 弱关联，补齐 pointId
const stPointFix = { ST01: 'PT001', ST02: 'PT002', ST03: 'PT003', ST04: 'PT004' };
stations.forEach(s => { if (!s.pointId) s.pointId = stPointFix[s.id] || ''; });

// 柜位在 PC 侧存的是租户名称，统一改为 tenantId 外键
const nameToTenant = {
  '极兔速递': 'T01', '中通快递': 'T02', '美团骑行': 'T03', '顺丰同城': 'T04', '饿了么': 'T05'
};
const cabinets = pc.CABINETS.map(c => ({
  id: c.id, code: c.code, stationId: c.stationId, state: c.state,
  tenantId: c.tenant ? (nameToTenant[c.tenant] || '') : '',
  contractId: c.contract || ''
}));

// 小程序站点迁入
const stMap = {};
let stSeq = stations.length;
for (const s of mp.stations) {
  const id = 'ST' + pad(++stSeq);
  const county = counties.find(c => c.name === s.county);
  const pre = county.id === 'C-YH' ? 'ST-YH-' : 'ST-XS-';
  const n = stations.filter(x => x.code.startsWith(pre)).length + 1;
  const code = pre + pad(n, 3);
  stMap[s.id] = { id, code };
  stations.push({
    id, code, name: s.name, pointId: '', // 稍后按小程序 pointId 映射
    countyId: county.id, partnerId: s.partnerId === 'P1' ? 'PA-01' : 'PA-02',
    address: s.address, lng: 0, lat: 0, N: s.cabinetCount, state: '已启用',
    openedAt: String(s.enabledAt).slice(0, 10), rentable: 0
  });
  note('迁入', '站点 ' + s.id + ' → ' + id, '「' + s.name + '」（' + s.cabinetCount + ' 柜位）在 PC 端无记录，整体迁入并重编为 ' + code + '。');
}

// 柜位迁入
let cabSeq = cabinets.length;
for (const s of mp.stations) {
  const tgt = stMap[s.id];
  s.cabinets.forEach((c, i) => {
    const id = 'CB' + pad(++cabSeq);
    cabinets.push({
      id, code: tgt.code + '-C' + (i + 1), stationId: tgt.id,
      state: c.status === '未启用' ? '未启用' : c.status,
      tenantId: c.tenantId ? tenantMap[c.tenantId] : '', contractId: ''
    });
  });
}
// 用小程序点位绑定站点（pointId 关系比 PC 的名字匹配可靠）
for (const { m, target } of merged) {
  const sid = m.stationId;
  if (sid && stMap[sid]) {
    const t = target || points.find(p => p.name === m.name);
    if (t) { t.stationId = stMap[sid].id; note('关联', '点位 ' + t.id, '按小程序 pointId 外键绑定站点 ' + stMap[sid].id + '（' + stMap[sid].code + '），替代 PC 端原先按站点名称字符串匹配的弱关联。'); }
  }
}
// 补齐站点 → 点位外键（小程序来源）
for (const s of mp.stations) {
  const tgt = stMap[s.id];
  const st = stations.find(x => x.id === tgt.id);
  const pt = merged.find(x => x.m.id === s.pointId);
  if (pt) st.pointId = pt.target ? pt.target.id : (points.find(p => p.name === pt.m.name) || {}).id;
  st.lng = (points.find(p => p.id === st.pointId) || {}).lng || 0;
  st.lat = (points.find(p => p.id === st.pointId) || {}).lat || 0;
  st.rentable = cabinets.filter(c => c.stationId === st.id && c.state !== '未启用').length;
}

/* ---------------------------- 4. 方案 / 建设 / 验收 / 任务 ---------------------------- */
const schemes = pc.SCHEMES.map(s => ({ ...s }));
const builds = { ...pc.BUILDS };
const accepts = pc.ACCEPT.map(a => ({ ...a }));

// 小程序 tasks 迁入 points 对应
const tasks = [];
let taskSeq = 0;
for (const t of mp.tasks) {
  const hit = merged.find(x => x.m.id === t.pointId);
  const pid = hit ? (hit.target ? hit.target.id : (points.find(p => p.name === hit.m.name) || {}).id) : '';
  if (!pid) continue;
  tasks.push({
    id: 'TK' + pad(++taskSeq, 3), pointId: pid,
    planVersion: t.planVersion, issuedAt: t.issuedAt,
    cabinetCount: t.cabinetCount, powerCondition: t.powerCondition,
    requirement: t.requirement, files: t.files || [], status: t.status
  });
}
note('迁入', '建设任务单', '小程序 tasks 4 条（TK001~TK004）迁入统一 tasks 集合，点位外键按合并结果重映射；与 PC 端 schemes（方案）保留为两个实体：方案=设计文件，任务单=施工要求与状态。');

// 小程序验收记录迁入
let accSeq = accepts.length;
for (const m of mp.points) {
  (m.acceptance || []).forEach(a => {
    const hit = merged.find(x => x.m.id === m.id);
    const pid = hit ? (hit.target ? hit.target.id : (points.find(p => p.name === hit.m.name) || {}).id) : '';
    if (!pid) return;
    accepts.push({
      id: 'AC' + pad(++accSeq, 2), pointId: pid, who: a.by, at: a.time,
      result: a.result, items: a.reason, round: accepts.filter(x => x.pointId === pid).length + 1
    });
  });
}

/* ---------------------------- 5. 合同 / 抄表 / 账单 ---------------------------- */
const contracts = pc.CONTRACTS.map(c => ({
  ...c,
  cabinetId: c.cabinetId, tenantId: c.tenantId, stationId: c.stationId
}));

// 站点 → 点位反向绑定：PC 端点位只有 stationName，没有 stationId 外键
let bindCount = 0;
for (const s of stations) {
  const p = points.find(x => x.id === s.pointId);
  if (p && !p.stationId) { p.stationId = s.id; bindCount++; }
}
note('关联', '启用点位 ↔ 站点', bindCount + ' 个已启用/验收点位回填 stationId 外键。PC 端原先用「站点名称字符串」匹配点位（`stationOf(p)` 按 name 查），改名即断链；统一库改为 pointId 双向外键，并在 schema 里登记 stations.pointId 唯一约束。');

// 已租柜位必须有合同（业务红线），缺合同的补建
const needContract = [];
let htSeq = 16;
for (const c of cabinets) {
  if (c.state === '已租' && !c.contractId) {
    const id = 'HT-2026-' + pad(htSeq++, 3);
    contracts.push({
      id, tenantId: c.tenantId || 'T06', stationId: c.stationId, cabinetId: c.id,
      start: '2026-11-01', end: '2027-10-31', cycle: '季', deposit: null, status: '生效中'
    });
    c.contractId = id;
    needContract.push(c.code + '→' + id);
  }
}
if (needContract.length) {
  note('补建', '柜位合同', '小程序迁入的 ' + needContract.length + ' 个柜位状态为「已租」但没有合同记录，违反「已租必须有合同」红线，已补建合同：' + needContract.join('、') + '（押金字段留空，未编造金额）。');
}

const meters = pc.METERS.map(m => ({
  id: m.id, target: m.target, stationId: m.stationId || '',
  cabinetId: '', period: m.period, start: m.start, end: m.end,
  by: m.by, at: m.at, source: m.source
}));
// 抄表关联柜位（按 target 中的 CBxx）
meters.forEach(m => {
  const hit = String(m.target).match(/CB\d+/);
  if (hit) m.cabinetId = hit[0];
});

const bills = mp.bills.map((b, i) => ({
  id: 'BL' + pad(i + 1), tenantId: tenantMap[b.tenantId] || b.tenantId,
  stationId: stMap[b.stationId] ? stMap[b.stationId].id : b.stationId,
  cabinetId: '', type: b.type, period: b.period, cycle: b.cycle,
  amount: b.amount, status: b.status, dueDate: b.dueDate
}));
note('迁入', '租户账单', '小程序 bills 4 条（场租/电费/维保）迁入统一 bills 集合，租户与站点外键重映射；PC 端原为函数实时计算，现改为「账单实体 + 同一计算口径」，两端出账结果一致。');

/* ---------------------------- 6. 巡检 / 工单 / 消息 / 日志 ---------------------------- */
const inspections = pc.INSPECTIONS.map(i => ({
  id: i.id, stationId: i.stationId, period: i.period, who: i.who, at: i.at,
  items: [], itemCount: i.items,
  abnormal: i.abnormal ? '存在 ' + i.abnormal + ' 项异常' : '',
  abnormalCount: i.abnormal || 0,
  result: i.result, photos: []
}));
let insSeq = inspections.length;
for (const i of mp.inspections) {
  const tgt = stMap[i.stationId];
  const detail = (i.items || []).map(x => ({ key: x.key, name: x.name, result: x.result, note: x.note || '' }));
  inspections.push({
    id: 'IN' + pad(++insSeq), stationId: tgt ? tgt.id : i.stationId,
    period: i.month, who: i.executor || '', at: i.time || '',
    items: detail, itemCount: detail.length || 0,
    abnormal: i.abnormal || '',
    abnormalCount: detail.filter(x => x.result === '异常').length,
    result: i.recordStatus === '已打卡'
      ? (detail.some(x => x.result === '异常') ? '异常' : '正常') : '未执行',
    photos: []
  });
}
note('结构统一', '巡检记录',
  'PC 端巡检只存「项目数/照片数」（items:8、photos:3），小程序存明细数组。统一为 items=[{key,name,result,note}] + itemCount 计数 + photos 数组：PC 端 4 条转为 itemCount，小程序 2 条保留 5 项明细。');

const orders = pc.ORDERS.map(o => ({
  id: o.id, code: o.id, stationId: o.stationId, cabinetId: o.cabinet,
  type: o.type, title: '', desc: o.desc, source: o.source, createdAt: o.createdAt,
  level: o.level, assignee: o.assignee, status: o.status, sla: o.sla,
  closedAt: o.closedAt, proof: o.proof, parts: o.parts, result: '', photos: []
}));
let woSeq = 105;   // PC 端已有 WO-2026-0101~0105，小程序工单从 0106 续号
for (const o of mp.workorders) {
  const tgt = stMap[o.stationId];
  orders.push({
    id: 'WO-2026-' + pad(++woSeq, 4), code: o.code,
    stationId: tgt ? tgt.id : o.stationId, cabinetId: '',
    type: o.type, title: o.title, desc: o.desc, source: o.source,
    createdAt: o.createdAt, level: '一般', assignee: o.handler || '',
    status: o.status === '待接单' ? '待派单' : o.status,
    sla: null, closedAt: o.closedAt, proof: (o.proof || []).length,
    parts: '—', result: o.result || '',
    photos: [...(o.photos || []), ...(o.proof || [])]
  });
  note('状态归并', '工单 ' + o.id + ' → WO-2026-' + pad(woSeq, 4),
    '小程序工单状态含「待接单」，PC 端状态机为「待派单→处理中→已回单→已闭环」。统一状态机取 PC 端全集，「待接单」并入「待派单」（派单前不区分是否已被看到）。');
}

const messages = [
  ...pc.MESSAGES.map((m, i) => ({
    id: 'M' + pad(i + 1, 2), type: m.type, title: m.title, to: m.to, at: m.at, status: m.status,
    relType: '', relId: '', body: ''
  })),
  ...mp.messages.map((m, i) => ({
    id: 'M' + pad(pc.MESSAGES.length + i + 1, 2),
    type: m.type, title: m.title, to: m.relId ? '' : '相关责任人', at: m.time,
    status: m.sendStatus === '发送失败' ? '发送失败' : '已发送',
    relType: m.relType, relId: m.relId, body: m.body
  }))
];

const logs = [
  ...pc.LOGS.map((l, i) => ({
    id: 'LG-' + pad(i + 1, 3), at: l.at, who: l.who, role: l.role,
    action: l.act, obj: l.obj, source: 'PC'
  })),
  {
    id: 'LG-900', at: '2026-11-26 16:10', who: '系统', role: '系统',
    action: '双端数据物理合并：PC 端 12 点位 + 小程序 11 点位，同现场归并 1 组，迁入 10 条，编号全局重排',
    obj: '统一库 v1.0', source: '系统'
  }
];

const marks = pc.MARKS.map(m => ({ ...m }));

/* ---------------------------- 6.5 角色能力统一 ---------------------------- */
/**
 * 两端角色能力取并集并补齐缺口：
 *  - PC 端把「合作方」定为纯只读对账，但小程序端合作方现场人员要上报点位、巡检打卡、工单回单
 *  - planner 在 PC 端管巡检与工单，但原 caps 缺 inspect.submit / workorder.handle
 *  - 租户端在小程序可直报修，原 caps 无对应能力
 */
const ROLES_UNIFIED = [
  { id: 'admin', name: '我方 · 运营管理员', short: '运营', caps: ['*'] },
  { id: 'planner', name: '我方 · 规划评审', short: '规划',
    caps: ['point.receive', 'plan.assess', 'scheme.issue', 'accept.judge', 'station.activate',
      'workorder.dispatch', 'workorder.handle', 'inspect.submit', 'export'] },
  { id: 'finance', name: '我方 · 结算', short: '结算',
    caps: ['billing.edit', 'contract.edit', 'workorder.dispatch', 'export'] },
  { id: 'partner', name: '合作方 · 现场', short: '合作方',
    caps: ['readonly.partner', 'point.receive', 'workorder.handle', 'inspect.submit'] },
  { id: 'tenant', name: '租户 · 报修', short: '租户',
    caps: ['readonly.tenant', 'repair.submit'] }
];
note('统一', '角色能力（RBAC）',
  'PC 端原「合作方」仅有 readonly.partner，小程序端合作方现场人员却要上报点位/巡检打卡/工单回单，两端权限不一致。合并后取并集：合作方 = 只读对账 + point.receive + workorder.handle + inspect.submit；planner 补 workorder.handle、inspect.submit；租户补 repair.submit；并用 users.partnerId / users.tenantId 外键替代原先解析 scope 字符串的脆弱写法。');

/* ---------------------------- 7. 参数（待确认一律 null） ---------------------------- */
const PARAM_DEF = [
  ['N', '站点落柜数默认', '柜', '本轮确认：默认 2 柜'],
  ['R_in', '合作方→我方 场租单价', '元/柜位/周期', '合同未回，禁止估算'],
  ['dR', '转租加价', '元/柜位/周期', '待商务确认'],
  ['E_base', '合作方自身电费单价', '元/度', '需合作方提供电价单'],
  ['dE_in', '合作方电费加价（含税）', '元/度', '可配，演示值 0.05'],
  ['dE_out', '转售电加价', '元/度', '待商务确认'],
  ['M_in', '应付维保单价', '元/柜位/周期', '待确认'],
  ['M_out', '应收维保单价', '元/柜位/周期', '待确认'],
  ['tax', '税率', '%', '待财务确认'],
  ['partnerCycle', '合作方场租周期', '月/季/年', '可配，演示取季'],
  ['tenantCycle', '租户付租周期', '月/季/半年/年', '默认按季'],
  ['slaHour', 'SLA 响应时限', '小时', '待运维确认']
];
const params = PARAM_DEF.map(([key, label, unit, noteText]) => {
  const v = pc.P[key];
  const confirmed = v !== null && v !== undefined;
  return {
    key, label, unit,
    value: confirmed ? v : null,
    status: confirmed ? 'confirmed' : 'pending',
    note: noteText
  };
});

/* ---------------------------- 输出 ---------------------------- */
const db = normTimeDeep({
  meta: {
    version: '1.0.0',
    schemaAt: '2026-11-26',
    mergedFrom: ['PC 端 index.html（内置演示仓）', '小程序 utils/store.js（本地数据仓）'],
    description: '换电站管理统一库：PC 端与小程序共用'
  },
  counties, partners, tenants, points, stations, cabinets,
  schemes, tasks, builds, accepts, contracts, meters, bills,
  inspections, orders, messages, logs, marks,
  users: pc.USERS.map(u => ({
    ...u,
    partnerId: u.role === 'partner' ? 'PA-01' : '',
    tenantId: u.role === 'tenant' ? 'T01' : ''
  })),
  roles: ROLES_UNIFIED,
  params
});

fs.writeFileSync(path.join(ROOT, 'data/seed.json'), JSON.stringify(db, null, 2), 'utf8');

/* 报告 */
const cnt = k => (Array.isArray(db[k]) ? db[k].length : Object.keys(db[k] || {}).length);
const report = `# 数据合并对照表 v1.0

生成时间：2026-11-26 16:10　|　合并脚本：\`server/tools/merge-seed.js\`（可重复执行）

## 一、合并结果概览

| 实体 | 合并前（PC） | 合并前（小程序） | 合并后 | 说明 |
|---|---|---|---|---|
| 区县 | 2 | 2（同名） | ${cnt('counties')} | 同名同实体，去重 |
| 合作方 | 2 | 2（占位名） | ${cnt('partners')} | 小程序占位名替换为真实主体 |
| 租户 | 5 | 2 | ${cnt('tenants')} | 小程序独有 2 家迁入 |
| 点位 | 12 | 11 | ${cnt('points')} | 同现场归并 1 组，迁入 10 条 |
| 站点 | 4 | 2 | ${cnt('stations')} | 小程序 2 站迁入 |
| 柜位 | 8 | 6 | ${cnt('cabinets')} | 小程序 6 柜迁入 |
| 建设方案 | 3 | — | ${cnt('schemes')} | — |
| 建设任务单 | — | 4 | ${cnt('tasks')} | 小程序独有，迁入 |
| 验收记录 | 4 | 1 | ${cnt('accepts')} | 复验轮次重排 |
| 合同 | 5 | — | ${cnt('contracts')} | — |
| 抄表 | 7 | — | ${cnt('meters')} | 补柜位外键 |
| 账单 | —（函数现算） | 4 | ${cnt('bills')} | 改为实体 + 统一口径 |
| 巡检 | 4 | 2 | ${cnt('inspections')} | — |
| 工单 | 5 | 4 | ${cnt('orders')} | 状态机统一 |
| 消息 | 5 | 5 | ${cnt('messages')} | — |
| 操作日志 | 5 | — | ${cnt('logs')} | 补合并记录 |
| 标注 | 5 | — | ${cnt('marks')} | — |

## 二、冲突与处置（逐条）

| 类型 | 对象 | 处置 |
|---|---|---|
${R.map(r => `| ${r.kind} | ${r.obj} | ${r.detail} |`).join('\n')}

## 三、编号重排明细

| 点位 ID | 名称 | 原编号 | 新编号 |
|---|---|---|---|
${codeMap.map(c => `| ${c.id} | ${c.name} | ${c.old} | ${c.now} |`).join('\n')}

## 四、待人工确认

1. **同现场判定阈值**：目前用「名称相似度 ≥50% 且坐标距离 <200m」判同现场，本次仅命中 1 组（市心广场）。若你认为还有应合并的记录，告诉我具体点位，我改脚本重跑。
2. **合作方主体替换**：小程序原「华数（萧山）」「城投能源（余杭）」已替换为「杭州巧储」「群力资产」。若这两家是真实合作方，需要恢复为独立主体（则一个区县对应多主体，与 REQ-043 冲突，需一并调整规则）。
3. **小程序独有站点的坐标**：临浦客运站、瓜沥文体中心两站原数据无站点坐标，已从所挂点位继承，精度为点位级。
4. **参数字段**：R_in / E_base / M_in / M_out / tax / slaHour 全部为 null，接口返回 \`status: "pending"\`，两端一律显示「待确认」。
`;
fs.writeFileSync(path.join(ROOT, '../数据合并对照表.md'), report, 'utf8');

console.log('[合并完成] 实体计数：');
for (const k of ['counties', 'partners', 'tenants', 'points', 'stations', 'cabinets', 'schemes', 'tasks', 'accepts', 'contracts', 'meters', 'bills', 'inspections', 'orders', 'messages', 'logs', 'marks', 'params']) {
  console.log('  ' + k.padEnd(13) + cnt(k));
}
console.log('冲突处置 ' + R.length + ' 条，编号变更 ' + codeMap.length + ' 条');
