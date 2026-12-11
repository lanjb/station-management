const api = require('../../services/api');
const pageUtil = require('../../utils/page');

const TABS = [
  { key: 'todo', label: '待处理' },
  { key: 'closed', label: '已闭环' },
  { key: 'all', label: '全部' }
];

Page({
  data: {
    user: {},
    tabs: TABS,
    tab: 'todo',
    all: [],
    list: [],
    counts: { todo: 0, closed: 0, all: 0 },
    loading: true
  },

  onShow() {
    pageUtil.setTab(this, 3);
    const user = pageUtil.requireUser();
    if (!user) return;
    this.setData({ user });
    this.load(user);
  },

  onPullDownRefresh() {
    this.load(this.data.user, true);
  },

  load(user, refresh) {
    if (!user) return;
    api.listWorkorders(user, 'all').then(res => {
      const all = res.ok ? res.data : [];
      const counts = {
        todo: all.filter(o => o.status === '待接单' || o.status === '处理中').length,
        closed: all.filter(o => o.status === '已闭环').length,
        all: all.length
      };
      this.setData({ all, counts, loading: false });
      this.applyTab(this.data.tab, all);
      if (refresh) wx.stopPullDownRefresh();
    });
  },

  onTab(e) {
    const key = e.currentTarget.dataset.key;
    this.setData({ tab: key });
    this.applyTab(key, this.data.all);
  },

  applyTab(key, all) {
    let list = all;
    if (key === 'todo') list = all.filter(o => o.status === '待接单' || o.status === '处理中');
    if (key === 'closed') list = all.filter(o => o.status === '已闭环');
    this.setData({ list });
  },

  goDetail(e) {
    wx.navigateTo({ url: '/pages/workorder-detail/workorder-detail?id=' + e.currentTarget.dataset.id });
  }
});
