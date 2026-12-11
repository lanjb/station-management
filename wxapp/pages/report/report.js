const api = require('../../services/api');
const pageUtil = require('../../utils/page');
const C = require('../../utils/constants');
const F = require('../../utils/format');
const auth = require('../../utils/auth');
const store = require('../../utils/store');

/**
 * 施工规格默认值（现场最常见的配置）
 *
 * 6 方线配 30 米、3 台柜、3 个现浇基座，是绝大多数点位的实际形态；
 * 每次上报都从空白填起，现场就要重复敲四个数字。10 方线通常接更远的配电箱，
 * 默认走线按 20 米给。这些只是「初值」，现场按实际改，不锁定。
 */
const CABLE_DEFAULT_LEN = { '6方': 30, '10方': 20 };
const DEFAULT_CABINET = '3';
const DEFAULT_BASE = '3';

/** 新建 / 连续上报时的初始施工规格 */
function specDefaults() {
  return {
    cable: '6方',
    cableLen: String(CABLE_DEFAULT_LEN['6方']),
    cabinetCount: DEFAULT_CABINET,
    baseCount: DEFAULT_BASE
  };
}

Page({
  data: {
    user: {},
    categories: C.PHOTO_CATEGORY.SELECT,
    photos: {},
    location: null,
    locText: '',
    locating: false,
    locatingAuto: false,
    locFailed: false,
    locationTime: '',
    coordType: 'GCJ-02',
    name: '',
    address: '',
    remark: '',
    // 施工规格：现场必填（规划备料、施工下单、柜位创建都按这四个数走）
    // 初值在 onLoad 里按 specDefaults() 带入：6 方 / 30 米 / 3 柜 / 3 座
    cable: '',              // '6方' | '10方'
    cableLen: '',           // 米
    cabinetCount: '',       // 个
    baseCount: '',          // 个（挂墙 / 既有基座填 0）
    // 供电接入点坐标：供电照片说不清「箱子在哪条巷子」，单独采一次
    powerLoc: null,
    powerSlot: {
      key: 'power', title: '供电接入点定位', hint: '走到配电箱旁点此采集',
      coordText: '', time: '', ok: false, locating: false
    },
    // 新建时自动带入的字段
    county: '',
    countyId: '',
    countyLocked: false,       // 合作方/现场人员有固定管辖范围，只读
    countyOptions: [],
    countyIds: [],
    reportTime: '',
    ready: { have: 0, total: 3 },
    missing: [],
    missingText: '',
    submitting: false,
    submitResult: null,
    canSubmit: false,
    // 编辑模式：从点位详情带 id 进来，原地修订初选资料（仅「待规划、未接收」）
    editMode: false,
    editId: '',
    editCode: '',
    loadingPoint: false,
    deadPhotos: 0,
    revisedCount: 0
  },

  onLoad(options) {
    this.token = F.makeToken('pt');
    const user = pageUtil.requireUser();
    if (!user) return;
    if (!auth.can(user, 'point:report')) {
      pageUtil.denyTo('当前身份无初选上报权限');
      return;
    }

    const editId = (options && options.id) || '';
    if (editId) {
      this.setData({ user, editMode: true, editId, reportTime: F.formatTime(new Date()) });
      wx.setNavigationBarTitle({ title: '编辑初选资料' });
      this.loadForEdit(user, editId);
      return;
    }
    // 能确定的数据先填好：所属区县、上报时间，再自动摄取现场坐标
    //
    // 所属区县不能空着默认取第一个：我方/管理员没有固定管辖范围，
    // 空值会让点位落到「萧山区」，连带挂到萧山区那家合作方名下，
    // 现场在 PC 端按自己的区域筛就「看不到这个点」。
    const scoped = (user.scope && user.scope.counties) || [];
    const all = ((store.db() || {}).counties) || [];
    const list = scoped.length ? all.filter(c => scoped.indexOf(c.name) > -1) : all;
    const first = list[0] || null;
    // 施工规格带默认值进来（6 方 / 30 米 / 3 柜 / 3 座），现场只改不一样的那一两项。
    // 编辑模式不走这里：原点位有什么回填什么，不能拿默认值冒充实测值。
    this.setData(Object.assign({
      user,
      county: first ? first.name : (scoped[0] || ''),
      countyId: first ? first.id : '',
      countyLocked: scoped.length > 0,
      countyOptions: list.map(c => c.name),
      countyIds: list.map(c => c.id),
      reportTime: F.formatTime(new Date())
    }, specDefaults()));
    this.locate(true);
  },

  /** 只有「已上报、尚未被接收」的点位可改：接收后即进入规划，结论不能建立在旧资料上 */
  canRevise(user, p) {
    return !!(p && user && (user.role === 'partner' || user.role === 'our') &&
      p.stage === '初选' && !p.received && !p.planResult);
  },

  /** 编辑模式：拉原点位，回填名称/地址/备注/坐标/三类照片（不自动定位，避免一进页面就改掉坐标） */
  loadForEdit(user, id) {
    this.setData({ loadingPoint: true });
    api.getPoint(user, id).then(res => {
      if (!res.ok) {
        this.setData({ loadingPoint: false });
        pageUtil.showError(res);
        if (res.code === 'FORBIDDEN') setTimeout(() => pageUtil.denyTo(res.denyTip), 300);
        return;
      }
      const p = res.data;
      if (!this.canRevise(user, p)) {
        this.setData({ loadingPoint: false });
        wx.showModal({
          title: '当前不可编辑',
          content: '该点位已进入规划评估（状态：' + (p.statusLabel || p.stage) + '），初选资料已锁定；如需调整请联系我方规划岗。',
          showCancel: false,
          confirmText: '知道了',
          confirmColor: '#1565C0',
          success: () => wx.navigateBack()
        });
        return;
      }

      // 只带出真能打开的旧照片：wxfile:// 是拍摄手机的临时路径，换了设备/隔了几天就是死链，
      // 现场在编辑页看到的会是一块空白。这类照片直接提示重拍，别让它冒充「已具备」。
      const alive = x => /^(\/api\/photos\/|https?:\/\/|data:image\/)/i.test(String((x && x.url) || ''));
      const pick = k => (p.photos && p.photos[k]) || [];
      const photos = {
        site: pick('site').filter(alive),
        around: pick('around').filter(alive),
        power: pick('power').filter(alive)
      };
      const deadPhotos = (pick('site').length + pick('around').length + pick('power').length) -
        (photos.site.length + photos.around.length + photos.power.length);
      const cats = this.data.categories;
      const missing = cats.filter(c => !(photos[c.key] && photos[c.key].length)).map(c => c.label);

      // 供电接入点坐标：清库前上报的老点位没有这个字段，编辑页会显示「未采集」，
      // 保存时会被必填校验拦下来——正好让现场补采一次。
      const powerLoc = (Number(p.powerLng) > 1 && Number(p.powerLat) > 1)
        ? { lng: Number(p.powerLng), lat: Number(p.powerLat), accuracy: p.powerAcc || null }
        : null;

      this.setData({
        loadingPoint: false,
        editCode: p.code || '',
        deadPhotos,
        name: p.name || '',
        address: p.address || '',
        remark: p.remark || '',
        cable: p.cable || '',
        cableLen: p.cableLen ? String(p.cableLen) : '',
        cabinetCount: p.cabinetCount ? String(p.cabinetCount) : '',
        baseCount: (p.baseCount === 0 || p.baseCount) ? String(p.baseCount) : '',
        powerLoc,
        powerSlot: this.powerSlotOf(powerLoc, p.powerAt ? F.formatTime(p.powerAt) : ''),
        photos,
        location: { lng: p.lng, lat: p.lat, accuracy: p.acc || null },
        locText: p.coordText || F.coord(p.lng, p.lat),
        locationTime: p.createdText || '',
        // 区县决定点位归哪个合作方：编辑时不许改，避免改完归属跑到别家去
        county: p.county || '',
        countyId: p.countyId || '',
        countyLocked: true,
        reportTime: p.createdText || '',
        revisedCount: p.revisedCount || 0,
        ready: { have: cats.length - missing.length, total: cats.length },
        missing,
        missingText: missing.join('、')
      });
    }).catch(err => {
      this.setData({ loadingPoint: false });
      console.error('[report] loadForEdit failed', err);
      wx.showModal({
        title: '加载失败',
        content: '没能取到该点位资料，请返回重试。',
        showCancel: false,
        confirmColor: '#1565C0'
      });
    });
  },

  /** 选所属区县（仅无固定管辖范围的身份可点） */
  onPickCounty() {
    if (this.data.editMode) {
      wx.showToast({ title: '区县决定归属，编辑时不可改', icon: 'none' });
      return;
    }
    if (this.data.countyLocked) {
      wx.showToast({ title: '按管辖范围自动带入，不可修改', icon: 'none' });
      return;
    }
    const opts = this.data.countyOptions || [];
    if (!opts.length) {
      wx.showToast({ title: '区县字典未加载，请下拉刷新后重试', icon: 'none' });
      return;
    }
    wx.showActionSheet({
      itemList: opts,
      success: r => {
        const i = r.tapIndex;
        this.setData({ county: opts[i], countyId: (this.data.countyIds || [])[i] || '' });
      }
    });
  },

  // ---------------- 现场取点 ----------------
  onLocate() {
    this.locate(false);
  },

  /**
   * 取点
   * auto=true：进页面自动摄取，失败不弹权限框，只做轻提示与页面内提示
   * auto=false：用户点击，失败弹权限引导
   */
  locate(auto) {
    if (this.data.locating) return;
    this.setData({ locating: true, locatingAuto: !!auto });
    wx.getLocation({
      type: 'gcj02',
      isHighAccuracy: true,
      highAccuracyExpireTime: 4000,
      success: res => {
        const locText = F.coord(res.longitude, res.latitude);
        this.setData({
          locating: false,
          locatingAuto: false,
          locFailed: false,
          location: {
            lng: Number(res.longitude),
            lat: Number(res.latitude),
            accuracy: res.accuracy ? Math.round(res.accuracy) : null
          },
          locText,
          locationTime: F.formatTime(new Date())
        });
        wx.showToast({ title: auto ? '已自动取到现场坐标' : '已取到现场坐标', icon: 'none' });
      },
      fail: err => {
        this.setData({ locating: false, locatingAuto: false, locFailed: true });
        const msg = (err && err.errMsg) || '';
        const denied = msg.indexOf('auth deny') > -1 || msg.indexOf('auth denied') > -1;
        if (auto) {
          wx.showToast({
            title: denied ? '未授权定位，点击取点并允许' : '未自动取到坐标，请点击取点',
            icon: 'none'
          });
          return;
        }
        if (denied) {
          wx.showModal({
            title: '需要定位权限',
            content: '坐标必须取点于现场，请在小程序设置中允许「位置信息」后重试。',
            confirmText: '去设置',
            confirmColor: '#1565C0',
            success: r => { if (r.confirm) wx.openSetting(); }
          });
        } else {
          wx.showToast({ title: '取点失败，请到现场重试', icon: 'none' });
        }
      }
    });
  },

  // 地图核对（用于补全地址与名称，不替代现场取点）
  onVerifyLocation() {
    if (!this.data.location) {
      wx.showToast({ title: '请先取到现场坐标', icon: 'none' });
      return;
    }
    wx.chooseLocation({
      success: res => {
        if (!res.latitude) return;
        const locText = F.coord(res.longitude, res.latitude);
        const addr = this.data.address || res.address || res.name || '';
        const patch = {
          locText,
          'location.lng': Number(res.longitude),
          'location.lat': Number(res.latitude),
          address: addr,
          locationTime: F.formatTime(new Date())
        };
        // 地图选点带回来的名称可直接补进点位名称（用户没填时）
        if (!this.data.name && res.name) patch.name = res.name;
        this.setData(patch);
        wx.showToast({ title: '地址已带入', icon: 'none' });
      }
    });
  },

  // ---------------- 施工规格与供电坐标 ----------------

  /** 供电定位条的展示状态：照片组件只负责渲染，坐标由页面持有 */
  powerSlotOf(powerLoc, time) {
    const base = {
      key: 'power', title: '供电接入点定位', hint: '走到配电箱旁点此采集',
      coordText: '', time: '', ok: false, locating: false
    };
    if (!powerLoc) return base;
    return Object.assign(base, {
      ok: true,
      coordText: F.coord(powerLoc.lng, powerLoc.lat),
      time: time || F.formatTime(new Date())
    });
  },

  /**
   * 线材二选一：6 方 / 10 方
   *
   * 换线材时把线路长度的默认值一并带过去（6 方 30 米、10 方 20 米），
   * 但只在长度「还空着」或「还停在上一档默认值」时才动：
   * 现场量出来的 45 米一旦被默认值盖掉，等于让他回去重量一次。
   */
  onPickCable(e) {
    const v = e.currentTarget.dataset.v;
    if (!v) return;
    const patch = { cable: v };
    const cur = String(this.data.cableLen == null ? '' : this.data.cableLen).trim();
    const prevDefault = String(CABLE_DEFAULT_LEN[this.data.cable] || '');
    if (cur === '' || cur === prevDefault) patch.cableLen = String(CABLE_DEFAULT_LEN[v]);
    this.setData(patch);
  },

  /**
   * 采集供电接入点坐标
   *
   * 为什么不复用页面顶部那个现场坐标：供电箱常在隔壁楼道、后院或另一侧墙上，
   * 与柜体位置差几十米。施工队拿着「点位坐标」找不到箱子，所以单独采一次。
   */
  onPowerLocate() {
    if (this.data.powerSlot && this.data.powerSlot.locating) return;
    this.setData({ 'powerSlot.locating': true });
    wx.getLocation({
      type: 'gcj02',
      isHighAccuracy: true,
      highAccuracyExpireTime: 5000,
      success: res => {
        const powerLoc = {
          lng: Number(res.longitude),
          lat: Number(res.latitude),
          accuracy: res.accuracy ? Math.round(res.accuracy) : null
        };
        this.setData({
          powerLoc,
          powerSlot: this.powerSlotOf(powerLoc, F.formatTime(new Date()))
        });
        wx.showToast({ title: '供电坐标已采集', icon: 'none' });
      },
      fail: err => {
        this.setData({ 'powerSlot.locating': false });
        const msg = (err && err.errMsg) || '';
        const denied = msg.indexOf('auth deny') > -1 || msg.indexOf('auth denied') > -1;
        if (denied) {
          wx.showModal({
            title: '需要定位权限',
            content: '供电坐标必须现场采集。请允许「位置信息」后重试；箱子就在点位旁时，也可用下方「用现场坐标」。',
            confirmText: '去设置',
            confirmColor: '#1565C0',
            success: r => { if (r.confirm) wx.openSetting(); }
          });
        } else {
          wx.showToast({ title: '没取到供电坐标，请到箱子旁重试', icon: 'none' });
        }
      }
    });
  },

  /** 供电箱与点位同址：直接用现场坐标，别为一次定位把上报卡死 */
  onPowerSameAsSite() {
    const loc = this.data.location;
    if (!loc) {
      wx.showToast({ title: '还没取到现场坐标，请先取点', icon: 'none' });
      return;
    }
    const powerLoc = { lng: loc.lng, lat: loc.lat, accuracy: loc.accuracy || null };
    this.setData({
      powerLoc,
      powerSlot: this.powerSlotOf(powerLoc, F.formatTime(new Date()))
    });
    wx.showToast({ title: '已按现场坐标填入', icon: 'none' });
  },

  // ---------------- 表单 ----------------
  onInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ [field]: e.detail.value });
  },

  onPhotos(e) {
    const photos = e.detail.photos || {};
    const cats = this.data.categories;
    // 编辑模式按「能不能打开」判齐备：拍摄手机上的 wxfile:// 临时路径不算图，
    // 否则页面显示三类齐备，保存却被服务端退回，现场只会觉得「系统坏了」
    const usable = x => !this.data.editMode ||
      /^(\/api\/photos\/|https?:\/\/|data:image\/)/i.test(String((x && x.url) || ''));
    const missing = cats.filter(c => !((photos[c.key] || []).some(usable))).map(c => c.label);
    this.setData({
      photos,
      ready: { have: cats.length - missing.length, total: cats.length },
      missing,
      missingText: missing.join('、')
    });
  },

  /**
   * 施工参数 + 供电坐标的前端预校验
   * 口径与服务端 parseSiteSpec / parsePowerLoc 保持一致：尺寸范围两边都要对得上，
   * 否则前端放过去、服务端退回来，现场只会看到一条看不懂的报错。
   */
  specError() {
    const d = this.data;
    if (!d.cable) return '请选择线材规格（6 方 / 10 方）';
    const len = Number(d.cableLen);
    if (String(d.cableLen).trim() === '' || !Number.isFinite(len) || len <= 0 || len > 500) {
      return '请填写线路长度（1–500 米）';
    }
    const cab = Number(d.cabinetCount);
    if (String(d.cabinetCount).trim() === '' || !Number.isInteger(cab) || cab < 1 || cab > 20) {
      return '请填写柜体数量（1–20 个）';
    }
    const base = Number(d.baseCount);
    if (String(d.baseCount).trim() === '' || !Number.isInteger(base) || base < 0 || base > 20) {
      return '请填写混凝土基座数量（0–20 个）';
    }
    if (!d.powerLoc) return '请采集供电接入点坐标（或点「用现场坐标」）';
    return '';
  },

  /** 阻断提示：施工参数与供电坐标缺失时的说明，要给出下一步动作而不是只说「必填」 */
  warnSpec(err) {
    const isPower = err.indexOf('供电') > -1;
    wx.showModal({
      title: isPower ? '还缺供电坐标' : '还缺施工参数',
      content: isPower
        ? '供电照片只说明箱子长什么样，说不清在哪条巷子。请走到配电箱旁，在「供电照片」下方点「采集」；箱子就在点位旁时，点「用现场坐标」也可以。'
        : err + '。这四个数用来备料与安排施工，缺一个规划岗就得打电话回问一次。',
      showCancel: false,
      confirmText: '知道了',
      confirmColor: '#1565C0'
    });
  },

  // ---------------- 提交 ----------------
  onSubmit() {
    if (this.data.submitting) return;
    if (this.data.editMode) return this.saveEdit();
    const user = this.data.user;
    if (!user || !user.role) {
      wx.showModal({
        title: '登录已失效',
        content: '未取到当前身份，请重新登录后再提交。',
        showCancel: false,
        confirmColor: '#1565C0',
        success: () => wx.reLaunch({ url: '/pages/login/login' })
      });
      return;
    }

    // 前端先做一次齐备校验，服务端（数据仓）仍会二次校验
    const missing = this.data.categories
      .filter(c => {
        const arr = this.data.photos[c.key] || [];
        return !arr.length;
      })
      .map(c => c.label);

    if (!this.data.location) {
      wx.showToast({ title: '请先获取现场坐标', icon: 'none' });
      return;
    }
    if (!this.data.countyId) {
      wx.showModal({
        title: '请选择所属区县',
        content: '所属区县决定这个点位归哪个合作方，不能空着提交。点上方「所属区县」选择。',
        showCancel: false,
        confirmText: '知道了',
        confirmColor: '#1565C0'
      });
      return;
    }
    if (!this.data.name.trim()) {
      wx.showToast({ title: '请填写点位名称', icon: 'none' });
      return;
    }
    if (!this.data.address.trim()) {
      wx.showModal({
        title: '还缺点位地址',
        content: '地址系统无法自动获取。可点「在地图上核对位置并补全地址」自动带入，也可直接手填道路 + 门牌 / 参照物。',
        showCancel: false,
        confirmText: '知道了',
        confirmColor: '#1565C0'
      });
      return;
    }
    // 施工参数与供电坐标：备料与施工下单的依据，缺一个都不落库
    const specErr = this.specError();
    if (specErr) {
      this.warnSpec(specErr);
      return;
    }
    if (missing.length) {
      this.setData({ missing, missingText: missing.join('、') });
      wx.showModal({
        title: '资料不齐备',
        content: '缺少：' + missing.join('、') + '。三类照片齐备后才可提交（缺类阻断）。',
        showCancel: false,
        confirmText: '去补齐',
        confirmColor: '#1565C0'
      });
      return;
    }

    // 提交前先把没传上去的照片补传一轮。
    // 上传失败不阻断填报（现场可能没信号一路填到底），但绝不能带着 wxfile:// 本地路径提交
    // —— 那样服务端存不了图，PC 端只能看到占位块，人以为交成功了，后台却缺图。
    this.setData({ submitting: true });
    this.flushPhotos().then(ok => {
      if (!ok) { this.setData({ submitting: false }); return; }
      this.sendSubmit();
    });
  },

  /**
   * 提交前补传：返回 true = 所有照片都已到服务器。
   *
   * 2026-12-11 现场反馈「保存的时候提交有错误」：单张原图 base64 有 700KB 上下，
   * 弱网 8 秒超时 → 标 uploadFailed → 用户点提交，带着本地路径上去，PC 端缺图。
   * 现在补传走「原图 45 秒 → 压缩重传」，还传不上去就明确拦下来让人重试。
   */
  flushPhotos() {
    const picker = this.selectComponent('#picker');
    const photos = this.data.photos || {};
    let pending = 0;
    Object.keys(photos).forEach(k => {
      (photos[k] || []).forEach(p => {
        // 两种都算「还没到服务器」：① 上传失败标记；② 地址还是本机 wxfile://（从缓存恢复的）
        if (p && (p.uploadFailed || /^wxfile:\/\//.test(String(p.url || '')))) pending++;
      });
    });
    if (!pending) return Promise.resolve(true);
    if (!picker || typeof picker.retryUploads !== 'function') {
      // 组件不在（页面异常）时不让它悄悄带着本地路径提交
      wx.showToast({ title: pending + ' 张照片未上传，请重试', icon: 'none' });
      return Promise.resolve(false);
    }
    wx.showLoading({ title: '正在补传照片', mask: true });
    return picker.retryUploads().then(r => {
      wx.hideLoading();
      this.setData({ photos: (r && r.photos) || photos });
      if (!r || !r.failed) return true;
      // 本机文件已经没了（临时文件被系统清理）：重试不可能成功，只能删掉重拍。
      // 这种情况再弹「重试」就是骗人 —— 点一百次也传不上去。
      if (r.broken) {
        wx.showModal({
          title: '有 ' + r.broken + ' 张照片文件已丢失',
          content: '这几张拍得太久，手机里的临时文件已被系统清理，没法再上传了。\n请点照片右上角的「×」删掉它们，重新拍一次。',
          showCancel: false,
          confirmText: '知道了',
          confirmColor: '#1565C0'
        });
        return false;
      }
      // 还有图没上去：拦下来，别让人以为交成功了
      wx.showModal({
        title: '还有 ' + r.failed + ' 张照片没传上去',
        content: '这几张只存在这台手机上，现在提交的话 PC 端看不到图。\n请连上网络后点「重试」，或稍后再提交。',
        confirmText: '重试',
        cancelText: '稍后再交',
        confirmColor: '#1565C0',
        success: res => { if (res.confirm) this.onSubmit(); }
      });
      return false;
    }).catch(() => { wx.hideLoading(); return true; });
  },

  /** 真正提交（照片已确认到服务器后进入） */
  sendSubmit() {
    const user = this.data.user;
    api.submitPoint(user, {
      name: this.data.name,
      address: this.data.address,
      remark: this.data.remark,
      county: this.data.county,
      countyId: this.data.countyId,
      location: this.data.location,
      // 施工参数与供电坐标（服务端必填，前端已预校验）
      cable: this.data.cable,
      cableLen: Number(this.data.cableLen),
      cabinetCount: Number(this.data.cabinetCount),
      baseCount: Number(this.data.baseCount),
      powerLng: this.data.powerLoc.lng,
      powerLat: this.data.powerLoc.lat,
      powerAcc: this.data.powerLoc.accuracy || 0,
      photos: this.data.photos,
      token: this.token
    }).then(res => {
      this.setData({ submitting: false });
      if (!res.ok) {
        pageUtil.showError(res);
        if (res.code === 'MATERIAL_INCOMPLETE') {
          this.setData({ missing: res.missing || [], missingText: (res.missing || []).join('、') });
        }
        return;
      }
      // STATE-U06 提交成功：显示结果与时间
      const resultTime = F.formatTime(new Date());
      const dup = !!(res.data && res.data.duplicated);
      const refilled = (res.data && res.data.photosRefilled) || 0;
      const remarkFilled = !!(res.data && res.data.remarkFilled);
      const dist = (res.data && res.data.distance) || 0;
      const nearby = res.data && res.data.nearby;
      const newId = res.data && res.data.id;
      this.setData({
        submitResult: {
          code: res.data.code,
          name: res.data.name,
          statusLabel: res.data.statusLabel,
          time: resultTime
        }
      });
      // 先给一条轻提示，弹窗被系统拦截时也不会「毫无反馈」
      wx.showToast({ title: dup ? '该点位已上报过' : '上报成功', icon: 'success' });
      // 注意：微信弹窗按钮文案最多 4 个字，超长会导致 showModal 静默失败
      wx.showModal({
        title: dup ? (refilled || remarkFilled ? '已补到原点位' : '已提交过') : '提交成功',
        content: dup
          ? '同一现场已有点位：' + res.data.name + '（编号 ' + res.data.code +
            (dist ? '，距本次坐标约 ' + dist + ' 米' : '') + '）。\n' +
            (refilled
              ? '本次拍的 ' + refilled + ' 张照片已补到该点位，PC 端立即可见。'
              : '该点位同类照片已有，本次未重复添加。') +
            (remarkFilled ? '\n本次填写的现场备注也一并补记到该点位。' : '')
          : '点位名称：' + res.data.name +
            '\n点位编号：' + res.data.code +
            '\n当前状态：' + res.data.statusLabel +
            '\n提交时间：' + resultTime +
            (nearby
              ? '\n\n提示：附近 ' + nearby.distance + ' 米已有「' + nearby.name + '」（' + nearby.code +
                '），因名称不同已按新点位单独收录。'
              : ''),
        showCancel: false,
        confirmText: dup ? '看该点位' : '查看点位',
        confirmColor: '#1565C0',
        success: r => {
          if (!r.confirm) return;
          // 重复上报时直接进那条已有点位的详情：现场才不会觉得「提交完就找不到了」
          if (dup && newId) {
            wx.navigateTo({ url: '/pages/point-detail/point-detail?id=' + newId });
            return;
          }
          wx.switchTab({ url: '/pages/points/points' });
        },
        fail: () => {
          // 极少数机型弹窗失败时，退化为 toast 阻断式提示
          wx.showToast({ title: '已提交：' + res.data.code, icon: 'none', duration: 2500 });
        }
      });
    }).catch(err => {
      // 兜底：任何异常都要给现场人员可见反馈，不允许静默失败
      this.setData({ submitting: false });
      console.error('[report] submitPoint failed', err);
      wx.showModal({
        title: '提交失败',
        content: '系统异常：' + ((err && err.message) || '未知错误') + '\n已填写的内容不会丢失，请重试。',
        showCancel: false,
        confirmColor: '#1565C0'
      });
    });
  },

  /** 编辑模式保存：原地更新，不生成新点位；服务端仍会二次校验阶段与照片齐备 */
  saveEdit() {
    const user = this.data.user;
    if (!user || !user.role) {
      wx.showModal({
        title: '登录已失效',
        content: '未取到当前身份，请重新登录后再保存。',
        showCancel: false,
        confirmColor: '#1565C0',
        success: () => wx.reLaunch({ url: '/pages/login/login' })
      });
      return;
    }

    const cats = this.data.categories;
    // 编辑模式只认能打开的图：wxfile:// 是没上传成功的临时路径，存进去 PC 端就是空白
    const alive = x => /^(\/api\/photos\/|https?:\/\/|data:image\/)/i.test(String((x && x.url) || ''));
    const missing = cats.filter(c => !((this.data.photos[c.key] || []).some(alive))).map(c => c.label);
    const unuploaded = ['site', 'around', 'power']
      .reduce((n, k) => n + (this.data.photos[k] || []).filter(x => !alive(x)).length, 0);

    if (!this.data.location) {
      wx.showToast({ title: '请先获取现场坐标', icon: 'none' });
      return;
    }
    if (!this.data.name.trim()) {
      wx.showToast({ title: '请填写点位名称', icon: 'none' });
      return;
    }
    if (!this.data.address.trim()) {
      wx.showToast({ title: '请填写点位地址', icon: 'none' });
      return;
    }
    const specErr = this.specError();
    if (specErr) {
      this.warnSpec(specErr);
      return;
    }
    if (unuploaded) {
      // 先自动补传一轮（原图 45 秒 → 压缩重传），别一上来就让人删掉重拍。
      // 补传成功后重新走一遍校验；仍失败时 flushPhotos 会弹「还有 N 张没传上去」。
      this.flushPhotos().then(ok => { if (ok) this.saveEdit(); });
      return;
    }
    if (missing.length) {
      this.setData({ missing, missingText: missing.join('、') });
      wx.showModal({
        title: '资料不齐备',
        content: '缺少：' + missing.join('、') + '。三类照片齐备后才能保存（缺类阻断）。',
        showCancel: false,
        confirmText: '去补齐',
        confirmColor: '#1565C0'
      });
      return;
    }

    this.setData({ submitting: true });
    api.revisePoint(user, {
      pointId: this.data.editId,
      name: this.data.name,
      address: this.data.address,
      remark: this.data.remark,
      county: this.data.county,
      countyId: this.data.countyId,
      location: this.data.location,
      cable: this.data.cable,
      cableLen: Number(this.data.cableLen),
      cabinetCount: Number(this.data.cabinetCount),
      baseCount: Number(this.data.baseCount),
      powerLng: this.data.powerLoc.lng,
      powerLat: this.data.powerLoc.lat,
      powerAcc: this.data.powerLoc.accuracy || 0,
      photos: this.data.photos
    }).then(res => {
      this.setData({ submitting: false });
      if (!res.ok) {
        pageUtil.showError(res);
        // 已进入规划：留在页面没有意义，退回详情看最新状态
        if (res.code === 'LOCKED') setTimeout(() => wx.navigateBack(), 1200);
        return;
      }
      wx.showToast({ title: '修改已保存', icon: 'success' });
      setTimeout(() => wx.navigateBack(), 700);
    }).catch(err => {
      this.setData({ submitting: false });
      console.error('[report] revisePoint failed', err);
      wx.showModal({
        title: '保存失败',
        content: '系统异常：' + ((err && err.message) || '未知错误') + '\n已填写的内容不会丢失，请重试。',
        showCancel: false,
        confirmColor: '#1565C0'
      });
    });
  },

  onGoPoints() {
    wx.switchTab({ url: '/pages/points/points' });
  },

  onContinue() {    // 连续上报下一条：重置表单，但保留合作方身份与自动填入的字段
    this.token = F.makeToken('pt');
    // 施工规格回到默认值而不是清空：下一条大概率还是同一批柜、同一种线，
    // 清成空白反而逼着现场再敲四个数字（长度与柜体数仍按现场实际改）
    this.setData(Object.assign({
      photos: {},
      location: null,
      locText: '',
      locFailed: false,
      name: '',
      address: '',
      remark: '',
      powerLoc: null,
      powerSlot: this.powerSlotOf(null, ''),
      reportTime: F.formatTime(new Date()),
      ready: { have: 0, total: 3 },
      missing: [],
      missingText: '',
      submitResult: null
    }, specDefaults()));
    wx.pageScrollTo({ scrollTop: 0, duration: 200 });
    this.locate(true);
  }
});
