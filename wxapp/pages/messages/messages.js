const api = require('../../services/api');
const pageUtil = require('../../utils/page');

Page({
  data: {
    user: {},
    list: [],
    shown: [],
    tab: 'all',
    loading: true
  },

  onShow() {
    const user = pageUtil.requireUser();
    if (!user) return;
    this.setData({ user });
    api.listMessages(user).then(res => {
      const list = res.ok ? res.data : [];
      this.setData({ list, loading: false });
      this.applyTab(this.data.tab, list);
    });
  },

  onTab(e) {
    const tab = e.currentTarget.dataset.key;
    this.setData({ tab });
    this.applyTab(tab, this.data.list);
  },

  applyTab(tab, list) {
    const shown = tab === 'failed' ? list.filter(m => m.failed) : list;
    this.setData({ shown });
  },

  goRelated(e) {
    const { reltype, relid } = e.currentTarget.dataset;
    if (!relid) return;
    if (reltype === 'point') {
      wx.navigateTo({ url: '/pages/point-detail/point-detail?id=' + relid });
    } else if (reltype === 'workorder') {
      wx.navigateTo({ url: '/pages/workorder-detail/workorder-detail?id=' + relid });
    } else if (reltype === 'station') {
      wx.switchTab({ url: '/pages/stations/stations' });
    } else if (reltype === 'bill') {
      wx.showToast({ title: '账单详情在租户端查看', icon: 'none' });
    }
  }
});
