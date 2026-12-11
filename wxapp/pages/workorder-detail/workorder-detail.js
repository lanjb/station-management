const api = require('../../services/api');
const pageUtil = require('../../utils/page');
const C = require('../../utils/constants');
const F = require('../../utils/format');

Page({
  data: {
    user: {},
    id: '',
    order: null,
    categories: C.PHOTO_CATEGORY.ORDER,
    photos: {},
    result: '',
    submitting: false,
    proofError: '',
    timeline: [],
    error: ''
  },

  onLoad(options) {
    const user = pageUtil.requireUser();
    if (!user) return;
    this.setData({ user, id: options.id || '' });
    this.load();
  },

  load() {
    const { user, id } = this.data;
    api.getWorkorder(user, id).then(res => {
      if (!res.ok) {
        this.setData({ error: res.message });
        if (res.code === 'FORBIDDEN') setTimeout(() => pageUtil.denyTo(res.denyTip), 300);
        return;
      }
      const order = res.data;
      // 照片短地址（/api/photos/PIC-xxxx）不能直接给 <image>：补成带令牌的完整地址
      const withSrc = arr => (arr || []).map(p => Object.assign({}, p, {
        src: api.photoSrc(p && p.url)
      }));
      order.photos = withSrc(order.photos);
      order.proof = withSrc(order.proof);
      const timeline = [
        { title: '工单创建', desc: order.createdAt ? F.formatTime(order.createdAt) : '—', done: true },
        { title: '接单处理', desc: order.acceptedAt ? (order.handler + ' · ' + F.formatTime(order.acceptedAt)) : '待接单', done: !!order.acceptedAt },
        { title: '回单闭环', desc: order.closedAt ? F.formatTime(order.closedAt) : '未闭环', done: order.status === '已闭环' }
      ];
      this.setData({ order, timeline, proofError: '' });
    });
  },

  onResult(e) {
    this.setData({ result: e.detail.value });
  },

  onPhotos(e) {
    this.setData({ photos: e.detail.photos || {} });
  },

  onAccept() {
    if (this.data.submitting) return;
    this.setData({ submitting: true });
    api.acceptOrder(this.data.user, this.data.id).then(res => {
      this.setData({ submitting: false });
      if (!res.ok) {
        pageUtil.showError(res);
        return;
      }
      pageUtil.success(res.tip || '已接单');
      this.load();
    });
  },

  onSubmit() {
    if (this.data.submitting) return;
    const proof = (this.data.photos.proof || []);
    if (!this.data.result.trim() || !proof.length) {
      this.setData({
        proofError: !this.data.result.trim() ? '请填写处理结果' : '请上传至少 1 张回单凭证（修复后照片）'
      });
    }

    this.setData({ submitting: true });
    api.submitOrder(this.data.user, this.data.id, {
      result: this.data.result,
      photos: this.data.photos
    }).then(res => {
      this.setData({ submitting: false });
      if (!res.ok) {
        if (res.code === 'MISSING_PROOF') {
          this.setData({ proofError: res.message });
          wx.showModal({
            title: '无法闭环',
            content: res.message + '。工单保持「处理中」，补齐后可再次提交。',
            showCancel: false,
            confirmColor: '#C62828'
          });
        } else {
          pageUtil.showError(res);
        }
        return;
      }
      this.setData({ proofError: '' });
      wx.showModal({
        title: '回单成功',
        content: '工单已闭环，闭环时间：' + F.formatTime(new Date()),
        showCancel: false,
        confirmColor: '#1565C0',
        success: () => this.load()
      });
    });
  },

  onPreviewProof(e) {
    const { url, group } = e.currentTarget.dataset;
    if (!url) {
      wx.showToast({ title: '演示占位照片，无实际图片', icon: 'none' });
      return;
    }
    const list = group === 'proof' ? (this.data.order.proof || []) : (this.data.order.photos || []);
    const items = list.filter(p => p && p.url);
    if (!items.length) {
      wx.showToast({ title: '该照片未上传，仅本机可见', icon: 'none' });
      return;
    }
    // 不再把网络地址直接丢给 previewImage：它走「downloadFile 合法域名」，
    // 换域名后新域名还没登记就静默失败（现场看到的就是「点了没反应」）。
    // 统一先用 request 抓到本机再预览，抓不到给明确提示。
    const target = items.filter(p => p.url === url)[0] || items[0];
    wx.showLoading({ title: '加载中', mask: true });
    Promise.all(items.map(p => api.photoFile(p.url).catch(() => ''))).then(paths => {
      wx.hideLoading();
      const ok = items.map((p, i) => ({ p, path: paths[i] })).filter(o => o.path);
      if (!ok.length) {
        wx.showToast({ title: '照片打不开，请检查网络后重试', icon: 'none' });
        return;
      }
      const current = (ok.filter(o => o.p === target)[0] || ok[0]).path;
      wx.previewImage({
        urls: ok.map(o => o.path),
        current,
        fail: () => wx.showToast({ title: '照片打不开，请稍后重试', icon: 'none' })
      });
    });
  },

  onCall() {
    wx.showToast({ title: '演示环境不提供拨号', icon: 'none' });
  }
});
