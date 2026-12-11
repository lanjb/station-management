'use strict';
// 由 PC 端 index.html 抽取的原始数据段（合并基线，勿手改）
/* ---------------- 参数表（§4.1） ---------------- */
const P = {
  N: 2,                 // 站点落柜数默认 2【本轮确认 9.17】
  R_in: null,           // 合作方→我方 场租单价 元/柜位/周期【待确认】
  dR: null,             // 转租加价【待确认】
  E_base: null,         // 合作方自身电费单价【待确认】
  dE_in: 0.05,          // 合作方加价 元/度（含税，可配）
  dE_out: null,         // 转售电加价【待确认】
  M_in: null,           // 应付维保 元/柜位/周期【待确认】
  M_out: null,          // 应收维保【待确认】
  tax: null,            // 税率【待确认】
  partnerCycle: '季',   // 合作方场租周期：月/季/年可配，演示取季
  tenantCycle: '季',    // 租户付租：月/季/半年/年，默认按季
  slaHour: null         // SLA 小时数【待确认】
};

/* ---------------- 身份与权限（§3 / REQ-038 / REQ-049 单级授权） ---------------- */
const ROLES = [
  { id: 'admin',   name: '我方 · 运营管理员', short: '运营', caps: ['*'] },
  { id: 'planner', name: '我方 · 规划评审',   short: '规划', caps: ['point.receive', 'plan.assess', 'scheme.issue', 'accept.judge', 'station.activate', 'workorder.dispatch'] },
  { id: 'finance', name: '我方 · 结算',       short: '结算', caps: ['billing.edit', 'contract.edit', 'export'] },
  { id: 'partner', name: '合作方 · 只读对账', short: '合作方', caps: ['readonly.partner'] },
  { id: 'tenant',  name: '租户 · 只读',       short: '租户', caps: ['readonly.tenant'] }
];

const USERS = [
  { id: 'U01', name: '沈立群', role: 'admin',   scope: '全部区县', phone: '138****2210', last: '2026-11-26 14:52' },
  { id: 'U02', name: '周颖',   role: 'planner', scope: '萧山区 / 余杭区', phone: '139****7781', last: '2026-11-26 11:20' },
  { id: 'U03', name: '陈立',   role: 'finance', scope: '全部区县', phone: '137****6620', last: '2026-11-25 18:03' },
  { id: 'U04', name: '巧储 · 王海', role: 'partner', scope: '萧山区（杭州巧储新能源）', phone: '135****3302', last: '2026-11-26 09:41' },
  { id: 'U05', name: '极兔 · 李锐', role: 'tenant', scope: '仅本人所租柜位', phone: '136****9918', last: '2026-11-24 16:12' }
];

/* ---------------- 区县 / 合作方（一个区县唯一合作方，REQ-043） ---------------- */
const COUNTIES = [
  { id: 'C-XS', name: '萧山区', city: '杭州市', partnerId: 'PA-01' },
  { id: 'C-YH', name: '余杭区', city: '杭州市', partnerId: 'PA-02' }
];

const PARTNERS = [
  { id: 'PA-01', short: '杭州巧储', name: '杭州巧储新能源科技有限公司', county: '萧山区', contact: '王海', phone: '135****3302', scope: '萧山区全域（换电柜场地）', status: '合作中', since: '2025-03-18' },
  { id: 'PA-02', short: '群力资产', name: '群力资产管理有限公司', county: '余杭区', contact: '赵敏', phone: '133****5567', scope: '余杭区全域（换电柜场地）', status: '合作中', since: '2025-08-02' }
];

/* ---------------- 站点与柜位（F-010） ---------------- */
const STATIONS = [
  { id: 'ST01', code: 'ST-XS-001', name: '市心广场东侧站', county: '萧山区', partnerId: 'PA-01', address: '萧山区市心中路 88 号东侧非机动车位', lng: 120.2685, lat: 30.1842, N: 2, state: '已启用', opened: '2026-09-12', rentable: 2, rented: 2 },
  { id: 'ST02', code: 'ST-XS-002', name: '北干金城路站', county: '萧山区', partnerId: 'PA-01', address: '萧山区金城路 77 号沿街', lng: 120.2569, lat: 30.1908, N: 2, state: '已启用', opened: '2026-10-08', rentable: 2, rented: 1 },
  { id: 'ST03', code: 'ST-XS-003', name: '宁围市心北路站', county: '萧山区', partnerId: 'PA-01', address: '萧山区市心北路 168 号', lng: 120.2814, lat: 30.2011, N: 2, state: '未启用', opened: '—', rentable: 0, rented: 0 },
  { id: 'ST04', code: 'ST-YH-001', name: '未来科技城站', county: '余杭区', partnerId: 'PA-02', address: '余杭区文一西路 998 号', lng: 120.0341, lat: 30.2795, N: 2, state: '已启用', opened: '2026-07-20', rentable: 2, rented: 2 }
];

