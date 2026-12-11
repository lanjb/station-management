const api = require('../../services/api');
const pageUtil = require('../../utils/page');
const C = require('../../utils/constants');
const F = require('../../utils/format');

Page({
  data: {
    id: '',
    user: {},
    point: null,
    task: null,
    logs: [],
    acceptances: [],
    selectCategories: C.PHOTO_CATEGORY.SELECT,
    buildCategories: C.PHOTO_CATEGORY.BUILD,
    selectPhotos: {},
    buildPhotos: null,
    canBuild: false,
    canAccept: false,
    canRevise: false,
    canDelete: false,
    loading: true,
    error: ''
  },

  onLoad(options) {
    const user = pageUtil.requireUser();
    if (!user) return;
    this.setData({ id: options.id || '', user });
    this.load();
  },

  onShow() {
    if (this.data.id && this.data.point) this.load();
  },

  load() {
    const user = this.data.user;
    const id = this.data.id;
    if (!user || !id) return;
    this.setData({ loading: true });
    api.getPoint(user, id).then(res => {
      if (!res.ok) {
        this.setData({ loading: false, error: res.message || '加载失败' });
        if (res.code === 'FORBIDDEN') {
          setTimeout(() => pageUtil.denyTo(res.denyTip), 300);
        }
        return;
      }
      const point = res.data;
      const rawLogs = point.logs || [];
      const logs = rawLogs.map((l, i) => Object.assign({}, l, {
        timeText: F.formatTime(l.time),
        last: i === rawLogs.length - 1
      })).reverse();

      const build = point.photos && point.photos.build ? point.photos.build : null;

      this.setData({
        loading: false,
        point,
        task: point.task,
        logs,
        acceptances: (point.acceptance || []).slice().reverse().map(a => Object.assign({}, a, {
          timeText: F.formatTime(a.time),
          tone: a.result === '合格' ? 'ok' : 'danger'
        })),
        selectPhotos: {
          site: point.photos.site || [],
          around: point.photos.around || [],
          power: point.photos.power || []
        },
        buildPhotos: build,
        // 现场确认建设结果 / 申请挂起：合作方施工队与我方工程岗都可以
        canBuild: (user.role === 'partner' || user.role === 'our') && point.stage === '建设' && !point.holdInfo,
        // 待规划、尚未被我方接收：现场可改正资料并重拍照片；接收后即进入规划，资料锁定
        canRevise: (user.role === 'partner' || user.role === 'our') &&
          point.stage === '初选' && !point.received && !point.planResult,
        // 删点位与改资料同一个窗口期：还没开始规划，这条记录只是现场的一张草稿；
        // 一旦接收进入规划，它就是规划结论的依据，只能走「不建设」归档，不能删。
        canDelete: (user.role === 'partner' || user.role === 'our') &&
          point.stage === '初选' && !point.received && !point.planResult,
        // 待验收才给「验收现场配合」；建设中统一走「建设 / 挂起」，避免现场还没完工就点验收
        // 已判定合格就等于本环节结案，再给「验收配合」只会让人以为还要再配合一次
        canAccept: (user.role === 'partner' || user.role === 'our') && point.stage === '验收' && !point.acceptPassed
      });
    });
  },

  goEdit() {
    const p = this.data.point;
    if (!p) { pageUtil.toast('点位尚未加载完成，请稍后重试'); return; }
    if (!this.data.canRevise) { pageUtil.toast('该点位已进入规划评估，资料已锁定'); return; }
    wx.navigateTo({ url: '/pages/report/report?id=' + p.id });
  },

  /**
   * 删除点位：只给「还没开始规划」的初选点。
   *
   * 现场最常遇到两种情况：GPS 飘到马路对面、点报错了位置；同一个位置被两个同事各报了一次。
   * 这两种都不该让规划岗去「作废」，现场自己撤回最省事。
   * 删除前必须确认一次——列表里点位同名同码，误点一下就没法恢复。
   */
  onDelete() {
    const p = this.data.point;
    if (!p) { pageUtil.toast('点位尚未加载完成，请稍后重试'); return; }
    if (!this.data.canDelete) { pageUtil.toast('该点位已进入规划评估，不能删除'); return; }
    if (this.deleting) return;

    wx.showModal({
      title: '删除这个点位？',
      content: p.name + '（' + p.code + '）\n删除后会从点位列表和工作台待办里消失，不能恢复。\n现场照片留档；同一个位置以后还能重新上报。',
      confirmText: '删除',
      confirmColor: '#C62828',
      cancelText: '不删了',
      success: (res) => {
        if (!res.confirm) return;
        this.deleting = true;
        wx.showLoading({ title: '删除中', mask: true });
        api.deletePoint(this.data.user, { pointId: p.id }).then(r => {
          wx.hideLoading();
          this.deleting = false;
          if (!r.ok) {
            wx.showModal({
              title: '删不掉',
              content: r.message || '删除失败，请稍后重试',
              showCancel: false,
              confirmColor: '#1565C0'
            });
            return;
          }
          wx.showToast({ title: '已删除', icon: 'success', duration: 1000 });
          setTimeout(() => {
            // 详情可能是从消息或上报成功页跳进来的，navigateBack 会退回原页面且列表不一定刷新；
            // 直接回点位列表这个 tab 最稳，列表 onShow 会重新读一次数据。
            wx.switchTab({ url: '/pages/points/points' });
          }, 1000);
        });
      }
    });
  },

  goConstruction() {
    const p = this.data.point;
    if (!p) { pageUtil.toast('点位尚未加载完成，请稍后重试'); return; }
    wx.navigateTo({ url: '/pages/construction/construction?pointId=' + p.id });
  },

  goAcceptance() {
    const p = this.data.point;
    if (!p) { pageUtil.toast('点位尚未加载完成，请稍后重试'); return; }
    wx.navigateTo({ url: '/pages/acceptance/acceptance?pointId=' + p.id });
  },

  goTask() {
    const p = this.data.point;
    if (!p) { pageUtil.toast('点位尚未加载完成，请稍后重试'); return; }
    wx.navigateTo({ url: '/pages/tasks/tasks?pointId=' + p.id });
  },

  /**
   * 打开建设任务里的附件（柜位布置图、外观效果图、方案 PDF）。
   *
   * 早前这一行只写「可在 PC 端查看与下载」——现场在站点上打不开，必须回电脑，
   * 而方案里恰恰只有附件能看清柜位朝向和外观。这里改成真能打开：
   * 图片走 previewImage（同任务的所有图片一起，可左右滑），其它格式走 openDocument。
   */
  onOpenFile(e) {
    const files = (this.data.task && this.data.task.files) || [];
    const f = files[e.currentTarget.dataset.idx];
    if (!f) return;
    if (!f.url) {
      wx.showModal({
        title: '这份附件没有文件',
        content: '只是登记了文件名，实际文件没上传成功。请联系我方规划岗在 PC 端方案里重新上传并下达。',
        showCancel: false,
        confirmColor: '#1565C0'
      });
      return;
    }
    const isPdf = f.type === 'PDF' || /\.pdf$/i.test(f.name || '');
    if (!isPdf) {
      const imgs = files.filter(x => x.url && x.type !== 'PDF' && !/\.pdf$/i.test(x.name || ''));
      wx.showLoading({ title: '加载中', mask: true });
      Promise.all(imgs.map(x => api.attachLocal(x.url, x.name, x.mime).catch(() => '')))
        .then(list => {
          wx.hideLoading();
          const ok = imgs.map((x, i) => ({ url: list[i], self: x === f })).filter(o => o.url);
          if (!ok.length) { pageUtil.toast('图片打不开，请检查网络后重试'); return; }
          const cur = (ok.filter(o => o.self)[0] || ok[0]).url;
          wx.previewImage({
            urls: ok.map(o => o.url),
            current: cur,
            fail: () => pageUtil.toast('图片打不开，请稍后重试')
          });
        });
      return;
    }
    wx.showLoading({ title: '打开中', mask: true });
    api.attachLocal(f.url, f.name, f.mime).then(p => {
      wx.hideLoading();
      if (!p) { pageUtil.toast('附件下载失败，请稍后重试'); return; }
      const m = /\.([A-Za-z0-9]{1,5})$/.exec(f.name || '');
      wx.openDocument({
        filePath: p,
        fileType: m ? m[1].toLowerCase() : 'pdf',
        showMenu: true,
        fail: () => pageUtil.toast('手机打不开这个格式，请到 PC 端查看')
      });
    });
  },

  goStation() {
    if (!this.data.point || !this.data.point.stationId) return;
    wx.switchTab({ url: '/pages/stations/stations' });
  },

  onCopyCoord() {
    const text = this.data.point && this.data.point.coordText;
    if (!text) return;
    wx.setClipboardData({ data: text });
  },

  /**
   * 点位坐标开地图：现场取点就是 GCJ-02，微信内置地图也吃 GCJ-02，不做任何纠偏。
   * 点坐标行和底部按钮都走这里，行为要一致。
   */
  onOpenMap() {
    const p = this.data.point;
    const lng = Number(p && p.lng);
    const lat = Number(p && p.lat);
    if (!(lng > 1 && lat > 1)) { pageUtil.toast('这条点位还没有坐标，请重新取点后上报'); return; }
    wx.openLocation({
      latitude: lat,
      longitude: lng,
      name: p.name,
      address: p.address,
      scale: 17,
      fail: () => pageUtil.toast('地图打不开，可先复制坐标再粘到地图里查')
    });
  },

  /**
   * 供电接入点坐标开地图：施工和抢修按这个点找配电箱。
   * 与点位坐标分开开，是因为两者常常差几十米——开错点会走到另一条巷子。
   */
  onOpenPowerMap() {
    const p = this.data.point;
    const lng = Number(p && p.powerLng);
    const lat = Number(p && p.powerLat);
    if (!(lng > 1 && lat > 1)) { pageUtil.toast('这条点位还没采集供电接入点坐标'); return; }
    wx.openLocation({
      latitude: lat,
      longitude: lng,
      name: (p.name || '点位') + ' · 供电接入点',
      address: p.address,
      scale: 18,
      fail: () => pageUtil.toast('地图打不开，可先复制坐标再粘到地图里查')
    });
  }
});
