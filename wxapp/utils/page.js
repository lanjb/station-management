/**
 * 页面通用辅助：登录守卫 / tabBar 选中 / 轻提示
 */

const auth = require('./auth');

/** 未登录跳登录页；返回当前身份或 null */
function requireUser() {
  const user = auth.currentUser();
  if (!user) {
    wx.reLaunch({ url: '/pages/login/login' });
    return null;
  }
  return user;
}

/** 自定义 tabBar 选中态（自定义 tabBar 需各页面自行同步） */
function setTab(page, index) {
  if (typeof page.getTabBar !== 'function') return;
  const bar = page.getTabBar();
  if (!bar) return;
  if (bar.setData) bar.setData({ selected: index });
  if (bar.refresh) bar.refresh();
}

function toast(title, icon) {
  wx.showToast({ title: title, icon: icon || 'none', duration: 1800 });
}

function success(title) {
  wx.showToast({ title: title || '操作成功', icon: 'success', duration: 1500 });
}

function confirm(content, title) {
  return new Promise(resolve => {
    wx.showModal({
      title: title || '提示',
      content: content,
      confirmColor: '#1565C0',
      success: res => resolve(!!res.confirm),
      fail: () => resolve(false)
    });
  });
}

/** 统一错误提示：优先展示业务 message */
function showError(res, fallback) {
  if (!res) {
    toast(fallback || '操作失败');
    return;
  }
  toast(res.message || fallback || '操作失败');
}

/** 打开越权提示页（不暴露对象详情） */
function denyTo(tip) {
  wx.navigateTo({
    url: '/pages/forbidden/forbidden?tip=' + encodeURIComponent(tip || '该内容不在当前身份的数据范围内')
  });
}

module.exports = {
  requireUser,
  setTab,
  toast,
  success,
  confirm,
  showError,
  denyTo
};
