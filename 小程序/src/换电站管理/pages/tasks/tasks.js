const api = require('../../services/api');
const pageUtil = require('../../utils/page');
const C = require('../../utils/constants');

Page({
  data: {
    user: {},
    list: [],
    groups: [],
    others: [],
    loading: true,
    focusId: '',
    defaultCabinets: C.DEFAULT_CABINET_COUNT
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
      // 按现场要做的动作分组：待建设要现场做决定，待验收只需看进度，已验收就是等平台启用
      // 方案已下达但点位仍停在「规划」的，对现场来说也是待建设，不能沉到「其他状态」里
      const pending = list.filter(x => x.stage === '建设' || (x.task && x.stage === '规划'));
      const accepting = list.filter(x => x.stage === '验收' && !x.acceptPassed);
      const passed = list.filter(x => x.stage === '验收' && x.acceptPassed);
      const others = list.filter(x => pending.indexOf(x) < 0 && accepting.indexOf(x) < 0 && passed.indexOf(x) < 0);
      const groups = [
        { key: 'pending', title: '待建设', desc: '具备条件就反馈建设结果，不具备就挂起', items: pending },
        { key: 'accepting', title: '待验收', desc: '建设结果已提交，等我方判定', items: accepting },
        { key: 'passed', title: '已验收', desc: '我方已判定合格，等启用站点后柜位才可租', items: passed }
      ].filter(g => g.items.length);
      this.setData({ list, groups, others, loading: false });
    });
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
