/**
 * 本地数据仓（演示后端）
 *
 * 定位：文档 §2.2 明确「暂不与现有系统对接」，故首版用本地数据仓承载业务规则与状态流转，
 *      让小程序端可以独立跑通 F-101～F-111 的现场作业闭环。
 * 替换路径：页面一律通过 services/api.js 访问，后续接云开发 / 自建服务端时只换 services 实现。
 *
 * 已落地的硬性规则：
 *  1. 三类照片齐备方可提交，缺类阻断（REQ-050 / 9.24）
 *  2. 小程序侧只读状态，建设阶段 / 规划结论 / 验收结论由 PC 回写（REQ-015 / REQ-013）
 *  3. 越权访问拒绝且不返回详情（REQ-038 / SCN-097）
 *  4. 重复提交至多生效一次（幂等令牌，SCN-029 / SCN-092）
 *  5. 巡检记录缺站点 / 执行人 / 时间不计入完成数（STATE-I03）
 *  6. 工单回单缺处理结果或凭证保持处理中（STATE-W03）
 *  7. 通知发送失败不影响已生效业务状态，不回滚（STATE-N02）
 *  8. 账单按各自周期独立出账，不合并（硬约束②）
 */

const C = require('./constants');
const F = require('./format');

const DB_KEY = 'esms_db_v1';

// ---------------------------------------------------------------------------
// 演示数据
// ---------------------------------------------------------------------------

function photo(label) {
  return { id: 'ph_' + Math.random().toString(36).slice(2, 9), url: '', label: label || '照片' };
}

