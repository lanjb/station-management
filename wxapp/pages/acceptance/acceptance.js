const api = require('../../services/api');
const pageUtil = require('../../utils/page');
const C = require('../../utils/constants');
const F = require('../../utils/format');

const ACTIONS = [
  { key: 'confirm', label: '现场拍照确认', desc: '配合验收岗核对现场' },
  { key: 'rectify', label: '整改复拍', desc: '按不合格原因整改后复拍' }
];

Page({
  data: {
    user: {},
    pointId: '',
    point: null,
    actions: ACTIONS,
    action: 'confirm',
    categories: C.PHOTO_CATEGORY.ACCEPT,
    photos: {},
    note: '',
    submitting: false,
    error: ''
  },

  onLoad(options) {
    const user = pageUtil.requireUser();
    if (!user) return;
    this.setData({ user, pointId: options.pointId || '' });
    this.load();
  },

  load() {
    const { user, pointId } = this.data;
    api.getPoint(user, pointId).then(res => {
      if (!res.ok) {
        this.setData({ error: res.message });
        if (res.code === 'FORBIDDEN') setTimeout(() => pageUtil.denyTo(res.denyTip), 300);
        return;
      }
      const p = res.data;
      const reject = (p.acceptance && p.acceptance[0] && p.acceptance[0].result === '不合格') ? p.acceptance[0] : null;
      this.setData({
        point: p,
        rejectReason: reject ? reject.reason : '',
        action: reject ? 'rectify' : 'confirm'
      });
    });
  },

  onAction(e) {
    this.setData({ action: e.currentTarget.dataset.key });
  },

  onPhotos(e) {
    this.setData({ photos: e.detail.photos || {} });
  },

  onInput(e) {
    this.setData({ note: e.detail.value });
  },

  onSubmit() {
    if (this.data.submitting) return;
    const { user, point } = this.data;
    if (!point) return;
    const scene = (this.data.photos.scene || []);
    if (!scene.length) {
      wx.showToast({ title: '请至少上传 1 张现场照片', icon: 'none' });
      return;
    }

    this.setData({ submitting: true });
    api.submitAcceptanceSite(user, {
      pointId: point.id,
      photos: this.data.photos,
      note: (this.data.action === 'rectify' ? '整改复拍：' : '现场确认：') + (this.data.note || '')
    }).then(res => {
      this.setData({ submitting: false });
      if (!res.ok) {
        pageUtil.showError(res);
        return;
      }
      wx.showModal({
        title: '已提交',
        content: '现场资料已关联到该站点验收记录，提交时间：' + F.formatTime(new Date()) + '\n验收结论由我方平台判定，小程序不判定结论。',
        showCancel: false,
        confirmText: '返回',
        confirmColor: '#1565C0',
        success: () => wx.navigateBack()
      });
    });
  }
});
