'use strict';
/**
 * 照片水印尺寸 + 涂鸦标注 自检
 * 运行：node tests/photo-edit.test.js
 *
 * 查什么：
 *   ① 水印整体宽度不超过照片宽度的 1/6（用户明确要求：别盖住画面）；
 *   ② 水印只留「月-日 时:分」，不再画「拍摄时间/拍摄地点」两个标签（省宽度）；
 *   ③ 地点过长时截断，但仍然不越界；
 *   ④ 涂鸦页已注册、落笔坐标按画布比例换算（否则大图上画一笔会缩到左上角）；
 *   ⑤ 撤销/清空可用，保存后回传新图路径；
 *   ⑥ 照片格子有「✎」入口，改完替换原图并标 edited，再走一次上传；
 *   ⑦ 拍完即标注：快门一按先进标注页（此刻还没保存），逐张标完才写水印上传，
 *      点「放弃」一张都不加（2026-12-11 需求）。
 */

const path = require('path');
const fs = require('fs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 300))); }
};

const ROOT = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------------- 假环境 ---------------- */
let capturedComp = null;
let capturedPage = null;
/** 记录每一次 navigateTo 的 url —— 编辑页是「发参数的一方」，这里要盯住它有没有把图带上 */
const navs = [];
let navOpts = null;
const storage = {};
/** 拍完即标注用到的全局暂存区（真机上是 App.globalData） */
const appStub = { globalData: {} };
global.getApp = () => appStub;
global.wx = {
  getStorageSync: k => storage[k],
  setStorageSync: (k, v) => { storage[k] = v; },
  removeStorageSync: k => { delete storage[k]; },
  getWindowInfo: () => ({ windowWidth: 375, windowHeight: 760 }),
  getSystemInfoSync: () => ({ windowWidth: 375, windowHeight: 760 }),
  showToast() {}, showLoading() {}, hideLoading() {},
  showModal(o) { o && o.success && o.success({ confirm: true }); },
  setNavigationBarTitle() {},
  navigateTo(o) { navs.push(o && o.url); navOpts = o; if (o && o.success) o.success({ eventChannel: { emit() {} } }); },
  navigateBack() {},
  chooseMedia(o) { if (global.__choose) global.__choose(o); },
  getLocation(o) { o && o.fail && o.fail({}); },
  canvasToTempFilePath(o) { o.success({ tempFilePath: 'wxfile://edited.jpg' }); },
  getImageInfo(o) { o.success({ width: 1200, height: 900 }); },
  createSelectorQuery() {
    return { in() { return this; }, select() { return this; }, fields() { return this; },
      exec(cb) { cb([{ node: global.__fakeNode }]); } };
  },
  getFileSystemManager() {
    return { readFile(o) { o.success({ data: 'BASE64' }); } };
  }
};
global.Component = cfg => { capturedComp = cfg; };
global.Page = cfg => { capturedPage = cfg; };

/*
 * 画布节点桩。之前这里是空的（__fakeNode 从未赋值），mount() 拿不到 node 直接 return，
 * 于是「编辑页到底有没有把图读进来」这一段测试从没真正跑过 —— 发送端传参、接收端解析
 * 对不上这种事故就是这么漏掉的。现在给一个会走 onload 的桩。
 */
global.__fakeNode = {
  width: 0,
  height: 0,
  getContext: () => mkCtx(),
  createImage() {
    const img = { _src: '' };
    Object.defineProperty(img, 'src', {
      set(v) {
        img._src = v;
        setTimeout(() => {
          if (!v) { img.onerror && img.onerror(); }
          else { img.onload && img.onload(); }
        }, 0);
      },
      get() { return img._src; }
    });
    return img;
  }
};