const CABINETS = [
  { id: 'CB01', code: 'ST-XS-001-C1', stationId: 'ST01', state: '已租', tenant: '极兔速递', contract: 'HT-2026-011' },
  { id: 'CB02', code: 'ST-XS-001-C2', stationId: 'ST01', state: '已租', tenant: '中通快递', contract: 'HT-2026-012' },
  { id: 'CB03', code: 'ST-XS-002-C1', stationId: 'ST02', state: '已租', tenant: '美团骑行', contract: 'HT-2026-013' },
  { id: 'CB04', code: 'ST-XS-002-C2', stationId: 'ST02', state: '可租赁', tenant: '', contract: '' },
  { id: 'CB05', code: 'ST-XS-003-C1', stationId: 'ST03', state: '未启用', tenant: '', contract: '' },
  { id: 'CB06', code: 'ST-XS-003-C2', stationId: 'ST03', state: '未启用', tenant: '', contract: '' },
  { id: 'CB07', code: 'ST-YH-001-C1', stationId: 'ST04', state: '已租', tenant: '顺丰同城', contract: 'HT-2026-014' },
  { id: 'CB08', code: 'ST-YH-001-C2', stationId: 'ST04', state: '已租', tenant: '饿了么', contract: 'HT-2026-015' }
];

/* ---------------- 初选点位（F-002 / F-102 上报来源） ---------------- */
function ph(cat, label, time, place, tint) {
  return { cat, label, time, place, tint };
}
const PHOTO_TINT = ['#8FB6E0', '#9BBFA8', '#C8B49B', '#A9A2C4', '#8FA3B8', '#B9C4A8'];

