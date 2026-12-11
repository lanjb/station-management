const store = require('../utils/store');
const auth = require('../utils/auth');

Component({
  data: {
    selected: 0,
    list: [
      { pagePath: '/pages/home/home', text: '工作台', key: 'home' },
      { pagePath: '/pages/points/points', text: '点位', key: 'points' },
      { pagePath: '/pages/stations/stations', text: '站点', key: 'stations' },
      { pagePath: '/pages/workorders/workorders', text: '工单', key: 'orders' },
      { pagePath: '/pages/mine/mine', text: '我的', key: 'mine' }
    ],
    badges: { orders: 0 }
  },

  lifetimes: {
    attached() {
      this.syncSelected();
      this.refresh();
    }
  },

  methods: {
    syncSelected() {
      const pages = getCurrentPages();
      const current = pages[pages.length - 1];
      if (!current) return;
      const route = '/' + current.route;
      const idx = this.data.list.findIndex(i => i.pagePath === route);
      if (idx > -1 && idx !== this.data.selected) this.setData({ selected: idx });
    },

    refresh() {
      const user = auth.currentUser();
      if (!user) return;
      try {
        const orders = store.listWorkorders(user, 'todo');
        this.setData({ badges: { orders: orders.length } });
      } catch (e) {
        // 静默失败，不影响导航
      }
    },

    switchTab(e) {
      const index = e.currentTarget.dataset.index;
      const item = this.data.list[index];
      if (!item) return;
      wx.switchTab({ url: item.pagePath });
      this.setData({ selected: index });
    }
  }
});