function seed() {
  const partners = [
    { id: 'P1', name: '华数（萧山）', counties: ['萧山区'], contact: '赵经理', phone: '0571-8xxxxxxx' },
    { id: 'P2', name: '城投能源（余杭）', counties: ['余杭区'], contact: '孙经理', phone: '0571-8xxxxxxx' }
  ];

  const tenants = [
    { id: 'T1', name: '绿源换电（萧山）', contact: '陈立', phone: '138xxxx0001' },
    { id: 'T2', name: '小哈换电', contact: '周涛', phone: '138xxxx0002' }
  ];

  const points = [
    {
      id: 'PT001', code: 'XJ-2026-0031', name: '市心广场东侧非机动车位',
      address: '萧山区市心中路 88 号东侧', county: '萧山区', partnerId: 'P1',
      lng: 120.268512, lat: 30.184236, stage: '初选', planResult: '', archive: '',
      photos: {
        site: [photo('现场照片')], around: [photo('周边照片')], power: [photo('供电照片')]
      },
      reporter: '张伟', reporterRole: '合作方现场人员',
      createdAt: '2026-11-25T15:20:00+08:00', updatedAt: '2026-11-25T15:20:00+08:00',
      logs: [{ time: '2026-11-25T15:20:00+08:00', text: '初选上报（坐标 + 三类照片齐备）' }]
    },
    {
      id: 'PT002', code: 'XJ-2026-0032', name: '瓜沥镇政府北门停车区',
      address: '萧山区瓜沥镇航民路 6 号北门', county: '萧山区', partnerId: 'P1',
      lng: 120.412613, lat: 30.172311, stage: '规划', planResult: '', archive: '',
      photos: {
        site: [photo('现场照片')], around: [photo('周边照片')], power: [photo('供电照片')]
      },
      reporter: '张伟', reporterRole: '合作方现场人员',
      createdAt: '2026-11-24T09:10:00+08:00', updatedAt: '2026-11-25T10:30:00+08:00',
      logs: [
        { time: '2026-11-24T09:10:00+08:00', text: '初选上报（坐标 + 三类照片齐备）' },
        { time: '2026-11-25T10:30:00+08:00', text: 'PC 端进入规划评估（尚未产生规划结论）' }
      ]
    },
    {
      id: 'PT003', code: 'XJ-2026-0033', name: '新塘街道物流园南门',
      address: '萧山区新塘街道金城路物流园南门', county: '萧山区', partnerId: 'P1',
      lng: 120.315512, lat: 30.160132, stage: '规划', planResult: '建设', archive: '',
      photos: {
        site: [photo('现场照片')], around: [photo('周边照片')], power: [photo('供电照片')]
      },
      reporter: '张伟', reporterRole: '合作方现场人员',
      createdAt: '2026-11-22T14:05:00+08:00', updatedAt: '2026-11-24T16:40:00+08:00',
      logs: [
        { time: '2026-11-22T14:05:00+08:00', text: '初选上报（坐标 + 三类照片齐备）' },
        { time: '2026-11-24T16:40:00+08:00', text: 'PC 端规划结论：建设（方案已上传）' }
      ]
    },
    {
      id: 'PT004', code: 'XJ-2026-0034', name: '北干山南路 128 号商铺前',
      address: '萧山区北干山南路 128 号', county: '萧山区', partnerId: 'P1',
      lng: 120.281233, lat: 30.195512, stage: '建设', planResult: '建设', archive: '',
      photos: {
        site: [photo('现场照片')], around: [photo('周边照片')], power: [photo('供电照片')]
      },
      reporter: '张伟', reporterRole: '合作方现场人员',
      createdAt: '2026-11-20T11:30:00+08:00', updatedAt: '2026-11-25T09:00:00+08:00',
      logs: [
        { time: '2026-11-20T11:30:00+08:00', text: '初选上报（坐标 + 三类照片齐备）' },
        { time: '2026-11-23T09:00:00+08:00', text: 'PC 端规划结论：建设' },
        { time: '2026-11-25T09:00:00+08:00', text: '建设方案 V2 下达，进入施工' }
      ]
    },
    {
      id: 'PT005', code: 'XJ-2026-0027', name: '宁围街道老菜场入口',
      address: '萧山区宁围街道振宁路老菜场', county: '萧山区', partnerId: 'P1',
      lng: 120.245101, lat: 30.210322, stage: '规划', planResult: '不建设', archive: '替补',
      photos: {
        site: [photo('现场照片')], around: [photo('周边照片')], power: [photo('供电照片')]
      },
      reporter: '张伟', reporterRole: '合作方现场人员',
      createdAt: '2026-11-18T08:40:00+08:00', updatedAt: '2026-11-21T14:10:00+08:00',
      logs: [
        { time: '2026-11-18T08:40:00+08:00', text: '初选上报（坐标 + 三类照片齐备）' },
        { time: '2026-11-21T14:10:00+08:00', text: 'PC 端规划结论：不建设 → 归档为「替补」' }
      ]
    },
    {
      id: 'PT006', code: 'XJ-2026-0024', name: '闻堰老街口（河道管理线内）',
      address: '萧山区闻堰街道老街入口', county: '萧山区', partnerId: 'P1',
      lng: 120.189311, lat: 30.161122, stage: '规划', planResult: '不建设', archive: '无效',
      photos: {
        site: [photo('现场照片')], around: [photo('周边照片')], power: [photo('供电照片')]
      },
      reporter: '张伟', reporterRole: '合作方现场人员',
      createdAt: '2026-11-16T10:20:00+08:00', updatedAt: '2026-11-19T11:00:00+08:00',
      logs: [
        { time: '2026-11-16T10:20:00+08:00', text: '初选上报（坐标 + 三类照片齐备）' },
        { time: '2026-11-19T11:00:00+08:00', text: 'PC 端规划结论：不建设 → 归档为「无效」（河道管理线内）' }
      ]
    },
    {
      id: 'PT007', code: 'XJ-2026-0019', name: '钱江世纪城 B 区 3 号门',
      address: '萧山区钱江世纪城 B 区 3 号门内广场', county: '萧山区', partnerId: 'P1',
      lng: 120.260133, lat: 30.228811, stage: '验收', planResult: '建设', archive: '',
      photos: {
        site: [photo('现场照片'), photo('完工现场')],
        around: [photo('周边照片')],
        power: [photo('供电照片')],
        build: { cabinet: [photo('柜位照片')], power: [photo('供电照片')], site: [photo('现场照片')] }
      },
      reporter: '张伟', reporterRole: '合作方现场人员',
      createdAt: '2026-11-10T09:00:00+08:00', updatedAt: '2026-11-25T17:20:00+08:00',
      logs: [
        { time: '2026-11-10T09:00:00+08:00', text: '初选上报（坐标 + 三类照片齐备）' },
        { time: '2026-11-14T10:00:00+08:00', text: 'PC 端规划结论：建设' },
        { time: '2026-11-18T09:30:00+08:00', text: '建设方案 V1 下达' },
        { time: '2026-11-25T17:20:00+08:00', text: '完工照片上传（柜位 / 供电 / 现场齐备），转入待验收' }
      ]
    },
    {
      id: 'PT008', code: 'XJ-2026-0008', name: '临浦镇客运站西侧',
      address: '萧山区临浦镇客运站西侧广场', county: '萧山区', partnerId: 'P1',
      lng: 120.213422, lat: 30.042133, stage: '启用', planResult: '建设', archive: '',
      stationId: 'ST001',
      photos: {
        site: [photo('现场照片')], around: [photo('周边照片')], power: [photo('供电照片')],
        build: { cabinet: [photo('柜位照片')], power: [photo('供电照片')], site: [photo('现场照片')] }
      },
      reporter: '张伟', reporterRole: '合作方现场人员',
      createdAt: '2026-10-20T09:00:00+08:00', updatedAt: '2026-11-08T10:00:00+08:00',
      logs: [
        { time: '2026-10-20T09:00:00+08:00', text: '初选上报（坐标 + 三类照片齐备）' },
        { time: '2026-10-26T10:00:00+08:00', text: 'PC 端规划结论：建设' },
        { time: '2026-11-02T15:00:00+08:00', text: '验收合格（我方平台人工验收）' },
        { time: '2026-11-08T10:00:00+08:00', text: '站点启用，柜位进入可租赁' }
      ]
    },
    {
      id: 'PT009', code: 'XJ-2026-0021', name: '义桥镇工业园西门',
      address: '萧山区义桥镇工业园西门内', county: '萧山区', partnerId: 'P1',
      lng: 120.198511, lat: 30.093233, stage: '建设', planResult: '建设', archive: '',
      photos: {
        site: [photo('现场照片')], around: [photo('周边照片')], power: [photo('供电照片')],
        build: { cabinet: [photo('柜位照片')], power: [photo('供电照片')], site: [photo('现场照片')] }
      },
      reporter: '张伟', reporterRole: '合作方现场人员',
      createdAt: '2026-11-09T08:30:00+08:00', updatedAt: '2026-11-23T16:00:00+08:00',
      acceptance: [
        {
          id: 'AC001', time: '2026-11-23T16:00:00+08:00', result: '不合格',
          reason: '供电箱未做固定与防水处理，柜位基础未找平', by: '我方验收岗', photos: [photo('验收照片')]
        }
      ],
      logs: [
        { time: '2026-11-09T08:30:00+08:00', text: '初选上报（坐标 + 三类照片齐备）' },
        { time: '2026-11-13T10:00:00+08:00', text: 'PC 端规划结论：建设' },
        { time: '2026-11-21T14:20:00+08:00', text: '完工照片上传，转入待验收' },
        { time: '2026-11-23T16:00:00+08:00', text: '验收结论：不合格（供电箱未固定、基础未找平），返回建设态整改' }
      ]
    },
    {
      id: 'PT010', code: 'XJ-2026-0012', name: '瓜沥镇文体中心北广场',
      address: '萧山区瓜沥镇文体中心北广场', county: '萧山区', partnerId: 'P1',
      lng: 120.408221, lat: 30.175333, stage: '启用', planResult: '建设', archive: '',
      stationId: 'ST002',
      photos: {
        site: [photo('现场照片')], around: [photo('周边照片')], power: [photo('供电照片')],
        build: { cabinet: [photo('柜位照片')], power: [photo('供电照片')], site: [photo('现场照片')] }
      },
      reporter: '李强', reporterRole: '合作方现场人员',
      createdAt: '2026-10-12T09:00:00+08:00', updatedAt: '2026-10-30T11:00:00+08:00',
      logs: [
        { time: '2026-10-12T09:00:00+08:00', text: '初选上报（坐标 + 三类照片齐备）' },
        { time: '2026-10-18T10:00:00+08:00', text: 'PC 端规划结论：建设' },
        { time: '2026-10-27T15:00:00+08:00', text: '验收合格' },
        { time: '2026-10-30T11:00:00+08:00', text: '站点启用' }
      ]
    },
    {
      id: 'PT011', code: 'XJ-2026-0035', name: '未来科技城海创园东门',
      address: '余杭区未来科技城海创园东门', county: '余杭区', partnerId: 'P2',
      lng: 120.024311, lat: 30.281122, stage: '初选', planResult: '', archive: '',
      photos: {
        site: [photo('现场照片')], around: [photo('周边照片')], power: [photo('供电照片')]
      },
      reporter: '孙经理', reporterRole: '合作方现场人员',
      createdAt: '2026-11-25T10:00:00+08:00', updatedAt: '2026-11-25T10:00:00+08:00',
      logs: [{ time: '2026-11-25T10:00:00+08:00', text: '初选上报（坐标 + 三类照片齐备）' }]
    }
  ];

  const tasks = [
    {
      id: 'TK001', pointId: 'PT003', planVersion: 'V1', issuedAt: '2026-11-24T16:40:00+08:00',
      cabinetCount: 2, powerCondition: '需从物业配电房引入 380V，容量不小于 30kW',
      requirement: '柜位基础找平、防雨棚、独立空开与接地；施工完成后按柜位 / 供电 / 现场三类拍照上传',
      files: [{ name: '建设方案-V1.pdf', type: '方案' }, { name: '柜位布置图.dwg', type: '图纸' }],
      status: '待施工'
    },
    {
      id: 'TK002', pointId: 'PT004', planVersion: 'V2', issuedAt: '2026-11-25T09:00:00+08:00',
      cabinetCount: 2, powerCondition: '已有物业配电箱，扩容至 40kW，单表计量',
      requirement: '柜位混凝土基础 + 防撞柱；供电走独立桥架；完工后上传三类照片',
      files: [{ name: '建设方案-V2.pdf', type: '方案' }, { name: '供电接入图.pdf', type: '图纸' }],
      status: '施工中'
    },
    {
      id: 'TK003', pointId: 'PT007', planVersion: 'V1', issuedAt: '2026-11-18T09:30:00+08:00',
      cabinetCount: 3, powerCondition: 'B 区配电房 380V，独立计量表',
      requirement: '三柜位排布，柜间留检修通道；完工照片三类齐备',
      files: [{ name: '建设方案-V1.pdf', type: '方案' }],
      status: '待验收'
    },
    {
      id: 'TK004', pointId: 'PT009', planVersion: 'V1', issuedAt: '2026-11-13T10:10:00+08:00',
      cabinetCount: 2, powerCondition: '园区配电房 380V，独立计量',
      requirement: '供电箱需固定并做防水；柜位基础找平（验收不合格整改项）',
      files: [{ name: '建设方案-V1.pdf', type: '方案' }, { name: '整改要求.pdf', type: '整改' }],
      status: '整改中'
    }
  ];

  const stations = [
    {
      id: 'ST001', pointId: 'PT008', name: '临浦镇客运站换电站',
      address: '萧山区临浦镇客运站西侧广场', county: '萧山区', partnerId: 'P1',
      cabinetCount: 3, enabledAt: '2026-11-08T10:00:00+08:00',
      cabinets: [
        { id: 'C001', code: 'LP-01', status: '已租', tenantId: 'T1' },
        { id: 'C002', code: 'LP-02', status: '可租赁', tenantId: '' },
        { id: 'C003', code: 'LP-03', status: '已租', tenantId: 'T2' }
      ],
      updatedAt: '2026-11-26T09:10:00+08:00'
    },
    {
      id: 'ST002', pointId: 'PT010', name: '瓜沥文体中心换电站',
      address: '萧山区瓜沥镇文体中心北广场', county: '萧山区', partnerId: 'P1',
      cabinetCount: 3, enabledAt: '2026-10-30T11:00:00+08:00',
      cabinets: [
        { id: 'C004', code: 'GL-01', status: '已租', tenantId: 'T2' },
        { id: 'C005', code: 'GL-02', status: '已租', tenantId: 'T2' },
        { id: 'C006', code: 'GL-03', status: '未启用', tenantId: '' }
      ],
      updatedAt: '2026-11-25T18:40:00+08:00'
    }
  ];

  const workorders = [
    {
      id: 'WO001', code: 'GD-20261125-001', stationId: 'ST001',
      type: '供电故障', source: '平台派单',
      title: 'LP-02 柜位供电空开跳闸',
      desc: '现场反馈 LP-02 柜位反复跳闸，需检查空开与接线。',
      status: '待接单', handler: '', createdAt: '2026-11-25T09:20:00+08:00',
      acceptedAt: '', closedAt: '', result: '', photos: [], proof: []
    },
    {
      id: 'WO002', code: 'GD-20261124-002', stationId: 'ST002',
      type: '柜体故障', source: '平台派单',
      title: 'GL-01 柜门锁具卡滞',
      desc: '柜门无法正常回弹，影响换电操作。',
      status: '处理中', handler: '李强', createdAt: '2026-11-24T14:00:00+08:00',
      acceptedAt: '2026-11-24T15:10:00+08:00', closedAt: '', result: '', photos: [], proof: []
    },
    {
      id: 'WO003', code: 'GD-20261120-003', stationId: 'ST001',
      type: '柜体故障', source: '平台派单',
      title: 'LP-01 柜内照明损坏',
      desc: '夜间换电照明不足，需更换灯条。',
      status: '已闭环', handler: '李强', createdAt: '2026-11-20T10:00:00+08:00',
      acceptedAt: '2026-11-20T11:00:00+08:00', closedAt: '2026-11-20T16:30:00+08:00',
      result: '更换灯条并复测照明正常', photos: [photo('故障照片')], proof: [photo('修复后照片'), photo('备件照片')]
    },
    {
      id: 'WO004', code: 'GD-20261126-004', stationId: 'ST002',
      type: '其他', source: '租户直报',
      title: 'GL-02 换电柜无法联网',
      desc: '租户反馈柜体离线，换电小程序无法下单。',
      status: '待接单', handler: '', createdAt: '2026-11-26T08:40:00+08:00',
      acceptedAt: '', closedAt: '', result: '', photos: [], proof: []
    }
  ];

  const inspections = [
    {
      id: 'IN202611-ST001', stationId: 'ST001', month: '2026-11',
      planStatus: '已生成', recordStatus: '已打卡',
      executor: '李强', time: '2026-11-12T10:30:00+08:00', counted: true,
      items: [
        { key: 'appearance', name: '柜体外观与固定', result: '正常' },
        { key: 'power', name: '供电箱与线缆', result: '正常' },
        { key: 'earth', name: '接地与漏电保护', result: '正常' },
        { key: 'lock', name: '柜门锁具与照明', result: '异常', note: 'LP-01 柜内照明不亮' },
        { key: 'fire', name: '周边消防通道', result: '正常' }
      ],
      abnormal: 'LP-01 柜内照明不亮，已触发工单线索',
      photos: [photo('巡检照片')]
    },
    {
      id: 'IN202611-ST002', stationId: 'ST002', month: '2026-11',
      planStatus: '已生成', recordStatus: '未打卡',
      executor: '', time: '', counted: false, items: [], abnormal: '', photos: []
    }
  ];

  // 账单：两段按各自周期独立出账，不合并（硬约束②）；金额为演示值
  const bills = [
    {
      id: 'B001', tenantId: 'T1', stationId: 'ST001', type: 'rent',
      period: '2026Q4', cycle: '季度', amount: 8400, status: '待支付',
      dueDate: '2026-12-10', unit: '元/季', cabinetCode: 'LP-01'
    },
    {
      id: 'B002', tenantId: 'T1', stationId: 'ST001', type: 'power',
      period: '2026-10', cycle: '月度', amount: 1236.5, status: '已支付',
      dueDate: '2026-11-15', unit: '元/月', cabinetCode: 'LP-01'
    },
    {
      id: 'B003', tenantId: 'T1', stationId: 'ST001', type: 'maint',
      period: '2026Q4', cycle: '季度', amount: 900, status: '待支付',
      dueDate: '2026-12-10', unit: '元/季', cabinetCode: 'LP-01'
    },
    {
      id: 'B004', tenantId: 'T2', stationId: 'ST002', type: 'rent',
      period: '2026Q4', cycle: '季度', amount: 16800, status: '已支付',
      dueDate: '2026-11-30', unit: '元/季', cabinetCode: 'GL-01 / GL-02'
    }
  ];

  const messages = [
    {
      id: 'M001', type: '规划结论', title: '规划结论已下达：建设',
      relType: 'point', relId: 'PT003', time: '2026-11-24T16:40:00+08:00',
      sendStatus: '已发送', body: '新塘街道物流园南门 规划结论为「建设」，建设方案已上传。'
    },
    {
      id: 'M002', type: '验收结论', title: '验收结论：不合格，需整改',
      relType: 'point', relId: 'PT009', time: '2026-11-23T16:00:00+08:00',
      sendStatus: '已发送', body: '义桥镇工业园西门 验收不合格：供电箱未固定、柜位基础未找平。'
    },
    {
      id: 'M003', type: '派单', title: '新工单：LP-02 柜位供电空开跳闸',
      relType: 'workorder', relId: 'WO001', time: '2026-11-25T09:20:00+08:00',
      sendStatus: '已发送', body: '请尽快接单处理，处理完成后上传凭证回单。'
    },
    {
      id: 'M004', type: '账单', title: '2026Q4 租金账单已生成',
      relType: 'bill', relId: 'B001', time: '2026-11-26T09:00:00+08:00',
      sendStatus: '发送失败', body: '账单已生成并生效，通知发送失败不影响账单状态。'
    },
    {
      id: 'M005', type: '巡检提醒', title: '本月巡检未完成：瓜沥文体中心换电站',
      relType: 'station', relId: 'ST002', time: '2026-11-26T08:00:00+08:00',
      sendStatus: '已发送', body: '11 月巡检计划已生成，请按计划完成打卡。'
    }
  ];

  return {
    version: 1,
    // 离线演示也要有区县字典，否则上报页「所属区县」空着，提交时无处可选
    counties: [
      { id: 'C-XS', name: '萧山区', partnerId: 'P1' },
      { id: 'C-YH', name: '余杭区', partnerId: 'P2' }
    ],
    partners,
    tenants,
    points,
    tasks,
    stations,
    workorders,
    inspections,
    bills,
    messages,
    seq: { point: 36, workorder: 5, inspection: 2, bill: 5, message: 6, acceptance: 2 }
  };
}

