'use strict';
/**
 * 换电站管理 —— 统一数据模型 v1.0
 * PC 端与小程序共用此模型，作为唯一真相源（Single Source of Truth）。
 * 任何一端新增实体/字段，必须先改这里。
 */

/* ============================ 枚举字典 ============================ */

const ENUM = {
  // 点位阶段（全链路，不可跳级）
  //
  // 2026-12-08 起「建设」拆成两段：
  //   待建设 —— 规划结论为「建设」、方案已下达，但现场还没确认能不能干；
  //   建设中 —— 现场在建设页点过「可以建设」，真正开工。
  // 拆的原因：以前方案一下达就打「建设中」，可现场可能还没进场、甚至根本进不去，
  // 工作台上的「建设中 17 个」既不是进度也不是待办，没法用。
  // 老库里的 '建设' 由 store.load() 归一成 '待建设'，不再作为合法值写入。
  POINT_STAGE: ['初选', '规划', '建设', '验收', '启用'],
  // 规划结论
  PLAN_RESULT: ['', '建设', '不建设'],
  // 不建设时必须归档，否则结论不成立
  ARCHIVE: ['', '无效', '替补'],
  // 站点状态
  STATION_STATE: ['未启用', '已启用', '已停用'],
  // 柜位状态
  CABINET_STATE: ['未启用', '可租赁', '已租', '停用'],
  // 工单状态（PC 端为全集，小程序「待接单」并入「待派单」）
  ORDER_STATUS: ['待派单', '处理中', '已回单', '已闭环'],
  // 工单来源（含两端并集：小程序有「租户直报」）
  ORDER_SOURCE: ['月巡检异常', '租户报修', '合作方上报', '平台派单', '租户直报', '平台录入'],
  // 工单等级
  ORDER_LEVEL: ['紧急', '一般', '低'],
  // 合同状态
  CONTRACT_STATUS: ['生效中', '即将到期', '已到期', '已终止'],
  // 账单状态
  BILL_STATUS: ['待支付', '已支付', '已逾期'],
  // 账单类型（应收租户三段）
  BILL_TYPE: ['rent', 'power', 'maint'],
  BILL_TYPE_CN: { rent: '场租', power: '电费', maint: '维保' },
  // 巡检结果
  INSPECT_RESULT: ['正常', '异常', '未执行'],
  // 验收结果
  ACCEPT_RESULT: ['合格', '不合格', '待判定'],
  // 照片类别（三类齐备=可接收；build 为建设完工照）
  PHOTO_CAT: ['site', 'around', 'power', 'build', 'inspect', 'proof', 'other'],
  PHOTO_CAT_CN: { site: '现场', around: '周边', power: '供电', build: '完工', inspect: '巡检', proof: '凭证', other: '其他' },
  // 合作方状态（合作中才能开通人员；已终止联动停用其全部账号，数据保留）
  PARTNER_STATUS: ['合作中', '待启用', '已终止'],
  // 合作方内部角色：管理员管人管数据范围，现场人员只看自己相关
  PARTNER_ROLE: ['admin', 'staff'],
  // 账号状态：停用后不能登录，历史数据与留痕保留
  USER_STATUS: ['启用', '停用'],
  // 现场岗位（与需求文档 §3 合作方现场人员对应）
  STAFF_TITLE: ['负责人', '选址员', '施工员', '维保员', '对账员'],
  // 角色能力（单级授权，REQ-049）
  ROLE_CAPS: ['*', 'point.submit', 'build.submit', 'point.receive', 'plan.assess', 'scheme.issue', 'accept.judge',
    'station.activate', 'workorder.dispatch', 'workorder.handle',
    'inspect.submit', 'billing.edit', 'contract.edit', 'export',
    'repair.submit', 'readonly.partner', 'readonly.tenant',
    // 合作方模块：建档合作方（我方）、管理本合作方人员（合作方管理员）
    'partner.manage', 'partner.staff.manage',
    // 账号注册与维护（我方管理员）：PC 端注册的账号即小程序手机号登录的账号
    'user.manage',
    // 区域（区县）管理：维护区域归属合作方，等同划定数据范围边界
    'region.manage'],
  // 待确认参数键（严禁编造数值）
  PARAM_KEYS: ['N', 'R_in', 'dR', 'E_base', 'dE_in', 'dE_out', 'M_in', 'M_out', 'tax',
    'partnerCycle', 'tenantCycle', 'slaHour']
};