const POINTS = [
  { id: 'PT001', code: 'XJ-2026-0001', name: '市心广场东侧非机动车位', county: '萧山区', partnerId: 'PA-01',
    address: '萧山区市心中路 88 号东侧', lng: 120.2685, lat: 30.1842, acc: 8,
    reporter: '巧储 · 王海', reporterRole: '合作方现场', createdAt: '2026-09-02 10:12',
    stage: '启用', plan: '建设', archive: '', received: true,
    photos: [ph('site', '现场', '2026-09-02 10:12', '萧山区市心中路 88 号东侧', PHOTO_TINT[0]),
             ph('around', '周边', '2026-09-02 10:13', '萧山区市心中路 88 号东侧', PHOTO_TINT[1]),
             ph('power', '供电', '2026-09-02 10:14', '萧山区市心中路 88 号东侧', PHOTO_TINT[2])],
    judges: [{ who: '周颖', at: '2026-09-05 15:20', result: '建设', basis: '地铁口人流 + 竞品 1 家，商业环境成熟' }] },

  { id: 'PT002', code: 'XJ-2026-0002', name: '北干金城路沿街', county: '萧山区', partnerId: 'PA-01',
    address: '萧山区金城路 77 号沿街', lng: 120.2569, lat: 30.1908, acc: 12,
    reporter: '周颖', reporterRole: '我方现场', createdAt: '2026-09-20 09:34',
    stage: '启用', plan: '建设', archive: '', received: true,
    photos: [ph('site', '现场', '2026-09-20 09:34', '萧山区金城路 77 号', PHOTO_TINT[3]),
             ph('around', '周边', '2026-09-20 09:35', '萧山区金城路 77 号', PHOTO_TINT[4]),
             ph('power', '供电', '2026-09-20 09:36', '萧山区金城路 77 号', PHOTO_TINT[5])],
    judges: [{ who: '周颖', at: '2026-09-24 10:02', result: '建设', basis: '周边 3 个外卖站点，骑手集中' }] },

  { id: 'PT003', code: 'XJ-2026-0003', name: '宁围市心北路 168 号', county: '萧山区', partnerId: 'PA-01',
    address: '萧山区市心北路 168 号', lng: 120.2814, lat: 30.2011, acc: 9,
    reporter: '巧储 · 王海', reporterRole: '合作方现场', createdAt: '2026-10-18 16:40',
    stage: '验收', plan: '建设', archive: '', received: true,
    photos: [ph('site', '现场', '2026-10-18 16:40', '萧山区市心北路 168 号', PHOTO_TINT[1]),
             ph('around', '周边', '2026-10-18 16:41', '萧山区市心北路 168 号', PHOTO_TINT[2]),
             ph('power', '供电', '2026-10-18 16:42', '萧山区市心北路 168 号', PHOTO_TINT[0])],
    judges: [{ who: '周颖', at: '2026-10-22 11:15', result: '建设', basis: '周边住宅 + 商超混合，流动人口密集' }] },

  { id: 'PT004', code: 'XJ-2026-0004', name: '未来科技城文一西路', county: '余杭区', partnerId: 'PA-02',
    address: '余杭区文一西路 998 号', lng: 120.0341, lat: 30.2795, acc: 6,
    reporter: '群力 · 赵敏', reporterRole: '合作方现场', createdAt: '2026-06-11 14:22',
    stage: '启用', plan: '建设', archive: '', received: true,
    photos: [ph('site', '现场', '2026-06-11 14:22', '余杭区文一西路 998 号', PHOTO_TINT[5]),
             ph('around', '周边', '2026-06-11 14:23', '余杭区文一西路 998 号', PHOTO_TINT[4]),
             ph('power', '供电', '2026-06-11 14:24', '余杭区文一西路 998 号', PHOTO_TINT[3])],
    judges: [{ who: '周颖', at: '2026-06-16 09:40', result: '建设', basis: '园区外卖需求稳定' }] },

  { id: 'PT005', code: 'XJ-2026-0005', name: '城厢老街社区出入口', county: '萧山区', partnerId: 'PA-01',
    address: '萧山区城厢街道老街 12 号', lng: 120.2733, lat: 30.1671, acc: 15,
    reporter: '巧储 · 王海', reporterRole: '合作方现场', createdAt: '2026-10-26 10:05',
    stage: '规划', plan: '', archive: '', received: true,
    photos: [ph('site', '现场', '2026-10-26 10:05', '萧山区城厢街道老街 12 号', PHOTO_TINT[2]),
             ph('around', '周边', '2026-10-26 10:06', '萧山区城厢街道老街 12 号', PHOTO_TINT[3]),
             ph('power', '供电', '2026-10-26 10:07', '萧山区城厢街道老街 12 号', PHOTO_TINT[1])],
    judges: [] },

  { id: 'PT006', code: 'XJ-2026-0006', name: '闻堰时代大道工地', county: '萧山区', partnerId: 'PA-01',
    address: '萧山区时代大道 1200 号工地北侧', lng: 120.1985, lat: 30.1402, acc: 22,
    reporter: '周颖', reporterRole: '我方现场', createdAt: '2026-11-02 08:55',
    stage: '规划', plan: '不建设', archive: '无效', received: true,
    photos: [ph('site', '现场', '2026-11-02 08:55', '萧山区时代大道 1200 号', PHOTO_TINT[4]),
             ph('around', '周边', '2026-11-02 08:56', '萧山区时代大道 1200 号', PHOTO_TINT[5]),
             ph('power', '供电', '2026-11-02 08:57', '萧山区时代大道 1200 号', PHOTO_TINT[0])],
    judges: [{ who: '周颖', at: '2026-11-05 16:30', result: '不建设', archive: '无效', basis: '工地封闭管理，2027 年前无稳定骑手聚集' }] },

  { id: 'PT007', code: 'XJ-2026-0007', name: '瓜沥商业中心北门', county: '萧山区', partnerId: 'PA-01',
    address: '萧山区瓜沥镇振兴路 66 号', lng: 120.3512, lat: 30.1856, acc: 11,
    reporter: '巧储 · 王海', reporterRole: '合作方现场', createdAt: '2026-11-08 15:12',
    stage: '初选', plan: '', archive: '', received: false,
    photos: [ph('site', '现场', '2026-11-08 15:12', '萧山区瓜沥镇振兴路 66 号', PHOTO_TINT[0]),
             ph('around', '周边', '2026-11-08 15:13', '萧山区瓜沥镇振兴路 66 号', PHOTO_TINT[1]),
             ph('power', '供电', '2026-11-08 15:14', '萧山区瓜沥镇振兴路 66 号', PHOTO_TINT[2])],
    judges: [] },

  { id: 'PT008', code: 'XJ-2026-0008', name: '临浦镇老街口', county: '萧山区', partnerId: 'PA-01',
    address: '萧山区临浦镇人民路 5 号', lng: 120.2384, lat: 29.9871, acc: 18,
    reporter: '巧储 · 王海', reporterRole: '合作方现场', createdAt: '2026-11-12 11:30',
    stage: '初选', plan: '', archive: '', received: false, incomplete: ['周边'],
    photos: [ph('site', '现场', '2026-11-12 11:30', '萧山区临浦镇人民路 5 号', PHOTO_TINT[3]),
             ph('power', '供电', '2026-11-12 11:32', '萧山区临浦镇人民路 5 号', PHOTO_TINT[4])],
    judges: [] },

  { id: 'PT009', code: 'XJ-2026-0009', name: '义桥镇时代大道南', county: '萧山区', partnerId: 'PA-01',
    address: '萧山区义桥镇时代大道 2800 号', lng: 120.2093, lat: 30.0512, acc: 14,
    reporter: '周颖', reporterRole: '我方现场', createdAt: '2026-11-18 09:18',
    stage: '初选', plan: '', archive: '', received: false,
    photos: [ph('site', '现场', '2026-11-18 09:18', '萧山区义桥镇时代大道', PHOTO_TINT[5]),
             ph('around', '周边', '2026-11-18 09:19', '萧山区义桥镇时代大道', PHOTO_TINT[0]),
             ph('power', '供电', '2026-11-18 09:20', '萧山区义桥镇时代大道', PHOTO_TINT[1])],
    judges: [] },

  { id: 'PT010', code: 'XJ-2026-0010', name: '余杭仓前梦想小镇', county: '余杭区', partnerId: 'PA-02',
    address: '余杭区仓前街道梦想小镇 3 号', lng: 120.0082, lat: 30.2911, acc: 7,
    reporter: '群力 · 赵敏', reporterRole: '合作方现场', createdAt: '2026-11-20 13:44',
    stage: '初选', plan: '', archive: '', received: false,
    photos: [ph('site', '现场', '2026-11-20 13:44', '余杭区仓前街道梦想小镇', PHOTO_TINT[2]),
             ph('around', '周边', '2026-11-20 13:45', '余杭区仓前街道梦想小镇', PHOTO_TINT[3]),
             ph('power', '供电', '2026-11-20 13:46', '余杭区仓前街道梦想小镇', PHOTO_TINT[4])],
    judges: [] },

  { id: 'PT011', code: 'XJ-2026-0011', name: '南阳街道观潮路', county: '萧山区', partnerId: 'PA-01',
    address: '萧山区南阳街道观潮路 18 号', lng: 120.4021, lat: 30.2418, acc: 16,
    reporter: '巧储 · 王海', reporterRole: '合作方现场', createdAt: '2026-11-22 10:02',
    stage: '规划', plan: '不建设', archive: '替补', received: true,
    photos: [ph('site', '现场', '2026-11-22 10:02', '萧山区南阳街道观潮路 18 号', PHOTO_TINT[1]),
             ph('around', '周边', '2026-11-22 10:03', '萧山区南阳街道观潮路 18 号', PHOTO_TINT[2]),
             ph('power', '供电', '2026-11-22 10:04', '萧山区南阳街道观潮路 18 号', PHOTO_TINT[3])],
    judges: [{ who: '周颖', at: '2026-11-25 14:10', result: '不建设', archive: '替补', basis: '人流尚可但供电增容未定，列入替补待条件成熟' }] },

  { id: 'PT012', code: 'XJ-2026-0012', name: '新塘街道汇金中心', county: '萧山区', partnerId: 'PA-01',
    address: '萧山区新塘街道汇金中心 B 座', lng: 120.2906, lat: 30.1739, acc: 10,
    reporter: '周颖', reporterRole: '我方现场', createdAt: '2026-11-24 17:20',
    stage: '初选', plan: '', archive: '', received: false,
    photos: [ph('site', '现场', '2026-11-24 17:20', '萧山区新塘街道汇金中心', PHOTO_TINT[4]),
             ph('around', '周边', '2026-11-24 17:21', '萧山区新塘街道汇金中心', PHOTO_TINT[5]),
             ph('power', '供电', '2026-11-24 17:22', '萧山区新塘街道汇金中心', PHOTO_TINT[0])],
    judges: [] }
];

