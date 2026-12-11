const pageUtil = require('../../utils/page');
const F = require('../../utils/format');

/**
 * 照片标注（涂鸦）
 *
 * 两种进入方式：
 *   ① mode=capture —— 拍完立刻标注：快门一按就跳到这里，照片还没保存，
 *      先画圈写字，点「保存」才写水印、上传、落进照片列表。
 *   ② 默认 —— 已保存的照片再标：从照片格子「✎」进来，保存后替换原图并重传。
 *
 * 2026-12-11 真机第三次反馈后定稿的渲染口径（**别再改回画布画底图**）：
 *   · 底图一律交给 `<image>`（微信自己的图片管线，刚拍的临时文件也从没失手）；
 *   · 画布只作**透明笔迹层**，不加载原图、不导出图片；
 *   · 合成（原图 + 笔迹 + 水印）统一在 photo-picker 组件的画布上做一次，
 *     那块的节点查询是组件作用域的（`this.createSelectorQuery()`），一直可用。
 *
 * 为什么上一版失败：`wx.createSelectorQuery().in(this)` 是给**自定义组件**用的，
 * 在 Page 里取不到 `#editCanvas` 的 node —— 于是「照片载入失败，请返回重试」
 * 在照片明明已经显示出来的情况下弹了两次。现在三级查询 + 视图降级兜住它。
 *
 * 三条硬约束：
 *   ① 笔迹坐标一律**归一化**（0~1）存：切图、换机型、组件合成都不必换算像素口径；
 *   ② capture 的底图是「未加水印的原图」，水印由组件随后烙进像素，不会画两遍；
 *   ③ 一次可拍多张：队列里逐张标，每张存完自动翻下一张，最后统一回传给组件。
 */

/** 颜色：现场最常用的四种。红黄用于圈重点，白黑用于浅色背景 */
const COLORS = ['#E53935', '#FFD600', '#FFFFFF', '#111111'];

/** 笔粗：按画布宽度的千分比，图片大小变了笔迹粗细也等比 */
const SIZES = [3, 7, 12];

/** 落点抖动抑制（显示像素）：太密只会让点按变成一坨，还拖慢渲染 */
const MIN_STEP = 1.2;