// ---------------------------------------------------------------------------
// 基础存取
// ---------------------------------------------------------------------------

let cache = null;

function init(force) {
  if (force || !cache) {
    try {
      const stored = wx.getStorageSync(DB_KEY);
      cache = (stored && stored.version === 1) ? stored : seed();
    } catch (e) {
      cache = seed();
    }
    persist();
  }
  return cache;
}

function persist() {
  try {
    wx.setStorageSync(DB_KEY, cache);
  } catch (e) {
    console.warn('本地数据写入失败', e);
  }
}

function db() {
  if (!cache) init();
  return cache;
}

/**
 * 方案附件归一化。
 *
 * 服务端新版下发对象数组（{name, mime, url}），老版本与演示数据是纯文件名数组。
 * 统一成 {name, type, url}：type 给列表左侧角标用，否则角标是空白方块；
 * 有 url 说明是真附件，没有就是只登记了文件名（现场拿不到文件）。
 */
function normTaskFiles(list) {
  return (list || []).map(f => {
    if (typeof f === 'string') return { name: f, type: '附件', url: '', mime: '', size: 0 };
    const name = (f && f.name) || '附件';
    const isPdf = /pdf/i.test((f && f.mime) || '') || /\.pdf$/i.test(name);
    return { name, type: isPdf ? 'PDF' : '图片', url: (f && f.url) || '', mime: (f && f.mime) || '', size: (f && f.size) || 0 };
  });
}

/**
 * 用统一后端（PC 端与小程序共用）的数据回灌本地视图层。
 * 目的：数据只有一份（服务端），但页面渲染仍复用本地已有的派生逻辑
 * （pointStatus / decoratePoint / decorateOrder），不改页面代码。
 */
function hydrateFromUnified(u) {
  const countyOf = id => (u.counties || []).reduce((a, c) => (c.id === id ? c.name : a), '');
  const STATUS_IN = { '待派单': '待接单', '处理中': '处理中', '已回单': '已回单', '已闭环': '已闭环' };

  const points = (u.points || []).map(p => {
    const g = { site: [], around: [], power: [], build: { cabinet: [], power: [], site: [], meter: [], device: [] } };
    (p.photos || []).forEach((x, i) => {
      const item = {
        id: 'ph_' + p.id + '_' + i,
        url: x.url || '', label: x.label || '',
        shotAt: x.time || '', shotAtText: x.time || '',
        placeText: x.place || p.address || ''
      };
      if (x.cat === 'build') {
        const l = String(x.label || '');
        if (l.indexOf('供电') > -1) g.build.power.push(item);
        else if (l.indexOf('柜位') > -1) g.build.cabinet.push(item);
        else if (l.indexOf('电表') > -1) g.build.meter.push(item);
        else if (l.indexOf('设备') > -1) g.build.device.push(item);
        else g.build.site.push(item);
      } else if (g[x.cat]) {
        g[x.cat].push(item);
      } else {
        g.site.push(item);
      }
    });
    return {
      id: p.id, code: p.code, name: p.name, address: p.address,
      // 现场备注：远端库里的 remark，回灌时必须带上，否则小程序详情页看不到自己写的话
      remark: p.remark || '',
      // 施工参数与供电坐标：回灌漏一个，编辑页就显示空的，现场一保存反而把库里的值冲掉
      cable: p.cable || '',
      cableLen: Number(p.cableLen) || 0,
      cabinetCount: Number(p.cabinetCount) || 0,
      baseCount: Number(p.baseCount) || 0,
      powerLng: Number(p.powerLng) || '',
      powerLat: Number(p.powerLat) || '',
      powerAcc: Number(p.powerAcc) || 0,
      powerAt: p.powerAt || '',
      county: countyOf(p.countyId), partnerId: p.partnerId,
      // 编辑初选资料要用：区县外键（回填展示）与接收标记（是否已进入规划）
      countyId: p.countyId || '',
      received: !!p.received,
      revisedAt: p.revisedAt || '',
      revisedBy: p.revisedBy || '',
      revisedCount: p.revisedCount || 0,
      acc: p.acc || 0,
      lng: p.lng, lat: p.lat, stage: p.stage,
      planResult: p.planResult || '', archive: p.archive || '',
      photos: g,
      reporter: p.reporter || '', reporterRole: p.reporterRole || '',
      createdAt: p.createdAt, updatedAt: p.updatedAt || p.createdAt,
      stationId: p.stationId || '',
      // 挂起与建设实测：两端的判断都靠这两个字段，回灌漏了页面就看不到
      hold: p.hold || null,
      buildInfo: p.buildInfo || null,
      // 验收合格落点：阶段合格后仍停在「验收」，靠它区分待验收 / 已验收
      acceptedAt: p.acceptedAt || '',
      acceptedBy: p.acceptedBy || '',
      acceptedRound: p.acceptedRound || 0,
      logs: (p.logs || []).map(l => ({ time: l.at, text: l.text })),
      acceptance: (u.accepts || [])
        .filter(a => a.pointId === p.id)
        .map(a => ({ id: a.id, time: a.at, result: a.result, reason: a.items, by: a.who, photos: [] }))
    };
  });

  const stations = (u.stations || []).map(s => {
    const cabs = (u.cabinets || []).filter(c => c.stationId === s.id);
    return {
      id: s.id, pointId: s.pointId, name: s.name, address: s.address,
      county: countyOf(s.countyId), partnerId: s.partnerId,
      cabinetCount: cabs.length || s.N || 0,
      enabledAt: s.openedAt || '', updatedAt: s.openedAt || '',
      cabinets: cabs.map(c => ({
        id: c.id, code: c.code, status: c.state, tenantId: c.tenantId || ''
      }))
    };
  });

  const workorders = (u.orders || []).map(o => {
    const cab = (u.cabinets || []).reduce((a, c) => (c.id === o.cabinetId ? c : a), null);
    return {
      id: o.id, code: o.code || o.id, stationId: o.stationId,
      cabinetId: o.cabinetId || '', tenantId: (cab && cab.tenantId) || '',
      type: o.type, source: o.source, title: o.title || o.desc, desc: o.desc,
      status: STATUS_IN[o.status] || o.status,
      handler: o.assignee || '', createdAt: o.createdAt,
      acceptedAt: '', submittedAt: '', closedAt: o.closedAt || '',
      result: o.result || '', photos: [], proof: [],
      proofCount: o.proof || 0, needProof: false, sla: o.sla
    };
  });

  const inspections = (u.inspections || []).map(i => ({
    id: i.id, stationId: i.stationId, month: i.period,
    planStatus: '已生成',
    recordStatus: i.result === '未执行' ? '未打卡' : '已打卡',
    executor: i.who || '', time: i.at || '',
    counted: i.result !== '未执行',
    items: i.items || [], abnormal: i.abnormal || '', photos: []
  }));

  const bills = (u.bills || []).map(b => {
    const cab = (u.cabinets || []).reduce((a, c) => (c.id === b.cabinetId ? c : a), null);
    return {
      id: b.id, tenantId: b.tenantId, stationId: b.stationId,
      type: b.type, period: b.period, cycle: b.cycle, amount: b.amount,
      status: b.status, dueDate: b.dueDate, unit: '', cabinetCode: (cab && cab.code) || ''
    };
  });

  const messages = (u.messages || []).map(m => ({
    id: m.id, type: m.type, title: m.title,
    relType: m.relType || '', relId: m.relId || '',
    time: m.at, sendStatus: m.status, body: m.body || ''
  }));

  const nextOf = (arr, cut) => arr.reduce((n, x) => {
    const v = parseInt(String(x.id).replace(cut, ''), 10);
    return isNaN(v) ? n : Math.max(n, v);
  }, 0);

  cache = {
    version: 1,
    // 区县字典留给上报页选所属区县：我方/管理员没有固定管辖范围时，
    // 不能让「所属区县」空着默认落到第一个区县（点位会被挂到错的合作方名下）
    counties: (u.counties || []).map(c => ({ id: c.id, name: c.name, partnerId: c.partnerId || '' })),
    partners: (u.partners || []).map(p => ({
      id: p.id, name: p.short || p.name, contact: p.contact, phone: p.phone,
      counties: p.countyId ? [countyOf(p.countyId)] : []
    })),
    tenants: (u.tenants || []).map(t => ({
      id: t.id, name: t.name, contact: t.contact, phone: t.phone
    })),
    points,
    tasks: (u.tasks || []).map(t => ({
      id: t.id, pointId: t.pointId, planVersion: t.planVersion, issuedAt: t.issuedAt,
      cabinetCount: t.cabinetCount, powerCondition: t.powerCondition,
      requirement: t.requirement, files: normTaskFiles(t.files), status: t.status
    })),
    stations,
    workorders,
    inspections,
    bills,
    messages,
    seq: {
      point: nextOf(points, /[^0-9]/g),
      workorder: nextOf(workorders, /[^0-9]/g),
      inspection: nextOf(inspections, /[^0-9]/g),
      bill: nextOf(bills, /[^0-9]/g),
      message: nextOf(messages, /[^0-9]/g),
      acceptance: 0
    }
  };
  persist();
  return cache;
}

