const api = require('../../services/api');
const auth = require('../../utils/auth');
const pageUtil = require('../../utils/page');
const store = require('../../utils/store');

Page({
  data: {
    user: {},
    scope: '',
    dash: null,
    orders: [],
    undone: [],
    messages: [],
    loading: true,
    entries: [],
    linkOn: false,
    linkText: '正在同步…'
  },

  onShow() {
    pageUtil.setTab(this, 0);
    const user = pageUtil.requireUser();
    if (!user) return;
    if (user.role === 'tenant') {
      wx.reLaunch({ url: '/pages/tenant/tenant' });
      return;
    }
    this.setData({ user, scope: auth.scopeDesc(user) });
    this.load(user);
  },

  onPullDownRefresh() {
    const user = this.data.user;
    // 下拉刷新必须真的重连统一库，不能被离线冷却挡住
    api.refresh(user, true).then(() => this.load(user, true));
  },

  load(user, refresh) {
    if (!user) return;
    this.setData({ loading: !refresh });
    Promise.all([
      api.dashboard(user),
      api.listWorkorders(user, 'todo'),
      api.listInspections(user),
      api.listMessages(user)
    ]).then(([dash, orders, inspections, messages]) => {
      // pull 里可能刚按服务端校正过身份（PC 端改了角色 / 所属主体）。
      // 入口菜单按旧角色算的话，运营管理员会一直停在「合作方现场」那套菜单里，
      // 只能靠退出重进才恢复——所以这里用最新身份重算一次。
      const me = auth.currentUser() || user;
      const entries = this.buildEntries(me);
      const info = api.linkInfo();
      const on = info.mode === 'online';
      this.setData({
        user: me,
        scope: auth.scopeDesc(me),
        loading: false,
        dash: dash.ok ? dash.data : null,
        orders: orders.ok ? orders.data.slice(0, 3) : [],
        undone: inspections.ok ? inspections.data.filter(i => i.status === '未打卡') : [],
        messages: messages.ok ? messages.data.slice(0, 2) : [],
        entries,
        linkOn: on,
        linkText: on ? '统一库 · 已同步' : '离线缓存'
      });
      if (refresh) wx.stopPullDownRefresh();
    });
  },

  buildEntries(user) {
    const report = { key: 'report', title: '初选上报', desc: '取点 + 三类照片', tone: '', initial: '初', url: '/pages/report/report', tab: false };
    if (user.role === 'our') {
      // 我方现场人员：只读协同，保留初选上报入口（9.21 本轮确认）
      // 站点建设对我方是「看方案 + 看现场反馈」，提交仍只给合作方施工队
      return [
        report,
        { key: 'tasks', title: '站点建设', desc: '看方案 / 现场反馈', tone: 'teal', initial: '建', url: '/pages/tasks/tasks', tab: false },
        { key: 'points', title: '点位台账', desc: '本范围只读', tone: 'teal', initial: '点', url: '/pages/points/points', tab: true },
        { key: 'stations', title: '站点柜位', desc: '只读状态', tone: 'gray', initial: '站', url: '/pages/stations/stations', tab: true },
        { key: 'orders', title: '工单查看', desc: '处理进度', tone: 'warn', initial: '单', url: '/pages/workorders/workorders', tab: true }
      ];
    }
    return [
      report,
      { key: 'tasks', title: '站点建设', desc: '看方案 / 挂起 / 完工', tone: 'teal', initial: '建', url: '/pages/tasks/tasks', tab: false },
      { key: 'inspect', title: '巡检打卡', desc: '检查项 + 拍照', tone: 'warn', initial: '巡', url: '/pages/inspection-form/inspection-form', tab: false },
      { key: 'stations', title: '站点柜位', desc: '只读状态', tone: 'gray', initial: '站', url: '/pages/stations/stations', tab: true }
    ];
  },

  goEntry(e) {
    const url = e.currentTarget.dataset.url;
    const isTab = e.currentTarget.dataset.tab;
    if (!url) return;
    if (isTab) {
      wx.switchTab({ url });
      return;
    }
    wx.navigateTo({ url });
  },

  goBuild() {
    wx.navigateTo({ url: '/pages/tasks/tasks' });
  },

  goMine() {
    wx.switchTab({ url: '/pages/mine/mine' });
  },

  goReport() {
    wx.navigateTo({ url: '/pages/report/report' });
  },

  goHelp() {
    wx.navigateTo({ url: '/pages/report-help/report-help' });
  },

  goPoints() {
    wx.switchTab({ url: '/pages/points/points' });
  },

  goOrders() {
    wx.switchTab({ url: '/pages/workorders/workorders' });
  },

  goMessages() {
    wx.navigateTo({ url: '/pages/messages/messages' });
  },

  goInspect() {
    const stationId = this.data.undone[0] ? this.data.undone[0].stationId : '';
    wx.navigateTo({ url: '/pages/inspection-form/inspection-form?stationId=' + stationId });
  },

  goOrder(e) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: '/pages/workorder-detail/workorder-detail?id=' + id });
  },

  goStation(e) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: '/pages/stations/stations?id=' + id });
  },

  goTasks() {
    wx.navigateTo({ url: '/pages/tasks/tasks' });
  },

  onReset() {
    pageUtil.confirm('只清空本机缓存并重新同步，不影响 PC 端与统一库数据，是否继续？', '重置本机缓存').then(ok => {
      if (!ok) return;
      store.reset();
      // 清空后立即回灌统一库，避免用户误以为数据被删
      api.refresh(this.data.user, true).then(linked => {
        pageUtil.success(linked ? '已重新同步' : '已重置本机缓存');
        this.load(this.data.user);
      });
    });
  }
});
