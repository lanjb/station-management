const api = require('../../services/api');
const pageUtil = require('../../utils/page');
const C = require('../../utils/constants');
const filters = require('../../utils/filters');

// 状态筛选（2026-12-31）：待建设 / 已挂起 / 待验收 / 已验收互不重叠；
// 「已挂起」是建设阶段等平台处理的，归自己一组，不再混在待建设里
const STATUS_FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'pending', label: '待建设' },
  { key: 'hold', label: '已挂起' },
  { key: 'accepting', label: '待验收' },
  { key: 'passed', label: '已验收' }
];

Page({
  data: {
    user: {},
    list: [],
    groups: [],
    others: [],
    loading: true,
    focusId: '',
    defaultCabinets: C.DEFAULT_CABINET_COUNT,
    // 筛选条件：区域只列登录人员拥有的区域；状态默认「全部」
    statusFilters: STATUS_FILTERS,
    statusFilter: 'all',
    statusCounts: {},
    countyOptions: [filters.ALL],
    countyIndex: 0,
    county: '',
    empty: false
  },

  onLoad(options) {
    this.setData({ focusId: options.pointId || '' });
  },

  onShow() {
    const user = pageUtil.requireUser();
    if (!user) return;
    if (user.role === 'tenant') {
      wx.reLaunch({ url: '/pages/tenant/tenant' });
      return;
    }
    this.setData({ user });
    this.load(user);
  },

  load(user) {
    this.setData({ loading: true });
    api.listTasks(user).then(res => {
      const list = res.ok ? res.data : [];
      // 区域选项跟着登录人员的区域走：本人范围外的区县即便有数据也不列；
      // 原选区县不在了（换身份/区域调整）自动退回「全部区域」
      const countyOptions = filters.countyOptions(list, user);
      const countyIndex = filters.indexOfCounty(countyOptions, this.data.county);
      const county = filters.countyOf(countyOptions, countyIndex);
      this.setData({ list, countyOptions, countyIndex, county, loading: false });
      this.applyFilter(this.data.statusFilter);
    });
  },

  onStatusFilter(e) {
    const key = e.currentTarget.dataset.key;
    this.setData({ statusFilter: key });
    this.applyFilter(key);
  },

  onCountyChange(e) {
    const countyIndex = Number(e.detail.value) || 0;
    const county = filters.countyOf(this.data.countyOptions, countyIndex);
    this.setData({ countyIndex, county });
    this.applyFilter(this.data.statusFilter);
  },

  /** 重置区域与状态筛选（空态里的「重置筛选」） */
  resetFilter() {
    this.setData({ statusFilter: 'all', county: '', countyIndex: 0 });
    this.applyFilter('all');
  },

  onEmptyAction() {
    if (this.data.county || this.data.statusFilter !== 'all') { this.resetFilter(); }
  },

  /** 先按区域收窄，再按状态筛选与分组；分组条数与状态计数都随所选区域一起变 */
  applyFilter(statusKey) {
    const list = this.data.list || [];
    const county = this.data.county || '';
    const inCounty = list.filter(x => filters.matchCounty(x, county));
    // 按现场要做的动作分组：待建设要现场做决定，待验收只需看进度，已验收就是等平台启用
    // 方案已下达但点位仍停在「规划」的，对现场来说也是待建设，不能沉到「其他状态」里
    const pendingAll = inCounty.filter(x => x.stage === '建设' || (x.task && x.stage === '规划'));
    // 挂起的不算待建设（2026-12-31 反馈）：已申请挂起等平台处理的单独归「已挂起」组，
    // 待建设组只留现场还能动手的，避免挂起项混在待建设里看着像没处理
    const hold = pendingAll.filter(x => !!x.holdInfo);
    const pending = pendingAll.filter(x => !x.holdInfo);
    const accepting = inCounty.filter(x => x.stage === '验收' && !x.acceptPassed);
    const passed = inCounty.filter(x => x.stage === '验收' && x.acceptPassed);
    const others = inCounty.filter(x => pendingAll.indexOf(x) < 0 && accepting.indexOf(x) < 0 && passed.indexOf(x) < 0);
    const baseGroups = [
      { key: 'pending', title: '待建设', desc: '具备条件就反馈建设结果，不具备就挂起', items: pending },
      { key: 'hold', title: '已挂起', desc: '现场条件暂不满足、已申请挂起，等平台处理后恢复', items: hold },
      { key: 'accepting', title: '待验收', desc: '建设结果已提交，等我方判定', items: accepting },
      { key: 'passed', title: '已验收', desc: '我方已判定合格，等启用站点后柜位才可租', items: passed }
    ];
    const sf = statusKey || 'all';
    // 「全部」也按组分别展示（含已挂起组），任一状态筛选只留对应组
    let groups = sf === 'all' ? baseGroups : baseGroups.filter(g => g.key === sf);
    groups = groups.filter(g => g.items.length);
    const statusCounts = {
      all: inCounty.length,
      pending: pending.length,
      hold: hold.length,
      accepting: accepting.length,
      passed: passed.length
    };
    // 状态筛选生效时「其他状态」只是参考信息，跟着收起；空态据此决定是否展示
    const empty = !groups.length && (sf !== 'all' || !others.length);
    this.setData({ groups, others, statusCounts, empty });
  },

  goDetail(e) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: '/pages/point-detail/point-detail?id=' + id });
  },

  goConstruction(e) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: '/pages/construction/construction?pointId=' + id });
  }
});