/* ---------------- 建设方案（F-006）与建设任务（F-007） ---------------- */
const SCHEMES = [
  { id: 'SC01', pointId: 'PT001', ver: 'V1.0', cabinets: 2, power: '既有配电箱增容 20kW', spec: '落地式双柜，含防雨棚', issuedAt: '2026-09-08 10:00', issuedBy: '周颖', files: ['市心广场站建设方案V1.0.pdf', '柜位布置图.dwg'] },
  { id: 'SC02', pointId: 'PT002', ver: 'V1.0', cabinets: 2, power: '新拉 380V 专线 30m', spec: '双柜并列，靠墙安装', issuedAt: '2026-09-26 09:30', issuedBy: '周颖', files: ['北干金城路站建设方案V1.0.pdf'] },
  { id: 'SC03', pointId: 'PT003', ver: 'V1.1', cabinets: 2, power: '既有 380V 接入', spec: '双柜，预留 1 柜位扩展', issuedAt: '2026-10-25 15:40', issuedBy: '周颖', files: ['宁围站建设方案V1.1.pdf', '供电接入单.pdf'] }
];

const BUILDS = {
  PT001: { started: '2026-09-09', finished: '2026-09-10', submittedAt: '2026-09-11 09:20', photos: 6, powerOk: true, note: '施工顺利，供电增容已完成' },
  PT002: { started: '2026-09-27', finished: '2026-10-06', submittedAt: '2026-10-07 16:10', photos: 6, powerOk: true, note: '专线施工延后 2 天' },
  PT003: { started: '2026-10-26', finished: '2026-11-14', submittedAt: '2026-11-15 11:05', photos: 5, powerOk: true, note: '柜体到场后 3 天完成安装' }
};