function reset() {
  cache = seed();
  persist();
  return cache;
}

function nextSeq(key) {
  const d = db();
  d.seq[key] = (d.seq[key] || 0) + 1;
  return d.seq[key];
}

function fail(code, message, extra) {
  return Object.assign({ ok: false, code, message }, extra || {});
}

function done(data, extra) {
  return Object.assign({ ok: true, data }, extra || {});
}

// ---------------------------------------------------------------------------
// 数据范围与状态映射
// ---------------------------------------------------------------------------

/** 数据范围：合作方仅本合作方 + 所辖区县；平台最高方（总部主体）全域；我方按授权；租户不见点位 */
function inScope(user, point) {
  if (!user || !point) return false;
  if (user.role === 'our') return true;
  if (user.role === 'partner') {
    const s = user.scope || {};
    // 平台最高方（总部主体）人员默认查看全部区域数据，不受主体 / 区域限制
    if (s.isPlatform) return true;
    const countyOk = !s.counties || s.counties.length === 0 || s.counties.indexOf(point.county) > -1;
    return point.partnerId === s.partnerId && countyOk;
  }
  return false;
}

/** 最新一轮验收记录：服务端按追加顺序下发，最后一条才是当前结论 */
function lastAcceptOf(point) {
  const arr = (point && point.acceptance) || [];
  return arr.length ? arr[arr.length - 1] : null;
}

/**
 * 是否已验收合格。阶段合格后仍停在「验收」（等站点启用），
 * 所以不能只看 stage，否则现场验收完了还一直显示「待验收」。
 */
function acceptPassedOf(point) {
  if (!point) return false;
  if (point.acceptedAt) return true;
  const last = lastAcceptOf(point);
  return !!(point.stage === '验收' && last && last.result === '合格');
}

/** 点位 → 小程序展示状态（STATE 映射，只读） */
function pointStatus(point) {
  if (!point) return { key: 'UNKNOWN', label: '—', tone: 'gray', desc: '' };
  const lastAccept = lastAcceptOf(point);
  const rejected = lastAccept && lastAccept.result === '不合格' && point.stage !== '验收';

  if (point.planResult === '不建设') {
    const key = point.archive === '无效' ? 'INVALID' : 'SPARE';
    return Object.assign({ key }, C.STATUS_DICT[key]);
  }
  if (rejected || (point.stage === '建设' && point.rework)) {
    return Object.assign({ key: 'RECTIFY' }, C.STATUS_DICT.RECTIFY);
  }
  // 挂起优先于「建设中」：现场已判定条件不满足，界面不能再显示成正常施工
  if (point.hold && point.hold.active) {
    return Object.assign({ key: 'HOLD' }, C.STATUS_DICT.HOLD);
  }
  switch (point.stage) {
    case '初选':
      return Object.assign({ key: 'PENDING_PLAN' }, C.STATUS_DICT.PENDING_PLAN);
    case '规划':
      return point.planResult === '建设'
        ? Object.assign({ key: 'APPROVED' }, C.STATUS_DICT.APPROVED)
        : Object.assign({ key: 'PLANNING' }, C.STATUS_DICT.PLANNING);
    case '建设':
      return Object.assign({ key: 'BUILDING' }, C.STATUS_DICT.BUILDING);
    case '验收':
      // 合格与待验收都在「验收」这一阶段，必须靠验收结论分开
      return acceptPassedOf(point)
        ? Object.assign({ key: 'PASSED' }, C.STATUS_DICT.PASSED)
        : Object.assign({ key: 'TO_ACCEPT' }, C.STATUS_DICT.TO_ACCEPT);
    case '启用':
      return Object.assign({ key: 'ENABLED' }, C.STATUS_DICT.ENABLED);
    default:
      return { key: 'UNKNOWN', label: point.stage || '—', tone: 'gray', desc: '' };
  }
}

/**
 * 完工照片拍平成一个数组
 *
 * 两种形状都要认，否则页面直接崩：
 *   服务端 / PC 端：photos 是扁平数组，每条 { cat:'build', label, url }
 *   小程序本地库：photos 按类别存对象，build 之下再按 cabinet/power/site/meter/device 分组
 */
function buildPhotosOf(point) {
  const ph = (point && point.photos) || null;
  if (!ph) return [];
  if (Array.isArray(ph)) return ph.filter(x => x && x.cat === 'build');
  const b = ph.build;
  if (!b) return [];
  if (Array.isArray(b)) return b;
  return Object.keys(b).reduce((acc, k) => acc.concat(Array.isArray(b[k]) ? b[k] : []), []);
}

/** 电表照片张数：编号与分类口径不同，统一按 label 里的「电表」认 */
function meterPhotoCountOf(point) {
  return buildPhotosOf(point).filter(x => /电表/.test(String((x && x.label) || ''))).length;
}

function decoratePoint(user, point) {
  const status = pointStatus(point);
  const partner = db().partners.find(p => p.id === point.partnerId);
  const task = db().tasks.find(t => t.pointId === point.id);
  const station = point.stationId ? db().stations.find(s => s.id === point.stationId) : null;

  // 完工实际用料：buildInfo 里有就用实际值；加字段前提交的老记录没有这三项，
  // 回退到上报时的计划值，并在页面上标「按上报计划」——把计划值当成实测值展示，
  // 验收岗就会拿一份没量过的数去判定。
  const bi = point.buildInfo || null;
  const bCable = (bi && bi.cable) || '';
  const bLen = bi && bi.cableLen != null ? Number(bi.cableLen) : null;
  const bBase = bi && bi.baseCount != null ? Number(bi.baseCount) : null;
  const usePlan = !bCable && !!point.cable;
  const showCable = bCable || (usePlan ? point.cable : '');
  const showLen = bCable ? bLen : (usePlan && point.cableLen != null ? Number(point.cableLen) : null);
  const showBase = bBase != null ? bBase : (point.baseCount != null ? Number(point.baseCount) : null);

  return Object.assign({}, point, {
    statusLabel: status.label,
    statusTone: status.tone,
    statusKey: status.key,
    statusDesc: status.desc,
    // 挂起信息：页面要显示「为什么挂着、谁挂的、什么时候」，避免现场反复追问
    holdInfo: (point.hold && point.hold.active) ? point.hold : null,
    holdText: (point.hold && point.hold.active)
      ? (point.hold.reason + '：' + point.hold.note) : '',
    holdAtText: (point.hold && point.hold.active) ? F.formatTime(point.hold.at) : '',
    buildInfo: point.buildInfo || null,
    // 完工资料卡片顶部两行：线材多少方多少米、基座几个
    buildSpecText: showCable ? (showCable + ' · ' + (showLen != null ? showLen + ' 米' : '长度未填')) : '',
    buildBaseText: showBase != null ? showBase + ' 个' : '',
    buildSpecFromPlan: usePlan,
    // 完工备注（现场提交时写的施工说明），卡片底部展示
    buildRemark: (bi && bi.note) || '',
    // 电表照片张数：建设页只读区与 PC 端核对都要能回答「读数有没有照片佐证」，
    // 光有数字没照片，后面电费对不上时无从追溯
    meterPhotoCount: meterPhotoCountOf(point),
    meterText: point.buildInfo && point.buildInfo.meterReading != null
      ? point.buildInfo.meterReading + ' kWh' : '',
    // 验收结论：合格后页面要能说清「谁、什么时候、第几轮判的」，否则现场只会看到状态变了却不知依据
    acceptPassed: acceptPassedOf(point),
    acceptedInfo: acceptPassedOf(point)
      ? {
        round: point.acceptedRound || (lastAcceptOf(point) || {}).round || 1,
        by: point.acceptedBy || (lastAcceptOf(point) || {}).by || '',
        atText: F.formatTime(point.acceptedAt || (lastAcceptOf(point) || {}).time)
      }
      : null,
    lastAccept: lastAcceptOf(point),
    // 现场修订痕迹：规划岗/现场都要看得出「这份初选资料后来改过几次、谁改的」
    revisedCount: point.revisedCount || 0,
    revisedBy: point.revisedBy || '',
    revisedAtText: point.revisedAt ? F.formatTime(point.revisedAt) : '',
    partnerName: partner ? partner.name : '—',
    coordText: F.coord(point.lng, point.lat),
    // 施工规格合一行：现场看的是「多少方、多少米、几柜几座」，不必拆成四行；
    // 老点位没有这些字段时留空，页面不显示空壳
    specText: point.cable
      ? point.cable + ' · 线路 ' + (Number(point.cableLen) || 0) + ' 米 · 柜体 ' +
        (Number(point.cabinetCount) || 0) + ' 个 · 基座 ' + (Number(point.baseCount) || 0) + ' 个'
      : '',
    // 供电接入点坐标：施工/抢修按它找配电箱
    powerCoordText: (Number(point.powerLng) > 1 && Number(point.powerLat) > 1)
      ? F.coord(point.powerLng, point.powerLat) : '',
    updatedText: F.formatTime(point.updatedAt),
    createdText: F.formatTime(point.createdAt),
    task: task || null,
    stationName: station ? station.name : '',
    canView: inScope(user, point)
  });
}