/* ============================ 实体字段规范 ============================ */
/** required：新建时必填；enum：取值域；ref：外键目标；type：校验类型 */
const ENTITIES = {
  counties: {
    key: 'id', prefix: 'C-',
    fields: {
      id: { type: 'string', required: true },
      name: { type: 'string', required: true },
      city: { type: 'string', required: true },
      // 上级区域（自引用，可多级：市 → 区县 → 镇/街道）。空 = 顶级。
      // 层级只决定「谁能看到谁」：上级区域的合作方能看到下级区域的数据，
      // 但不改变点位/站点的归属主体（写操作仍按 partnerId 判）。
      parentId: { type: 'string', ref: 'counties' },
      // 非必填：允许先建区县、后挂合作方（建档顺序），「一区县一合作方」由 partners.countyId 保证
      partnerId: { type: 'string', ref: 'partners' }
    },
    unique: ['name'],
    rule: '一个区县唯一合作方（REQ-043）；上级区域可见下级数据，但归属主体不变'
  },
  partners: {
    key: 'id', prefix: 'PA-',
    fields: {
      id: { type: 'string', required: true },
      short: { type: 'string', required: true },
      name: { type: 'string', required: true },
      // 主区域（兼容单区域口径）：一个区县唯一合作方（REQ-043）
      countyId: { type: 'string', ref: 'counties', required: true },
      // 管辖区域集合：同一合作方可管多个区县，但每个区县只能归属一家（REQ-043）
      countyIds: { type: 'array' },
      contact: { type: 'string' },
      phone: { type: 'string' },
      scope: { type: 'string' },
      // 合作方管理员账号（合作方建档时自动开通，可管理本主体人员与数据范围）
      adminUserId: { type: 'string', ref: 'users' },
      // 平台最高方（总部主体）：该主体下的人员默认查看全部区域数据，不用逐个配数据区域
      isPlatform: { type: 'boolean' },
      status: { type: 'enum', values: ENUM.PARTNER_STATUS, required: true },
      since: { type: 'date' },
      createdAt: { type: 'datetime' },
      createdBy: { type: 'string' }
    },
    unique: ['name'],
    rule: '一个区县唯一合作方（REQ-043）；建档必须同时开通管理员账号'
  },
  tenants: {
    key: 'id', prefix: 'T',
    fields: {
      id: { type: 'string', required: true },
      name: { type: 'string', required: true },
      contact: { type: 'string' },
      phone: { type: 'string' },
      cycle: { type: 'enum', values: ['月', '季', '半年', '年'] }
    },
    unique: ['name']
  },
  points: {
    key: 'id', prefix: 'PT',
    fields: {
      id: { type: 'string', required: true },
      code: { type: 'string', required: true },
      name: { type: 'string', required: true },
      address: { type: 'string', required: true },
      // 现场备注：小程序上报时现场人员手填的一句话（≤200 字），PC 端接收与规划时要展示
      remark: { type: 'string' },
      // 施工规格（现场上报必填，规划备料与施工下单都以此为准）
      //   cable       线材截面：6方 / 10方（二选一，指 6mm² / 10mm² 铜芯线）
      //   cableLen    从供电接入点到柜体的线路长度（米，一位小数）
      //   cabinetCount 柜体数量（个）——方案与柜位创建要按它核
      //   baseCount   混凝土基座数量（个，柜体挂墙或利用既有基座时填 0）
      cable: { type: 'enum', values: ['6方', '10方'] },
      cableLen: { type: 'number' },
      cabinetCount: { type: 'number' },
      baseCount: { type: 'number' },
      // 供电接入点坐标：供电照片只拍到了箱子，箱子在哪条巷子里说不清，
      // 单独采一次坐标，后续施工/抢修按坐标导航找位置
      powerLng: { type: 'number' },
      powerLat: { type: 'number' },
      powerAcc: { type: 'number' },
      powerAt: { type: 'datetime' },
      countyId: { type: 'string', ref: 'counties', required: true },
      partnerId: { type: 'string', ref: 'partners', required: true },
      lng: { type: 'number', required: true },
      lat: { type: 'number', required: true },
      acc: { type: 'number' },
      stage: { type: 'enum', values: ENUM.POINT_STAGE, required: true },
      planResult: { type: 'enum', values: ENUM.PLAN_RESULT },
      archive: { type: 'enum', values: ENUM.ARCHIVE },
      received: { type: 'boolean' },
      reporter: { type: 'string' },
      reporterRole: { type: 'string' },
      // 上报人账号 ID：现场人员「只看自己相关的数据」按此判定，避免靠姓名匹配
      reporterId: { type: 'string' },
      stationId: { type: 'string', ref: 'stations' },
      // 挂起：现场实际条件无法满足建设方案时先不建设，{active,reason,note,at,by,closedAt,resumeNote}
      hold: { type: 'any' },
      // 建设实测：电表首读、表号、柜体数量与编号，验收与后续抄表的依据
      buildInfo: { type: 'any' },
      // 验收合格落点：合格后阶段仍停在「验收」（等站点启用），靠这三个字段区分「待验收」与「验收合格待启用」
      acceptedAt: { type: 'datetime' },
      acceptedBy: { type: 'string' },
      acceptedRound: { type: 'number' },
      // 现场修订痕迹：规划开始前允许现场改正名称/地址/备注/坐标并重拍照片，
      // 规划岗看到这三个字段就知道手里的资料是「现场后来改过的」
      revisedAt: { type: 'datetime' },
      revisedBy: { type: 'string' },
      revisedCount: { type: 'number' },
      createdAt: { type: 'datetime' },
      updatedAt: { type: 'datetime' },
      photos: { type: 'array' },   // [{cat,label,time,place,tint,url}]
      judges: { type: 'array' },   // [{who,at,result,archive,basis}]
      logs: { type: 'array' }      // [{at,text,source}]
    },
    unique: ['code'],
    rule: '阶段不可跳级；不建设必须归档（无效/替补）并填原因'
  },
  stations: {
    key: 'id', prefix: 'ST',
    fields: {
      id: { type: 'string', required: true },
      code: { type: 'string', required: true },
      name: { type: 'string', required: true },
      pointId: { type: 'string', ref: 'points', required: true },
      countyId: { type: 'string', ref: 'counties', required: true },
      partnerId: { type: 'string', ref: 'partners', required: true },
      address: { type: 'string' },
      lng: { type: 'number' },
      lat: { type: 'number' },
      N: { type: 'number', required: true },
      state: { type: 'enum', values: ENUM.STATION_STATE, required: true },
      openedAt: { type: 'string' },
      rentable: { type: 'number' }
    },
    unique: ['code', 'pointId'],
    rule: '站点必须挂在已验收合格的点位上，一对一'
  },
  cabinets: {
    key: 'id', prefix: 'CB',
    fields: {
      id: { type: 'string', required: true },
      code: { type: 'string', required: true },
      stationId: { type: 'string', ref: 'stations', required: true },
      state: { type: 'enum', values: ENUM.CABINET_STATE, required: true },
      tenantId: { type: 'string', ref: 'tenants' },
      contractId: { type: 'string', ref: 'contracts' }
    },
    unique: ['code'],
    rule: '柜位未启用不可租赁；已租必须有合同'
  },
  schemes: {
    key: 'id', prefix: 'SC',
    fields: {
      id: { type: 'string', required: true },
      pointId: { type: 'string', ref: 'points', required: true },
      ver: { type: 'string', required: true },
      cabinets: { type: 'number', required: true },
      power: { type: 'string' },
      spec: { type: 'string' },
      issuedAt: { type: 'string' },
      issuedBy: { type: 'string' },
      editedAt: { type: 'string' },
      editedBy: { type: 'string' },
      files: { type: 'array' }
    },
    rule: '下达方案即点位进入建设态'
  },
  tasks: {
    key: 'id', prefix: 'TK',
    fields: {
      id: { type: 'string', required: true },
      pointId: { type: 'string', ref: 'points', required: true },
      planVersion: { type: 'string' },
      issuedAt: { type: 'string' },
      cabinetCount: { type: 'number' },
      powerCondition: { type: 'string' },
      requirement: { type: 'string' },
      files: { type: 'array' },
      status: { type: 'enum', values: ['待施工', '施工中', '待验收', '已验收', '整改中'] }
    }
  },
  builds: {
    key: 'pointId',
    fields: {
      pointId: { type: 'string', ref: 'points', required: true },
      started: { type: 'string' },
      finished: { type: 'string' },
      submittedAt: { type: 'string' },
      photos: { type: 'number' },
      powerOk: { type: 'boolean' },
      note: { type: 'string' },
      // 完工实际用料：线材 / 长度 / 基座数（与上报计划值同字段名，含义是实际用量）
      cable: { type: 'enum', values: ['6方', '10方'] },
      cableLen: { type: 'number' },
      baseCount: { type: 'number' },
      meterReading: { type: 'number' },
      meterNo: { type: 'string' },
      deviceCount: { type: 'number' },
      deviceNos: { type: 'string' },
      by: { type: 'string' }
    },
    rule: '完工照片三类（柜位/供电/现场）齐全才可提交验收'
  },
  accepts: {
    key: 'id', prefix: 'AC',
    fields: {
      id: { type: 'string', required: true },
      pointId: { type: 'string', ref: 'points', required: true },
      who: { type: 'string', required: true },
      at: { type: 'string', required: true },
      result: { type: 'enum', values: ENUM.ACCEPT_RESULT, required: true },
      items: { type: 'string' },
      round: { type: 'number' }
    },
    rule: '复验不限次数，round 递增'
  },
  contracts: {
    key: 'id', prefix: 'HT-',
    fields: {
      id: { type: 'string', required: true },
      tenantId: { type: 'string', ref: 'tenants', required: true },
      stationId: { type: 'string', ref: 'stations', required: true },
      cabinetId: { type: 'string', ref: 'cabinets', required: true },
      start: { type: 'date', required: true },
      end: { type: 'date', required: true },
      cycle: { type: 'enum', values: ['月', '季', '半年', '年'], required: true },
      deposit: { type: 'number' },
      status: { type: 'enum', values: ENUM.CONTRACT_STATUS, required: true }
    },
    rule: '一柜一合同，起止日期不可倒置'
  },
  meters: {
    key: 'id', prefix: 'MR',
    fields: {
      id: { type: 'string', required: true },
      target: { type: 'string', required: true },
      stationId: { type: 'string', ref: 'stations' },
      cabinetId: { type: 'string', ref: 'cabinets' },
      period: { type: 'string', required: true },
      start: { type: 'number', required: true },
      end: { type: 'number', required: true },
      by: { type: 'string' },
      at: { type: 'string' },
      source: { type: 'string' }
    },
    rule: '用量 = 止 − 起；止 ≤ 起 时用量无效，不得出电费'
  },
  bills: {
    key: 'id', prefix: 'BL',
    fields: {
      id: { type: 'string', required: true },
      tenantId: { type: 'string', ref: 'tenants', required: true },
      stationId: { type: 'string', ref: 'stations' },
      cabinetId: { type: 'string', ref: 'cabinets' },
      type: { type: 'enum', values: ENUM.BILL_TYPE, required: true },
      period: { type: 'string', required: true },
      cycle: { type: 'string' },
      amount: { type: 'number' },       // null 表示参数未确认，禁止出金额
      status: { type: 'enum', values: ENUM.BILL_STATUS, required: true },
      dueDate: { type: 'date' }
    },
    rule: '两段账期（合作方/租户）各自出账，不合并'
  },
  inspections: {
    key: 'id', prefix: 'IN',
    fields: {
      id: { type: 'string', required: true },
      stationId: { type: 'string', ref: 'stations', required: true },
      period: { type: 'string', required: true },
      who: { type: 'string' },
      at: { type: 'string' },
      items: { type: 'array' },          // 明细：[{key,name,result,note}]
      itemCount: { type: 'number' },     // 巡检项总数（PC 端原只有计数）
      abnormal: { type: 'string' },      // 异常描述
      abnormalCount: { type: 'number' }, // 异常项数量
      result: { type: 'enum', values: ENUM.INSPECT_RESULT, required: true },
      photos: { type: 'array' }
    },
    rule: '异常项必须挂工单，未执行要留痕'
  },
  orders: {
    key: 'id', prefix: 'WO-',
    fields: {
      id: { type: 'string', required: true },
      code: { type: 'string' },
      stationId: { type: 'string', ref: 'stations', required: true },
      cabinetId: { type: 'string', ref: 'cabinets' },
      type: { type: 'string', required: true },
      title: { type: 'string' },
      desc: { type: 'string', required: true },
      source: { type: 'enum', values: ENUM.ORDER_SOURCE },
      createdAt: { type: 'string', required: true },
      level: { type: 'enum', values: ENUM.ORDER_LEVEL },
      assignee: { type: 'string' },
      status: { type: 'enum', values: ENUM.ORDER_STATUS, required: true },
      sla: { type: 'number' },           // null = 待确认
      closedAt: { type: 'string' },
      proof: { type: 'number' },
      parts: { type: 'string' },
      result: { type: 'string' },
      photos: { type: 'array' }
    },
    rule: '派单→处理中→已回单→已闭环；回单需结果+凭证，缺凭证禁止闭环'
  },
  messages: {
    key: 'id', prefix: 'M',
    fields: {
      id: { type: 'string', required: true },
      type: { type: 'string', required: true },
      title: { type: 'string', required: true },
      to: { type: 'string' },
      at: { type: 'string' },
      status: { type: 'enum', values: ['已发送', '发送失败', '待发送'] },
      relType: { type: 'string' },
      relId: { type: 'string' },
      body: { type: 'string' }
    }
  },
  logs: {
    key: 'id', prefix: 'LG-',
    fields: {
      id: { type: 'string' },
      at: { type: 'string', required: true },
      who: { type: 'string', required: true },
      role: { type: 'string' },
      action: { type: 'string', required: true },
      obj: { type: 'string' },
      source: { type: 'enum', values: ['PC', '小程序', '系统'] }
    }
  },
  marks: {
    key: 'id', prefix: 'MK',
    fields: {
      id: { type: 'string', required: true },
      type: { type: 'enum', values: ['竞品点位', '商业环境'], required: true },
      name: { type: 'string', required: true },
      lng: { type: 'number', required: true },
      lat: { type: 'number', required: true },
      source: { type: 'string' },
      by: { type: 'string' },
      at: { type: 'string' },
      note: { type: 'string' }
    }
  },
  users: {
    key: 'id', prefix: 'U',
    fields: {
      id: { type: 'string', required: true },
      name: { type: 'string', required: true },
      role: { type: 'string', required: true },
      partnerId: { type: 'string', ref: 'partners' },   // 合作方身份绑定
      tenantId: { type: 'string', ref: 'tenants' },     // 租户身份绑定
      // 合作方内部角色：admin 管本主体人员与范围；staff 只看自己相关
      partnerRole: { type: 'enum', values: ENUM.PARTNER_ROLE },
      // 现场岗位（选址员 / 施工员 / 维保员 / 对账员）
      title: { type: 'string' },
      // 负责站点：空数组 = 本合作方全部站点；非空 = 仅这些站点
      stationIds: { type: 'array' },
      status: { type: 'enum', values: ENUM.USER_STATUS },
      scope: { type: 'string' },
      // 完整手机号（11 位，全站唯一）：既是对外展示的联系方式，也是两端登录凭据
      // （PC 端：手机号 + 密码；小程序：微信手机号一键验证，号须与这里一致）。
      // 展示一律走 rules.maskPhone 打码，接口不下发完整号。
      phone: { type: 'string' },
      // 可选别名：PC 端也能用它登录（手机号 + 密码 / 用户名 + 密码 二者皆可）
      // 内部管理账号用短名（如 Admin）方便登录；不区分大小写，全局唯一
      username: { type: 'string' },
      // PC 端登录密码：scrypt$salt$hash，不可逆；接口任何情况下都不下发
      passwordHash: { type: 'string' },
      passwordAt: { type: 'datetime' },
      // 小程序免密登录凭据：微信 openid。
      // 小程序没拿到「手机号快速验证」权限时（未认证主体），靠它静默登录：
      // 用户在小程序里取得 6 位绑定码，管理员在 PC 端输入即完成绑定。
      // 一个微信号只能绑一个账号；对外只下发掩码。
      wxOpenid: { type: 'string' },
      wxOpenidAt: { type: 'datetime' },
      last: { type: 'string' },
      createdAt: { type: 'datetime' },
      createdBy: { type: 'string' },
      // 软删除标记（2026-12-30）：true = 已删除（状态同步为「已删除」，记录与历史数据保留，不能登录）
      deleted: { type: 'boolean' },
      deletedAt: { type: 'datetime' },
      deletedBy: { type: 'string' }
    },
    rule: '合作方人员必须绑定 partnerId；数据范围由 partnerId + stationIds 外键决定，不解析 scope 文案'
  },
  roles: {
    key: 'id',
    fields: {
      id: { type: 'string', required: true },
      name: { type: 'string', required: true },
      short: { type: 'string' },
      caps: { type: 'array', required: true }
    }
  },
  params: {
    key: 'key',
    fields: {
      key: { type: 'string', required: true },
      label: { type: 'string', required: true },
      unit: { type: 'string' },
      value: { type: 'any' },          // null = 待确认
      status: { type: 'enum', values: ['pending', 'confirmed'], required: true },
      note: { type: 'string' }
    },
    rule: 'value 为 null 时全站显示「待确认」，禁止用 0 或估算值代替'
  }
};

