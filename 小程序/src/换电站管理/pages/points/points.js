const api = require('../../services/api');
const auth = require('../../utils/auth');
const pageUtil = require('../../utils/page');
const filters = require('../../utils/filters');

const FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'todo', label: '待推进' },
  { key: 'PENDING_PLAN', label: '待规划' },
  { key: 'PLANNING', label: '规划中' },
  { key: 'APPROVED', label: '已批准' },
  { key: 'BUILDING', label: '建设中' },
  // 建设阶段挂起（现场条件不满足，等平台处理）：不放进「待推进」，
  // 但必须有自己的筛选项——否则挂起的点位只出现在「全部」里，现场以为丢了
  { key: 'HOLD', label: '已挂起' },
  { key: 'RECTIFY', label: '整改中' },
  { key: 'TO_ACCEPT', label: '待验收' },
  // 验收合格但站点未启用（statusKey=PASSED）：不补这项，合格点位在「待验收」和「已启用」里都找不到
  { key: 'PASSED', label: '验收合格' },
  { key: 'ENABLED', label: '已启用' },
  { key: 'SPARE', label: '替补' },
  { key: 'INVALID', label: '无效' }
];

Page({
  data: {
    user: {},
    filters: FILTERS,
    filter: 'all',
    list: [],
    all: [],
    counts: {},
    // 区域筛选（2026-12-31）：选项只列登录人员拥有的区域；默认「全部区域」
    countyOptions: [filters.ALL],
    countyIndex: 0,
    county: '',
    loading: true,
    canReport: false
  },

  onShow() {
    pageUtil.setTab(this, 1);
    const user = pageUtil.requireUser();
    if (!user) return;
    if (user.role === 'tenant') {
      wx.reLaunch({ url: '/pages/tenant/tenant' });
      return;
    }
    this.setData({ user, canReport: auth.can(user, 'point:report') });
    this.load(user);
  },

  onPullDownRefresh() {
    this.load(this.data.user, true);
  },

  load(user, refresh) {
    if (!user) return;
    this.setData({ loading: !refresh });
    api.listPoints(user).then(res => {
      const all = res.ok ? res.data : [];
      // 区域选项跟着登录人员的区域走：本人范围外的区县即便有数据也不列；
      // 原来选的区县不在了（换身份/区域调整）就自动退回「全部区域」
      const countyOptions = filters.countyOptions(all, user);
      const countyIndex = filters.indexOfCounty(countyOptions, this.data.county);
      const county = filters.countyOf(countyOptions, countyIndex);
      this.setData({ all, countyOptions, countyIndex, county, loading: false });
      this.applyFilter(this.data.filter);
      if (refresh) wx.stopPullDownRefresh();
    });
  },

  onFilter(e) {
    const key = e.currentTarget.dataset.key;
    this.setData({ filter: key });
    this.applyFilter(key);
  },

  onCountyChange(e) {
    const countyIndex = Number(e.detail.value) || 0;
    const county = filters.countyOf(this.data.countyOptions, countyIndex);
    this.setData({ countyIndex, county });
    this.applyFilter(this.data.filter);
  },

  /** 重置区域与状态筛选（空态里的「重置筛选」） */
  resetFilter() {
    this.setData({ filter: 'all', county: '', countyIndex: 0 });
    this.applyFilter('all');
  },

  onEmptyAction() {
    if (this.data.county || this.data.filter !== 'all') { this.resetFilter(); return; }
    this.goReport();
  },

  /** 先按区域收窄，再按状态筛；顶部各状态条数随所选区域一起变 */
  applyFilter(key) {
    const all = this.data.all || [];
    const county = this.data.county || '';
    const inCounty = all.filter(p => filters.matchCounty(p, county));
    const counts = { all: inCounty.length };
    inCounty.forEach(p => { counts[p.statusKey] = (counts[p.statusKey] || 0) + 1; });
    let list = inCounty;
    if (key === 'todo') {
      list = inCounty.filter(p => ['PENDING_PLAN', 'PLANNING', 'APPROVED', 'BUILDING', 'RECTIFY'].indexOf(p.statusKey) > -1);
    } else if (key !== 'all') {
      list = inCounty.filter(p => p.statusKey === key);
    }
    this.setData({ list, counts });
  },

  goDetail(e) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: '/pages/point-detail/point-detail?id=' + id });
  },

  goReport() {
    wx.navigateTo({ url: '/pages/report/report' });
  }
});