/* ---------------- 验收记录（F-008 / REQ-047 复验不限次数） ---------------- */
const ACCEPT = [
  { id: 'AC01', pointId: 'PT001', who: '周颖', at: '2026-09-11 17:00', result: '合格', items: '柜位/供电/接地全部符合', round: 1 },
  { id: 'AC02', pointId: 'PT002', who: '周颖', at: '2026-10-08 10:20', result: '不合格', items: '接地电阻偏大，供电箱标识缺失', round: 1 },
  { id: 'AC03', pointId: 'PT002', who: '周颖', at: '2026-10-12 15:30', result: '合格', items: '整改后复验通过', round: 2 },
  { id: 'AC04', pointId: 'PT003', who: '周颖', at: '2026-11-16 09:40', result: '待判定', items: '资料已收，待平台判定', round: 1 }
];

/* ---------------- 合同与租户（F-011 / F-111） ---------------- */
const TENANTS = [
  { id: 'T01', name: '极兔速递（萧山网点）', contact: '李锐', phone: '136****9918', cycle: '季' },
  { id: 'T02', name: '中通快递（萧山北干）', contact: '孙倩', phone: '137****4410', cycle: '季' },
  { id: 'T03', name: '美团骑行（萧山）', contact: '吴桐', phone: '135****2288', cycle: '月' },
  { id: 'T04', name: '顺丰同城（余杭）', contact: '郑昊', phone: '139****6672', cycle: '半年' },
  { id: 'T05', name: '饿了么（余杭仓前）', contact: '何静', phone: '138****3391', cycle: '季' }
];

const CONTRACTS = [
  { id: 'HT-2026-011', tenantId: 'T01', stationId: 'ST01', cabinetId: 'CB01', start: '2026-09-15', end: '2027-09-14', cycle: '季', deposit: null, status: '生效中' },
  { id: 'HT-2026-012', tenantId: 'T02', stationId: 'ST01', cabinetId: 'CB02', start: '2026-09-20', end: '2027-09-19', cycle: '季', deposit: null, status: '生效中' },
  { id: 'HT-2026-013', tenantId: 'T03', stationId: 'ST02', cabinetId: 'CB03', start: '2026-10-10', end: '2027-04-09', cycle: '月', deposit: null, status: '生效中' },
  { id: 'HT-2026-014', tenantId: 'T04', stationId: 'ST04', cabinetId: 'CB07', start: '2026-07-25', end: '2027-07-24', cycle: '半年', deposit: null, status: '生效中' },
  { id: 'HT-2026-015', tenantId: 'T05', stationId: 'ST04', cabinetId: 'CB08', start: '2026-08-01', end: '2027-07-31', cycle: '季', deposit: null, status: '即将到期' }
];

