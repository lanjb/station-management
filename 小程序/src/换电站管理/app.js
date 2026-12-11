const { getSession } = require('./utils/auth');
const store = require('./utils/store');

App({
  globalData: {
    // 当前登录身份（演示身份，非真实微信登录态）
    user: null,
    // 演示数据标识：所有页面展示的业务数值均来自本地演示数据仓
    demo: true
  },

  onLaunch() {
    // 初始化本地数据仓（首次启动写入演示数据）
    store.init();
    this.globalData.user = getSession();
  },

  setUser(user) {
    this.globalData.user = user;
  },

  clearUser() {
    this.globalData.user = null;
  }
});