// ---------------------------------------------------------------------------
// 查询：点位（F-103 / F-104）
// ---------------------------------------------------------------------------

function listPoints(user, filter) {
  const all = db().points;
  const key = filter && filter.status;
  return all
    .filter(p => inScope(user, p))
    .map(p => decoratePoint(user, p))
    .filter(p => {
      if (!key || key === 'all') return true;
      if (key === 'todo') return ['PENDING_PLAN', 'PLANNING', 'APPROVED', 'BUILDING', 'RECTIFY'].indexOf(p.statusKey) > -1;
      return p.statusKey === key;
    })
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
}

function getPoint(user, id) {
  const point = db().points.find(p => p.id === id);
  if (!point) return fail('NOT_FOUND', '点位不存在');
  if (!inScope(user, point)) {
    // 越权：拒绝且不返回任何对象详情（REQ-038 / SCN-097）
    return fail('FORBIDDEN', '无权访问该点位', { denyTip: '该点位不在当前身份的数据范围内' });
  }
  return done(decoratePoint(user, point));
}

// ---------------------------------------------------------------------------
// F-102 初选上报
// ---------------------------------------------------------------------------

function submitPoint(user, payload) {
  const p = payload || {};
  const cats = C.PHOTO_CATEGORY.SELECT;
  const photos = p.photos || {};

  // 坐标必须取点于现场
  if (!F.isValidLocation(p.location)) {
    return fail('NO_LOCATION', '缺少现场定位坐标，请在现场重新取点', { missing: ['定位坐标'] });
  }

  // 三类照片齐备才可提交（9.24 已确认：缺类阻断）
  const missing = cats.filter(c => !F.hasItems(photos[c.key])).map(c => c.label);
  if (missing.length) {
    return fail('MATERIAL_INCOMPLETE', '资料不齐备：缺少 ' + missing.join('、'), { missing });
  }

  if (!p.name || !String(p.name).trim()) {
    return fail('NO_NAME', '请填写点位名称');
  }
  if (!p.address || !String(p.address).trim()) {
    return fail('NO_ADDRESS', '请填写点位地址');
  }

  // 幂等：同一提交令牌至多生成一条（SCN-029）
  if (p.token) {
    const existed = db().points.find(x => x.clientToken === p.token);
    if (existed) {
      return done(decoratePoint(user, existed), { duplicated: true });
    }
  }

  const county = (user.scope && user.scope.counties && user.scope.counties[0]) || p.county || '—';
  const partnerId = (user.scope && user.scope.partnerId) || p.partnerId || '';

  const seq = nextSeq('point');
  const now = new Date().toISOString();

  // 照片元信息统计：拍摄时间与位置由小程序采集，PC 端可据此核对是否现场拍摄
  const allPhotos = []
    .concat(photos.site || [], photos.around || [], photos.power || []);
  const withShotInfo = allPhotos.filter(x => x && x.shotAt).length;
  const withShotLoc = allPhotos.filter(x => x && x.shotLng !== null && x.shotLng !== undefined &&
    x.shotLat !== null && x.shotLat !== undefined).length;

  const point = {
    id: 'PT0' + seq,
    code: 'XJ-2026-00' + seq,
    name: String(p.name).trim(),
    address: String(p.address).trim(),
    county,
    partnerId,
    lng: p.location.lng,
    lat: p.location.lat,
    accuracy: p.location.accuracy || null,
    stage: '初选',
    planResult: '',
    archive: '',
    photos: {
      site: photos.site || [],
      around: photos.around || [],
      power: photos.power || []
    },
    photoSummary: {
      total: allPhotos.length,
      withShotInfo,
      withShotLoc
    },
    reporter: user.name,
    reporterRole: user.roleLabel,
    remark: p.remark || '',
    // 施工参数与供电坐标：离线兜底不做严格校验（离线时更不能把现场卡死），
    // 但字段必须原样落库——漏一个，联网后回灌就把现场填的数抹掉了
    cable: p.cable || '',
    cableLen: Number(p.cableLen) || 0,
    cabinetCount: Number(p.cabinetCount) || 0,
    baseCount: Number(p.baseCount) || 0,
    powerLng: Number(p.powerLng) || '',
    powerLat: Number(p.powerLat) || '',
    powerAcc: Number(p.powerAcc) || 0,
    powerAt: now,
    clientToken: p.token || '',
    createdAt: now,
    updatedAt: now,
    logs: [{
      time: now,
      text: '初选上报（现场坐标 + 三类照片齐备）；照片 ' + allPhotos.length +
        ' 张，含拍摄时间 ' + withShotInfo + ' 张、含拍摄位置 ' + withShotLoc + ' 张'
    }]
  };

  db().points.push(point);

  // 上报即进入待规划，并推送通知（通知状态与业务状态分列）
  db().messages.unshift({
    id: 'M0' + nextSeq('message'),
    type: '初选上报',
    title: '初选点位已上报：' + point.name,
    relType: 'point', relId: point.id,
    time: now, sendStatus: '已发送',
    body: point.reporter + ' 上报初选点位，等待 PC 端规划评估。'
  });

  persist();
  return done(decoratePoint(user, point));
}

// ---------------------------------------------------------------------------
// F-102b 初选资料修订（规划开始前）
// ---------------------------------------------------------------------------

/**
 * 修订初选资料：只有「已上报、尚未被我方接收」的点位可改。
 *
 * 规划岗一旦接收，点位就进入评估与方案链路；此时再改坐标和照片，
 * 等于让规划结论建立在另一份资料上，所以闸门与服务端保持一致。
 */
function revisePoint(user, payload) {
  const p = payload || {};
  const point = db().points.find(x => x.id === p.pointId);
  if (!point) return fail('NOT_FOUND', '点位不存在');
  if (!inScope(user, point)) {
    return fail('FORBIDDEN', '无权修改该点位', { denyTip: '该点位不在当前身份的数据范围内' });
  }
  if (user.role !== 'partner' && user.role !== 'our') {
    return fail('FORBIDDEN', '仅现场人员与我方规划岗可修订初选资料');
  }
  if (point.stage !== '初选' || point.received || point.planResult) {
    return fail('LOCKED', '该点位已进入规划评估（当前阶段：' + pointStatus(point).label + '），初选资料不可再修改');
  }

  if (!p.name || !String(p.name).trim()) return fail('NO_NAME', '请填写点位名称');
  if (String(p.name).trim().length > 40) return fail('INVALID', '点位名称不超过 40 字');
  if (!p.address || !String(p.address).trim()) return fail('NO_ADDRESS', '请填写点位地址');
  if (String(p.address).trim().length > 60) return fail('INVALID', '点位地址不超过 60 字');
  if (!F.isValidLocation(p.location)) {
    return fail('NO_LOCATION', '缺少现场定位坐标，请在现场重新取点', { missing: ['定位坐标'] });
  }

  const photos = p.photos || {};
  const alive = u => /^(\/api\/photos\/|https?:\/\/|data:image\/)/i.test(String(u || ''));
  const missing = C.PHOTO_CATEGORY.SELECT
    .filter(c => !(photos[c.key] || []).some(x => alive(x && x.url)))
    .map(c => c.label);
  if (missing.length) {
    return fail('MATERIAL_INCOMPLETE', '初选资料不齐备：缺少 ' + missing.join('、'), { missing });
  }

  const now = new Date().toISOString();
  const before = {
    name: point.name, address: point.address, remark: point.remark || '',
    lng: point.lng, lat: point.lat,
    cable: point.cable || '', cableLen: Number(point.cableLen) || 0,
    cabinetCount: Number(point.cabinetCount) || 0, baseCount: Number(point.baseCount) || 0,
    powerLng: Number(point.powerLng) || 0, powerLat: Number(point.powerLat) || 0,
    urls: ['site', 'around', 'power']
      .reduce((a, k) => a.concat((point.photos && point.photos[k]) || []), [])
      .map(x => String((x && x.url) || '')).sort().join('|')
  };

  point.name = String(p.name).trim();
  point.address = String(p.address).trim();
  point.remark = p.remark || '';
  point.cable = p.cable || '';
  point.cableLen = Number(p.cableLen) || 0;
  point.cabinetCount = Number(p.cabinetCount) || 0;
  point.baseCount = Number(p.baseCount) || 0;
  point.powerLng = Number(p.powerLng) || '';
  point.powerLat = Number(p.powerLat) || '';
  point.powerAcc = Number(p.powerAcc) || 0;
  point.powerAt = now;
  point.lng = p.location.lng;
  point.lat = p.location.lat;
  point.accuracy = p.location.accuracy || null;
  point.photos = {
    site: photos.site || [],
    around: photos.around || [],
    power: photos.power || []
  };
  const all = [].concat(point.photos.site, point.photos.around, point.photos.power);
  point.photoSummary = {
    total: all.length,
    withShotInfo: all.filter(x => x && x.shotAt).length,
    withShotLoc: all.filter(x => x && x.shotLng !== null && x.shotLng !== undefined &&
      x.shotLat !== null && x.shotLat !== undefined).length
  };
  point.revisedAt = now;
  point.revisedBy = user.name;
  point.revisedCount = (point.revisedCount || 0) + 1;
  point.updatedAt = now;

  const changes = [];
  if (before.name !== point.name) changes.push('名称');
  if (before.address !== point.address) changes.push('地址');
  if (before.remark !== point.remark) changes.push('现场备注');
  if (before.lng !== point.lng || before.lat !== point.lat) changes.push('坐标');
  if (before.cable !== point.cable) changes.push('线材');
  if (before.cableLen !== point.cableLen) changes.push('线路长度');
  if (before.cabinetCount !== point.cabinetCount) changes.push('柜体数量');
  if (before.baseCount !== point.baseCount) changes.push('混凝土基座');
  if (before.powerLng !== (Number(point.powerLng) || 0) ||
      before.powerLat !== (Number(point.powerLat) || 0)) changes.push('供电坐标');
  if (before.urls !== all.map(x => String((x && x.url) || '')).sort().join('|')) changes.push('照片');
  point.logs.push({
    time: now,
    text: '现场修订初选资料：' + (changes.join('、') || '未变更字段') + '（第 ' + point.revisedCount + ' 次）'
  });

  persist();
  return done(decoratePoint(user, point));
}

