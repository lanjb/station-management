/**
 * 全局常量与业务字典
 * 口径来源：《换电站管理-需求文档》v0.3.1 §3 角色 / §4 共享规则 / §7 小程序 F-101～F-111
 * 说明：所有金额、税率、SLA、巡检项清单等未取得取值的一律以「待确认」占位（§4.1）
 */

// ---------- 角色（§3.1 角色清单）----------
const ROLES = {
  PARTNER: 'partner',      // 第三方合作方现场人员（选址员 / 施工员 / 维保员）
  OUR: 'our',              // 我方现场人员
  TENANT: 'tenant'         // 换电柜企业（租户）—— 9.12 已确认开放，仅本人数据只读
};

const ROLE_LABEL = {
  partner: '合作方现场人员',
  our: '我方现场人员',
  tenant: '换电柜企业（租户）'
};

// ---------- 建设阶段（§3 五阶段：初选 → 规划 → 建设 → 验收 → 启用）----------
const STAGE = {
  INIT: '初选',
  PLAN: '规划',
  BUILD: '建设',
  ACCEPT: '验收',
  ENABLED: '启用'
};

// 小程序展示值 ↔ 建设阶段 / 规划结论术语映射（PRD-103 异常与边界）
const STATUS_DICT = {
  // key: 展示值
  PENDING_PLAN: { label: '待规划', tone: 'warn', desc: '已上报，PC 端尚未产生规划结论' },
  PLANNING: { label: '规划中', tone: 'blue', desc: 'PC 端地图评估与方案编制中' },
  APPROVED: { label: '已批准建设', tone: 'blue', desc: '规划结论为「建设」，等待方案下达施工' },
  BUILDING: { label: '建设中', tone: 'teal', desc: '建设方案已下达，施工中' },
  TO_ACCEPT: { label: '待验收', tone: 'warn', desc: '完工资料已上传，等待我方验收结论' },
  // 验收合格 ≠ 已启用：合格后站点等平台启用，柜位还不能租，但现场这条线已经走完了
  PASSED: { label: '验收合格', tone: 'ok', desc: '我方已判定验收合格，等待启用站点，柜位暂不可租' },
  ENABLED: { label: '已启用', tone: 'ok', desc: '验收合格并启用，柜位进入租赁' },
  SPARE: { label: '替补', tone: 'gray', desc: '「不建设」结论下的归档值，可再激活' },
  INVALID: { label: '无效', tone: 'gray', desc: '「不建设」结论下的归档值，不再推进' },
  RECTIFY: { label: '整改中', tone: 'danger', desc: '验收不合格，按原因整改后重新提交' },
  HOLD: { label: '已挂起', tone: 'warn', desc: '现场条件无法满足建设方案，暂不建设，等平台处理' }
};

// ---------- 站点挂起原因（现场选，运营据此决定等条件 / 改方案 / 换点）----------
const HOLD_REASONS = [
  '供电容量不足',
  '场地未落实',
  '业主 / 物业不同意',
  '承重或消防不满足',
  '进场条件受限（施工车辆进不去）',
  '现场条件与方案不一致',
  '其他'
];

// ---------- 柜位状态（STATE-C01～C03）----------
const CABINET_STATUS = {
  IDLE: { label: '未启用', tone: 'gray' },
  RENTABLE: { label: '可租赁', tone: 'blue' },
  RENTED: { label: '已租', tone: 'ok' }
};

// ---------- 工单状态（STATE-W01～W04）----------
// 与 PC 端、统一后端同一套工单状态机：待派单 → 处理中 → 已回单 → 已闭环
// 小程序侧把「待派单」显示为「待接单」（现场视角），其余字面一致
const ORDER_STATUS = {
  PENDING: { label: '待接单', tone: 'warn', key: 'pending' },
  DOING: { label: '处理中', tone: 'blue', key: 'doing' },
  RETURNED: { label: '已回单', tone: 'violet', key: 'doing' },
  WAIT_PROOF: { label: '待回单（缺凭证）', tone: 'danger', key: 'doing' },
  CLOSED: { label: '已闭环', tone: 'ok', key: 'closed' }
};

