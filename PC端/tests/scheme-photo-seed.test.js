'use strict';
/**
 * 编制方案 · 方案附件带上初选现场照片 自检
 * 运行：node tests/scheme-photo-seed.test.js
 *
 * 查什么：
 *   ① 打开编制方案，附件里默认就有该点位初选的现场照片（不是空白列表、也不是别人的照片）；
 *   ② 只带「现场」那一类，位置照/供电照不进施工方案；
 *   ③ 每张都能「编辑」（涂鸦标注），标注完成立刻本地换上并自动上传，不用再点保存；
 *   ④ ✕ 能删掉，删了不会自己长回来；
 *   ⑤ 「重新获取初选现场照片」能把删乱的照片找回来；
 *   ⑥ 换点位必须换照片（不能把 A 点位的现场照挂到 B 点位的方案上）；
 *   ⑦ 提交前才把「引用的照片」转存成附件记录（否则方案里存成打不开的空壳）；
 *   ⑧ 转存失败要说清原因，不能静默当成功。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = path.resolve(__dirname, '../index.html');
const src = fs.readFileSync(FILE, 'utf8');
const code = src.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/\/\* 启动 \*\/[\s\S]*$/, '');

/* ---------------- 假环境 ---------------- */
let capturedCreate = 0;
function makeEl(tag) {
  const el = {
    tagName: tag || 'div', innerHTML: '', textContent: '', value: '', style: {}, dataset: {},
    children: [], files: null, disabled: false,
    classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, contains(c) { return this._s.has(c); }, toggle(c, on) { if (on) this._s.add(c); else this._s.delete(c); } },
    appendChild(n) { this.children.push(n); return n; }, remove() { this._removed = true; },
    setAttribute() {}, focus() {}, addEventListener() {}, removeEventListener() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 300, height: 200 }; },
    setPointerCapture() {},
    querySelectorAll() { return []; },
    querySelector() { return makeEl(); }
  };
  capturedCreate++;
  return el;
}
const cache = {};
const cached = sel => (cache[sel] = cache[sel] || makeEl());

global.document = {
  querySelector: sel => (sel === '#mask' ? makeEl() : cached(sel)),
  getElementById: id => cached('#' + id),
  createElement: tag => makeEl(tag),
  addEventListener() {},
  body: makeEl('body'),
  hidden: false
};
global.window = { addEventListener() {}, scrollTo() {} };
global.location = { hash: '', protocol: 'http:', search: '', token: '', href: 'http://x/' };
try { Object.defineProperty(global, 'navigator', { value: { userAgent: 'node' }, configurable: true }); } catch (e) {}
global.URL.createObjectURL = () => 'blob:fake';
/**
 * 取图与上传走同一条 fetch，按地址分流：
 *   /api/photos/… → 返回 blob（模拟把初选照片取回来）
 *   /api/attachments → 返回附件记录 JSON（模拟转存成功）
 */
let failPhoto = false;
global.fetch = url => {
  const u = String(url || '');
  if (/\/api\/photos\//.test(u)) {
    if (failPhoto) return Promise.resolve({ ok: false, status: 404 });
    return Promise.resolve({ ok: true, blob: () => Promise.resolve({ size: 2048, type: 'image/jpeg' }) });
  }
  if (/\/api\/attachments/.test(u)) {
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({
        ok: true,
        data: { id: 'ATT-NEW', name: 'x.jpg', size: 2048, mime: 'image/jpeg', urlPath: '/api/attachments/ATT-NEW?k=zz' }
      })
    });
  }
  return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ ok: false }) });
};
global.File = function (parts, name, opt) { this.name = name; this.type = (opt && opt.type) || ''; this.size = (parts && parts[0] && parts[0].size) || 0; };
global.FileReader = function () {
  this.readAsDataURL = () => {
    setTimeout(() => {
      this.result = 'data:image/jpeg;base64,AAAA';
      if (this.onload) this.onload();
    }, 0);
  };
};
global.setTimeout = fn => { try { fn && fn(); } catch (e) {} return 0; };
global.requestAnimationFrame = fn => { try { fn && fn(Date.now()); } catch (e) {} return 0; };

const runnable = code + '\n;globalThis.__T = { seedPhotosOf, markEdited, flushSeedFiles, POINTS, SCHEMES, ' +
  'get seedNowless(){ return typeof flushSeedFiles; } };';
vm.runInThisContext(runnable, { filename: 'pc-inline.js' });
const T = globalThis.__T;

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 300))); }
};

/* ---------- ① 取照片：只要「现场」这一类 ---------- */
console.log('\n[1] 默认带哪几张照片');