/* ---------------- 抄表（F-016 / 硬约束③ 按实际用量） ---------------- */
const METERS = [
  { id: 'MR01', target: '合作方 · 萧山区总表', stationId: '', period: '2026-10', start: 18240, end: 19680, by: '合作方 · 王海', at: '2026-11-01 09:10', source: '手工拍照' },
  { id: 'MR02', target: '合作方 · 余杭区总表', stationId: '', period: '2026-10', start: 9120, end: 9740, by: '群力 · 赵敏', at: '2026-11-01 10:22', source: '手工拍照' },
  { id: 'MR03', target: '租户 · 极兔 CB01', stationId: 'ST01', period: '2026-10', start: 3120, end: 3465, by: '合作方 · 王海', at: '2026-11-01 09:14', source: '手工拍照' },
  { id: 'MR04', target: '租户 · 中通 CB02', stationId: 'ST01', period: '2026-10', start: 2980, end: 3298, by: '合作方 · 王海', at: '2026-11-01 09:16', source: '手工拍照' },
  { id: 'MR05', target: '租户 · 美团 CB03', stationId: 'ST02', period: '2026-10', start: 1540, end: 1810, by: '合作方 · 王海', at: '2026-11-01 09:20', source: '物联网' },
  { id: 'MR06', target: '租户 · 顺丰 CB07', stationId: 'ST04', period: '2026-10', start: 4420, end: 4795, by: '群力 · 赵敏', at: '2026-11-02 11:05', source: '手工拍照' },
  { id: 'MR07', target: '租户 · 饿了么 CB08', stationId: 'ST04', period: '2026-10', start: 0, end: 0, by: '', at: '', source: '待补抄' }
];

/* ---------------- 巡检（F-017）与工单（F-018） ---------------- */
const INSPECTIONS = [
  { id: 'IN01', stationId: 'ST01', period: '2026-10', who: '合作方 · 王海', at: '2026-10-08 09:30', items: 8, abnormal: 0, result: '正常', photos: 3 },
  { id: 'IN02', stationId: 'ST02', period: '2026-10', who: '合作方 · 王海', at: '2026-10-08 10:40', items: 8, abnormal: 1, result: '异常', photos: 5 },
  { id: 'IN03', stationId: 'ST04', period: '2026-10', who: '群力 · 赵敏', at: '2026-10-09 14:20', items: 8, abnormal: 0, result: '正常', photos: 3 },
  { id: 'IN04', stationId: 'ST03', period: '2026-10', who: '', at: '', items: 0, abnormal: 0, result: '未执行', photos: 0 }
];

const ORDERS = [
  { id: 'WO-2026-0101', stationId: 'ST02', cabinet: 'CB03', type: '柜体故障', desc: '3 号仓门无法闭合', source: '月巡检异常', createdAt: '2026-10-08 11:00', level: '紧急', assignee: '我方运维 · 张工', status: '已闭环', sla: null, closedAt: '2026-10-09 15:20', proof: 2, parts: '仓门锁扣 ×1' },
  { id: 'WO-2026-0102', stationId: 'ST01', cabinet: 'CB02', type: '供电故障', desc: '站点总空开跳闸', source: '租户报修', createdAt: '2026-11-03 08:15', level: '紧急', assignee: '我方运维 · 张工', status: '处理中', sla: null, closedAt: '', proof: 0, parts: '—' },
  { id: 'WO-2026-0103', stationId: 'ST04', cabinet: 'CB07', type: '柜体故障', desc: '电池仓识别异常', source: '租户报修', createdAt: '2026-11-06 13:40', level: '一般', assignee: '', status: '待派单', sla: null, closedAt: '', proof: 0, parts: '—' },
  { id: 'WO-2026-0104', stationId: 'ST01', cabinet: 'CB01', type: '备件更换', desc: '充电模块风扇异响', source: '月巡检异常', createdAt: '2026-11-10 09:25', level: '一般', assignee: '我方运维 · 李工', status: '已回单', sla: null, closedAt: '', proof: 3, parts: '风扇 ×2' },
  { id: 'WO-2026-0105', stationId: 'ST02', cabinet: 'CB04', type: '柜体故障', desc: '空柜位门锁锈蚀', source: '合作方上报', createdAt: '2026-11-20 16:05', level: '低', assignee: '', status: '待派单', sla: null, closedAt: '', proof: 0, parts: '—' }
];

