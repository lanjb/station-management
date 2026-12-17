const api = require('../../services/api');
const auth = require('../../utils/auth');
const pageUtil = require('../../utils/page');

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
      const counts = {};
      all.forEach(p => { counts[p.statusKey] = (counts[p.statusKey] || 0) + 1; });
      this.setData({ all, counts, loading: false });
      this.applyFilter(this.data.filter, all);
      if (refresh) wx.stopPullDownRefresh();
    });
  },

  onFilter(e) {
    const key = e.currentTarget.dataset.key;
    this.setData({ filter: key });
    this.applyFilter(key, this.data.all);
  },

  applyFilter(key, all) {
    let list = all;
    if (key === 'todo') {
      list = all.filter(p => ['PENDING_PLAN', 'PLANNING', 'APPROVED', 'BUILDING', 'RECTIFY'].indexOf(p.statusKey) > -1);
    } else if (key !== 'all') {
      list = all.filter(p => p.statusKey === key);
    }
    this.setData({ list });
  },

  goDetail(e) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: '/pages/point-detail/point-detail?id=' + id });
  },

  goReport() {
    wx.navigateTo({ url: '/pages/report/report' });
  }
});