const p = {
  id: 'PT900', name: '测试点位',
  photos: [
    { id: 'PIC-1', url: '/api/photos/PIC-1?k=a', cat: 'site', label: '现场' },
    { id: 'PIC-2', url: '/api/photos/PIC-2?k=a', cat: 'position', label: '位置' },
    { id: 'PIC-3', url: '/api/photos/PIC-3?k=a', cat: 'power', label: '供电' },
    { id: 'PIC-4', url: '/api/photos/PIC-4?k=a', cat: 'site', label: '现场' },
    { id: 'PIC-5', url: '', cat: 'site', label: '现场' }   // 没有地址 = 只在手机上，带不过去
  ]
};
const picks = T.seedPhotosOf(p);
check('只带现场照片（2 张）', picks.length === 2, picks.map(x => x.id).join(','));
check('位置照不进方案', picks.every(x => x.cat !== 'position'), '');
check('供电照不进方案', picks.every(x => x.cat !== 'power'), '');
check('没上传成功的照片不带上（空地址）', picks.every(x => !!x.url), '');
check('顺序与上报一致', picks[0].id === 'PIC-1' && picks[1].id === 'PIC-4', '');

// 老数据没有 cat：退回全部有地址的照片，总比空白强
const legacyP = { photos: [
  { url: '/api/photos/PIC-8?k=a', label: '现场' },
  { url: '/api/photos/PIC-9?k=a', label: '位置' }
] };
check('老数据（无 cat）退回到全部有地址的照片', T.seedPhotosOf(legacyP).length === 2, '');
check('没有照片的点位返回空数组，不炸', T.seedPhotosOf({ photos: [] }).length === 0 && T.seedPhotosOf(null).length === 0, '');
check('最多带 8 张（服务端一个方案就收 8 份）',
  T.seedPhotosOf({ photos: Array.from({ length: 12 }, (_, i) => ({ url: '/api/photos/X' + i + '?k=a', cat: 'site' })) }).length === 8, '');

/* ---------- ② 标注：本地立刻换上，旧附件 id 作废 ---------- */
console.log('\n[2] 标注后自动保存');

const before = {
  name: '初选现场照片.jpg', size: 1000, mime: 'image/jpeg', state: 'seed',
  fromSeed: true, photoUrl: '/api/photos/PIC-1?k=a', photoId: 'PIC-1',
  preview: 'http://x/api/photos/PIC-1?k=a', id: '', url: ''
};
const blob = { size: 4096, type: 'image/jpeg' };
const after = T.markEdited(before, blob);
check('标注后改名（加 -标注）', /-标注\.jpg$/.test(after.name), after.name);
check('标注后仍是图片、大小按标注图算', after.mime === 'image/jpeg' && after.size === 4096, after.mime + '/' + after.size);
check('标记已标注（列表能显示「已标注」）', after.edited === true, String(after.edited));
check('状态转为上传中（等真上传完才就绪）', after.state === 'uploading', after.state);
check('旧附件 id 清空（标注图是另一张，不能覆盖原记录）', after.id === '' && after.url === '', '');
check('保留来源标记（删除/重新获取按它识别）', after.fromSeed === true && after.photoUrl === before.photoUrl, '');
check('原条目没被就地改坏（返回新对象）', before.state === 'seed' && before.edited !== true, JSON.stringify(before.state));

/* ---------- ③ 提交前转存为真附件 ---------- */
console.log('\n[3] 提交前才转存（不留下孤儿附件）');

const box = {
  _files: [
    { name: '初选现场照片.jpg', mime: 'image/jpeg', state: 'seed', fromSeed: true, photoUrl: '/api/photos/PIC-1?k=a' },
    { name: '初选现场照片.jpg', mime: 'image/jpeg', state: 'seed', fromSeed: true, photoUrl: '/api/photos/PIC-4?k=a' },
    { name: '已经有 id 的.pdf', mime: 'application/pdf', state: 'done', id: 'ATT-9', url: '/api/attachments/ATT-9?k=z' }
  ],
  _paint() { this._paints = (this._paints || 0) + 1; }
};

