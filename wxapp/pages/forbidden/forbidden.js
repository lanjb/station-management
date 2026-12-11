const pageUtil = require('../../utils/page');

Page({
  data: {
    tip: '该内容不在当前身份的数据范围内'
  },

  onLoad(options) {
    if (options && options.tip) {
      this.setData({ tip: decodeURIComponent(options.tip) });
    }
  },

  goBack() {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack();
      return;
    }
    this.goHome();
  },

  goHome() {
    wx.switchTab({ url: '/pages/home/home' });
  }
});