/**
 * 删除初选点位（本地兜底实现：服务端不可达时也能把误报点从视图里摘掉）。
 * 口径与服务端 deletePoint 完全一致，避免「离线删得掉、联网又回来」。
 */
function deletePoint(user, payload) {
  const p = payload || {};
  const point = db().points.find(x => x.id === p.pointId);
  if (!point) return fail('NOT_FOUND', '点位不存在');
  if (!inScope(user, point)) {
    return fail('FORBIDDEN', '无权删除该点位', { denyTip: '该点位不在当前身份的数据范围内' });
  }
  if (user.role !== 'partner' && user.role !== 'our') {
    return fail('FORBIDDEN', '仅现场人员与我方规划岗可删除初选点位');
  }
  if (point.stage !== '初选' || point.received || point.planResult) {
    return fail('LOCKED', '该点位已进入规划评估（当前阶段：' + pointStatus(point).label + '），不能删除');
  }

  const d = db();
  d.points = d.points.filter(x => x.id !== point.id);
  d.messages = (d.messages || []).map(m => (m.relType === 'point' && m.relId === point.id)
    ? Object.assign({}, m, { relId: '', status: '已失效' })
    : m);
  persist();
  return done({ id: point.id, code: point.code, name: point.name, deleted: true });
}

// ---------------------------------------------------------------------------
// F-104 建设任务
// ---------------------------------------------------------------------------

function listTasks(user) {
  return db().points
    .filter(p => inScope(user, p) && p.planResult === '建设' && p.stage !== '启用')
    .map(p => {
      const task = db().tasks.find(t => t.pointId === p.id);
      return Object.assign(decoratePoint(user, p), {
        task: task || null,
        taskStatus: task ? task.status : '方案未下达'
      });
    })
    .filter(x => x.task || x.stage === '建设' || x.stage === '验收')
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
}

function getTask(user, pointId) {
  const res = getPoint(user, pointId);
  if (!res.ok) return res;
  const task = db().tasks.find(t => t.pointId === pointId);
  return done(Object.assign(res.data, { task: task || null, cabinetCount: task ? task.cabinetCount : C.DEFAULT_CABINET_COUNT }));
}

// ---------------------------------------------------------------------------
// F-105 完工照片上传
// ---------------------------------------------------------------------------

function submitConstruction(user, payload) {
  const p = payload || {};
  const point = db().points.find(x => x.id === p.pointId);
  if (!point) return fail('NOT_FOUND', '点位不存在');
  if (!inScope(user, point)) return fail('FORBIDDEN', '无权操作该点位', { denyTip: '该点位不在当前身份的数据范围内' });
  // 现场人员（合作方施工队）与我方工程岗都能反馈建设结果
  if (user.role !== 'partner' && user.role !== 'our') return fail('FORBIDDEN', '仅现场人员可上传建设结果');

  // 未确认开工不得上传完工资料（SCN-031）：方案下达只是「纸上能建」，现场确认过才算开工
  if (point.stage !== '建设') {
    return fail('NOT_IN_BUILD', '当前阶段为「' + pointStatus(point).label + '」，不在建设阶段，无法上传完工资料');
  }
  // 挂起中不得提交建设结果：现场应先等平台恢复建设，否则等于绕过挂起结论
  if (point.hold && point.hold.active) {
    return fail('ON_HOLD', '站点已挂起（' + point.hold.reason + '），需平台恢复建设后才能提交');
  }

  const photos = p.photos || {};
  const missing = C.PHOTO_CATEGORY.BUILD.filter(c => c.required && !F.hasItems(photos[c.key])).map(c => c.label);
  if (missing.length) {
    return fail('MATERIAL_INCOMPLETE', '完工资料不齐备：缺少 ' + missing.join('、') + '，不得提交验收', { missing });
  }

  // 电表度数选填：并网前现场常常抄不到读数；填了就必须是有效数字
  let meterReading = null;
  if (p.meterReading !== undefined && p.meterReading !== null && String(p.meterReading).trim() !== '') {
    meterReading = Number(p.meterReading);
    if (!Number.isFinite(meterReading) || meterReading < 0) {
      return fail('METER_INVALID', '电表度数必须是不小于 0 的数字（单位 kWh）', { missing: ['电表度数'] });
    }
  }

  if (p.token) {
    const existed = db().points.find(x => x.buildToken === p.token);
    if (existed) return done(decoratePoint(user, existed), { duplicated: true });
  }

  const now = new Date().toISOString();
  point.photos = Object.assign({}, point.photos, { build: photos });
  point.stage = '验收';
  point.rework = false;
  point.buildToken = p.token || '';
  point.buildNote = p.note || '';
  point.buildInfo = {
    at: now, by: user.name,
    // 完工实际用料（现场在建设页填的实际值，不是上报计划值）
    cable: String(p.cable || '').trim(),
    cableLen: (p.cableLen === '' || p.cableLen == null) ? null : Number(p.cableLen),
    baseCount: (p.baseCount === '' || p.baseCount == null) ? null : Number(p.baseCount),
    meterReading,
    meterNo: String(p.meterNo || '').trim(),
    deviceCount: Number(p.deviceCount) || null,
    deviceNos: String(p.deviceNos || '').trim(),
    note: String(p.note || '').trim()
  };
  if (point.hold && point.hold.active) point.hold.active = false;
  point.updatedAt = now;
  point.logs = point.logs || [];
  point.logs.push({ time: now, text: '完工照片上传（柜位 / 供电 / 现场 / 电表齐备）' + (meterReading !== null ? '，电表首读 ' + meterReading + ' kWh' : '，电表度数待补') + '，转入待验收' });

  const task = db().tasks.find(t => t.pointId === point.id);
  if (task) task.status = '待验收';

  db().messages.unshift({
    id: 'M0' + nextSeq('message'),
    type: '完工上传',
    title: '完工资料已上传：' + point.name,
    relType: 'point', relId: point.id,
    time: now, sendStatus: '已发送',
    body: (meterReading !== null ? '电表首读 ' + meterReading + ' kWh；' : '') + '等待我方验收岗在平台端判定验收结论。'
  });

  persist();
  return done(decoratePoint(user, point));
}

// ---------------------------------------------------------------------------
// F-105b 站点挂起：现场条件无法满足建设方案，先不建设
// ---------------------------------------------------------------------------

function holdPoint(user, payload) {
  const p = payload || {};
  const point = db().points.find(x => x.id === p.pointId);
  if (!point) return fail('NOT_FOUND', '点位不存在');
  if (!inScope(user, point)) return fail('FORBIDDEN', '无权操作该点位', { denyTip: '该点位不在当前身份的数据范围内' });
  // 现场人员（合作方施工队）与我方工程岗都能申请挂起
  if (user.role !== 'partner' && user.role !== 'our') return fail('FORBIDDEN', '仅现场人员可申请挂起');
  if (point.stage !== '建设') {
    return fail('NOT_IN_BUILD', '当前阶段为「' + pointStatus(point).label + '」，只有建设中的站点可挂起');
  }
  if (point.hold && point.hold.active) return fail('INVALID', '该站点已处于挂起状态');

  const reason = String(p.reason || '').trim();
  const note = String(p.note || '').trim();
  if (!reason) return fail('INVALID', '请选择现场无法建设的原因');
  if (note.length < 5) return fail('INVALID', '请填写现场情况说明（至少 5 个字），运营据此判断后续处理');

  const now = new Date().toISOString();
  point.hold = { active: true, reason, note, at: now, by: user.name, source: '小程序', photos: 0 };
  point.updatedAt = now;
  point.logs = point.logs || [];
  point.logs.push({ time: now, text: '站点挂起：' + reason + '（' + note + '）' });

  const task = db().tasks.find(t => t.pointId === point.id);
  if (task) task.status = '已挂起';

  db().messages.unshift({
    id: 'M0' + nextSeq('message'),
    type: '建设挂起',
    title: '站点挂起待处理：' + point.name,
    relType: 'point', relId: point.id,
    time: now, sendStatus: '已发送',
    body: reason + '；' + note
  });

  persist();
  return done(decoratePoint(user, point));
}

