/**
 * 照片分类采集组件（三类照片齐备校验）
 *
 * 口径：REQ-050 / 9.24 —— 系统只判「类别是否齐备」，缺类阻断提交；
 *      照片内容由我方平台运营人工判断，系统不判内容。
 *
 * 2026-11-26 增补：每张照片记录拍摄时间与拍摄位置（防代拍、可回溯）。
 *   拍摄位置优先取「拍照时刻的实时定位」，取不到时回退为页面已取的现场坐标，
 *   两者都失败则标记「未取到位置」——只记录不阻断，避免现场没信号时无法上报。
 *
 * 2026-11-26 二次增补：拍摄时间与拍摄地点改为「水印直接绘制进照片像素」。
 *   现场把照片转发出去、导出到别处，水印也跟着走，不会因为脱离小程序就丢信息。
 *   绘制走 canvas 2d 离屏画布：原图等比缩放（长边上限 1440）→ 画图 → 左下角
 *   半透明底板 + 两行白字 → canvasToTempFilePath 出图，该临时文件即最终留存地址。
 *   画布不可用（基础库过低 / 图片解码失败）时降级：保留原图 + 页面上的浮层水印，
 *   保证任何情况下照片都能带上时间地点。
 */

const F = require('../../utils/format');
const CFG = require('../../utils/config');
const api = require('../../services/api');

/** 定位等待上限：超时即用回退坐标，不让现场人员干等 */
const LOC_TIMEOUT = 2500;

/** 角标里地点文字的最大字数，超出截断，完整信息在「照片信息」弹窗里看 */
const PLACE_MAX = 12;

/** 水印画布长边像素上限：再大对取证没意义，只是白占内存与上传流量 */
const WM_MAX_SIDE = 1440;

/**
 * 水印整体宽度上限：照片宽度的 1/6。
 *
 * 现场反馈「水印太大、挡住画面」——取证信息要留，但不能盖住照片本身。
 * 定为 1/6 是硬约束：字号先缩到能塞进这个宽度，再谈清晰度；
 * 宁可地名截断，也不越界占画面。
 */
const WM_WIDTH_RATIO = 1 / 6;

/** 单张水印绘制超时：卡住就降级，不能让提交按钮一直转圈 */
const WM_TIMEOUT = 6000;

/**
 * 照片在页面上到底该用哪个地址显示
 *
 * 三种地址要分清：
 *   wxfile://…          本机临时文件，一定能显示，但只在这台手机上有效（不能提交）
 *   /api/photos/PIC-xx  站内短地址，提交用；直接塞进 <image> 会被当包内文件 → 空白
 *   https://…           完整地址，<image> 能用，但受「downloadFile 合法域名」限制
 * 所以显示优先级：本机文件 > 站内短地址拼成完整地址。
 */