/* ---------------- 消息与操作日志（F-022 / F-023） ---------------- */
const MESSAGES = [
  { id: 'M01', type: '规划结论', title: '初选点位已完成规划：瓜沥商业中心北门', to: '巧储 · 王海', at: '2026-11-26 10:12', status: '已发送' },
  { id: 'M02', type: '派单', title: '工单 WO-2026-0103 待派单提醒', to: '我方运维组', at: '2026-11-26 09:05', status: '已发送' },
  { id: 'M03', type: '账单', title: '2026-10 应付账单待确认（萧山区）', to: '陈立', at: '2026-11-25 18:00', status: '已发送' },
  { id: 'M04', type: '合同到期', title: '合同 HT-2026-015 将于 2027-07-31 到期', to: '陈立', at: '2026-11-25 08:30', status: '已发送' },
  { id: 'M05', type: '巡检', title: '宁围市心北路站 10 月巡检未执行', to: '合作方 · 王海', at: '2026-11-02 09:00', status: '发送失败' }
];

let LOGS = [
  { at: '2026-11-25 14:10', who: '周颖', role: '规划', act: '规划结论：南阳街道观潮路 → 不建设 / 替补', obj: 'XJ-2026-0011' },
  { at: '2026-11-24 17:20', who: '周颖', role: '规划', act: '新增初选点位上报（现场采集）', obj: 'XJ-2026-0012' },
  { at: '2026-11-20 16:05', who: '巧储 · 王海', role: '合作方', act: '上报工单：空柜位门锁锈蚀', obj: 'WO-2026-0105' },
  { at: '2026-11-16 09:40', who: '周颖', role: '规划', act: '验收资料接收（待判定）', obj: 'XJ-2026-0003' },
  { at: '2026-11-15 11:05', who: '巧储 · 王海', role: '合作方', act: '提交建设结果与完工照片 5 张', obj: 'XJ-2026-0003' }
];

/* ---------------- 竞品 / 商业环境标注（F-004，系统导入 + 人工标注双来源） ---------------- */
const MARKS = [
  { id: 'MK01', type: '竞品点位', name: '铁塔换电 · 市心中路店', lng: 120.2701, lat: 30.1836, source: '人工标注', by: '周颖', at: '2026-09-03 10:20', note: '单柜 12 仓，日均换电约 60 次' },
  { id: 'MK02', type: '竞品点位', name: '易骑换电 · 金城路口', lng: 120.2582, lat: 30.1915, source: '人工标注', by: '周颖', at: '2026-09-22 15:40', note: '双柜，紧邻快递网点' },
  { id: 'MK03', type: '商业环境', name: '市心广场商圈', lng: 120.2679, lat: 30.1852, source: '系统导入', by: '系统', at: '2026-11-01 03:00', note: '餐饮 68 家 / 奶茶 12 家 / 外卖站点 3 个' },
  { id: 'MK04', type: '商业环境', name: '未来科技城园区', lng: 120.0350, lat: 30.2801, source: '系统导入', by: '系统', at: '2026-11-01 03:00', note: '写字楼 22 栋，外卖需求稳定' },
  { id: 'MK05', type: '竞品点位', name: '铁塔换电 · 瓜沥振兴路', lng: 120.3508, lat: 30.1860, source: '人工标注', by: '巧储 · 王海', at: '2026-11-09 09:15', note: '距拟建点位约 120m' }
];


module.exports = { P, ROLES, USERS, COUNTIES, PARTNERS, STATIONS, CABINETS, POINTS, SCHEMES, BUILDS, ACCEPT, TENANTS, CONTRACTS, METERS, INSPECTIONS, ORDERS, MESSAGES, LOGS, MARKS, PHOTO_TINT };
