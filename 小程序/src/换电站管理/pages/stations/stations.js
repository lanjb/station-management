const api = require('../../services/api');
const pageUtil = require('../../utils/page');

Page({
  data: {
    user: {},
    keyword: '',
    list: [],
    expandedId: '',
    detail: null,
    inspections: {},
    summary: { stations: 0, enabled: 0, rented: 0, idle: 0 },
    loading: true
  },

  onShow() {
    pageUtil.setTab(this, 2);
    const user = pageUtil.requireUser();
    if (!user) return;
    if (user.role === 'tenant') {
      wx.reLaunch({ url: '/pages/tenant/tenant' });
      return;
    }
    this.setData({ user });
    this.load(user);
  },

  onPullDownRefresh() {
    this.load(this.data.user, true);
  },

  load(user, refresh) {
    if (!user) return;
    this.setData({ loading: !refresh });
    Promise.all([
      api.listStations(user, this.data.keyword),
      api.listInspections(user)
    ]).then(([st, ins]) => {
      const list = st.ok ? st.data : [];
      const map = {};
      if (ins.ok) ins.data.forEach(i => { map[i.stationId] = i; });

      const summary = list.reduce((acc, s) => {
        acc.stations += 1;
        acc.enabled += s.enabled;
        acc.rented += s.rented;
        acc.idle += s.idle;
        return acc;
      }, { stations: 0, enabled: 0, rented: 0, idle: 0 });

      this.setData({ list, inspections: map, summary, loading: false });
      if (this.data.expandedId) this.loadDetail(this.data.expandedId);
      if (refresh) wx.stopPullDownRefresh();
    });
  },

  onSearch(e) {
    this.setData({ keyword: e.detail.value });
  },

  onSearchConfirm() {
    this.load(this.data.user);
  },

  onToggle(e) {
    const id = e.currentTarget.dataset.id;
    if (this.data.expandedId === id) {
      this.setData({ expandedId: '', detail: null });
      return;
    }
    this.setData({ expandedId: id });
    this.loadDetail(id);
  },

  loadDetail(id) {
    api.getStation(this.data.user, id).then(res => {
      if (res.ok) this.setData({ detail: res.data });
    });
  },

  goInspect(e) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: '/pages/inspection-form/inspection-form?stationId=' + id });
  }
});