/* 照片上传：用假 api 顶掉真实模块，避免测试发请求 */
const apiPath = require.resolve('../services/api');
const uploads = [];
require.cache[apiPath] = {
  id: apiPath, filename: apiPath, loaded: true, exports: {
    photoSrc: u => (/^\//.test(String(u || '')) ? 'https://x' + u : u),
    photoFile: p => Promise.resolve(p),
    photoFallback: () => Promise.resolve(''),
    attachLocal: () => Promise.resolve(''),
    uploadPhoto: payload => {
      uploads.push(payload);
      return Promise.resolve({ ok: true, data: { url: '/api/photos/PIC-NEW?k=newkey' } });
    }
  }
};

const comp = require('../components/photo-picker/photo-picker');
const WM = comp;

/* ---------------- 画布桩：记录所有落笔坐标 ---------------- */
function mkCtx() {
  let font = '10px sans-serif';
  const xs = [];
  const ys = [];
  const texts = [];
  return {
    xs: xs, ys: ys, texts: texts,
    get font() { return font; },
    set font(v) { font = v; },
    _fs() { const m = /(\d+)px/.exec(font); return m ? Number(m[1]) : 10; },
    measureText(t) {
      const fs2 = this._fs();
      let w = 0;
      for (const ch of String(t)) w += /[\u4e00-\u9fa5]/.test(ch) ? fs2 : fs2 * 0.56;
      return { width: w };
    },
    beginPath() {}, closePath() {}, fill() {}, stroke() {}, clearRect() {}, drawImage() {},
    setTransform() {}, scale() {},
    moveTo(x, y) { xs.push(x); ys.push(y); },
    lineTo(x, y) { xs.push(x); ys.push(y); },
    arc(cx, cy, r) { xs.push(cx - r, cx + r); ys.push(cy - r, cy + r); },
    fillRect(x, y, w, h) { xs.push(x, x + w); ys.push(y, y + h); },
    fillText(t, x, y) { texts.push({ t: String(t), x: x, y: y, fs: this._fs() }); }
  };
}

function boxW(ctx) {
  return Math.max.apply(null, ctx.xs) - Math.min.apply(null, ctx.xs);
}
function boxH(ctx) {
  return Math.max.apply(null, ctx.ys) - Math.min.apply(null, ctx.ys);
}

console.log('\n[1] 水印宽度 ≤ 照片宽度的 1/6');

[[1440, 1080], [1200, 900], [900, 675], [600, 800]].forEach(([w, h]) => {
  const ctx = mkCtx();
  WM.paintWatermark(ctx, w, h, '2026-12-05 21:45:30', '浙江省湖州市南浔区南浔镇泰安路 128 号');
  const bw = boxW(ctx);
  check(w + 'x' + h + '：水印宽度 ' + Math.round(bw) + 'px ≤ ' + Math.floor(w / 6) + 'px',
    bw <= w / 6 + 1, bw + ' > ' + (w / 6));
});

console.log('\n[2] 内容压缩：只留月-日 时:分，不画标签');

{
  const ctx = mkCtx();
  WM.paintWatermark(ctx, 1440, 1080, '2026-12-05 21:45:30', '南浔镇泰安路 128 号');
  const all = ctx.texts.map(x => x.t).join(' | ');
  check('时间去掉年份与秒', /12-05 21:45/.test(all) && !/2026/.test(all), all);
  check('不再画「拍摄时间 / 拍摄地点」标签', !/拍摄时间|拍摄地点/.test(all), all);
  check('地点仍保留', /南浔镇泰安路/.test(all), all);
  check('字号不小于 8px（保证可读）', ctx.texts.every(x => x.fs >= 8), ctx.texts.map(x => x.fs));
}

console.log('\n[3] 极端地址：截断也不越界');

{
  const ctx = mkCtx();
  const long = '浙江省湖州市南浔区南浔镇泰安路与南林路交叉口东南角第三根电线杆旁边的配电箱';
  WM.paintWatermark(ctx, 1440, 1080, '2026-12-05 21:45:30', long);
  check('超长地址被截断', ctx.texts.map(x => x.t).join('').indexOf(long) === -1, '');
  check('截断后仍不越界', boxW(ctx) <= 1440 / 6 + 1, boxW(ctx));
  check('最多两行地点（整体高度可控）', ctx.texts.length <= 3, ctx.texts.length);
}

console.log('\n[4] 涂鸦页');

{
  require('../pages/photo-edit/photo-edit');
  check('页面已注册（Page 配置可取）', !!capturedPage, '');
  const page = capturedPage;
  check('提供颜色与笔粗', (page.data.colors || []).length >= 3 && (page.data.sizes || []).length >= 2,
    JSON.stringify(page.data.colors));
  check('有撤销 / 清空 / 保存', ['onUndo', 'onClear', 'onSave', 'onTouchStart', 'onTouchMove'].every(k => typeof page[k] === 'function'), '');

  // 坐标换算：显示 375 宽、画布 1500 宽 → ratio 4，落点必须乘回去
  const inst = Object.assign({}, page, {
    data: JSON.parse(JSON.stringify(page.data)),
    setData(o) { Object.assign(this.data, o); },
    strokes: [],
    ctx: mkCtx(),
    redraw() { this._redrawn = (this._redrawn || 0) + 1; }
  });
  // 显示尺寸 400×300：落笔坐标一律归一化成 0~1（切图 / 换机型都不用换算像素口径）
  inst.data.loaded = true;
  inst.data.cssW = 400;
  inst.data.cssH = 300;

  page.onTouchStart.call(inst, { touches: [{ x: 100, y: 75 }] });
  check('落笔坐标归一化成 0~1', inst.strokes.length === 1 &&
    Math.abs(inst.strokes[0].pts[0][0] - 0.25) < 1e-6 && Math.abs(inst.strokes[0].pts[0][1] - 0.25) < 1e-6,
    JSON.stringify(inst.strokes[0] && inst.strokes[0].pts));

  page.onTouchMove.call(inst, { touches: [{ x: 12, y: 24 }] });
  check('移动追加笔迹点', inst.strokes[0].pts.length === 2, inst.strokes[0].pts.length);
  page.onTouchMove.call(inst, { touches: [{ x: 12, y: 24 }] });
  check('抖动点被抑制（位移 <1 像素不落点）', inst.strokes[0].pts.length === 2, inst.strokes[0].pts.length);
  page.onTouchEnd.call(inst);
  check('抬手结束当前笔', inst.cur === null, '');

  page.onUndo.call(inst);
  check('撤销清掉一笔并重绘', inst.strokes.length === 0 && inst._redrawn === 1, inst.strokes.length);

  // 保存：回传新图路径并返回
  let emitted = null;
  const saveInst = Object.assign({}, inst, {
    data: Object.assign({}, inst.data, { loaded: true, saving: false }),
    node: {},
    src: 'wxfile://photo.jpg',
    rawSrc: 'wxfile://photo.jpg',
    getOpenerEventChannel: () => ({ emit: (n, p) => { emitted = { n: n, p: p }; } })
  });
  page.onSave.call(saveInst);
  check('保存后通过 eventChannel 回传「原图 + 笔迹」',
    emitted && emitted.n === 'saved' && emitted.p.path === 'wxfile://photo.jpg' &&
      Array.isArray(emitted.p.strokes),
    JSON.stringify(emitted));
}

console.log('\n[5] 照片组件：涂鸦入口与替换');

{
  check('组件暴露 paintWatermark', typeof WM.paintWatermark === 'function', typeof WM.paintWatermark);
  check('组件有 onEdit / applyEdit', typeof capturedComp.methods.onEdit === 'function' &&
    typeof capturedComp.methods.applyEdit === 'function', '');

  const wxml = read('components/photo-picker/photo-picker.wxml');
  const wxss = read('components/photo-picker/photo-picker.wxss');
  check('格子右下角有涂鸦按钮', /class="pp-edit"/.test(wxml) && /catchtap="onEdit"/.test(wxml), '');
  check('涂鸦按钮只在有图且可编辑时出现', /wx:if="\{\{editable && ph\.url\}\}"/.test(wxml), '');
  check('涂鸦按钮有独立样式（不与删除重叠）', /\.pp-edit\s*\{[^}]*bottom:\s*0/.test(wxss), '');
  // 只看 .pp-shot 自己那一块：.pp-broken 是铺满整行的红条，属另一码事
  check('降级浮层改成小角标（不再铺满整行）',
    /\.pp-shot\s*\{[^}]*max-width/.test(wxss) && !/\.pp-shot\s*\{[^}]*right:\s*0/.test(wxss), '');

  // applyEdit：用新路径替换、标 edited、再上传一次
  const inst = {
    data: {
      categories: [{ key: 'site', label: '现场照片' }],
      placeLabel: '泰安路 128 号',
      groups: [{ key: 'site', label: '现场照片', urls: [
        { url: '/api/photos/PIC-1?k=k', label: '现场照片', wmDone: true }
      ] }]
    },
    setData(o) { Object.assign(this.data, o); },
    triggerEvent(name, detail) { this._ev = { name: name, detail: detail }; },
    // 组件作用域的节点查询（真机由 Component 提供）：本组件水印画布一直可用
    createSelectorQuery() {
      return { in() { return this; }, select() { return this; }, fields() { return this; },
        exec(cb) { cb([{ node: global.__fakeNode }]); } };
    }
  };
  Object.keys(capturedComp.methods).forEach(k => { inst[k] = capturedComp.methods[k].bind(inst); });

  uploads.length = 0;
  const wmCalls = [];
  const rawPaint = inst.stamp;
  inst.stamp = function (src, t, p, strokes, opts) {
    wmCalls.push({ src: src, strokes: (strokes || []).length, skip: !!(opts && opts.skipWatermark) });
    return rawPaint.call(this, src, t, p, strokes, opts);
  };
  inst.applyEdit('site', 0, { path: 'wxfile://photo-local.jpg', strokes: [{ color: '#E53935', size: 7, pts: [[0.1, 0.1], [0.5, 0.5]] }] });
  // 合成是异步的（组件画布出图 → 上传），下面的断言放到 setTimeout 里
  check('补标走「只叠笔迹」模式（水印早烙在像素里，画两遍会重影）',
    wmCalls.length === 1 && wmCalls[0].skip === true && wmCalls[0].strokes === 1,
    JSON.stringify(wmCalls));

  return new Promise(resolve => setTimeout(resolve, 80)).then(() => {
    check('合成后的图已经换到这一格（原图 + 笔迹）',
      /edited\.jpg$/.test(String(inst.data.groups[0].urls[0].local || '')),
      JSON.stringify(inst.data.groups[0].urls[0].local));
    check('标记 edited 且仍算已写水印',
      inst.data.groups[0].urls[0].edited === true && inst.data.groups[0].urls[0].wmDone === true,
      JSON.stringify(inst.data.groups[0].urls[0]));
    check('触发 change 让页面拿到新数据', inst._ev && inst._ev.name === 'change', inst._ev && inst._ev.name);
    check('改完立刻重传一次', uploads.length === 1, uploads.length);
    check('上传带上类别，服务端归档用', uploads[0] && uploads[0].cat === 'site', uploads[0] && uploads[0].cat);
    check('上传成功后换回站内地址', /\/api\/photos\/PIC-NEW/.test(inst.data.groups[0].urls[0].url),
      inst.data.groups[0].urls[0].url);
  }).then(() => new Promise(resolve => {
    console.log('\n[6] 编辑页取图链路（发参数 ↔ 收参数必须一致）');

    require('../pages/photo-edit/photo-edit');
    check('编辑页已注册且有 onLoad', !!capturedPage && typeof capturedPage.onLoad === 'function', '');

    // 造一个编辑页实例：data 走深拷贝，方法按页面配置绑定
    const mkEditPage = () => {
      const p = {
        data: JSON.parse(JSON.stringify(capturedPage.data || {})),
        setData(o) { Object.assign(this.data, o); }
      };
      Object.keys(capturedPage).forEach(k => {
        if (k !== 'data' && typeof capturedPage[k] === 'function') p[k] = capturedPage[k].bind(p);
      });
      return p;
    };

    // —— 发送端：点「✎」必须把图片路径塞进 URL
    const ed = {
      data: {
        editable: true,
        groups: [{ key: 'site', label: '现场照片', urls: [
          { url: '/api/photos/PIC-1?k=k', label: '现场照片' }
        ] }]
      },
      setData(o) { Object.assign(this.data, o); },
      triggerEvent() {}
    };
    Object.keys(capturedComp.methods).forEach(k => { ed[k] = capturedComp.methods[k].bind(ed); });

    navs.length = 0;
    ed.onEdit({ currentTarget: { dataset: { key: 'site', index: 0 } } });

    setTimeout(() => {
      const url = navs[0] || '';
      check('点「✎」跳转时把图片路径写进 query', /[?&]src=/.test(url), url);
      check('跳转带上照片标签（载入中要说是哪张）', /[?&]label=/.test(url), url);
      const q = url.split('?')[1] || '';
      const srcVal = decodeURIComponent((/src=([^&]*)/.exec(q) || ['', ''])[1]);
      check('src 解码后就是本机图片路径', srcVal === '/api/photos/PIC-1?k=k', srcVal);

      // —— 接收端 A：query 有 src，正常载入
      const p1 = mkEditPage();
      p1.onLoad({ src: encodeURIComponent('/api/photos/PIC-1?k=k'), label: encodeURIComponent('现场照片') });
      p1.onBaseLoad({ detail: { width: 1200, height: 900 } });
      setTimeout(() => {
        check('query 传图后进入 loaded，不再顶着「载入中」', p1.data.loaded === true, JSON.stringify(p1.data));
        check('没有报「没拿到照片」', !p1.data.err, p1.data.err);
        check('标签回显正确', p1.data.label === '现场照片', p1.data.label);
        check('按原图比例排版（1200×900 → 宽吃满可用宽度）',
          p1.data.cssW === 351 && Math.abs(p1.data.cssH - 263) <= 1,
          p1.data.cssW + 'x' + p1.data.cssH);

        // —— 接收端 B：query 空，靠 eventChannel init 兜底
        let handler = null;
        const p2 = mkEditPage();
        p2.getOpenerEventChannel = () => ({ on(n, f) { if (n === 'init') handler = f; } });
        p2.onLoad({});
        check('query 空时先挂 init 兜底监听', typeof handler === 'function', typeof handler);
        if (handler) handler({ src: '/api/photos/PIC-1?k=k', label: '现场照片' });
        p2.onBaseLoad({ detail: { width: 1200, height: 900 } });

        setTimeout(() => {
          check('init 兜底也能把图接上', p2.data.loaded === true && !p2.data.err,
            JSON.stringify({ loaded: p2.data.loaded, err: p2.data.err }));

          // —— 接收端 C：两条通道都没有 → 必须给明确失败态，不能空转等到天亮
          const p3 = mkEditPage();
          p3.onLoad({});
          check('没有图片入参时立刻进失败态', !!p3.data.err, JSON.stringify(p3.data));
          check('失败文案说清原因', /没拿到照片/.test(p3.data.err || ''), p3.data.err);
          check('失败时不再显示「载入中」文案（wxml 已分流）',
            /wx:if="\{\{err\}\}"/.test(read('pages/photo-edit/photo-edit.wxml')), '');

          // —— 保存链路：本页不再导出图片，只把「原图 + 笔迹」交给组件合成
          const p4 = mkEditPage();
          p4.onLoad({ src: 'wxfile://photo.jpg' });
          setTimeout(() => {
            p4.onBaseLoad({ detail: { width: 1200, height: 900 } });
            p4.onTouchStart({ touches: [{ x: 30, y: 30 }] });
            p4.onTouchMove({ touches: [{ x: 60, y: 60 }] });
            let got = null;
            p4.getOpenerEventChannel = () => ({ emit(n, d) { if (n === 'saved') got = d; } });
            p4.onSave();
            check('保存后回传原图路径（不出新图，合成交给组件）',
              got && got.path === 'wxfile://photo.jpg', JSON.stringify(got));
            check('回传里带着归一化笔迹', got && got.strokes && got.strokes.length === 1 &&
              got.strokes[0].pts.every(pt => pt[0] >= 0 && pt[0] <= 1),
              JSON.stringify(got && got.strokes && got.strokes[0].pts));

            runCapture().then(() => runLoadFallback()).then(() => runShootTip()).then(() => {
              console.log('\n────────────────────────────────────');
              console.log('水印尺寸 + 涂鸦标注：' + pass + ' 通过 / ' + fail + ' 失败');
              process.exit(fail ? 1 : 0);
            });
          }, 40);
        }, 40);
      }, 40);
    }, 80);
  }));

}

/* ================= 拍完即标注（2026-12-11） ================= */

function mkPageInst(cfg) {
  const inst = {
    data: JSON.parse(JSON.stringify(cfg.data || {})),
    setData(o) { Object.assign(this.data, o); }
  };
  Object.keys(cfg).forEach(k => {
    if (k !== 'data' && typeof cfg[k] === 'function') inst[k] = cfg[k].bind(inst);
  });
  return inst;
}

function mkCompInst() {
  const inst = {
    data: {
      categories: [{ key: 'site', label: '现场照片' }],
      placeLabel: '泰安路 128 号',
      max: 6,
      editable: true,
      groups: [{ key: 'site', label: '现场照片', urls: [] }],
      fallbackLocation: null,
      canvasId: 'wmtest'
    },
    setData(o) { Object.assign(this.data, o); },
    triggerEvent(name, detail) { this._ev = { name: name, detail: detail }; },
    createSelectorQuery() {
      return { select() { return this; }, fields() { return this; },
        exec(cb) { cb([{ node: global.__fakeNode }]); } };
    }
  };
  Object.keys(capturedComp.methods).forEach(k => { inst[k] = capturedComp.methods[k].bind(inst); });
  return inst;
}

async function runCapture() {
  console.log('\n[7] 拍完即标注（照片还没保存就能在图上画）');

  const wxml = read('pages/photo-edit/photo-edit.wxml');
  check('标注页有 capture 顶部条（说清「保存后才上传」）',
    /wx:if="\{\{mode === 'capture'\}\}"/.test(wxml) && /保存后才上传/.test(wxml), '');
  check('capture 模式提供「重拍」', /bindtap="onRetake"/.test(wxml), '');
  check('主按钮文案随模式变化',
    /\{\{mode === 'capture' && !loaded \? '不标注，直接保存' : saveText\}\}/.test(wxml), '');
  check('加载失败时 capture 也能「不标注，直接保存」',
    /bindtap="onSave">不标注，直接保存/.test(wxml), '');
  check('加载失败时主按钮不置灰（capture 可跳过标注）',
    /disabled="\{\{!loaded && mode !== 'capture'\}\}"/.test(wxml), '');
  check('已保存照片的「取消」入口仍在', /bindtap="onCancel"/.test(wxml), '');

  /* —— 组件：快门一按先进标注页，此刻还没落库 —— */
  const inst = mkCompInst();
  appStub.globalData = {};
  navs.length = 0;
  navOpts = null;
  global.__choose = o => o.success({
    tempFiles: [{ tempFilePath: 'wxfile://shot1.jpg' }, { tempFilePath: 'wxfile://shot2.jpg' }]
  });

  inst.onAdd({ currentTarget: { dataset: { key: 'site' } } });
  check('拍完先进标注页（带 mode=capture）', navs.length === 1 && /mode=capture/.test(navs[0] || ''), navs[0]);
  check('进标注页那一刻照片还没进列表', (inst.data.groups[0].urls || []).length === 0,
    (inst.data.groups[0].urls || []).length);

  const q = appStub.globalData.shotQueue;
  check('待标注队列带上 2 张、顺序不乱',
    !!q && q.files.length === 2 && q.files[0].path === 'wxfile://shot1.jpg' && q.files[1].path === 'wxfile://shot2.jpg',
    JSON.stringify(q && q.files.map(f => f.path)));
  check('队列里带拍摄时间（水印用，重拍会更新）',
    !!q && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(q.files[0].shotAtText || ''), q && q.files[0].shotAtText);

  /* —— 标注页：逐张标、逐张存 —— */
  const p1 = mkPageInst(capturedPage);
  p1.onLoad({ mode: 'capture', label: encodeURIComponent('现场照片') });
  await sleep(80);
  // capture 模式的底图交给 <image>，真机上由 bindload 置 loaded；测试里手动触发
  p1.onBaseLoad();
  check('标注页识别 capture 模式', p1.data.mode === 'capture', p1.data.mode);
  check('显示「第几张 / 共几张」', p1.data.total === 2 && p1.data.idx === 1,
    p1.data.idx + '/' + p1.data.total);
  check('多张时按钮是「保存，下一张」', /下一张/.test(p1.data.saveText || ''), p1.data.saveText);
  check('多张时顶部条露出来', p1.data.total > 1, '');

  // 第 1 张画一笔再保存
  p1.onTouchStart({ touches: [{ x: 10, y: 10 }] });
  p1.onTouchEnd();
  p1.onSave();
  await sleep(40);
  // 2026-12-11 改：本页不再出图（底图在 <image> 上，画布只有笔迹），
  // 笔迹归一化后随 items 交回，由组件在自己的画布上合成「原图 + 笔迹 + 水印」
  check('画过的也不在本页出图（合成挪到组件）', q.results[0] === 'wxfile://shot1.jpg', q.results[0]);
  check('笔迹归一化成 0~1 再交出去', !!q.files[0].norm && q.files[0].norm.length === 1
    && q.files[0].norm[0].pts.every(pt => pt[0] >= 0 && pt[0] <= 1 && pt[1] >= 0 && pt[1] <= 1),
    JSON.stringify(q.files[0].norm && q.files[0].norm.map(x => x.pts)));
  check('保存后自动翻到第 2 张', p1.data.idx === 2, p1.data.idx);

  await sleep(80);
  let got = null;
  p1.getOpenerEventChannel = () => ({ emit(n, d) { if (n === 'captured') got = d; } });
  p1.onSave();
  await sleep(40);
  check('没画的那张直接用原图（少一次编解码）', got && got.files[1] === 'wxfile://shot2.jpg',
    JSON.stringify(got && got.files));
  check('总体按原顺序回传', got && got.files[0] === 'wxfile://shot1.jpg',
    JSON.stringify(got && got.files));
  check('回传里带上每张的笔迹（组件据此合成）',
    got && got.items && got.items.length === 2 && got.items[0].strokes.length === 1
      && got.items[1].strokes.length === 0,
    JSON.stringify(got && got.items && got.items.map(x => (x.strokes || []).length)));
  check('标完清掉全局队列', appStub.globalData.shotQueue === null, appStub.globalData.shotQueue);

  /* —— 组件拿到结果：写水印 → 上传 → 落进列表 —— */
  const ev = navOpts && navOpts.events && navOpts.events.captured;
  check('组件注册了 captured 回调', typeof ev === 'function', typeof ev);

  // 盯住合成入口：笔迹必须真的交给 stamp 去画（否则现场画了等于没画）
  const stamps = [];
  const rawStamp = inst.stamp;
  inst.stamp = function (src, t, p, strokes) {
    stamps.push({ src: src, strokes: strokes || [] });
    return rawStamp.call(this, src, t, p, strokes);
  };

  uploads.length = 0;
  if (ev) ev({ files: got.files, items: got.items });
  await sleep(300);
  check('组件合成时把笔迹交给了水印画布',
    stamps.length === 2 && stamps[0].strokes.length === 1 && stamps[1].strokes.length === 0,
    JSON.stringify(stamps.map(x => x.strokes.length)));
  check('两张都落了照片列表', (inst.data.groups[0].urls || []).length === 2,
    (inst.data.groups[0].urls || []).length);
  check('落库时补写水印并上传', uploads.length === 2, uploads.length);
  check('当场画过的标了「现场已涂鸦」', inst.data.groups[0].urls[0].edited === true,
    JSON.stringify(inst.data.groups[0].urls[0].edited));
  check('没画的不会被误标', inst.data.groups[0].urls[1].edited === false,
    JSON.stringify(inst.data.groups[0].urls[1].edited));
  check('页面收到 change（表单能拿到新照片）', inst._ev && inst._ev.name === 'change', inst._ev && inst._ev.name);

  /* —— 放弃：这次拍的都不要 —— */
  const before = (inst.data.groups[0].urls || []).length;
  navs.length = 0;
  inst.onAdd({ currentTarget: { dataset: { key: 'site' } } });
  const ev2 = navOpts.events.captured;
  uploads.length = 0;
  ev2({ files: [], cancelled: true });
  await sleep(120);
  check('标注页点「放弃」→ 列表不加照片', (inst.data.groups[0].urls || []).length === before,
    (inst.data.groups[0].urls || []).length);
  check('放弃时一张都不上传', uploads.length === 0, uploads.length);

  /* —— 降级：标注页打不开（页面栈满）不能白拍 —— */
  const inst2 = mkCompInst();
  appStub.globalData = {};
  navs.length = 0;
  const rawNav = global.wx.navigateTo;
  global.wx.navigateTo = o => { if (o && o.fail) o.fail({ errMsg: 'navigateTo:fail webview count limit exceed' }); };
  global.__choose = o => o.success({ tempFiles: [{ tempFilePath: 'wxfile://shot3.jpg' }] });
  uploads.length = 0;
  inst2.onAdd({ currentTarget: { dataset: { key: 'site' } } });
  await sleep(300);
  global.wx.navigateTo = rawNav;
  check('标注页打不开时退回「原图直接保存」', (inst2.data.groups[0].urls || []).length === 1,
    (inst2.data.groups[0].urls || []).length);
  check('降级路径照样写水印上传', uploads.length === 1, uploads.length);
}

/* ================= 画布取不到 / 底图打不开时的兜底（2026-12-11 第三次现场反馈） ================= */

async function runLoadFallback() {
  console.log('\n[8] 画布取不到时：照片照样能看、能画、能存');

  const rawQuery = global.wx.createSelectorQuery;

  /* —— ① 节点永远查不到：不许再报「照片载入失败」，转视图笔迹 —— */
  global.wx.createSelectorQuery = () => ({
    in() { return this; }, select() { return this; }, fields() { return this; },
    exec(cb) { cb([{}]); }
  });
  const pA = mkPageInst(capturedPage);
  pA.onLoad({ src: 'wxfile://tmp_a.jpg' });
  await sleep(60);
  pA.onBaseLoad({ detail: { width: 1200, height: 900 } });
  await sleep(900);
  check('画布取不到时不再报「照片载入失败」', !pA.data.err, pA.data.err);
  check('照片仍然判定为已载入（底图在 <image> 上）', pA.data.loaded === true, pA.data.loaded);
  check('自动转入视图笔迹兜底', pA.data.noDraw === true, pA.data.noDraw);
  pA.onTouchStart({ touches: [{ x: 10, y: 10 }] });
  pA.onTouchMove({ touches: [{ x: 40, y: 30 }] });
  check('兜底模式下照样能落笔', (pA.data.segs || []).length >= 2, (pA.data.segs || []).length);
  check('兜底笔迹带颜色与旋转角度',
    /background:#E53935/.test((pA.data.segs || [])[1] || '') && /rotate\(/.test((pA.data.segs || [])[1] || ''),
    (pA.data.segs || [])[1]);
  pA.onUndo();
  check('兜底模式下撤销能清干净', (pA.data.segs || []).length === 0, (pA.data.segs || []).length);

  // 降级时触点在普通 view 上：没有 x/y，只有 clientX/clientY，得靠量到的位置换算
  pA.data.cssW = 351;
  pA.data.cssH = 263;
  pA.inkRect = { left: 12, top: 100, width: 351, height: 263 };
  pA.onTouchStart({ touches: [{ clientX: 47.1, clientY: 126.3 }] });
  check('视图笔迹用 clientX 换算坐标（普通 view 没有 x/y）',
    pA.strokes.length === 1 && Math.abs(pA.strokes[0].pts[0][0] - 0.1) < 0.01 &&
      Math.abs(pA.strokes[0].pts[0][1] - 0.1) < 0.01,
    JSON.stringify(pA.strokes.length && pA.strokes[0].pts));
  pA.strokes = [];
  pA.data.segs = [];
  pA.segArr = [];
  global.wx.createSelectorQuery = rawQuery;

  /* —— ② 查询顺序：页面作用域优先，`.in(this)` 只作最后一级 —— */
  const srcText = read('pages/photo-edit/photo-edit.js');
  check('画布查询先走页面作用域（不带 in）',
    /wx\.createSelectorQuery\(\)\.select\(pick\)/.test(srcText), '');
  check('`.in(this)` 已降级为最后一级兜底',
    srcText.lastIndexOf('.in(this)') > srcText.indexOf('wx.createSelectorQuery().select(pick)'), '');

  /* —— ③ 底图打不开：给明确结论 —— */
  const rawInfo = global.wx.getImageInfo;
  global.wx.getImageInfo = o => o.fail({ errMsg: 'getImageInfo:fail' });
  const pB = mkPageInst(capturedPage);
  pB.onLoad({ src: 'wxfile://gone.jpg' });
  await sleep(80);
  pB.onBaseFail();
  check('底图打不开时说清原因', /打不开/.test(pB.data.err || ''), pB.data.err);
  global.wx.getImageInfo = rawInfo;

  /* —— ④ capture 底图打不开：点保存照样把原图交回去（绝不白拍） —— */
  const pD = mkPageInst(capturedPage);
  pD.mode = 'capture';
  pD.setData({ mode: 'capture', loaded: false, err: '照片打不开，可直接保存或重拍' });
  pD.queue = {
    files: [{ path: 'wxfile://shotA.jpg', strokes: [], label: '现场照片' }],
    index: 0, results: []
  };
  pD.strokes = [];
  let sent = null;
  pD.getOpenerEventChannel = () => ({ emit(n, d) { if (n === 'captured') sent = d; } });
  pD.onSave();
  check('加载失败时点「不标注，直接保存」仍把原图交回去',
    !!sent && sent.files[0] === 'wxfile://shotA.jpg', JSON.stringify(sent && sent.files));
  check('兜底保存不会假装画过',
    !!sent && sent.items && (sent.items[0].strokes || []).length === 0, '');

  /* —— ⑤ 模板与样式：底图只走 <image>，画布不再承担解码 —— */
  const wxml = read('pages/photo-edit/photo-edit.wxml');
  const wxss = read('pages/photo-edit/photo-edit.wxss');
  check('底图用 <image> 渲染（不靠画布解码临时文件）',
    /<image[^>]*class="pe-base"/.test(wxml) && /bindload="onBaseLoad"/.test(wxml), '');
  const canvasBlock = wxss.substr(wxss.indexOf('.pe-canvas'), 180);
  check('画布是透明笔迹层（没有底色）', canvasBlock.indexOf('transparent') >= 0, canvasBlock);
  check('画布与降级笔迹互斥渲染（不会互相遮挡）',
    /wx:if="\{\{!noDraw\}\}" type="2d"/.test(wxml), '');
  check('画布用不到时换成视图笔迹层（自带触摸绑定）',
    /wx:if="\{\{noDraw\}\}" class="pe-ink"/.test(wxml) && /catchtouchstart="onTouchStart"/.test(wxml), '');
}

/* ================= 站点初选：第一次拍摄提示近景 / 远景 ================= */

async function runShootTip() {
  console.log('\n[9] 站点初选：首次拍摄提示「近景和远景」');

  const wxml = read('pages/report/report.wxml');
  const compSrc = read('components/photo-picker/photo-picker.js');
  check('初选上报页把拍摄要求传给组件', /shoot-tip="请拍摄近景和远景 2 张以上照片"/.test(wxml), '');
  check('提示只对「现场 / 供电」两类生效', compSrc.indexOf("value: 'site,power'") >= 0, '');
  check('组件新增 shootTip 属性（别的页面不传就不弹）', compSrc.indexOf('shootTip:') >= 0, '');

  const inst = mkCompInst();
  inst.data.shootTip = '请拍摄近景和远景 2 张以上照片';
  inst.data.shootTipKeys = 'site,power';
  inst.data.groups = [
    { key: 'site', label: '现场照片', urls: [] },
    { key: 'around', label: '周边照片', urls: [] }
  ];

  const modals = [];
  const rawModal = global.wx.showModal;
  global.wx.showModal = o => { modals.push(o); };
  navs.length = 0;
  global.__choose = o => o.success({ tempFiles: [{ tempFilePath: 'wxfile://tip1.jpg' }] });

  inst.onAdd({ currentTarget: { dataset: { key: 'site' } } });
  check('第一次点「现场照片」先弹提示',
    modals.length === 1 && /近景和远景/.test(modals[0].content || ''), JSON.stringify(modals));
  check('弹提示的那一刻不直接开相机', navs.length === 0 && modals[0].showCancel === false, navs.length);
  check('提示标题带到具体类别', /现场照片/.test(modals[0].title || ''), modals[0].title);

  if (modals[0] && modals[0].success) modals[0].success({ confirm: true });
  check('关掉提示后正常进标注页', navs.length === 1 && /mode=capture/.test(navs[0] || ''), navs[0]);

  inst.data.groups[0].urls = [{ url: 'wxfile://tip1.jpg' }];
  modals.length = 0;
  navs.length = 0;
  inst.onAdd({ currentTarget: { dataset: { key: 'site' } } });
  check('这类已经有照片了就不再打断', modals.length === 0 && navs.length === 1, modals.length);

  modals.length = 0;
  navs.length = 0;
  inst.onAdd({ currentTarget: { dataset: { key: 'around' } } });
  check('「周边照片」不弹这条提示', modals.length === 0 && navs.length === 1, modals.length);

  global.wx.showModal = rawModal;
}