function displaySrc(x) {
  // 优先用「持久副本」：临时文件会被系统清理，副本不会（见 persist 注释）
  const keep = String((x && x.keep) || '');
  if (/^wxfile:\/\//.test(keep)) return keep;
  const local = String((x && (x.local || x.rawUrl)) || '');
  if (/^wxfile:\/\//.test(local)) return local;
  const u = String((x && x.url) || '');
  if (/^wxfile:\/\//.test(u)) return u;
  return api.photoSrc(u);
}

/**
 * 角标用「拍摄地点」文案
 * 优先用页面已填的地址（人一眼认得），没有地址时退到短坐标（保留 4 位小数，约 11 米）
 */
function placeText(place, hasLoc, lng, lat) {
  const t = String(place || '').replace(/\s+/g, ' ').trim();
  if (t) return t.length > PLACE_MAX ? t.slice(0, PLACE_MAX) + '…' : t;
  if (hasLoc) return Number(lng).toFixed(4) + ',' + Number(lat).toFixed(4);
  return '未记录';
}

/** 圆角矩形路径（部分基础库没有 ctx.roundRect，自己画） */
function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arc(x + w - rr, y + rr, rr, -Math.PI / 2, 0);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arc(x + w - rr, y + h - rr, rr, 0, Math.PI / 2);
  ctx.lineTo(x + rr, y + h);
  ctx.arc(x + rr, y + h - rr, rr, Math.PI / 2, Math.PI);
  ctx.lineTo(x, y + rr);
  ctx.arc(x + rr, y + rr, rr, Math.PI, Math.PI * 1.5);
  ctx.closePath();
}

/** 按画布宽度截断文字，超出补省略号 */
function fit(ctx, text, maxW) {
  let s = String(text || '');
  if (ctx.measureText(s).width <= maxW) return s;
  while (s.length > 1 && ctx.measureText(s + '…').width > maxW) {
    s = s.slice(0, -1);
  }
  return s + '…';
}

/** 末行截断：保证「文本 + …」本身也不超过 maxW */
function ellipsize(ctx, text, maxW) {
  let s = String(text || '');
  if (ctx.measureText(s).width + ctx.measureText('…').width <= maxW) return s + '…';
  while (s.length > 1 && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1);
  return s + '…';
}

/**
 * 地址折行：最多 maxLines 行，末行超出宽度就截断补省略号
 *
 * 旧实现有个隐患：切到第 maxLines 行时把「剩下的全部字符」原样塞进末行，
 * 结果末行宽度不受控 —— 水印底板跟着被撑到照片三分之二宽，正是「水印太大」的根因。
 * 这里改成逐行按宽度排，排不下的部分一定要截掉。
 */
function wrap(ctx, text, maxW, maxLines) {
  const s = String(text || '');
  const lines = [];
  let i = 0;
  while (i < s.length && lines.length < maxLines) {
    let cur = '';
    while (i < s.length) {
      const t = cur + s[i];
      if (cur && ctx.measureText(t).width > maxW) break;
      cur = t;
      i++;
    }
    lines.push(cur);
  }
  if (!lines.length) lines.push('');
  // 还有字没排完：末行截断，别让最后一行拖出界
  if (i < s.length) {
    lines[lines.length - 1] = ellipsize(ctx, lines[lines.length - 1], maxW);
  }
  return lines;
}

/**
 * 水印只留「月-日 时:分」
 * 年份与秒对「这张照片是什么时候拍的」没有增量信息，却要多占四成宽度；
 * 完整时间在页面上的「照片信息」弹窗里看得到，取证的完整性不受影响。
 */
function shortTime(t) {
  const s = String(t || '').replace('T', ' ');
  const m = /^(\d{4})-(\d{2})-(\d{2})[ ](\d{2}):(\d{2})/.exec(s);
  return m ? (m[2] + '-' + m[3] + ' ' + m[4] + ':' + m[5]) : (s || '未记录');
}

/**
 * 把标注页画的笔迹画到水印画布上（动工前先画，水印再压上去）。
 *
 * 坐标是**归一化**的 0~1：标注页的显示尺寸和这里的水印画布尺寸不一样，
 * 用比例交接两边都不用猜对方的像素口径。笔宽按宽度千分比（与标注页同口径），
 * 所以同一笔在两处看起来一样粗。
 */
function paintStrokes(ctx, w, h, strokes) {
  (strokes || []).forEach(s => {
    const pts = (s && s.pts) || [];
    if (!pts.length) return;
    const color = s.color || '#E53935';
    const lw = Math.max(2, (s.size || 7) * w / 1000);
    try {
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = lw;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      const ax = x => Math.max(0, Math.min(w, x * w));
      const ay = y => Math.max(0, Math.min(h, y * h));

      if (pts.length === 1) {
        ctx.beginPath();
        ctx.arc(ax(pts[0][0]), ay(pts[0][1]), lw / 2, 0, Math.PI * 2);
        ctx.fill();
        return;
      }
      ctx.beginPath();
      ctx.moveTo(ax(pts[0][0]), ay(pts[0][1]));
      for (let i = 1; i < pts.length; i++) ctx.lineTo(ax(pts[i][0]), ay(pts[i][1]));
      ctx.stroke();
    } catch (e) {
      // 一笔画砸不影响整张照片：水印与照片本体仍然照常
      console.warn('[photo-picker] 笔迹绘制失败', e);
    }
  });
}

/**
 * 在照片左下角绘制水印
 *
 * 形状：两行窄条（时间 / 地点），**整体宽度不超过照片宽度的 1/6**。
 * 没有「拍摄时间·拍摄地点」这两个标签：它们占掉近一半宽度，而内容本身
 * （12-05 21:45 / 南浔镇泰安路…)一眼能认出是什么。地点最多两行，仍放不下就截断。
 */
function paintWatermark(ctx, w, h, timeText, placeName) {
  const capW = Math.max(48, Math.round(w * WM_WIDTH_RATIO));
  const t1 = shortTime(timeText);
  const t2 = String(placeName || '未记录').replace(/\s+/g, ' ').trim() || '未记录';

  // 字号自适应：从 w/48 起缩，直到时间串（最宽且不可省略）能塞进 1/6；下限 w/160
  const minFs = Math.max(8, Math.round(w / 160));
  let fs = Math.max(minFs, Math.round(w / 48));
  const padXr = 0.42;
  const padYr = 0.32;
  const lineHr = 1.30;
  const setFont = (size, bold) => {
    ctx.font = (bold ? 'bold ' : '') + size + 'px sans-serif';
  };
  const widthOf = (size, text) => {
    setFont(size, true);
    return ctx.measureText(String(text || '')).width;
  };

  while (fs > minFs && widthOf(fs, t1) > capW - fs * padXr * 2) fs -= 1;

  const padX = fs * padXr;
  const padY = fs * padYr;
  const lineH = fs * lineHr;
  const maxTextW = capW - padX * 2;

  setFont(fs, true);
  const t1Fit = fit(ctx, t1, maxTextW);
  const placeLines = wrap(ctx, t2, maxTextW, 2);

  const lines = [t1Fit].concat(placeLines);
  const textW = lines.reduce((mx, t) => Math.max(mx, widthOf(fs, t)), 0);
  const boxW = Math.min(capW, padX * 2 + textW);
  const boxH = padY * 2 + lineH * lines.length;
  const margin = Math.max(6, Math.round(w * 0.018));
  const boxX = margin;
  const boxY = h - margin - boxH;

  // 底板：深色半透明 + 小圆角；不加左侧强调条（那条也要占宽度）
  ctx.fillStyle = 'rgba(0, 0, 0, 0.44)';
  roundRect(ctx, boxX, boxY, boxW, boxH, Math.max(3, Math.round(fs * 0.34)));
  ctx.fill();

  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
  ctx.shadowBlur = Math.max(1, Math.round(fs * 0.18));
  ctx.shadowOffsetY = 1;
  setFont(fs, true);
  ctx.fillStyle = '#FFFFFF';
  lines.forEach((t, i) => {
    ctx.fillText(t, boxX + padX, boxY + padY + lineH * i + lineH / 2);
  });

  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
}

Component({
  options: { styleIsolation: 'apply-shared' },

  properties: {
    categories: {
      type: Array,
      value: [],
      observer() { this.build(); }
    },
    value: {
      type: Object,
      value: null,
      observer(v) {
        this._value = v || {};
        this.build();
      }
    },
    max: { type: Number, value: 6 },
    editable: { type: Boolean, value: true },
    /** 页面已取到的现场坐标，作为拍摄位置的回退来源 */
    fallbackLocation: {
      type: Object,
      value: null
    },
    /** 页面已填的地址，作为照片角标上的「拍摄地点」文案 */
    placeLabel: {
      type: String,
      value: '',
      observer() { this.build(); }
    },
    /**
     * 首次拍摄提示（站点初选用）：第一次点「拍摄」时先弹一句拍摄要求。
     *
     * 为什么做成属性：同一个组件也用在完工、验收、巡检，那些场景不需要这条提示。
     * 页面传了文字才会弹；不传（默认空串）完全不影响原流程。
     * 口径：**每一类分组、每进一次页面弹一次**，且只在该类还没有照片时弹
     * —— 已经拍过再加拍，说明现场知道怎么拍，不必反复打断。
     */
    shootTip: {
      type: String,
      value: ''
    },
    /** 提示只对这几类生效（逗号分隔的 key）：初选只要求「现场 / 供电」讲近景远景 */
    shootTipKeys: {
      type: String,
      value: 'site,power'
    },

    /**
     * 分组内附加定位采集条（目前用于「供电照片 → 采集供电接入点坐标」）
     * 为什么放在组件里而不是页面里：坐标属于「这一组照片」的附属信息，
     * 页面在组件下方再放一条，视觉上会跑到三类照片之外，现场容易漏点。
     *
     * 形状：{ key: 'power', title: '', hint: '', coordText: '', time: '', ok: false, locating: false }
     *   key     渲染在哪一类分组里（与 categories 的 key 对应）
     *   ok      是否已采到坐标（决定文案与配色）
     * 组件只负责展示与抛事件，坐标由页面持有并回传（页面才知道现场坐标兜底值）。
     */
    locSlot: {
      type: Object,
      value: null
    }
  },

  data: {
    groups: [],
    // 离屏水印画布 id：组件内唯一，同页多个组件也不冲突
    canvasId: 'wm' + Math.random().toString(36).slice(2, 8)
  },

  lifetimes: {
    attached() {
      this._value = this.data.value || {};
      this.build();
      // 一进页面就探一次本机文件还在不在：临时文件被系统清掉后，
      // 数据里还留着路径、<image> 却是空白，人根本不知道问题出在哪。
      this.checkBroken();
    }
  },

  methods: {
    /**
     * 探测「还没上传、但本机文件已经没了」的照片，标成 broken。
     *
     * 现场最典型的场景：上午拍完没提交，下午回来接着填，中间小程序被系统回收过，
     * 临时文件早就清了。此时点提交会一直弹「N 张未上传」，点「重试」也没用 ——
     * 因为文件确实不存在了。与其让人反复点，不如进页面就把这张标红、提示删掉重拍。
     */
    checkBroken() {
      const cur = this._value || this.data.value || {};
      const jobs = [];
      Object.keys(cur).forEach(k => {
        (cur[k] || []).forEach(p => {
          if (!p || typeof p !== 'object' || p.broken) return;
          // 已上传到服务端的（地址是 /api/photos/...）不用探
          if (p.url && !/^wxfile:\/\//.test(String(p.url))) return;
          const paths = [p.keep, p.local, p.url]
            .filter(x => x && /^wxfile:\/\//.test(String(x)));
          if (!paths.length) return;
          jobs.push({ p: p, paths: paths.filter((x, i) => paths.indexOf(x) === i) });
        });
      });
      if (!jobs.length) return;
      const probe = path => new Promise(resolve => {
        wx.getFileSystemManager().access({
          path: path,
          success: () => resolve(true),
          fail: () => resolve(false)
        });
      });
      Promise.all(jobs.map(j => Promise.all(j.paths.map(probe))
        .then(rs => { j.alive = rs.some(Boolean); })))
        .then(() => {
          let changed = false;
          jobs.forEach(j => {
            if (j.alive) return;
            j.p.broken = true;
            j.p.uploadFailed = true;
            changed = true;
          });
          if (!changed) return;
          this._value = cur;
          this.build();
          this.triggerEvent('change', { photos: cur });
        });
    },

    build() {
      const val = this._value || this.data.value || {};
      const cats = this.data.categories || [];
      const pagePlace = (this.data.placeLabel || '').trim();
      const groups = cats.map(c => {
        const raw = val[c.key] || [];
        const urls = raw.map(x => {
          if (typeof x === 'string') {
            // 兼容历史数据（旧版只存 url 字符串）
            return {
              url: x, src: displaySrc({ url: x }), label: c.label,
              shotAt: '', shotAtText: '', shotClock: '',
              placeText: placeText(pagePlace, false),
              locText: '', hasLoc: false, locSource: '',
              wmDone: false
            };
          }
          const hasLoc = x.shotLng !== null && x.shotLng !== undefined &&
            x.shotLat !== null && x.shotLat !== undefined;
          return {
            url: x.url || '',
            // src 才是给 <image> 用的：刚拍完用本机临时文件（秒开、不看域名脸色），
            // 从服务端拉回来的才拼完整地址
            src: displaySrc(x),
            rawUrl: x.rawUrl || '',
            local: x.local || '',
            label: x.label || c.label,
            shotAt: x.shotAt || '',
            shotAtText: x.shotAtText || (x.shotAt ? F.formatTime(x.shotAt) : '未记录'),
            shotClock: x.shotClock || ((x.shotAtText || '').slice(11) || ''),
            shotLng: x.shotLng,
            shotLat: x.shotLat,
            shotAccuracy: x.shotAccuracy,
            hasLoc,
            // 角标第二行：拍摄地点（页面地址优先，其次拍下时记录的地址，最后退到坐标）
            placeText: placeText(pagePlace || x.placeName, hasLoc, x.shotLng, x.shotLat),
            locText: x.locText || (hasLoc ? F.coord(x.shotLng, x.shotLat) : '未取到位置'),
            locSource: x.locSource || '',
            // true = 时间地点已烙进图片像素，页面不再叠浮层
            wmDone: !!x.wmDone,
            // true = 这张图被现场涂鸦过（只在本次会话有效，提交后它就是一张普通新图）
            edited: !!x.edited,
            // 持久副本路径（见 persist）：临时文件被清理后，显示与补传都靠它
            keep: x.keep || '',
            // true = 还只在这台手机上（没传上服务器）。必须透传：否则组件重渲染一次
            // 标记就丢了，提交前的补传会以为「都传好了」，PC 端却只能看到占位块。
            uploadFailed: !!x.uploadFailed,
            // true = 本机文件已不在（临时文件被系统清理），重试多少次都没用，只能删掉重拍
            broken: !!x.broken
          };
        });
        return {
          key: c.key,
          label: c.label,
          desc: c.desc || '',
          required: !!c.required,
          urls,
          ready: urls.length > 0
        };
      });
      this.setData({ groups });
    },

    collect() {
      const out = {};
      (this.data.groups || []).forEach(g => {
        out[g.key] = g.urls.map(u => Object.assign({}, u, { label: u.label }));
      });
      return out;
    },

    /**
     * 补传：把还没传上去的照片再试一轮（提交前调用）。
     *
     * 为什么要有：上传失败不阻断填报，现场往往一路填到底才点提交。这时如果直接提交，
     * 带上去的是 wxfile:// 本地路径，服务端存不了，PC 端只能看到占位块——用户以为交了，
     * 后台却看不到图。所以提交前统一补一次，仍失败的由页面明确拦下并提示重试。
     * 返回 Promise<{ photos, failed }>。
     */
    retryUploads() {
      const cur = this._value || this.collect();
      const jobs = [];
      Object.keys(cur).forEach(k => {
        (cur[k] || []).forEach((p, i) => {
          // 失败标记、或地址仍是本机临时路径（缓存恢复的老数据），都要补传
          const notRemote = p && (p.uploadFailed || /^wxfile:\/\//.test(String(p.url || '')));
          if (notRemote) jobs.push({ k: k, i: i, p: p });
        });
      });
      if (!jobs.length) return Promise.resolve({ photos: cur, failed: 0, broken: 0 });
      return Promise.all(jobs.map(j => this.uploadOne(j.p))).then(fixed => {
        fixed.forEach((np, idx) => { cur[jobs[idx].k][jobs[idx].i] = np; });
        this._value = cur;
        this.build();
        this.triggerEvent('change', { photos: cur });
        const failed = fixed.filter(x => x && x.uploadFailed).length;
        // broken = 本机文件已经没了，重试不可能成功，页面要提示删掉重拍
        const broken = fixed.filter(x => x && x.broken).length;
        return { photos: cur, failed: failed, broken: broken };
      });
    },

    /** 拍照时刻定位：成功用实时坐标，失败回退现场坐标，超时也不阻塞 */
    captureLocation(cb) {
      const fb = this.data.fallbackLocation;
      const fallback = fb && typeof fb.lng === 'number' && typeof fb.lat === 'number'
        ? { lng: fb.lng, lat: fb.lat, accuracy: fb.accuracy || null, source: 'fallback' }
        : null;
      let settled = false;

      const finish = loc => {
        if (settled) return;
        settled = true;
        cb(loc);
      };

      const timer = setTimeout(() => finish(fallback), LOC_TIMEOUT);

      wx.getLocation({
        type: 'gcj02',
        isHighAccuracy: true,
        highAccuracyExpireTime: 3000,
        success: res => {
          clearTimeout(timer);
          finish({
            lng: Number(res.longitude),
            lat: Number(res.latitude),
            accuracy: res.accuracy ? Math.round(res.accuracy) : null,
            source: 'camera'
          });
        },
        fail: () => {
          clearTimeout(timer);
          finish(fallback);
        }
      });
    },

    /**
     * 把「原图 + 现场笔迹 + 时间地点水印」合成一张，返回新的临时文件路径
     * opts.skipWatermark：只叠笔迹、不再烙水印（给「已保存照片补标」用，
     * 那张图的水印早就烙在像素里了，再画一遍会重影）。
     * 任何一步失败都 reject，由上层降级为「原图 + 浮层水印」
     */
    stamp(src, timeText, placeName, strokes, opts) {
      return new Promise((resolve, reject) => {
        let settled = false;
        const stop = setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(new Error('watermark timeout'));
        }, WM_TIMEOUT);
        const ok = url => {
          if (settled) return;
          settled = true;
          clearTimeout(stop);
          resolve(url);
        };
        const no = err => {
          if (settled) return;
          settled = true;
          clearTimeout(stop);
          reject(err || new Error('watermark failed'));
        };

        // 组件内查询，避免同页多个组件抢同一个画布
        this.createSelectorQuery()
          .select('#' + this.data.canvasId)
          .fields({ node: true, size: true })
          .exec(res => {
            const node = res && res[0] && res[0].node;
            if (!node || !node.getContext) return no(new Error('canvas 节点不可用'));

            wx.getImageInfo({
              src,
              success: info => {
                try {
                  const iw = info.width || 1;
                  const ih = info.height || 1;
                  const scale = Math.min(1, WM_MAX_SIDE / Math.max(iw, ih));
                  const w = Math.max(1, Math.round(iw * scale));
                  const h = Math.max(1, Math.round(ih * scale));

                  node.width = w;
                  node.height = h;
                  const ctx = node.getContext('2d');

                  const img = node.createImage();
                  img.onload = () => {
                    try {
                      ctx.clearRect(0, 0, w, h);
                      ctx.drawImage(img, 0, 0, w, h);
                      // 笔迹在水印之前画：水印压在最上层，不会盖住现场圈的要点
                      paintStrokes(ctx, w, h, strokes);
                      if (!(opts && opts.skipWatermark)) paintWatermark(ctx, w, h, timeText, placeName);
                      wx.canvasToTempFilePath({
                        canvas: node,
                        x: 0,
                        y: 0,
                        width: w,
                        height: h,
                        destWidth: w,
                        destHeight: h,
                        fileType: 'jpg',
                        // 0.92 → 0.82：照片现在要经 base64 上传并随 db.json 持久化，
                        // 长边 1440 + 0.82 单张约 200KB，水印文字仍清晰；
                        // 再往上调，一个点位六张就能把库撑到几 MB。
                        quality: 0.82,
                        success: r => ok(r.tempFilePath),
                        fail: e => no(e)
                      }, this);
                    } catch (e) {
                      no(e);
                    }
                  };
                  img.onerror = e => no(e);
                  img.src = src;
                } catch (e) {
                  no(e);
                }
              },
              fail: e => no(e)
            });
          });
      });
    },

    /** 串行处理，共用一块画布，避免并发互相覆盖 */
    stampAll(list, placeName) {
      const out = [];
      return list.reduce((chain, item) => chain.then(() => {
        return this.stamp(item.url, item.shotAtText, placeName, item.strokes)
          .then(url => {
            out.push(Object.assign({}, item, { rawUrl: item.url, url, wmDone: true }));
          })
          .catch(err => {
            console.warn('[photo-picker] 水印绘制失败，保留原图', err);
            out.push(Object.assign({}, item, { wmDone: false }));
          });
      }), Promise.resolve()).then(() => out);
    },

    /**
     * 把水印图传到服务端，把 wxfile:// 临时路径换成 /api/photos/PIC-0001。
     *
     * 为什么必须传：临时路径只存在于「这次会话、这台手机」，PC 端拿到它只能画占位块
     * —— 这就是「PC 端看不到小程序上报的照片」的根因。
     * 上传失败不阻断上报：保留本地路径，现场仍能在本机看到图，PC 端退回占位并标注。
     */
    /**
     * 把刚拍的照片复制到「持久目录」（USER_DATA_PATH）。
     *
     * 这是 2026-12-11「一直提示 1 张未上传、点重试也没用」的根因修复。
     * 拍照/标注产出的是 wxfile://tmp_xxx 临时文件，小程序退出、系统清缓存都会把它删掉。
     * 现场又常是「拍完先填表，填完再提交」，中间切出去接个电话，回来文件就没了 ——
     * 于是补传永远读不到文件，界面一直显示未上传，重试一百次也一样。
     * 复制一份到持久目录后，只要这条记录还在，文件就在。
     *
     * 复制失败不阻断：退回临时路径，本次会话内仍能正常上传。
     */
    persist(list) {
      const items = list || [];
      const dir = (wx.env && wx.env.USER_DATA_PATH) || '';
      if (!items.length || !dir) return Promise.resolve(items);
      return Promise.all(items.map((item, i) => new Promise(resolve => {
        const s = String((item && item.url) || '');
        // 已经是服务端地址 / 已有副本，不用再复制
        if (!/^wxfile:\/\//.test(s) || (item && item.keep)) return resolve(item);
        const p = dir + '/keep_' + Date.now() + '_' + i + '_' +
          Math.floor(Math.random() * 1000000) + '.jpg';
        wx.getFileSystemManager().copyFile({
          srcPath: s,
          destPath: p,
          success: () => resolve(Object.assign({}, item, { keep: p })),
          fail: e => {
            console.warn('[photo-picker] 照片持久化失败，退回临时路径', e);
            resolve(item);
          }
        });
      })));
    },

    uploadAll(list) {
      const items = list || [];
      if (!items.length) return Promise.resolve(items);
      return Promise.all(items.map(item => this.uploadOne(item)));
    },

    /**
     * 单张上传：原图直传 → 失败压缩后重传 → 仍失败才标记。
     *
     * 为什么不再一次定生死：2026-12-11 现场提交时反复弹「1 张未上传，PC 端看不到」。
     * 查下来是原图 base64 有 700KB 上下，弱网 8 秒超时；而且上传失败会把整条链路
     * 判成离线，紧接着点「提交」也一起失败。现在超时放宽到 45 秒、失败不污染链路，
     * 再给一次压缩重传（体积降到 1/4，弱网能过）。
     *
     * 读文件按「持久副本 → 临时路径 → 本机副本」逐个试：老数据只有临时路径，
     * 临时文件被清理后三个都读不到，就标 broken（重试无意义，只能删掉重拍）。
     */
    uploadOne(item) {
      if (!item) return Promise.resolve(item);
      const fail = broken => Object.assign({}, item, { uploadFailed: true, broken: !!broken });
      const okItem = res => Object.assign({}, item, {
        url: res.data.url,
        // 本机那份优先用持久副本：临时文件迟早会被清，副本不会
        local: item.keep || item.local || item.url,
        remote: true,
        uploadFailed: false,
        broken: false
      });

      // 已经是服务端地址（重试 / 本地演示）就不用再传
      if (item.url && !/^wxfile:\/\//.test(item.url)) return Promise.resolve(item);

      const cands = [item.keep, item.url, item.local]
        .filter(x => x && /^wxfile:\/\//.test(String(x)));
      const paths = cands.filter((x, i) => cands.indexOf(x) === i);
      if (!paths.length) return Promise.resolve(fail(true));

      const tryRead = idx => {
        if (idx >= paths.length) return Promise.resolve(null);
        return this.readBase64(paths[idx]).then(b64 =>
          (b64 ? { path: paths[idx], b64: b64 } : tryRead(idx + 1)));
      };

      return tryRead(0).then(hit => {
        if (!hit) {
          // 三个路径都读不出来 = 文件确实没了，再重试也没有意义
          console.warn('[photo-picker] 照片文件已丢失，无法上传', paths.join(' | '));
          return fail(true);
        }
        return this.postPhoto(item, hit.b64).then(res => {
          if (res && res.ok && res.data && res.data.url) return okItem(res);
          // 第二条路：压缩后重传。原图已在像素里烙好水印，压缩只影响上传体积。
          console.warn('[photo-picker] 原图上传失败，压缩重试', res && res.message);
          return api.compressPhoto(hit.path, CFG.uploadQuality).then(small => {
            if (!small || small === hit.path) return fail(false);
            return this.readBase64(small).then(b2 => {
              if (!b2) return fail(false);
              return this.postPhoto(item, b2).then(r2 => {
                if (r2 && r2.ok && r2.data && r2.data.url) return okItem(r2);
                console.warn('[photo-picker] 压缩后仍未上传成功', r2 && r2.message);
                return fail(false);
              });
            });
          });
        });
      });
    },

    /** 单次上传请求（不含重试）；网络层异常也转成 null，交给上层决定是否重试 */
    postPhoto(item, b64) {
      return api.uploadPhoto({
        data: b64,
        mime: 'image/jpeg',
        cat: item.cat || item.groupKey || '',
        label: item.label || '',
        shotAt: item.shotAtText || '',
        place: item.placeText || ''
      }).catch(() => null);
    },

    /** 读本机文件成 base64；坏路径 / 文件系统卡住都按空串返回（15 秒兜底） */
    readBase64(path) {
      return new Promise(resolve => {
        let done = false;
        const finish = v => { if (!done) { done = true; resolve(v || ''); } };
        const timer = setTimeout(() => finish(''), 15000);
        try {
          wx.getFileSystemManager().readFile({
            filePath: path,
            encoding: 'base64',
            success: r => { clearTimeout(timer); finish(r && r.data); },
            fail: e => { clearTimeout(timer); console.warn('[photo-picker] readFile fail', e); finish(''); }
          });
        } catch (e) { clearTimeout(timer); finish(''); }
      });
    },

    /**
     * 拍照：快门一按先进标注页（这张还没保存，可在图上画圈写字），
     * 点「保存」回来才写水印、上传、落进列表。
     *
     * 为什么改：现场拍的时候就知道要圈哪扇门、哪根管，等保存完再点右下角「✎」
     * 找回来标，一忙就漏了，标注也就白留。
     *
     * 三层兜底（页面栈满 10 层 / 标注页打不开时不能把照片弄丢）：
     *   ① navigateTo 失败 → 按原图直接走水印上传，等同于旧行为；
     *   ② 用户在标注页点「放弃」→ 这批照片一张都不加；
     *   ③ 写水印/上传失败 → 保留本机路径并提示「PC 端看不到」。
     */
    onAdd(e) {
      if (!this.data.editable) return;
      const key = e.currentTarget.dataset.key;
      const group = (this.data.groups || []).find(g => g.key === key);
      if (!group) return;
      const remain = this.data.max - group.urls.length;
      if (remain <= 0) {
        wx.showToast({ title: '每类最多 ' + this.data.max + ' 张', icon: 'none' });
        return;
      }

      // 站点初选：第一次给这一类拍照时先讲清「近景 + 远景」，别拍完才说不合格。
      // 每类只弹一次、且只在这类还没照片时弹（已经拍过再加拍，说明现场知道怎么拍）。
      const tip = String(this.data.shootTip || '').trim();
      const tipKeys = String(this.data.shootTipKeys || '').split(',').map(t => t.trim());
      const hitTip = tip && (!tipKeys.length || tipKeys.indexOf(key) >= 0);
      if (hitTip && !group.urls.length) {
        this._tipShown = this._tipShown || {};
        if (!this._tipShown[key]) {
          this._tipShown[key] = true;
          wx.showModal({
            title: (group.label || '照片') + '拍摄要求',
            content: tip,
            showCancel: false,
            confirmText: '知道了',
            confirmColor: '#1565C0',
            success: () => this.pick(key, group, remain)
          });
          return;
        }
      }

      this.pick(key, group, remain);
    },

    /** 真正的取图 + 进标注页（提示弹窗关掉后才走到这里） */
    pick(key, group, remain) {
      wx.chooseMedia({
        count: remain,
        mediaType: ['image'],
        sourceType: ['camera', 'album'],
        sizeType: ['compressed'],
        camera: 'back',
        success: res => {
          const files = res.tempFiles || [];
          if (!files.length) return;

          // 拍摄时间：以本次采集时刻为准（chooseMedia 不返回文件拍摄时间）
          const shotAt = new Date().toISOString();
          const shotAtText = F.formatTime(shotAt);

          // 定位与标注并行：用户在标注页画第一笔的工夫坐标基本就到了，
          // 不再像以前那样「记录拍摄位置」转圈挡住下一步。
          this._pendingLoc = new Promise(resolve => this.captureLocation(resolve));

          // 待标注队列：跨页面交给 photo-edit，回来时按同一顺序取结果
          const queue = {
            files: files.map(f => ({
              path: f.tempFilePath,
              cat: key,
              label: group.label,
              shotAt: shotAt,
              shotAtText: shotAtText,
              strokes: []
            })),
            index: 0,
            results: []
          };

          const app = getApp();
          if (app && app.globalData) app.globalData.shotQueue = queue;

          wx.navigateTo({
            url: '/pages/photo-edit/photo-edit?mode=capture&label=' + encodeURIComponent(group.label || ''),
            events: {
              captured: r => {
                const paths = (r && r.files) || [];
                if (!paths.length) return;   // 这轮放弃了，列表不加照片
                this.commit(key, group, queue, paths, (r && r.items) || []);
              }
            },
            fail: err => {
              // 页面栈满 / 页面没注册：不能让现场白拍，退回「原图直接保存」
              console.warn('[photo-picker] 标注页打不开，按原图直接保存', err);
              if (app && app.globalData && app.globalData.shotQueue === queue) {
                app.globalData.shotQueue = null;
              }
              this.commit(key, group, queue, queue.files.map(f => f.path));
            }
          });
        },
        fail: err => {
          if (err && /cancel/.test(err.errMsg || '')) return;
          wx.showToast({ title: '未获取到照片', icon: 'none' });
        }
      });
    },

    /**
     * 写水印 → 上传 → 落进列表
     *
     * paths 与 queue.files 一一对应；items 里带的是标注页归一化后的笔迹
     * （`{ path, strokes:[{color,size,pts:[[x,y]...]}] }`，坐标是 0~1）。
     *
     * 合成统一在这里做：「原图 + 笔迹 + 水印」一次画完、一次编码。
     * 标注页只负责画矢量笔迹，不碰像素 —— 页面画布解码临时文件在某些机型上
     * 取不到像素（2026-12-11 两次现场反馈），这条路绕开它。
     */
    commit(key, group, queue, paths, items) {
      const pagePlace = (this.data.placeLabel || '').trim();
      wx.showLoading({ title: '写入拍摄水印', mask: true });

      const locP = this._pendingLoc || Promise.resolve(null);
      return locP.then(loc => {
        const coordText = loc ? F.coord(loc.lng, loc.lat) : '';
        // 水印上的地点用完整地址；没有地址就退到坐标，再没有就写「未记录」
        const wmPlace = pagePlace || (coordText ? '坐标 ' + coordText : '未记录');

        const list = (paths || []).map((path, i) => {
          const m = (queue && queue.files && queue.files[i]) || {};
          const it = (items && items[i]) || {};
          const strokes = it.strokes || m.norm || [];
          return {
            url: path,
            cat: key,
            label: group.label,
            strokes: strokes,
            shotAt: m.shotAt || '',
            shotAtText: m.shotAtText || '',
            shotClock: (m.shotAtText || '').slice(11),
            shotLng: loc ? loc.lng : null,
            shotLat: loc ? loc.lat : null,
            shotAccuracy: loc ? loc.accuracy : null,
            locSource: loc ? loc.source : 'none',
            // 角标「拍摄地点」：页面地址优先，无地址用短坐标
            placeName: pagePlace,
            shotPlace: placeText(pagePlace, !!loc, loc ? loc.lng : null, loc ? loc.lat : null),
            locText: coordText || '未取到位置',
            // 拍完当场画过笔迹的，标一句「现场已涂鸦」，后台核对时看得到
            edited: !!(strokes && strokes.length)
          };
        });

        return this.stampAll(list, wmPlace)
          // 先落持久副本再上传：临时文件随时会被系统清掉，副本不会
          .then(stamped => this.persist(stamped))
          .then(stamped => {
            wx.showLoading({ title: '上传照片', mask: true });
            return this.uploadAll(stamped).then(up => ({ list: up, loc: loc }));
          });
      }).then(r => {
        const list = r.list || [];
        const loc = r.loc;
        wx.hideLoading();
        const next = this.collect();
        next[key] = (next[key] || []).concat(list);
        this._value = next;
        this.build();
        this.triggerEvent('change', { photos: next });

        const failed = list.filter(x => !x.wmDone).length;
        const upFail = list.filter(x => x.uploadFailed).length;
        if (upFail) {
          // 已经走过「原图 → 压缩重传」两条路，仍失败基本是网络确实不行；
          // 提交前还会再补传一轮，所以这里只说实情，不吓人。
          wx.showToast({ title: upFail + ' 张未上传，提交时自动重试', icon: 'none', duration: 2600 });
        } else if (failed) {
          wx.showToast({ title: failed + ' 张水印未写入，已用浮层显示', icon: 'none' });
        } else if (loc && loc.source === 'fallback') {
          wx.showToast({ title: '未取到实时定位，已用现场坐标', icon: 'none' });
        } else if (!loc) {
          wx.showToast({ title: '未取到位置，水印已记时间', icon: 'none' });
        }
        this._pendingLoc = null;
      }).catch(err => {
        console.warn('[photo-picker] 照片落库失败', err);
        wx.hideLoading();
        this._pendingLoc = null;
        wx.showToast({ title: '照片处理失败，请重试', icon: 'none' });
      });
    },

    /**
     * 图片加载失败兜底。
     * 常见原因只有一个：后台只登记了 request 合法域名，没登记 downloadFile 域名，
     * <image> 加载网络图就会失败（页面上就是一块空白）。这里改走 wx.request 把图
     * 抓回来当内联图显示——同一张图，同一份令牌，只是换了通道。
     */
    onImgError(e) {
      const { key, index } = e.currentTarget.dataset;
      const gi = (this.data.groups || []).findIndex(g => g.key === key);
      if (gi < 0) return;
      const ph = ((this.data.groups[gi] || {}).urls || [])[index];
      if (!ph || ph.__fb) return;
      this.setData({ ['groups[' + gi + '].urls[' + index + '].__fb']: true });
      api.photoFallback(ph.url).then(uri => {
        if (!uri) return;
        this.setData({ ['groups[' + gi + '].urls[' + index + '].src']: uri });
      });
    },

    onPreview(e) {
      const { key, index } = e.currentTarget.dataset;
      const group = (this.data.groups || []).find(g => g.key === key);
      if (!group) return;
      const photo = group.urls[index];
      if (!photo || !photo.url) {
        wx.showToast({ title: '演示占位照片，无实际图片', icon: 'none' });
        return;
      }
      // 先展示拍摄信息，便于现场核对照片真伪，再决定是否看大图
      const srcMap = { camera: '拍摄时实时定位', fallback: '回退现场坐标', none: '未取到' };
      wx.showModal({
        title: '照片信息',
        content: '拍摄时间：' + (photo.shotAtText || '未记录') +
          '\n拍摄地点：' + (photo.placeText || '未记录') +
          '\n拍摄坐标：' + (photo.locText || '未取到位置') +
          (photo.hasLoc ? '\n定位来源：' + (srcMap[photo.locSource] || '—') : '') +
          (photo.shotAccuracy ? '\n定位精度：约 ' + photo.shotAccuracy + ' 米' : '') +
          '\n水印：' + (photo.wmDone ? '已写入照片' : '浮层显示') +
          (photo.edited ? '\n标注：现场已涂鸦' : '') +
          (this.data.editable ? '\n要标注画面，点照片右下角的「✎」' : ''),
        confirmText: '看大图',
        cancelText: '关闭',
        confirmColor: '#1565C0',
        success: r => {
          if (!r.confirm) return;
          const list = group.urls || [];
          const i = list.indexOf(photo);
          wx.showLoading({ title: '打开图片', mask: true });
          // previewImage 只认「网络地址 / 本机路径」，且网络地址同样受 downloadFile
          // 域名限制。统一先落成本机文件再预览，一次写好后续直接命中缓存。
          Promise.all(list.map(u => api.photoFile(u.local || u.url))).then(paths => {
            wx.hideLoading();
            const urls = paths.filter(Boolean);
            if (!urls.length) {
              wx.showToast({ title: '这张图只在拍摄手机上有效，请重拍后重报', icon: 'none' });
              return;
            }
            wx.previewImage({ current: paths[i] || urls[0], urls });
          });
        }
      });
    },

    onDelete(e) {
      if (!this.data.editable) return;
      const { key, index } = e.currentTarget.dataset;
      const next = this.collect();
      const arr = next[key] || [];
      const gone = arr[index];
      next[key] = arr.filter((_, i) => i !== index);
      // 顺手删掉持久副本，别在手机里越堆越多（keep_ 前缀是我们自己的文件，删了不误伤）
      const kp = String((gone && gone.keep) || '');
      if (/^wxfile:\/\//.test(kp) && kp.indexOf('keep_') > -1) {
        try {
          wx.getFileSystemManager().unlink({ filePath: kp, fail: () => {} });
        } catch (err) { /* 删不掉不影响主流程 */ }
      }
      this._value = next;
      this.build();
      this.triggerEvent('change', { photos: next });
    },

    /**
     * 涂鸦：把照片交给编辑页，画完回来替换这一张并重新上传。
     *
     * 为什么不直接在格子（316rpx）上画：手指盖住的就是要标注的地方，
     * 而且格子是 aspectFill 裁过的，落笔坐标和原图对不上。
     */
    onEdit(e) {
      if (!this.data.editable) return;
      const { key, index } = e.currentTarget.dataset;
      const group = (this.data.groups || []).find(g => g.key === key);
      const photo = group && group.urls[index];
      if (!photo) return;
      if (!photo.url) {
        wx.showToast({ title: '演示占位照片，无实际图片可编辑', icon: 'none' });
        return;
      }
      wx.showLoading({ title: '打开照片', mask: true });
      // 编辑页要的是「本机文件」：网络图先落盘，否则画布读不到像素
      api.photoFile(photo.local || photo.url).then(p => {
        wx.hideLoading();
        if (!p) {
          wx.showToast({ title: '照片未就绪，请稍后再试', icon: 'none' });
          return;
        }
        // 图片路径必须走 URL query：eventChannel 的 init 事件在 navigateTo 的 success
        // 里发出，时机不可靠（曾被 this 作用域和注册顺序坑成空图）。query 是同步可读的。
        const q = '?src=' + encodeURIComponent(p) + '&label=' + encodeURIComponent(photo.label || '');
        wx.navigateTo({
          url: '/pages/photo-edit/photo-edit' + q,
          events: {
            saved: res => {
              if (!res) return;
              this.applyEdit(key, index, { path: res.path || p, strokes: res.strokes || [] });
            }
          },
          success: r => {
            // 第二条通道：query 万一被截断，编辑页还能从 init 拿到图（它优先用 query）
            try { r.eventChannel.emit('init', { src: p, label: photo.label || '' }); } catch (e) { /* 老基础库无 eventChannel 时忽略 */ }
          }
        });
      }).catch(() => {
        wx.hideLoading();
        wx.showToast({ title: '照片打不开，请检查网络', icon: 'none' });
      });
    },

    /**
     * 把标注页交回的笔迹叠到这张已存照片上，再上传换服务端地址。
     *
     * 为什么不再让标注页导出图片：那页的画布只画笔迹（底图在 `<image>` 上），
     * 导出出来是一张「空底 + 笔迹」的黑图。合成统一放到本组件的画布上做 ——
     * 这里本来就要画水印，一次编码出图，也不受标注页画布能不能解码原图的影响。
     * 这张图的水印早已烙进像素，所以 `skipWatermark`，只补笔迹。
     */
    applyEdit(key, index, res) {
      const path = (res && res.path) || '';
      const strokes = (res && res.strokes) || [];
      const next = this.collect();
      const cur = (next[key] || [])[index];
      if (!cur) return;

      if (!strokes.length) {
        wx.showToast({ title: '没有新增笔迹，照片未改动', icon: 'none' });
        return;
      }
      if (!path) {
        wx.showToast({ title: '照片打不开，请返回重试', icon: 'none' });
        return;
      }

      wx.showLoading({ title: '合成标注', mask: true });
      this.stamp(path, '', '', strokes, { skipWatermark: true }).then(newPath => {
        wx.hideLoading();
        const nx = this.collect();
        const item = (nx[key] || [])[index];
        if (!item) return;
        // 水印早就烙在原图像素里，补标只是在上面加笔迹，所以仍算「水印已写入」
        nx[key][index] = Object.assign({}, item, {
          url: newPath, rawUrl: newPath, local: newPath, src: newPath, remote: false,
          edited: true, wmDone: true, cat: key
        });
        this._value = nx;
        this.build();
        this.triggerEvent('change', { photos: nx });

        wx.showLoading({ title: '上传修改后的照片', mask: true });
        // 补标产出的是新的临时文件，同样要先落持久副本再上传
        return this.persist([nx[key][index]]).then(pp => {
          nx[key][index] = pp[0];
          return this.uploadAll([pp[0]]);
        }).then(up => {
          wx.hideLoading();
          const n2 = this.collect();
          n2[key][index] = up[0];
          this._value = n2;
          this.build();
          this.triggerEvent('change', { photos: n2 });
          const bad = up[0] && up[0].uploadFailed;
          const gone = up[0] && up[0].broken;
          // 三种结果说三种话：文件没了就别再说「检查网络」，那是误导
          wx.showToast({
            title: gone ? '照片文件已丢失，请删除后重拍'
              : (bad ? '照片已改好，但上传失败，PC 端看不到' : '照片已更新'),
            icon: 'none', duration: bad ? 2600 : 1600
          });
        });
      }).catch(err => {
        console.warn('[photo-picker] 标注合成失败', err);
        wx.hideLoading();
        wx.showToast({ title: '标注合成失败，请重试', icon: 'none' });
      });
    },

    /** 附加定位条被点：交给页面去调 wx.getLocation（组件不持有坐标状态） */
    onLocSlot() {
      const slot = this.data.locSlot || {};
      if (slot.locating) return;
      if (!slot.key) return;
      this.triggerEvent('locslot', { key: slot.key });
    }
  }
});
// 供自检脚本直接校验水印规则（小程序运行时不会读到这里）
module.exports = { paintWatermark, shortTime, WM_WIDTH_RATIO };
