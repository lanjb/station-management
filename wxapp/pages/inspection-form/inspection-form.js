const api = require('../../services/api');
const pageUtil = require('../../utils/page');
const C = require('../../utils/constants');
const auth = require('../../utils/auth');
const F = require('../../utils/format');

Page({
  data: {
    user: {},
    stations: [],
    stationNames: [],
    stationIndex: -1,
    stationId: '',
    stationAddress: '',
    items: [],
    results: C.INSPECTION_RESULT,
    photos: {},
    categories: C.PHOTO_CATEGORY.INSPECT,
    abnormal: '',
    executor: '',
    nowText: '',
    submitting: false,
    doneMap: {}
  },

  onLoad(options) {
    const user = pageUtil.requireUser();
    if (!user) return;
    if (!auth.can(user, 'inspect:submit')) {
      wx.showModal({
        title: '无打卡权限',
        content: '月巡检打卡仅合作方维保人员可提交，我方人员可查看巡检状态但不代打卡。',
        showCancel: false,
        confirmColor: '#1565C0',
        success: () => wx.navigateBack()
      });
      return;
    }
    this.setData({
      user,
      executor: user.name,
      nowText: F.formatTime(new Date()),
      items: C.INSPECTION_ITEMS.map(i => ({ key: i.key, name: i.name, standard: i.standard, result: '', note: '' }))
    });
    this.load(user, options.stationId);
  },

  load(user, presetStationId) {
    api.listStations(user).then(st => {
      const stations = st.ok ? st.data : [];
      const names = stations.map(s => s.name + '（' + s.county + '）');
      let index = -1;
      if (presetStationId) {
        index = stations.findIndex(s => s.id === presetStationId);
      } else if (stations.length === 1) {
        index = 0;
      }
      const doneMap = {};
      stations.forEach(s => { doneMap[s.id] = false; });

      this.setData({
        stations,
        stationNames: names,
        stationIndex: index,
        stationId: index > -1 ? stations[index].id : '',
        stationAddress: index > -1 ? (stations[index].address || '') : ''
      });

      // 已打卡站点提示
      api.listInspections(user).then(res => {
        if (!res.ok) return;
        const map = {};
        res.data.forEach(i => { map[i.stationId] = i.status; });
        this.setData({ doneMap: map });
      });
    });
  },

  onStationChange(e) {
    const index = Number(e.detail.value);
    const station = this.data.stations[index];
    this.setData({
      stationIndex: index,
      stationId: station ? station.id : '',
      stationAddress: station ? (station.address || '') : ''
    });
  },

  onResult(e) {
    const { index, result } = e.currentTarget.dataset;
    const key = 'items[' + index + '].result';
    this.setData({ [key]: result });
  },

  onItemNote(e) {
    const index = e.currentTarget.dataset.index;
    this.setData({ ['items[' + index + '].note']: e.detail.value });
  },

  onPhotos(e) {
    this.setData({ photos: e.detail.photos || {} });
  },

  onAbnormal(e) {
    this.setData({ abnormal: e.detail.value });
  },

  onExecutor(e) {
    this.setData({ executor: e.detail.value });
  },

  onSubmit() {
    if (this.data.submitting) return;
    const { user, stationId, executor, items } = this.data;

    if (!stationId) {
      wx.showModal({
        title: '缺少巡检站点',
        content: '巡检记录必须关联站点，否则不计入本月完成数。',
        showCancel: false,
        confirmColor: '#1565C0'
      });
      return;
    }
    if (!executor) {
      wx.showModal({
        title: '缺少执行人',
        content: '请填写执行人，缺少执行人的记录不计入月度完成数。',
        showCancel: false,
        confirmColor: '#1565C0'
      });
      return;
    }
    const done = items.filter(i => i.result);
    if (!done.length) {
      wx.showToast({ title: '请至少完成 1 项检查项', icon: 'none' });
      return;
    }
    const scene = (this.data.photos.scene || []);
    if (!scene.length) {
      wx.showToast({ title: '请至少上传 1 张巡检照片', icon: 'none' });
      return;
    }

    const abnormalItems = items.filter(i => i.result === '异常');
    const autoAbnormal = abnormalItems.map(i => i.name + (i.note ? '：' + i.note : '')).join('；');

    this.setData({ submitting: true });
    api.submitInspection(user, {
      stationId,
      executor,
      time: new Date().toISOString(),
      items: done.map(i => ({ key: i.key, name: i.name, result: i.result, note: i.note || '' })),
      photos: this.data.photos,
      abnormal: this.data.abnormal || autoAbnormal
    }).then(res => {
      this.setData({ submitting: false });
      if (!res.ok) {
        pageUtil.showError(res);
        return;
      }
      wx.showModal({
        title: res.duplicated ? '已更新打卡' : '打卡成功',
        content: (res.tip || '') + '\n打卡时间：' + F.formatTime(new Date()),
        showCancel: false,
        confirmText: '返回',
        confirmColor: '#1565C0',
        success: () => wx.navigateBack()
      });
    });
  }
});