/** 集合清单：顺序即依赖顺序（外键先建） */
const COLLECTIONS = Object.keys(ENTITIES);

/* ============================ 校验 ============================ */

function typeOk(type, v) {
  if (v === null || v === undefined) return true;   // 非必填为空交由 required 判断
  switch (type) {
    case 'string': return typeof v === 'string';
    case 'number': return typeof v === 'number' && !Number.isNaN(v);
    case 'boolean': return typeof v === 'boolean';
    case 'array': return Array.isArray(v);
    case 'date': return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v);
    case 'datetime': return typeof v === 'string' && v.length >= 10;
    case 'enum': return true;
    case 'any': return true;
    default: return true;
  }
}

/**
 * 校验单条记录
 * @returns {string[]} 错误列表，空数组=通过
 */
function validate(collection, rec, db) {
  const def = ENTITIES[collection];
  if (!def) return ['未知集合：' + collection];
  const errs = [];

  for (const [name, f] of Object.entries(def.fields)) {
    const v = rec[name];
    if (f.required && (v === undefined || v === null || v === '')) {
      errs.push(collection + '.' + name + ' 必填');
      continue;
    }
    if (!typeOk(f.type, v)) {
      errs.push(collection + '.' + name + ' 类型应为 ' + f.type + '，实际 ' + (typeof v));
      continue;
    }
    if (f.type === 'enum' && v !== undefined && v !== null && v !== '' && f.values && !f.values.includes(v)) {
      errs.push(collection + '.' + name + ' 取值「' + v + '」不在字典内：' + f.values.filter(Boolean).join('/'));
    }
    if (f.ref && v && db && Array.isArray(db[f.ref])) {
      if (!db[f.ref].some(x => x[ENTITIES[f.ref].key] === v)) {
        errs.push(collection + '.' + name + ' 指向不存在的 ' + f.ref + '：' + v);
      }
    }
  }

  if (def.unique) {
    for (const u of def.unique) {
      if (rec[u] === undefined || rec[u] === '') continue;
      const dup = (db[collection] || []).filter(x => x[def.key] !== rec[def.key] && x[u] === rec[u]);
      if (dup.length) errs.push(collection + '.' + u + ' 重复：' + rec[u] + '（已存在 ' + dup[0][def.key] + '）');
    }
  }
  return errs;
}