// ---------- 照片类别（REQ-050 / 9.24：系统判类别齐备，缺类阻断提交）----------
const PHOTO_CATEGORY = {
  // 初选上报三类：现场 / 周边 / 供电
  SELECT: [
    { key: 'site', label: '现场照片', required: true, desc: '点位现状全景' },
    { key: 'around', label: '周边照片', required: true, desc: '人流、道路、相邻业态' },
    { key: 'power', label: '供电照片', required: true, desc: '配电箱、接入位置' }
  ],
  // 完工上传：柜位 / 供电 / 现场 为齐备三类（服务端按标签判定），
  // 电表照片用于核对首读度数，设备照片用于留柜体铭牌与编号，二者不参与齐备判定
  BUILD: [
    { key: 'cabinet', label: '柜位照片', required: true, desc: '柜位落地与固定' },
    { key: 'power', label: '供电照片', required: true, desc: '接线、空开、接地' },
    { key: 'site', label: '现场照片', required: true, desc: '完工整体环境' },
    { key: 'meter', label: '电表照片', required: true, desc: '电表读数特写，数字要清晰' },
    { key: 'device', label: '设备照片', required: false, desc: '柜体铭牌 / 序列号（选填）' }
  ],
  // 巡检照片
  INSPECT: [
    { key: 'scene', label: '巡检照片', required: true, desc: '柜体与周边实拍' }
  ],
  // 工单回单凭证
  ORDER: [
    { key: 'proof', label: '回单凭证', required: true, desc: '修复后照片 / 处理凭证' }
  ],
  // 验收现场配合
  ACCEPT: [
    { key: 'scene', label: '现场照片', required: false, desc: '验收现场实拍' }
  ]
};

// ---------- 巡检检查项（9.9：清单 / 频次 / 标准 / SLA 平台可配，本轮不定义取值）----------
const INSPECTION_ITEMS = [
  { key: 'appearance', name: '柜体外观与固定', standard: '待确认' },
  { key: 'power', name: '供电箱与线缆', standard: '待确认' },
  { key: 'earth', name: '接地与漏电保护', standard: '待确认' },
  { key: 'lock', name: '柜门锁具与照明', standard: '待确认' },
  { key: 'fire', name: '周边消防通道', standard: '待确认' }
];

const INSPECTION_RESULT = [
  { key: 'normal', label: '正常' },
  { key: 'abnormal', label: '异常' },
  { key: 'na', label: '不适用' }
];

// ---------- 参数占位（§4.1：金额 / 税率 / SLA 一律不写死）----------
const PARAMS = [
  { key: 'R_in', name: '合作方场租单价', unit: '元/柜位/周期', value: null },
  { key: 'ΔR', name: '转租加价', unit: '元/柜位/周期', value: null },
  { key: 'R_out', name: '租户场租单价', unit: '元/柜位/周期', value: null },
  { key: 'E_base', name: '合作方电费单价', unit: '元/度', value: null },
  { key: 'ΔE_in', name: '合作方加价', unit: '元/度（含税）', value: 0.05 },
  { key: 'ΔE_out', name: '转售电加价', unit: '元/度', value: null },
  { key: 'M_out', name: '应收维保费', unit: '元/柜位/周期', value: null },
  { key: 'M_in', name: '应付维保费', unit: '元/柜位/周期', value: null }
];

// ---------- 默认站点落柜数（9.17：默认 2，可多可少逐站点配置）----------
const DEFAULT_CABINET_COUNT = 2;

// ---------- 账单类型（硬约束②：两段按各自周期独立出账，不合并）----------
const BILL_TYPE = {
  rent: { label: '租金', tone: 'blue' },
  power: { label: '电费', tone: 'teal' },
  maint: { label: '维保', tone: 'warn' }
};

module.exports = {
  ROLES,
  ROLE_LABEL,
  STAGE,
  STATUS_DICT,
  HOLD_REASONS,
  CABINET_STATUS,
  ORDER_STATUS,
  PHOTO_CATEGORY,
  INSPECTION_ITEMS,
  INSPECTION_RESULT,
  PARAMS,
  DEFAULT_CABINET_COUNT,
  BILL_TYPE
};