Page({
  data: {
    /** 'capture' = 拍完即标注；'edit' = 已保存照片再标注 */
    mode: 'edit',
    loaded: false,
    saving: false,
    err: '',
    /** 底图地址（交给 `<image>`，不经过任何画布解码） */
    imgSrc: '',
    cssW: 320,
    cssH: 240,
    color: COLORS[0],
    size: SIZES[1],
    colors: COLORS.map(v => ({ v: v })),
    sizes: SIZES.map(v => ({ v: v })),
    canUndo: false,
    /** 画布节点取不到时的兜底笔迹（用 view 拼线段），正常情况一直是空数组 */
    segs: [],
    noDraw: false,
    label: '',
    /** capture 模式：本次拍了几张、正在标第几张 */
    idx: 1,
    total: 1,
    saveText: '保存到照片'
  },

  onLoad(options) {
    this.strokes = [];
    this._done = false;
    this._sized = false;

    let lbl = '';
    try { lbl = decodeURIComponent((options && options.label) || ''); } catch (e) { lbl = ''; }

    const capture = !!(options && options.mode === 'capture');
    this.mode = capture ? 'capture' : 'edit';

    if (capture) {
      this.setData({ mode: 'capture', label: lbl, saveText: '保存' });
      wx.setNavigationBarTitle({ title: '标注照片' });
      this._seq = 0;
      this.sweepLocal();
      this.initQueue();
      return;
    }

    // 图片路径主通道是 URL query（同步可读，不依赖事件时序）。
    // 2026-12-05 事故：上电只认 eventChannel 的 init，而编辑页只读 query，
    // 两边通道对不上 → src 永远为空，页面顶着「没拿到照片」+「载入中」两行字不动。
    // 现在两条通道都接：query 优先，空则等 init，再空才报错。
    const src = decodeURIComponent((options && options.src) || '');
    this.src = src;
    if (lbl) this.setData({ label: lbl });

    if (src) {
      this.prepare(src);
      return;
    }

    // 退路：等上一页 emit 的 init。只等一次，超时给明确结论，绝不空转
    const ch = this.getOpenerEventChannel ? this.getOpenerEventChannel() : null;
    if (ch && ch.on) {
      let done = false;
      ch.on('init', d => {
        if (done) return;
        done = true;
        clearTimeout(this.initTimer);
        const p = (d && d.src) || '';
        const l = (d && d.label) || '';
        if (l) this.setData({ label: l });
        if (!p) { this.fail('没拿到照片，请返回重试'); return; }
        this.src = p;
        this.prepare(p);
      });
      this.initTimer = setTimeout(() => {
        if (done) return;
        done = true;
        this.fail('没拿到照片，请返回重试');
      }, 1500);
      return;
    }
    this.fail('没拿到照片，请返回重试');
  },

  onUnload() {
    clearTimeout(this.initTimer);
    clearTimeout(this.loadTimer);
    this.node = null;
    this.ctx = null;
    // 拍完没保存就退出（左上角返回 / 手势返回）：把队列清掉，别让下一次拍照读到旧图
    if (this.mode === 'capture' && !this._done) {
      const app = getApp();
      if (app && app.globalData && app.globalData.shotQueue === this.queue) {
        app.globalData.shotQueue = null;
      }
    }
  },

  /* ---------------- capture：拍完即标注 ---------------- */

  /** 从全局队列取本次拍摄的照片（队列由 photo-picker 写入） */
  initQueue() {
    const app = getApp();
    const q = app && app.globalData && app.globalData.shotQueue;
    if (!q || !q.files || !q.files.length) {
      this.fail('没有待标注的照片，请返回重拍');
      return;
    }
    q.index = q.index || 0;
    q.results = q.results || [];
    q.files.forEach(f => { if (!f.strokes) f.strokes = []; });
    this.queue = q;
    this.showCurrent();
  },

  /** 载入当前这一张（笔迹从队列项里读回，来回翻不丢） */
  showCurrent() {
    const q = this.queue;
    const f = q.files[q.index] || {};
    this.strokes = f.strokes || [];
    this.cur = null;
    this.src = f.path;
    const last = q.index >= q.files.length - 1;
    this.setData({
      idx: q.index + 1,
      total: q.files.length,
      label: f.label || this.data.label,
      canUndo: this.strokes.length > 0,
      saveText: q.files.length > 1 ? (last ? '保存并完成' : '保存，下一张') : '保存照片'
    });
    this.prepare(f.path);
  },

  /** capture 的保存：本页不出图，只把笔迹交回去，由组件一次合成 */
  saveCapture() {
    const q = this.queue;
    const f = q && q.files[q.index];
    if (!f) return;
    this.accept(f.path);
  },

  /**
   * 照片打不开时的兜底：不标注，直接按原图收下。
   * 现场拍一张不容易，加载失败不该等于白拍 —— 水印仍由组件补写。
   */
  skipCapture() {
    this.strokes = [];
    if (!this.queue) { wx.navigateBack(); return; }
    this.accept(null);
  },

  /** 收下这一张：记进队列，还有下一张就翻页，最后一张就收尾 */
  accept(path) {
    const q = this.queue;
    const f = q && q.files[q.index];
    if (!f) { this.finish(); return; }
    q.results[q.index] = path || f.path;
    f.strokes = this.strokes;
    f.norm = this.normStrokes();
    if (q.index < q.files.length - 1) {
      q.index += 1;
      this.setData({ saving: false });
      this.showCurrent();
      return;
    }
    this.finish();
  },

  /** 全部标完：清队列、把图片与笔迹交回组件，由组件合成（原图 + 笔迹 + 水印）并上传 */
  finish() {
    const q = this.queue;
    const files = q.files.map((f, i) => q.results[i] || f.path);
    const items = q.files.map((f, i) => ({
      path: q.results[i] || f.path,
      strokes: f.norm || []
    }));
    this._done = true;
    const app = getApp();
    if (app && app.globalData) app.globalData.shotQueue = null;
    const ch = this.getOpenerEventChannel ? this.getOpenerEventChannel() : null;
    if (ch && ch.emit) ch.emit('captured', { files: files, items: items });
    wx.navigateBack();
  },

  /** 重拍当前这一张：现场拍糊了不必退回列表再重来 */
  onRetake() {
    if (this.mode !== 'capture' || !this.queue || this.data.saving) return;
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['camera'],
      sizeType: ['compressed'],
      camera: 'back',
      success: res => {
        const p = res.tempFiles && res.tempFiles[0] && res.tempFiles[0].tempFilePath;
        if (!p) return;
        const f = this.queue.files[this.queue.index];
        const now = new Date();
        f.path = p;
        f.strokes = [];
        f.norm = [];
        f.retaken = true;
        // 重拍就是另一张照片了：拍摄时间跟着更新，位置沿用本次采集（同在现场）
        f.shotAt = now.toISOString();
        f.shotAtText = F.formatTime(f.shotAt);
        this.strokes = [];
        this.queue.results[this.queue.index] = null;
        this.setData({ canUndo: false });
        this.showCurrent();
      },
      fail: err => {
        if (err && /cancel/.test(err.errMsg || '')) return;
        pageUtil.toast('未获取到照片');
      }
    });
  },

  /* ---------------- 公共：载入与绘制 ---------------- */

  /** 明确的失败态：遮罩上写清原因，不给用户留一个永远转的圈 */
  fail(msg) {
    clearTimeout(this.loadTimer);
    this.setData({ err: msg });
    pageUtil.toast(msg);
  },

  /**
   * 载入一张照片：摆 `<image>` → 量尺寸排版 → 挂笔迹画布。
   *
   * 2026-12-11 三次现场反馈的最终结论：
   *   底图**不能**由本页画布解码（临时文件在部分机型上取不到像素），
   *   一律交给 `<image>`；本页画布只负责笔迹，且取不到节点也不影响看图和保存。
   */
  prepare(src) {
    this.rawSrc = src;
    this._sized = false;
    this._retriedBase = false;
    this.img = null;
    this.segArr = [];
    this.setData({ err: '', loaded: false, imgSrc: '', segs: [] });

    // 总闸：万一 image 既不 load 也不 error，也要有个结论
    clearTimeout(this.loadTimer);
    this.loadTimer = setTimeout(() => {
      if (!this.data.loaded) this.fail('照片载入超时，请返回重试');
    }, 12000);

    // 先摆上去（`<image>` 直接显示，不看画布脸色）
    this.setData({ imgSrc: src });

    // 尺寸优先问 getImageInfo（多数机型命中缓存秒回），拿不到就等 bindload 自己报
    wx.getImageInfo({
      src: src,
      success: info => this.sizeUp(info.width || 1, info.height || 1),
      fail: () => {}
    });

    this.mount(0);
  },

  /** 按宽高排版；同一张图只排一次（image 尺寸变化会再触发 bindload） */
  sizeUp(iw, ih) {
    if (this._sized) return;
    this._sized = true;

    const sys = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    const maxW = Math.max(160, sys.windowWidth - 24);
    // capture 模式顶部多一条提示、底部多一个「重拍」，纵向再多让出一些
    const maxH = Math.max(160, sys.windowHeight - (this.mode === 'capture' ? 300 : 258));
    const fit = Math.min(maxW / iw, maxH / ih, 1);
    const cssW = Math.max(1, Math.round(iw * fit));
    const cssH = Math.max(1, Math.round(ih * fit));
    this.setData({ cssW: cssW, cssH: cssH }, () => {
      // 尺寸定了才建画布：像素按 dpr 放大，笔迹才不会发虚
      if (this.node) this.applySize();
      else this.mount(0);
      if (this.data.noDraw) this.measureInk();
    });
  },

  /**
   * 取笔迹画布节点。三级查询：
   *   ① 页面作用域 `wx.createSelectorQuery()`（Page 里的正解）
   *   ② 页面实例上的 `this.createSelectorQuery()`（部分基础库给 Page 也提供了）
   *   ③ `wx.createSelectorQuery().in(this)`（只对 Component 有效，留作最后的运气）
   * 2026-12-11 之前只用了 ③，在 Page 里永远取不到 → 照片明明显示了却报「载入失败」。
   */
  queryCanvas() {
    const pick = '#editCanvas';
    const strategies = [];
    strategies.push(() => wx.createSelectorQuery().select(pick));
    if (typeof this.createSelectorQuery === 'function') {
      strategies.push(() => this.createSelectorQuery().select(pick));
    }
    strategies.push(() => wx.createSelectorQuery().in(this).select(pick));

    return new Promise(resolve => {
      const attempt = i => {
        if (i >= strategies.length) { resolve(null); return; }
        let q = null;
        try { q = strategies[i](); } catch (e) { q = null; }
        if (!q) { attempt(i + 1); return; }

        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          attempt(i + 1);
        }, 1200);

        try {
          q.fields({ node: true, size: true }).exec(res => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            const node = res && res[0] && res[0].node;
            if (node && node.getContext) resolve(node);
            else attempt(i + 1);
          });
        } catch (e) {
          clearTimeout(timer);
          if (!settled) { settled = true; attempt(i + 1); }
        }
      };
      attempt(0);
    });
  },

  /** 挂画布：取不到节点就重试，仍不行转入「视图笔迹」降级，但绝不报「照片载入失败」 */
  mount(tries) {
    const attempt = tries || 0;
    if (this.node) { this.applySize(); this.redraw(); return; }

    this.queryCanvas().then(node => {
      if (node) {
        this.node = node;
        this.setData({ noDraw: false });
        this.applySize();
        this.redraw();
        return;
      }
      if (attempt < 4) { setTimeout(() => this.mount(attempt + 1), 120); return; }
      // 画布真的用不了：用 view 拼线段顶上，照片照样能看、能圈、能存
      console.warn('[photo-edit] 画布节点不可用，改用视图笔迹');
      this.setData({ noDraw: true }, () => {
        this.measureInk();
        this.buildSegs();
      });
    });
  },

  /** 画布像素尺寸跟着显示尺寸走（dpr 放大避免笔迹发虚） */
  applySize() {
    const node = this.node;
    if (!node) return;
    const sys = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    const dpr = Math.min(3, sys.pixelRatio || 2);
    const w = Math.max(1, this.data.cssW);
    const h = Math.max(1, this.data.cssH);
    try {
      node.width = Math.round(w * dpr);
      node.height = Math.round(h * dpr);
      const ctx = node.getContext('2d');
      // 改 width/height 会把变换重置，重新缩放一次
      if (ctx.setTransform) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      else ctx.scale(dpr, dpr);
      this.ctx = ctx;
    } catch (e) {
      // 画布能查到节点、但上下文用不了：同样转视图笔迹，别让人对着不能画的图干瞪眼
      console.warn('[photo-edit] 画布初始化失败', e);
      this.node = null;
      this.ctx = null;
      this.setData({ noDraw: true }, () => {
        this.measureInk();
        this.buildSegs();
      });
    }
  },

  /** 底图加载成功：这才算「可以画」 */
  onBaseLoad(e) {
    const d = (e && e.detail) || {};
    if (d.width && d.height) this.sizeUp(d.width, d.height);
    clearTimeout(this.loadTimer);
    if (!this.data.loaded) this.setData({ loaded: true, err: '' });
  },

  /** 底图也加载失败：换回原始临时路径再试一次，仍不行就只剩「直接保存」 */
  onBaseFail() {
    if (this.mode === 'capture' && !this._retriedBase && this.rawSrc && this.rawSrc !== this.data.imgSrc) {
      this._retriedBase = true;
      this.setData({ imgSrc: this.rawSrc });
      return;
    }
    this.fail(this.mode === 'capture' ? '照片打不开，可直接保存或重拍' : '照片打不开，请返回重试');
  },

  /** 整幅重绘（撤销 / 清空 / 尺寸变化）：只画笔迹，底图在 `<image>` 上 */
  redraw() {
    const ctx = this.ctx;
    if (!ctx) return;
    const w = this.data.cssW;
    const h = this.data.cssH;
    try {
      ctx.clearRect(0, 0, w, h);
    } catch (e) {
      console.warn('[photo-edit] 清屏失败', e);
    }
    (this.strokes || []).forEach(s => this.paintStroke(s));
  },

  /** 一笔：坐标是 0~1，按显示尺寸还原；线宽按宽度千分比，与组件同口径 */
  paintStroke(s) {
    const ctx = this.ctx;
    if (!ctx || !s || !s.pts || !s.pts.length) return;
    const w = this.data.cssW;
    const h = this.data.cssH;
    const lw = Math.max(2, (s.size || 7) * w / 1000);
    ctx.strokeStyle = s.color || COLORS[0];
    ctx.fillStyle = s.color || COLORS[0];
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const pts = s.pts;
    if (pts.length === 1) {
      try {
        ctx.beginPath();
        ctx.arc(pts[0][0] * w, pts[0][1] * h, lw / 2, 0, Math.PI * 2);
        ctx.fill();
      } catch (e) { /* 一笔画砸不影响整张 */ }
      return;
    }
    ctx.beginPath();
    ctx.moveTo(pts[0][0] * w, pts[0][1] * h);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0] * w, pts[i][1] * h);
    ctx.stroke();
  },

  /**
   * 触点 → 归一化坐标。
   *
   * 画布上的触摸带 x/y（相对画布左上角），直接用；
   * 降级到视图笔迹时触点来自普通 view，只有 clientX/clientY，
   * 得减去落笔层的 boundingClientRect —— 所以进降级模式后先量一次位置。
   */
  pt(e) {
    const t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]);
    if (!t) return null;
    const w = this.data.cssW || 1;
    const h = this.data.cssH || 1;

    if (typeof t.x === 'number' && typeof t.y === 'number') return [t.x / w, t.y / h];

    const r = this.inkRect;
    if (!r || typeof t.clientX !== 'number') return null;
    return [(t.clientX - r.left) / w, (t.clientY - r.top) / h];
  },

  /** 量一次降级笔迹层在屏幕上的位置（只在画布不可用时用得上） */
  measureInk() {
    try {
      const q = wx.createSelectorQuery();
      if (!q || !q.select) return;
      q.select('.pe-ink').boundingClientRect(rect => {
        if (rect && rect.width) this.inkRect = rect;
      }).exec();
    } catch (e) {
      console.warn('[photo-edit] 笔迹层位置没量到', e);
    }
  },

  onTouchStart(e) {
    if (!this.data.loaded) return;
    const p = this.pt(e);
    if (!p) return;
    this.cur = { color: this.data.color, size: this.data.size, pts: [p] };
    this.strokes.push(this.cur);
    if (this.ctx) this.paintStroke(this.cur);
    else this.pushSeg(p, p, true);
    if (!this.data.canUndo) this.setData({ canUndo: true });
  },

  onTouchMove(e) {
    const cur = this.cur;
    if (!cur) return;
    const p = this.pt(e);
    if (!p) return;
    const pts = cur.pts;
    const last = pts[pts.length - 1];
    const w = this.data.cssW || 1;
    const h = this.data.cssH || 1;
    // 抖动抑制：显示位移不到 1.2px 就不落点
    if (Math.abs((p[0] - last[0]) * w) + Math.abs((p[1] - last[1]) * h) < MIN_STEP) return;
    pts.push(p);

    if (!this.ctx) { this.pushSeg(last, p, false); return; }

    // 增量画这一段，不整幅重绘：图上几百万像素，每帧重画会明显卡手
    const ctx = this.ctx;
    const lw = Math.max(2, (cur.size || 7) * w / 1000);
    ctx.strokeStyle = cur.color;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(last[0] * w, last[1] * h);
    ctx.lineTo(p[0] * w, p[1] * h);
    ctx.stroke();
  },

  onTouchEnd() {
    this.cur = null;
  },

  /* ---- 画布不可用时的视图笔迹：把每一段画成一条旋转的细条 ---- */

  pushSeg(a, b, dot) {
    if (!this.data.noDraw) return;
    const seg = this.segStyle(a, b, dot);
    if (!seg) return;
    // 用本地数组 + 整组下发：`setData({'segs[3]': …})` 这种下标路径在部分基础库
    // 上不会真的追加，笔迹就白画了（这条路径只在画布不可用时才走，量也不大）
    this.segArr = this.segArr || [];
    this.segArr.push(seg);
    this.setData({ segs: this.segArr.slice() });
  },

  /** 一段笔迹的内联样式（显示像素）；color/size 缺省用当前选中的 */
  segStyle(a, b, dot, color, size) {
    const w = this.data.cssW || 1;
    const h = this.data.cssH || 1;
    const sz = size || this.data.size;
    const lw = Math.max(2, sz * w / 1000);
    const col = color || this.data.color;
    const ax = a[0] * w;
    const ay = a[1] * h;
    const r1 = v => Math.round(v * 10) / 10;
    if (dot) {
      return 'left:' + r1(ax - lw / 2) + 'px;top:' + r1(ay - lw / 2) + 'px;width:' + r1(lw) +
        'px;height:' + r1(lw) + 'px;background:' + col + ';border-radius:50%';
    }
    const bx = b[0] * w;
    const by = b[1] * h;
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < 0.5) return '';
    const deg = Math.atan2(dy, dx) * 180 / Math.PI;
    return 'left:' + r1(ax) + 'px;top:' + r1(ay - lw / 2) + 'px;width:' + r1(len) +
      'px;height:' + r1(lw) + 'px;background:' + col + ';border-radius:' + r1(lw / 2) +
      'px;transform:rotate(' + r1(deg) + 'deg)';
  },

  /** 按当前笔迹重建视图（撤销 / 清空 / 重排后用） */
  buildSegs() {
    if (!this.data.noDraw) { this.segArr = []; this.setData({ segs: [] }); return; }
    const segs = [];
    (this.strokes || []).forEach(s => {
      const pts = (s && s.pts) || [];
      if (!pts.length) return;
      const color = s.color || this.data.color;
      const size = s.size || this.data.size;
      if (pts.length === 1) {
        const t = this.segStyle(pts[0], pts[0], true, color, size);
        if (t) segs.push(t);
        return;
      }
      for (let i = 1; i < pts.length; i++) {
        const t = this.segStyle(pts[i - 1], pts[i], false, color, size);
        if (t) segs.push(t);
      }
    });
    this.segArr = segs;
    this.setData({ segs: segs });
  },

  onColor(e) {
    const v = e.currentTarget.dataset.v;
    if (v) this.setData({ color: v });
  },

  onSize(e) {
    const v = Number(e.currentTarget.dataset.v);
    if (v) this.setData({ size: v });
  },

  /** 笔迹归一化（0~1）：交给组件后按它的画布尺寸还原 */
  normStrokes() {
    return (this.strokes || []).map(s => ({
      color: s.color,
      size: s.size,
      pts: (s.pts || []).map(p => [
        Math.max(0, Math.min(1, p[0])),
        Math.max(0, Math.min(1, p[1]))
      ])
    }));
  },

  onUndo() {
    if (!this.strokes || !this.strokes.length) return;
    this.strokes.pop();
    this.cur = null;
    if (this.ctx) this.redraw();
    else this.buildSegs();
    this.setData({ canUndo: this.strokes.length > 0 });
  },

  onClear() {
    if (!this.strokes || !this.strokes.length) return;
    wx.showModal({
      title: '清空笔迹',
      content: '只清掉刚画的笔迹，照片本身不变。',
      confirmColor: '#1565C0',
      success: r => {
        if (!r.confirm) return;
        this.strokes = [];
        this.cur = null;
        if (this.ctx) this.redraw();
        else { this.segArr = []; this.setData({ segs: [] }); }
        this.setData({ canUndo: false });
      }
    });
  },

  onCancel() {
    // capture 模式：取消 = 这次拍的照片一张都不要
    if (this.mode === 'capture') {
      const q = this.queue || { files: [], results: [] };
      const touched = (this.strokes && this.strokes.length) || (q.results || []).some(Boolean);
      const giveUp = () => {
        const files = (q.files || []).map((f, i) => (q.results || [])[i] || f.path);
        this._done = true;
        const app = getApp();
        if (app && app.globalData) {
          app.globalData.shotQueue = null;
          // 取消不是「没拍」，要让组件知道「这批不要」，避免它把图又塞回列表
          app.globalData.shotCancelledAt = Date.now();
        }
        const ch = this.getOpenerEventChannel ? this.getOpenerEventChannel() : null;
        if (ch && ch.emit) ch.emit('captured', { files: [], cancelled: true });
        wx.navigateBack();
        return files;
      };
      if (!touched) { giveUp(); return; }
      wx.showModal({
        title: '放弃这次拍摄？',
        content: '这次拍的 ' + ((q.files || []).length || 1) + ' 张照片都不会保存。',
        confirmText: '放弃',
        confirmColor: '#C62828',
        success: r => { if (r.confirm) giveUp(); }
      });
      return;
    }

    if (this.strokes && this.strokes.length) {
      wx.showModal({
        title: '放弃标注？',
        content: '刚画的笔迹不会保存。',
        confirmText: '放弃',
        confirmColor: '#C62828',
        success: r => {
          if (r.confirm) wx.navigateBack();
        }
      });
      return;
    }
    wx.navigateBack();
  },

  onSave() {
    if (this.data.saving) return;
    if (this.mode === 'capture') {
      // 照片打不开也能存：这张直接用原图，绝不让现场白拍
      if (!this.data.loaded) { this.skipCapture(); return; }
      this.saveCapture();
      return;
    }

    // edit：同样只交笔迹，由组件把笔迹叠到这张已存照片上再重传。
    // 本页不导出图片 —— 画布只画笔迹，导出会把「空底 + 笔迹」的图当成照片。
    if (!this.data.loaded) {
      pageUtil.toast('照片还没载入完，请稍候');
      return;
    }
    this.setData({ saving: true });
    const ch = this.getOpenerEventChannel ? this.getOpenerEventChannel() : null;
    if (ch && ch.emit) ch.emit('saved', { path: this.rawSrc || this.src, strokes: this.normStrokes() });
    wx.navigateBack();
  },

  /**
   * 清掉以前版本留下的落盘副本（`ann_*.jpg`）。
   * 现在不再产生这类文件；只删明确超过 2 小时的老文件，判不出时间的一律留着。
   */
  sweepLocal() {
    try {
      const fs = wx.getFileSystemManager();
      const usr = (wx.env && wx.env.USER_DATA_PATH) || '';
      if (!fs || !fs.readdir || !fs.statSync || !usr) return;
      const expire = Date.now() - 2 * 3600 * 1000;
      fs.readdir({
        dirPath: usr,
        success: r => {
          (r.files || []).forEach(name => {
            if (!/^ann_/.test(name)) return;
            const p = usr + '/' + name;
            try {
              const st = fs.statSync(p);
              const t = st && st.lastModifiedTime ? st.lastModifiedTime * 1000 : 0;
              if (!t || t > expire) return;
              fs.unlink({ filePath: p, fail() {} });
            } catch (e) { /* 清理失败不影响拍照 */ }
          });
        },
        fail() {}
      });
    } catch (e) { /* 老基础库没有 readdir，跳过 */ }
  }
});