// ---------------------------------------------------------------------------
// F-106 验收现场配合（只提交现场资料，不判定结论）
// ---------------------------------------------------------------------------

function submitAcceptanceSite(user, payload) {
  const p = payload || {};
  const point = db().points.find(x => x.id === p.pointId);
  if (!point) return fail('NOT_FOUND', '点位不存在');
  if (!inScope(user, point)) return fail('FORBIDDEN', '无权操作该点位', { denyTip: '该点位不在当前身份的数据范围内' });

  if (!F.hasItems(p.photos && p.photos.scene)) {
    return fail('MATERIAL_INCOMPLETE', '请至少上传 1 张验收现场照片', { missing: ['现场照片'] });
  }

  const now = new Date().toISOString();
  point.siteRecords = point.siteRecords || [];
  point.siteRecords.unshift({
    id: 'SR' + point.siteRecords.length + 1,
    time: now,
    by: user.name,
    role: user.roleLabel,
    note: p.note || '验收现场配合提交',
    photos: p.photos.scene
  });
  point.updatedAt = now;
  point.logs = point.logs || [];
  point.logs.push({ time: now, text: '现场配合提交（' + user.name + '）：拍照 / 整改复拍资料已上传，等待平台判定' });
  persist();

  return done(decoratePoint(user, point), {
    tip: '验收结论由我方平台判定，小程序仅做现场配合'
  });
}

// ---------------------------------------------------------------------------
// F-107 站点 / 柜位
// ---------------------------------------------------------------------------

function stationStat(station) {
  const cabinets = station.cabinets || [];
  const enabled = cabinets.filter(c => c.status !== '未启用').length;
  const rented = cabinets.filter(c => c.status === '已租').length;
  return {
    total: cabinets.length,
    enabled,
    rented,
    rentable: cabinets.filter(c => c.status === '可租赁').length,
    idle: Math.max(enabled - rented, 0),
    rentRate: enabled ? Math.round((rented / enabled) * 100) : 0
  };
}

function listStations(user, keyword) {
  const kw = (keyword || '').trim();
  return db().stations
    .filter(s => {
      if (user.role === 'tenant') return s.cabinets.some(c => c.tenantId === user.scope.tenantId);
      if (user.role === 'our') return true;
      const scope = user.scope || {};
      // 平台最高方（总部主体）默认查看全部区域站点
      if (scope.isPlatform) return true;
      const countyOk = !scope.counties || scope.counties.indexOf(s.county) > -1;
      return s.partnerId === scope.partnerId && countyOk;
    })
    .filter(s => !kw || s.name.indexOf(kw) > -1 || s.address.indexOf(kw) > -1)
    .map(s => {
      const stat = stationStat(s);
      return Object.assign({}, s, stat, {
        rentText: stat.rentRate + '%',
        enabledText: F.formatDate(s.enabledAt),
        updatedText: F.formatTime(s.updatedAt),
        // 同步延迟提示（STATE-U10）：最后更新超过 24h 时提示
        delayed: (Date.now() - new Date(s.updatedAt).getTime()) > 24 * 3600 * 1000
      });
    });
}

function getStation(user, id) {
  const station = db().stations.find(s => s.id === id);
  if (!station) return fail('NOT_FOUND', '站点不存在');
  const allowed = listStations(user).some(s => s.id === id);
  if (!allowed) return fail('FORBIDDEN', '无权访问该站点', { denyTip: '该站点不在当前身份的数据范围内' });

  const tenants = db().tenants;
  const cabinets = station.cabinets.map(c => {
    const t = tenants.find(x => x.id === c.tenantId);
    const meta = C.CABINET_STATUS[c.status] || { label: c.status, tone: 'gray' };
    return Object.assign({}, c, {
      statusLabel: meta.label,
      statusTone: meta.tone,
      tenantName: t ? t.name : '',
      // 空柜位不产生基本电费（9.6）
      powerNote: c.status === '已租' ? '按租户独立电表计量' : '空柜位不产生基本电费'
    });
  });

  const stat = stationStat(station);
  return done(Object.assign({}, station, stat, {
    cabinets,
    rentText: stat.rentRate + '%',
    enabledText: F.formatDate(station.enabledAt),
    updatedText: F.formatTime(station.updatedAt)
  }));
}

// ---------------------------------------------------------------------------
// F-108 月巡检
// ---------------------------------------------------------------------------

function listInspections(user) {
  const month = F.currentMonth();
  const stations = listStations(user);
  return stations.map(s => {
    const record = db().inspections.find(i => i.stationId === s.id && i.month === month);
    return {
      stationId: s.id,
      stationName: s.name,
      county: s.county,
      month,
      status: record && record.recordStatus === '已打卡' ? '已打卡' : '未打卡',
      executor: record ? record.executor : '',
      time: record ? record.time : '',
      timeText: record ? F.formatTime(record.time) : '',
      counted: record ? record.counted : false,
      abnormal: record ? record.abnormal : '',
      recordId: record ? record.id : ''
    };
  });
}

function getInspection(user, stationId) {
  const month = F.currentMonth();
  const record = db().inspections.find(i => i.stationId === stationId && i.month === month);
  return done(record || null);
}

function submitInspection(user, payload) {
  const p = payload || {};
  if (user.role !== 'partner') return fail('FORBIDDEN', '仅合作方维保员可提交巡检打卡');

  const station = db().stations.find(s => s.id === p.stationId);
  if (!station) return fail('NEED_STATION', '缺少巡检站点，不计入本月完成数');
  const allowed = listStations(user).some(s => s.id === p.stationId);
  if (!allowed) return fail('FORBIDDEN', '该站点不在当前身份的数据范围内，打卡无效');

  if (!p.executor) return fail('NEED_EXECUTOR', '缺少执行人，不计入本月完成数');
  if (!p.time) return fail('NEED_TIME', '缺少打卡时间，不计入本月完成数');
  if (!F.hasItems(p.photos && p.photos.scene)) {
    return fail('MATERIAL_INCOMPLETE', '请至少上传 1 张巡检照片', { missing: ['巡检照片'] });
  }
  const items = p.items || [];
  if (!items.length) return fail('NO_ITEMS', '请至少完成 1 项检查项');

  const month = F.currentMonth();
  const now = new Date().toISOString();
  const abnormalItems = items.filter(i => i.result === '异常');
  const abnormalText = p.abnormal || (abnormalItems.length
    ? abnormalItems.map(i => i.name + (i.note ? '：' + i.note : '')).join('；')
    : '');

  let record = db().inspections.find(i => i.stationId === p.stationId && i.month === month);
  if (!record) {
    record = {
      id: 'IN' + month.replace('-', '') + '-' + p.stationId,
      stationId: p.stationId,
      month,
      planStatus: '已生成',
      recordStatus: '已打卡',
      executor: '',
      time: '',
      counted: false,
      items: [],
      abnormal: '',
      photos: []
    };
    db().inspections.push(record);
  }

  const wasCounted = record.counted;
  record.recordStatus = '已打卡';
  record.executor = p.executor;
  record.time = p.time;
  record.items = items;
  record.abnormal = abnormalText;
  record.photos = p.photos.scene;
  record.counted = true;

  // 重复打卡：同一月同一站点至多计入一次
  if (wasCounted) {
    persist();
    return done({ record, stationName: station.name }, {
      duplicated: true,
      tip: '本月该站点已打卡，本次为更新记录，不重复计入完成数'
    });
  }

  // 异常上报触发后续工单线索
  if (abnormalText) {
    db().workorders.unshift({
      id: 'WO0' + nextSeq('workorder'),
      code: 'GD-' + now.slice(0, 10).replace(/-/g, '') + '-00' + nextSeq('workorder'),
      stationId: p.stationId,
      type: '其他',
      source: '巡检异常',
      title: station.name + ' 巡检异常线索',
      desc: abnormalText,
      status: '待接单',
      handler: '',
      createdAt: now,
      acceptedAt: '',
      closedAt: '',
      result: '',
      photos: p.photos.scene,
      proof: []
    });
  }

  db().messages.unshift({
    id: 'M0' + nextSeq('message'),
    type: '巡检打卡',
    title: '巡检已打卡：' + station.name,
    relType: 'station', relId: p.stationId,
    time: now, sendStatus: '已发送',
    body: p.executor + ' 完成 ' + month + ' 巡检' + (abnormalText ? '，并上报异常线索' : '，检查项均正常')
  });

  persist();
  return done({ record, stationName: station.name }, {
    tip: abnormalText ? '打卡成功，异常已生成工单线索' : '打卡成功，已计入本月完成数'
  });
}

// ---------------------------------------------------------------------------
// F-109 工单
// ---------------------------------------------------------------------------

function orderAllowed(user, order) {
  if (user.role === 'our') return true;
  if (user.role === 'partner') return listStations(user).some(s => s.id === order.stationId);
  if (user.role === 'tenant') {
    // 租户只可见本人柜位相关工单，避免同站点其他租户工单泄露
    const tid = user.scope.tenantId;
    if (order.tenantId) return order.tenantId === tid;
    const cab = db().stations
      .reduce((a, s) => a.concat(s.cabinets || []), [])
      .find(c => c.stationId === order.stationId || c.id === order.cabinetId);
    return !!(cab && cab.tenantId === tid);
  }
  return false;
}

function decorateOrder(user, o) {
  const station = db().stations.find(s => s.id === o.stationId);
  const meta = C.ORDER_STATUS[o.status] || { label: o.status, tone: 'gray' };
  return Object.assign({}, o, {
    stationName: station ? station.name : '—',
    statusLabel: meta.label,
    statusTone: meta.tone,
    createdText: F.formatTime(o.createdAt),
    closedText: o.closedAt ? F.formatTime(o.closedAt) : '',
    acceptedText: o.acceptedAt ? F.formatTime(o.acceptedAt) : '',
    slaText: '待确认'
  });
}