/** 全库校验（外键 + 唯一 + 枚举） */
function validateAll(db) {
  const all = [];
  for (const c of COLLECTIONS) {
    if (c === 'builds') continue;               // 以 pointId 为键的对象，单独校验
    (db[c] || []).forEach(r => {
      validate(c, r, db).forEach(e => all.push(e));
    });
  }
  return all;
}

/** 下一个业务编号：XJ-YYYY-NNNN */
function nextPointCode(db, countyName, year) {
  const pre = (countyName || '').slice(0, 1) === '余' ? 'YH' : 'XJ';
  const y = year || new Date().getFullYear();
  const nums = (db.points || [])
    .map(p => String(p.code || ''))
    .filter(c => c.startsWith(pre + '-' + y + '-'))
    .map(c => Number(c.split('-').pop()))
    .filter(n => !Number.isNaN(n));
  const next = (nums.length ? Math.max(...nums) : 0) + 1;
  return pre + '-' + y + '-' + String(next).padStart(4, '0');
}

/** 下一个实体 ID：PT013 */
function nextId(db, collection) {
  const def = ENTITIES[collection];
  const prefix = def.prefix || '';
  const nums = (db[collection] || [])
    .map(x => String(x[def.key] || ''))
    .filter(k => k.startsWith(prefix))
    .map(k => Number(k.slice(prefix.length).replace(/\D.*$/, '')))
    .filter(n => !Number.isNaN(n) && n > 0);
  const width = collection === 'points' ? 3 : 2;
  return prefix + String((nums.length ? Math.max(...nums) : 0) + 1).padStart(width, '0');
}

module.exports = { ENUM, ENTITIES, COLLECTIONS, validate, validateAll, nextPointCode, nextId };