T.flushSeedFiles(box).then(items => {
  check('只转存「引用」状态的两张', items.length === 2, items.length);
  check('转存后拿到附件 id', box._files[0].id === 'ATT-NEW' && box._files[1].id === 'ATT-NEW', box._files[0].id);
  check('转存后带站内地址（方案里能打开）', /^\/api\/attachments\/ATT-NEW/.test(box._files[0].url), box._files[0].url);
  check('转存后就绪，不再被「上传中」拦住提交', box._files[0].state === 'done' && box._files[1].state === 'done', '');
  check('已就绪的附件不受影响', box._files[2].id === 'ATT-9', box._files[2].id);
  check('列表有重绘（用户能看到进度）', box._paints >= 2, box._paints);

  // 取图失败：必须标红说明，不能装成功
  const box2 = {
    _files: [{ name: '初选现场照片.jpg', mime: 'image/jpeg', state: 'seed', fromSeed: true, photoUrl: '/api/photos/PIC-X?k=a' }],
    _paint() {}
  };
  failPhoto = true;
  return T.flushSeedFiles(box2).then(() => {
    failPhoto = false;
    check('取图失败时标为失败态', box2._files[0].state === 'error', box2._files[0].state);
    check('失败原因写清是初选照片转存', /初选照片转存失败/.test(box2._files[0].msg || ''), box2._files[0].msg);
    check('失败不会被当成已上传（不会进方案）', !box2._files[0].id, box2._files[0].id);
  });
}).then(() => {
  /* ---------- ④ 源码层：入口与交互都在 ---------- */
  console.log('\n[4] 界面上的入口');

  check('附件字段声明了 seedFrom（默认带照片）', /k:\s*'files'[\s\S]{0,200}seedFrom:\s*'pointId'/.test(src), '');
  check('渲染出「重新获取初选现场照片」按钮', /class="ff-reseed"[^>]*>↺ 重新获取初选现场照片/.test(src), '');
  check('附件框带 data-seedfrom（前端按它找当前点位）', /f\.seedFrom \? ' data-seedfrom="/.test(src), '');
  check('每张图有「编辑」按钮', /class="ff-edit" data-e="/.test(src), '');
  check('编辑按钮文案是「编辑」', /data-e="' \+ i \+ '">编辑</.test(src), '');
  check('删除按钮仍在（✕）', /class="ff-x" data-x="/.test(src), '');
  check('初选照片有来源标签', /class="ff-tag/.test(src) && /初选/.test(src), '');
  check('标注过的显示「已标注」', /f\.edited \? ' · 已标注'/.test(src), '');
  check('打开抽屉就播种（安静带上）', /paint\(\);\s*\/\/ 打开就带上该点位初选的现场照片/.test(src) &&
    /seedNow\(false, true\)/.test(src), '');
  check('换点位要换一批照片', /querySelector\('select\[data-k="' \+ box\._seedFrom \+ '"\]'\)[\s\S]{0,260}seedNow\(false, true\)/.test(src), '');
  check('提交时先转存，按钮显示进度', /正在转存初选照片…/.test(src) && /flushSeedFiles\(b\)/.test(src), '');
  check('提交处理改成 async（能等转存）', /\[data-submit\]'\)\.onclick = async \(\) => \{/.test(src), '');

  /* ---------- ⑤ 涂鸦层 ---------- */
  console.log('\n[5] 涂鸦标注层');

  check('有涂鸦层实现', typeof globalThis.openAnnotator === 'function', typeof globalThis.openAnnotator);
  check('打开抽屉时不预先上传（避免取消后留一堆孤儿附件）',
    (src.match(/flushSeedFiles\(/g) || []).length === 2, (src.match(/flushSeedFiles\(/g) || []).length);
  check('播种只读照片地址、不调上传', /const seedNow = [\s\S]{0,1400}?uploadAttachment/.test(src) === false, '');
  check('画布按原图长边封顶 1600', /const MAX_SIDE = 1600;/.test(src), '');
  check('落笔坐标按 rect 换算（显示 → 画布像素）', /canvas\.width \/ \(r\.width \|\| 1\)/.test(src) &&
    /canvas\.height \/ \(r\.height \|\| 1\)/.test(src), '');
  check('四色三档笔粗', /COLORS = \['#E53935', '#FFD600', '#FFFFFF', '#111111'\]/.test(src) &&
    /SIZES = \[3, 7, 12\]/.test(src), '');
  check('有撤销 / 清空', /data-anno="undo"/.test(src) && /data-anno="clear"/.test(src), '');
  check('没画任何标注时提示，不白压一遍图', /还没有画任何标注/.test(src), '');
  check('完成即导出并回传（不用二次保存）', /canvas\.toBlob\(blob =>/.test(src) && /opt\.onDone\(blob/.test(src), '');
  check('抖动抑制（避免点一下变一坨）', /< 1\) return;/.test(src), '');
  check('涂鸦层在最上层（盖得住详情浮层）', /\.anno-mask \{[^}]*z-index:\s*100/.test(src), '');

  console.log('\n────────────────────────────────────');
  console.log('方案附件·初选照片：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
}).catch(e => {
  console.log('  ✗ 异常：' + (e && e.message));
  console.log('\n────────────────────────────────────');
  console.log('方案附件·初选照片：' + pass + ' 通过 / ' + (fail + 1) + ' 失败');
  process.exit(1);
});
