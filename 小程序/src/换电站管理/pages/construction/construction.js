const api = require('../../services/api');
const pageUtil = require('../../utils/page');
const C = require('../../utils/constants');
const F = require('../../utils/format');

/**
 * 站点建设（F-105）
 *
 * 现场在这一页干三件事：
 *   ① 看 PC 端下达的建设方案（版本 / 柜位数 / 供电条件 / 施工要求 / 附件）；
 *   ② 现场条件满足 → 采集柜位、供电、现场、电表照片，填电表首读与柜体编号，提交验收申请；
 *   ③ 现场条件不满足 → 选原因、写说明，申请挂起，站点先不建设，等平台处理。
 *
 * 口径：挂起是「暂停」不是「结案」，恢复必须由平台在 PC 端操作——
 * 现场自己挂起又自己恢复，等于没反馈过条件问题。
 */
/**
 * 附件是不是图片。
 *
 * 服务端只下发 name / mime / url，没有 type 字段，所以只能自己判：
 * 先排除 PDF（有的手机拍照会带 application/octet-stream，得靠扩展名兜底），
 * 再看 mime 与扩展名。判断错一个方向都难受——把 PDF 当图片去 previewImage 会白屏。
 */
const IMG_EXT = /\.(jpe?g|png|webp|gif|bmp)$/i;
function isImageAtt(f) {
  if (!f) return false;
  const name = String(f.name || '');
  const mime = String(f.mime || '');
  if (/^application\/pdf$/i.test(mime) || /\.pdf$/i.test(name)) return false;
  if (/^image\//i.test(mime)) return true;
  return IMG_EXT.test(name);
}

Page({
  data: {
    pointId: '',
    user: {},
    point: null,
    // 照片分两处采：柜位 / 供电 / 现场 / 设备在顶部，
    // 「电表照片」挪到「电表度数」下面——现场的动作就是「看一眼表 → 抄数 → 拍表」，
    // 拆开后不用在页面上下翻找，也不会出现「抄了数但忘了拍表」。
    categories: C.PHOTO_CATEGORY.BUILD.filter(c => c.key !== 'meter'),
    meterCategories: C.PHOTO_CATEGORY.BUILD.filter(c => c.key === 'meter'),
    // 齐备度仍按全部必填类别算（柜位 / 供电 / 现场 / 电表），与两处拍摄位置无关
    allCategories: C.PHOTO_CATEGORY.BUILD,
    photos: {},
    files: [],
    mode: 'build',
    ready: { have: 0, total: 4 },
    missing: [],
    missingText: '',
    meterReading: '',
    meterNo: '',
    // 完工实际用料：与上报时的计划值分开记，验收要拿它对方案、对计划
    cableOptions: ['6方', '10方'],
    cable: '',
    cableIndex: -1,
    cableLen: '',
    baseCount: '',
    deviceCount: '',
    deviceNos: '',
    note: '',
    reasons: C.HOLD_REASONS,
    reasonIndex: -1,
    holdNote: '',
    canBuild: false,
    submitting: false,
    rejectReason: '',
    error: ''
  },

  onLoad(options) {
    const user = pageUtil.requireUser();
    if (!user) return;
    this.token = F.makeToken('build');
    this.setData({ user, pointId: options.pointId || '' });
    this.load();
  },

  onShow() {
    // 从平台恢复建设后返回本页要能看到最新状态
    if (this.data.pointId && this.data.point) this.load();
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
      // 取最后一轮结论：acceptance 按追加顺序下发，[0] 是最早那轮，整改后重判会读错
      const lastAcc = p.lastAccept || null;
      const reject = (lastAcc && lastAcc.result === '不合格') ? lastAcc : null;
      const files = ((p.task && p.task.files) || []).map(f => {
        const isPdf = /^application\/pdf$/i.test(f.mime || '') || /\.pdf$/i.test(f.name || '');
        return {
          name: f.name, type: f.type || (isPdf ? 'PDF' : '图片'),
          url: f.url || '', mime: f.mime || '', hasUrl: !!f.url,
          // 图片附件的缩略图是本机路径，异步填；thumbTried 区分「还没拉完」和「拉失败」
          img: isImageAtt(f), thumb: '', thumbTried: false
        };
      });
      const canBuild = p.stage === '建设' && !p.holdInfo && (user.role === 'partner' || user.role === 'our');
      // 完工实际用料：提交过就回填原值；首次进来带出上报计划值，现场按实际改——
      // 计划值是「备料按多少买」，实际值才是「验收看是否相符」，两者不能混
      const bi = p.buildInfo || null;
      const cableVal = (bi && bi.cable) || this.data.cable || p.cable || '';
      // 每次 load 换一代：onShow 会再次 load，上一轮还在下载的缩略图回来时
      // 不能按旧索引写进新列表，否则会出现「A 的缩略图挂在 B 名下」
      const gen = this.thumbGen = (this.thumbGen || 0) + 1;
      this.setData({
        point: p, files, rejectReason: reject ? reject.reason : '', canBuild,
        meterReading: p.buildInfo && p.buildInfo.meterReading != null ? String(p.buildInfo.meterReading) : this.data.meterReading,
        meterNo: (p.buildInfo && p.buildInfo.meterNo) || this.data.meterNo,
        cable: cableVal,
        cableIndex: this.data.cableOptions.indexOf(cableVal),
        cableLen: (bi && bi.cableLen != null) ? String(bi.cableLen)
          : (this.data.cableLen || (p.cableLen != null ? String(p.cableLen) : '')),
        baseCount: (bi && bi.baseCount != null) ? String(bi.baseCount)
          : (this.data.baseCount || (p.baseCount != null ? String(p.baseCount) : ''))
      });

      // 缩略图异步补，别让附件列表等网络——图纸几 MB，等完页面就白屏了
      this.loadThumbs(files, gen);
    });
  },

  onMode(e) {
    this.setData({ mode: e.currentTarget.dataset.m });
  },

  /**
   * 顶部照片区（柜位 / 供电 / 现场 / 设备）变更
   * 组件只回传自己 categories 里的类别，电表照片在另一处采，必须原样接上，
   * 否则点一次「现场照片」就把电表照片从内存里洗掉，齐备度凭空少一项。
   */
  onPhotos(e) {
    const next = Object.assign({}, e.detail.photos || {});
    next.meter = (this.data.photos && this.data.photos.meter) || [];
    this.recount(next);
  },

  /** 电表照片变更：同一套合并口径，保住顶部四类 */
  onMeterPhotos(e) {
    const next = Object.assign({}, this.data.photos || {});
    next.meter = (e.detail.photos && e.detail.photos.meter) || [];
    this.recount(next);
  },

  /** 齐备度按「全部必填类别」算：电表照片虽挪到度数旁，仍参与齐备判定 */
  recount(photos) {
    const cats = this.data.allCategories.filter(c => c.required);
    const missing = cats.filter(c => !(photos[c.key] && photos[c.key].length)).map(c => c.label);
    this.setData({
      photos,
      ready: { have: cats.length - missing.length, total: cats.length },
      missing,
      missingText: missing.join('、')
    });
  },

  onMeter(e) { this.setData({ meterReading: e.detail.value }); },
  onMeterNo(e) { this.setData({ meterNo: e.detail.value }); },
  onCable(e) {
    const i = Number(e.detail.value);
    this.setData({ cableIndex: i, cable: this.data.cableOptions[i] || '' });
  },
  onCableLen(e) { this.setData({ cableLen: e.detail.value }); },
  onBaseCount(e) { this.setData({ baseCount: e.detail.value }); },
  onDeviceCount(e) { this.setData({ deviceCount: e.detail.value }); },
  onDeviceNos(e) { this.setData({ deviceNos: e.detail.value }); },
  onInput(e) { this.setData({ note: e.detail.value }); },
  onHoldNote(e) { this.setData({ holdNote: e.detail.value }); },
  onReason(e) { this.setData({ reasonIndex: Number(e.detail.value) }); },

  /**
   * 给图片附件补缩略图。
   *
   * 不在 wxml 里直接 <image src="{{item.url}}">：`<image>` 加载网络图走的是
   * 「downloadFile 合法域名」，跟 wx.request 的「request 合法域名」是两份白名单。
   * 后台通常只登记了 request —— 直接写网络地址，现场看到的就是一排空框（不报错，只是白）。
   *
   * 这里先用 api.attachLocal 走 request 把图抓回本机，再压成小图：
   * 本机路径不受白名单限制，压缩后只有几十 KB，一次列八份附件也不会把内存顶爆。
   * 顺带的好处——图已经在 attCache 里，点开看大图时不用再下一次。
   */
  loadThumbs(files, gen) {
    const list = Array.isArray(files) ? files : [];
    list.forEach((f, i) => {
      if (!f || !f.img || !f.hasUrl) return;
      api.attachLocal(f.url, f.name, f.mime).then(p => {
        if (!p) return this.markThumb(i, '', gen);
        // 缩略图只有 96rpx，原图分辨率毫无意义；压不动就退回原图，功能优先
        if (typeof wx.compressImage !== 'function') return this.markThumb(i, p, gen);
        wx.compressImage({
          src: p, quality: 45,
          success: r => this.markThumb(i, (r && r.tempFilePath) || p, gen),
          fail: () => this.markThumb(i, p, gen)
        });
      }).catch(() => this.markThumb(i, '', gen));
    });
  },

  /**
   * 只改这一条，不重设整个 files 数组——整表 setData 会让其它还在加载的格子闪一下。
   * gen 对不上说明已经换了一轮数据（onShow 重新 load 过），这次结果直接丢弃。
   */
  markThumb(i, path, gen) {
    if (gen !== undefined && gen !== this.thumbGen) return;
    this.setData({
      ['files[' + i + '].thumb']: path || '',
      ['files[' + i + '].thumbTried']: true
    });
  },

  /**
   * 方案附件：图片直接看，PDF 拉下来用文档预览打开。
   *
   * 一律先用 api.attachLocal 把文件抓到本机再打开：downloadFile / previewImage
   * 走的是「downloadFile 合法域名」，与 request 是两份白名单，只登记了 request 时
   * 直接传网络地址会静默失败（现场表现就是点了没反应）。
   */
  onFile(e) {
    const f = this.data.files[e.currentTarget.dataset.i];
    if (!f) return;
    if (!f.hasUrl) {
      wx.showModal({
        title: '附件没有文件', content: '该附件只登记了文件名，请联系平台在 PC 端方案详情查看或重新上传。',
        showCancel: false, confirmColor: '#1565C0'
      });
      return;
    }
    const isPdf = f.type === 'PDF' || /\.pdf$/i.test(f.name || '');
    // 图片：一次把同方案的图都落成本机，左右滑动连着看图，不用逐张等下载
    if (f.img && !isPdf) {
      const imgs = this.data.files.filter(x => x.hasUrl && x.img && !(x.type === 'PDF' || /\.pdf$/i.test(x.name || '')));
      wx.showLoading({ title: '加载中', mask: true });
      Promise.all(imgs.map(x => api.attachLocal(x.url, x.name, x.mime).catch(() => '')))
        .then(list => {
          wx.hideLoading();
          const ok = imgs.map((x, i) => ({ url: list[i], self: x === f })).filter(o => o.url);
          if (!ok.length) { this.copyLink(api.photoSrc(f.url), '图片打不开，已复制链接到电脑查看'); return; }
          wx.previewImage({
            urls: ok.map(o => o.url),
            current: (ok.filter(o => o.self)[0] || ok[0]).url
          });
        });
      return;
    }
    // Word / dwg 这类小程序预览不了的：别塞给 previewImage 白等一场，直接给链接
    if (!isPdf) {
      this.copyLink(api.photoSrc(f.url), '该格式小程序打不开，已复制链接到电脑查看');
      return;
    }
    wx.showLoading({ title: '打开中', mask: true });
    api.attachLocal(f.url, f.name, f.mime).then(p => {
      wx.hideLoading();
      if (!p) { this.copyLink(api.photoSrc(f.url), '下载失败，已复制链接到电脑查看'); return; }
      const m = /\.([A-Za-z0-9]{1,5})$/.exec(f.name || '');
      wx.openDocument({
        filePath: p, fileType: m ? m[1].toLowerCase() : 'pdf', showMenu: true,
        fail: () => this.copyLink(api.photoSrc(f.url), '打不开，已复制链接到电脑查看')
      });
    });
  },

  copyLink(url, tip) {
    wx.setClipboardData({
      data: url,
      success: () => wx.showToast({ title: tip, icon: 'none', duration: 2400 })
    });
  },

  onSubmit() {
    if (this.data.submitting) return;
    const { user, point } = this.data;
    if (!point) return;

    const missing = this.data.allCategories
      .filter(c => c.required && !((this.data.photos[c.key] || []).length))
      .map(c => c.label);
    if (missing.length) {
      this.setData({ missing, missingText: missing.join('、') });
      wx.showModal({
        title: '资料不齐备',
        content: '缺少：' + missing.join('、') + '。照片不齐不得提交验收，站点保持建设阶段。',
        showCancel: false, confirmText: '去补齐', confirmColor: '#1565C0'
      });
      return;
    }

    // 电表度数选填：填了必须是有效数字，没填不拦（并网前往往还抄不到读数）
    const rawMeter = String(this.data.meterReading).trim();
    let meter = null;
    if (rawMeter !== '') {
      meter = Number(rawMeter);
      if (!isFinite(meter) || meter < 0) {
        wx.showModal({
          title: '电表度数有误', content: '请照抄电表当前读数（kWh），只能是大于等于 0 的数字；没有读数可以留空。',
          showCancel: false, confirmColor: '#1565C0'
        });
        return;
      }
    }
    // 完工实际用料：图只能证明「装完了」，用了多少线、浇了几个基座得落成数，
    // 验收岗按它跟方案与上报计划对。已带出计划值，这里只拦明显不合理的输入。
    if (!this.data.cable) {
      wx.showToast({ title: '请选择实际使用的线材', icon: 'none' });
      return;
    }
    const rawLen = String(this.data.cableLen).trim();
    if (rawLen === '' || !isFinite(Number(rawLen)) || Number(rawLen) <= 0 || Number(rawLen) > 500) {
      wx.showModal({
        title: '线缆长度有误', content: '请填实际走线长度，1–500 米之间（可带一位小数）。',
        showCancel: false, confirmColor: '#1565C0'
      });
      return;
    }
    const rawBase = String(this.data.baseCount).trim();
    if (rawBase === '' || !isFinite(Number(rawBase)) || !Number.isInteger(Number(rawBase)) ||
      Number(rawBase) < 0 || Number(rawBase) > 20) {
      wx.showModal({
        title: '基座数量有误', content: '请填实际混凝土基座数量（0–20 的整数）；挂墙或利用既有基座填 0。',
        showCancel: false, confirmColor: '#1565C0'
      });
      return;
    }

    if (point.stage !== '建设' || point.holdInfo) {
      wx.showModal({
        title: '当前不能提交', content: '该站点当前为「' + point.statusLabel + '」。',
        showCancel: false, confirmColor: '#1565C0'
      });
      return;
    }

    const specText = this.data.cable + ' · ' + rawLen + ' 米 · 基座 ' + rawBase + ' 个';

    pageUtil.confirm(
      '确认提交验收申请？\n实际用料 ' + specText + '\n电表首读 ' + meter + ' kWh，提交后站点转入「待验收」，资料不可再改。',
      '提交验收申请'
    ).then(ok => {
      if (!ok) return;
      this.setData({ submitting: true });
      api.submitConstruction(user, {
        pointId: point.id,
        // 显式按 build 分组传，避免与初选三类照片（site/around/power）同名混淆
        photos: { build: this.data.photos },
        note: this.data.note,
        cable: this.data.cable,
        cableLen: Number(rawLen),
        baseCount: Number(rawBase),
        meterReading: meter,
        meterNo: this.data.meterNo,
        deviceCount: this.data.deviceCount,
        deviceNos: this.data.deviceNos,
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
        wx.showModal({
          title: '已提交验收申请',
          content: '提交时间：' + F.formatTime(new Date()) + '\n当前状态：' + res.data.statusLabel,
          showCancel: false, confirmText: '返回', confirmColor: '#1565C0',
          success: () => wx.navigateBack()
        });
      });
    });
  },

  /** 现场不具备条件 → 申请挂起，站点先不建设 */
  onHold() {
    if (this.data.submitting) return;
    const { user, point, reasonIndex } = this.data;
    if (!point) return;
    if (reasonIndex < 0) {
      wx.showToast({ title: '请先选择无法建设的原因', icon: 'none' });
      return;
    }
    const note = String(this.data.holdNote || '').trim();
    if (note.length < 5) {
      wx.showToast({ title: '请填写现场情况说明（至少 5 个字）', icon: 'none' });
      return;
    }

    pageUtil.confirm(
      '确认申请挂起？\n原因：' + this.data.reasons[reasonIndex] + '\n挂起后站点暂不建设，需由我方平台确认条件后恢复。',
      '申请挂起'
    ).then(ok => {
      if (!ok) return;
      this.setData({ submitting: true });
      api.holdPoint(user, { pointId: point.id, reason: this.data.reasons[reasonIndex], note })
        .then(res => {
          this.setData({ submitting: false });
          if (!res.ok) { pageUtil.showError(res); return; }
          wx.showModal({
            title: '已申请挂起',
            content: '站点已挂起，暂不建设。我方平台会据此协调增容 / 换点 / 改方案，恢复后本页可继续提交。',
            showCancel: false, confirmText: '返回', confirmColor: '#1565C0',
            success: () => wx.navigateBack()
          });
        });
    });
  }
});

// 自检用：图片判定单独导出，测试里不必造完整点位数据
module.exports = { isImageAtt: isImageAtt };
