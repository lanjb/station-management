const api = require('../../services/api');
const pageUtil = require('../../utils/page');
const auth = require('../../utils/auth');
const C = require('../../utils/constants');
const F = require('../../utils/format');

Page({
  data: {
    user: {},
    tenant: null,
    cabinets: [],
    groups: [],
    bills: [],
    orders: [],
    totalPending: '0.00',
    linkText: '正在同步…',
    categories: C.PHOTO_CATEGORY.ORDER,
    showRepair: false,
    cabinetNames: [],
    cabinetIndex: -1,
    cabinetId: '',
    desc: '',
    photos: {},
    repairTime: '',
    submitting: false
  },

  onShow() {
    const user = pageUtil.requireUser();
    if (!user) return;
    if (user.role !== 'tenant') {
      wx.switchTab({ url: '/pages/home/home' });
      return;
    }
    this.setData({ user });
    this.load(user);
  },

  load(user) {
    api.tenantView(user).then(res => {
      if (!res.ok) {
        pageUtil.showError(res);
        return;
      }
      const d = res.data;
      const total = d.bills.filter(b => b.status === '待支付')
        .reduce((s, b) => s + Number(b.amount || 0), 0);
      this.setData({
        tenant: d.tenant,
        cabinets: d.cabinets,
        groups: d.groups,
        bills: d.bills,
        orders: d.orders,
        totalPending: total.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ','),
        cabinetNames: d.cabinets.map(c => c.code + ' · ' + c.stationName),
        cabinetIndex: d.cabinets.length === 1 ? 0 : this.data.cabinetIndex,
        cabinetId: d.cabinets.length === 1 ? d.cabinets[0].id : this.data.cabinetId,
        linkText: api.linkInfo().mode === 'online' ? '统一库 · 已同步' : '离线缓存'
      });
    });
  },

  onSwitchUser() {
    auth.clearSession();
    wx.reLaunch({ url: '/pages/login/login' });
  },

  // ---------- 报修 ----------
  onToggleRepair() {
    const open = !this.data.showRepair;
    // 打开报修时自动带入报修时间；单柜位客户已自动选中柜位
    this.setData({
      showRepair: open,
      repairTime: open ? F.formatTime(new Date()) : this.data.repairTime
    });
  },

  onCabinetChange(e) {
    const index = Number(e.detail.value);
    const cab = this.data.cabinets[index];
    this.setData({ cabinetIndex: index, cabinetId: cab ? cab.id : '' });
  },

  onDesc(e) {
    this.setData({ desc: e.detail.value });
  },

  onPhotos(e) {
    this.setData({ photos: e.detail.photos || {} });
  },

  onSubmitRepair() {
    if (this.data.submitting) return;
    const { user, cabinetId, desc } = this.data;
    if (!cabinetId) {
      wx.showToast({ title: '请选择报修柜位', icon: 'none' });
      return;
    }
    if (!desc.trim()) {
      wx.showToast({ title: '请描述故障现象', icon: 'none' });
      return;
    }
    if (!((this.data.photos.proof || []).length)) {
      wx.showToast({ title: '请上传至少 1 张故障照片', icon: 'none' });
      return;
    }

    this.setData({ submitting: true });
    api.submitRepair(user, {
      cabinetId,
      desc,
      photos: this.data.photos
    }).then(res => {
      this.setData({ submitting: false });
      if (!res.ok) {
        pageUtil.showError(res);
        return;
      }
      pageUtil.success('报修已提交');
      this.setData({ showRepair: false, desc: '', photos: {}, cabinetIndex: -1, cabinetId: '' });
      this.load(user);
    });
  },

  goPayTip() {
    wx.showModal({
      title: '缴费说明',
      content: '本版仅提供账单查询与对账视图，收款通道暂不与现有系统对接。',
      showCancel: false,
      confirmColor: '#1565C0'
    });
  }
});