function listWorkorders(user, tab) {
  return db().workorders
    .filter(o => orderAllowed(user, o))
    .map(o => decorateOrder(user, o))
    .filter(o => {
      if (!tab || tab === 'all') return true;
      if (tab === 'todo') return o.status === '待接单' || o.status === '处理中' || o.status === '已回单';
      if (tab === 'closed') return o.status === '已闭环';
      return true;
    })
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

function getWorkorder(user, id) {
  const o = db().workorders.find(x => x.id === id);
  if (!o) return fail('NOT_FOUND', '工单不存在');
  if (!orderAllowed(user, o)) return fail('FORBIDDEN', '无权访问该工单', { denyTip: '该工单不在当前身份的数据范围内' });
  return done(decorateOrder(user, o));
}

function acceptOrder(user, id) {
  if (user.role !== 'partner') return fail('FORBIDDEN', '仅合作方维保员可接单');
  const o = db().workorders.find(x => x.id === id);
  if (!o) return fail('NOT_FOUND', '工单不存在');
  if (!orderAllowed(user, o)) return fail('FORBIDDEN', '无权操作该工单');
  if (o.status === '已闭环') return fail('ALREADY_CLOSED', '工单已闭环，无需接单');
  if (o.status === '处理中') return done(decorateOrder(user, o), { duplicated: true, tip: '该工单已被 ' + o.handler + ' 接单' });

  const now = new Date().toISOString();
  o.status = '处理中';
  o.handler = user.name;
  o.acceptedAt = now;
  persist();
  return done(decorateOrder(user, o));
}

function submitOrder(user, id, payload) {
  const p = payload || {};
  if (user.role !== 'partner') return fail('FORBIDDEN', '仅合作方维保员可回单');
  const o = db().workorders.find(x => x.id === id);
  if (!o) return fail('NOT_FOUND', '工单不存在');
  if (!orderAllowed(user, o)) return fail('FORBIDDEN', '无权操作该工单');
  if (o.status === '已闭环') return fail('ALREADY_CLOSED', '工单已闭环，重复回单不生效');
  if (o.status === '已回单') return fail('ALREADY_SUBMITTED', '工单已回单，等待我方平台闭环，不可重复回单');
  if (o.status === '待接单') return fail('NOT_ACCEPTED', '请先接单再回单');

  const proof = (p.photos && p.photos.proof) || [];
  const result = (p.result || '').trim();

  // 缺处理结果或凭证 → 保持处理中，拒绝闭环（STATE-W03 / SCN-091）
  if (!result || !proof.length) {
    o.status = '处理中';
    o.needProof = true;
    o.result = result || o.result || '';
    if (proof.length) o.proof = proof;
    persist();
    return fail('MISSING_PROOF', !result ? '请填写处理结果' : '请上传至少 1 张回单凭证（修复后照片）', {
      missing: [!result ? '处理结果' : '', !proof.length ? '回单凭证' : ''].filter(Boolean)
    });
  }

  const now = new Date().toISOString();
  // 回单只到「已回单」，闭环由我方平台执行（与 PC 端状态机一致，不再一端直接闭环）
  o.status = '已回单';
  o.result = result;
  o.proof = proof;
  o.photos = p.photosBefore || o.photos || [];
  o.submittedAt = now;
  o.handler = o.handler || user.name;
  o.needProof = false;
  persist();
  return done(decorateOrder(user, o), { tip: '回单成功，等待我方平台闭环' });
}

// ---------------------------------------------------------------------------
// F-110 消息通知
// ---------------------------------------------------------------------------

function listMessages(user) {
  return db().messages.map(m => Object.assign({}, m, {
    timeText: F.relativeTime(m.time),
    fullTime: F.formatTime(m.time),
    failed: m.sendStatus === '发送失败'
  }));
}

// ---------------------------------------------------------------------------
// F-111 租户侧（我的柜位 / 账单 / 报修，只读本人数据）
// ---------------------------------------------------------------------------

function tenantView(user) {
  if (user.role !== 'tenant') return fail('FORBIDDEN', '仅租户可访问');
  const tenantId = user.scope.tenantId;
  const tenant = db().tenants.find(t => t.id === tenantId);
  const cabinets = [];

  db().stations.forEach(s => {
    s.cabinets.forEach(c => {
      if (c.tenantId !== tenantId) return;
      const meta = C.CABINET_STATUS[c.status] || { label: c.status, tone: 'gray' };
      cabinets.push({
        id: c.id, code: c.code, stationId: s.id, stationName: s.name,
        address: s.address, status: c.status, statusLabel: meta.label, statusTone: meta.tone,
        county: s.county
      });
    });
  });

  const bills = db().bills
    .filter(b => b.tenantId === tenantId)
    .map(b => {
      const meta = C.BILL_TYPE[b.type] || { label: b.type, tone: 'gray' };
      const station = db().stations.find(s => s.id === b.stationId);
      return Object.assign({}, b, {
        typeLabel: meta.label,
        typeTone: meta.tone,
        stationName: station ? station.name : '—',
        amountText: F.money(b.amount),
        dueText: F.formatDate(b.dueDate),
        // 硬约束②：账期按各自周期独立，不做合并
        cycleText: b.cycle
      });
    })
    .sort((a, b) => (a.type > b.type ? 1 : -1));

  // 按账期分组：租金 / 电费 / 维保分别出账，不合并成一张账
  const groups = ['rent', 'power', 'maint'].map(type => {
    const meta = C.BILL_TYPE[type];
    return {
      type,
      label: meta.label,
      tone: meta.tone,
      list: bills.filter(b => b.type === type)
    };
  }).filter(g => g.list.length);

  const orders = db().workorders
    .filter(o => o.source === '租户直报' && o.reporterTenantId === tenantId)
    .map(o => decorateOrder(user, o));

  return done({
    tenant: tenant || { name: '—' },
    cabinets,
    bills,
    groups,
    orders,
    totalPending: bills.filter(b => b.status === '待支付')
      .reduce((sum, b) => sum + Number(b.amount || 0), 0)
  });
}

function submitRepair(user, payload) {
  const p = payload || {};
  if (user.role !== 'tenant') return fail('FORBIDDEN', '仅租户可报修');
  const view = tenantView(user);
  if (!view.ok) return view;
  const cabinet = view.data.cabinets.find(c => c.id === p.cabinetId);
  if (!cabinet) return fail('FORBIDDEN', '只能对本人所租柜位报修');
  if (!p.desc || !String(p.desc).trim()) return fail('NO_DESC', '请描述故障现象');
  if (!F.hasItems(p.photos && p.photos.proof)) {
    return fail('MATERIAL_INCOMPLETE', '请上传至少 1 张故障照片', { missing: ['故障照片'] });
  }

  const now = new Date().toISOString();
  const seq = nextSeq('workorder');
  const order = {
    id: 'WO0' + seq,
    code: 'GD-' + now.slice(0, 10).replace(/-/g, '') + '-0' + seq,
    stationId: cabinet.stationId,
    type: '其他',
    source: '租户直报',
    reporterTenantId: user.scope.tenantId,
    title: cabinet.code + ' 租户报修',
    desc: String(p.desc).trim(),
    status: '待接单',
    handler: '',
    createdAt: now,
    acceptedAt: '',
    closedAt: '',
    result: '',
    photos: p.photos.proof,
    proof: []
  };
  db().workorders.unshift(order);
  persist();
  return done(decorateOrder(user, order), { tip: '报修已提交，工单已进入待接单' });
}

// ---------------------------------------------------------------------------
// 工作台汇总
// ---------------------------------------------------------------------------

function dashboard(user) {
  if (user.role === 'tenant') {
    const view = tenantView(user);
    const d = view.ok ? view.data : { cabinets: [], bills: [], orders: [] };
    return {
      isTenant: true,
      cabinets: d.cabinets.length,
      pendingBills: d.bills.filter(b => b.status === '待支付').length,
      orders: d.orders.length
    };
  }

  const points = listPoints(user);
  const stations = listStations(user);
  const orders = listWorkorders(user);
  const inspections = listInspections(user);
  return {
    isTenant: false,
    totalPoints: points.length,
    pendingPlan: points.filter(p => p.statusKey === 'PENDING_PLAN').length,
    planning: points.filter(p => p.statusKey === 'PLANNING' || p.statusKey === 'APPROVED').length,
    building: points.filter(p => p.statusKey === 'BUILDING' || p.statusKey === 'RECTIFY').length,
    toAccept: points.filter(p => p.statusKey === 'TO_ACCEPT').length,
    enabled: points.filter(p => p.statusKey === 'ENABLED').length,
    stations: stations.length,
    rentable: stations.reduce((n, s) => n + s.rentable, 0),
    idle: stations.reduce((n, s) => n + s.idle, 0),
    pendingOrders: orders.filter(o => o.status === '待接单').length,
    doingOrders: orders.filter(o => o.status === '处理中').length,
    undoneInspection: inspections.filter(i => i.status === '未打卡').length,
    needActionPoints: points.filter(p => ['RECTIFY', 'TO_ACCEPT', 'APPROVED'].indexOf(p.statusKey) > -1).length
  };
}

module.exports = {
  // 仅供后端合并脚本读取初始演示数据（不访问 wx，纯函数）
  __seed: seed,
  // 统一后端数据回灌（PC 端与小程序共用同一库）
  __hydrateFromUnified: hydrateFromUnified,
  init,
  reset,
  db,
  inScope,
  pointStatus,
  listPoints,
  getPoint,
  submitPoint,
  revisePoint,
  deletePoint,
  listTasks,
  getTask,
  submitConstruction,
  holdPoint,
  submitAcceptanceSite,
  listStations,
  getStation,
  listInspections,
  getInspection,
  submitInspection,
  listWorkorders,
  getWorkorder,
  acceptOrder,
  submitOrder,
  listMessages,
  tenantView,
  submitRepair,
  dashboard,
  stationStat
};
