'use strict';
/**
 * 小程序「完工资料：实际用料 + 完工备注」自检（静态 + 数据层真跑，无需微信环境）
 * 运行：node tests/build-spec-page.test.js
 *
 * 查什么：
 *   ① 建设页在照片之后多了实际线材 / 线缆长度 / 基座数量三项，默认带出上报计划值；
 *   ② 提交时三项随 payload 上传，明显不合理的输入前端先拦；
 *   ③ 详情页「完工资料」卡片：线材与基座在照片前面，备注在卡片底部；
 *   ④ 老记录没有实际值时回退到计划值，并标「按上报计划」，不冒充实测。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 240))); }
};

const cWxml = read('pages/construction/construction.wxml');
const cJs = read('pages/construction/construction.js');
const dWxml = read('pages/point-detail/point-detail.wxml');
const apiJs = read('services/api.js');
const storeJs = read('utils/store.js');
const serverStore = fs.readFileSync(path.resolve(ROOT, '../../../server/lib/store.js'), 'utf8');
const serverSchema = fs.readFileSync(path.resolve(ROOT, '../../../server/lib/schema.js'), 'utf8');
const pcHtml = fs.readFileSync(path.resolve(ROOT, '../../../PC端/index.html'), 'utf8');

console.log('\n[1] 建设页表单位置');
const atPicker = cWxml.indexOf('photo-picker');
const atCable = cWxml.indexOf('实际线材');
const atLen = cWxml.indexOf('线缆长度（米）');
const atBase = cWxml.indexOf('混凝土基座（个）');
const atMeter = cWxml.indexOf('电表度数');
check('照片之后出现实际线材', atPicker > -1 && atCable > atPicker, 'picker=' + atPicker + ' cable=' + atCable);
check('线缆长度排在电表之前', atLen > atCable && atMeter > atLen, 'len=' + atLen + ' meter=' + atMeter);
check('基座数量排在电表之前', atBase > atLen && atMeter > atBase, 'base=' + atBase);
check('三项都标必填', (cWxml.match(/req-star/g) || []).length >= 3);
check('线材用二选一选择器', /picker range="\{\{cableOptions\}\}"/.test(cWxml));
check('备注来自「完工备注」而不是「施工说明」', cWxml.indexOf('完工备注') > -1 && cWxml.indexOf('>施工说明<') === -1);

console.log('\n[2] 默认值与提交');
check('默认带出上报计划值（点位的 cable / cableLen / baseCount）',
  /const cableVal = .*p\.cable/.test(cJs) && /p\.cableLen/.test(cJs) && /p\.baseCount/.test(cJs));
check('已提交过则回填原实际值', /bi && bi\.cableLen != null/.test(cJs) && /bi && bi\.baseCount != null/.test(cJs));
check('提交 payload 带三项', /cable: this\.data\.cable/.test(cJs) &&
  /cableLen: Number\(rawLen\)/.test(cJs) && /baseCount: Number\(rawBase\)/.test(cJs));
check('线材必选才有得对', /请选择实际使用的线材/.test(cJs));
check('长度 1–500 米拦截', /Number\(rawLen\) > 500/.test(cJs));
check('基座 0–20 整数拦截', /Number\.isInteger\(Number\(rawBase\)\)/.test(cJs));
check('确认框写明实际用料', /实际用料 ' \+ specText/.test(cJs));

console.log('\n[3] 详情页排版');
const dPicker = dWxml.indexOf('buildCategories');
const dCable = dWxml.indexOf('{{point.buildSpecText}}');
const dBase = dWxml.indexOf('{{point.buildBaseText}}');
const dRemark = dWxml.indexOf('{{point.buildRemark}}');
check('线材行在完工照片之前', dCable > -1 && dPicker > -1 && dCable < dPicker, 'cable=' + dCable + ' picker=' + dPicker);
check('基座行在完工照片之前', dBase > -1 && dBase < dPicker, 'base=' + dBase);
check('备注行在卡片里排最后（照片与电表之后）', dRemark > dPicker && dRemark > dCable, 'remark=' + dRemark);
check('老记录标「按上报计划」', dWxml.indexOf('按上报计划') > -1 && dWxml.indexOf('point.buildSpecFromPlan') > -1);

console.log('\n[4] 数据层');
check('api 上传三项', /cable: payload\.cable \|\| ''/.test(apiJs) &&
  /cableLen: payload\.cableLen === ''/.test(apiJs) && /baseCount: payload\.baseCount === ''/.test(apiJs));
check('本地兜底写入 buildInfo 三项', /cable: String\(p\.cable \|\| ''\)\.trim\(\)/.test(storeJs) &&
  /cableLen: \(p\.cableLen === ''/.test(storeJs) && /baseCount: \(p\.baseCount === ''/.test(storeJs));

const storage = {};
global.wx = {
  getStorageSync: k => storage[k],
  setStorageSync: (k, v) => { storage[k] = v; },
  removeStorageSync: k => { delete storage[k]; }
};
global.getApp = () => ({ globalData: {} });
const store = require(path.join(ROOT, 'utils/store.js'));
store.init(true);
const our = { id: 'U3', name: '王敏', role: 'our', scope: { partnerId: null, counties: null, desc: '我方' } };
const d = store.db();
const p = d.points[0];

// 实际值优先
p.cable = '6方'; p.cableLen = 30; p.baseCount = 3;
p.buildInfo = { at: '', by: '现场', cable: '10方', cableLen: 36.5, baseCount: 2, note: '柜体右移 1 米' };
let got = store.getPoint(our, p.id);
check('实际值拼成「10方 · 36.5 米」', got.ok && got.data.buildSpecText === '10方 · 36.5 米', got.data && got.data.buildSpecText);
check('基座拼成「2 个」', got.data.buildBaseText === '2 个', got.data.buildBaseText);
check('有实际值时不标按计划', got.data.buildSpecFromPlan === false);
check('备注透出', got.data.buildRemark === '柜体右移 1 米', got.data.buildRemark);

// 老记录：只有计划值
p.buildInfo = { at: '', by: '现场', meterReading: null, note: '' };
got = store.getPoint(our, p.id);
check('老记录回退到计划值', got.data.buildSpecText === '6方 · 30 米', got.data.buildSpecText);
check('老记录标「按上报计划」', got.data.buildSpecFromPlan === true);
check('基座回退计划值', got.data.buildBaseText === '3 个', got.data.buildBaseText);

// 基座 0 不能被当成没填
p.buildInfo = { at: '', by: '现场', cable: '6方', cableLen: 20, baseCount: 0 };
got = store.getPoint(our, p.id);
check('实际基座 0 正常显示', got.data.buildBaseText === '0 个', got.data.buildBaseText);

console.log('\n[5] 服务端与 PC 端同口径');
check('服务端解析三项', /function parseBuildSpec\(input\)/.test(serverStore));
check('服务端允许缺省、填了才校验', /if \(cable\) \{/.test(serverStore) && /CABLE_SPECS\.indexOf\(cable\)/.test(serverStore));
check('服务端写入 buildInfo', /cable: spec\.cable, cableLen: spec\.cableLen, baseCount: spec\.baseCount/.test(serverStore));
check('服务端写入 builds', /cable: buildInfo\.cable, cableLen: buildInfo\.cableLen, baseCount: buildInfo\.baseCount/.test(serverStore));
check('schema 补了 builds 三项', /cable: \{ type: 'enum', values: \['6方', '10方'\] \}/.test(serverSchema));
check('PC 端对照表有实际用料一行', pcHtml.indexOf('实际用料（线材 / 长度 / 基座）') > -1);
check('PC 端对照「与计划一致 / 不一致」', pcHtml.indexOf('与计划不一致') > -1 && pcHtml.indexOf('与计划一致') > -1);
check('PC 端详情有完工实测', pcHtml.indexOf('<dt>完工实测</dt>') > -1);

console.log('\n[6] 电表照片与电表度数同处');
const atMeterPhoto = cWxml.indexOf('meterCategories');
const atMeterNo = cWxml.indexOf('电表编号');
check('电表照片排在「电表度数」之后', atMeterPhoto > atMeter && atMeterPhoto > -1, 'photo=' + atMeterPhoto + ' meter=' + atMeter);
check('电表照片排在「电表编号」之前', atMeterNo > atMeterPhoto, 'no=' + atMeterNo + ' photo=' + atMeterPhoto);
check('电表分组只出现一处，顶部不重复渲染', (cWxml.match(/meterCategories/g) || []).length === 1,
  (cWxml.match(/meterCategories/g) || []).length);
check('电表照片用独立分组传入', cWxml.indexOf('bind:change="onMeterPhotos"') > -1);
check('页面把 meter 从顶部类别里剔除', /categories: C\.PHOTO_CATEGORY\.BUILD\.filter\(c => c\.key !== 'meter'\)/.test(cJs));
check('电表类别单独一组', /meterCategories: C\.PHOTO_CATEGORY\.BUILD\.filter\(c => c\.key === 'meter'\)/.test(cJs));
check('齐备度仍按全部必填类别算', /allCategories: C\.PHOTO_CATEGORY\.BUILD/.test(cJs) &&
  /this\.data\.allCategories\.filter\(c => c\.required\)/.test(cJs));
check('两处照片变更都做合并', /onPhotos\(e\)[\s\S]{0,260}next\.meter/.test(cJs) &&
  /onMeterPhotos\(e\)[\s\S]{0,220}Object\.assign\(\{\}, this\.data\.photos/.test(cJs));
check('提交前按全部类别查缺', /this\.data\.allCategories[\s\S]{0,120}\.filter\(c => c\.required && !\(\(this\.data\.photos/.test(cJs));
check('只读区显示电表照片张数', cWxml.indexOf('{{point.meterPhotoCount}}') > -1);
check('数据层兼容数组与分类对象两种照片结构', /function buildPhotosOf\(point\)/.test(storeJs) &&
  /Array\.isArray\(ph\)/.test(storeJs) && /ph\.build/.test(storeJs));

/* 真跑页面逻辑：两处照片必须互不覆盖，否则拍一次就丢另一处 */
let buildCfg = null;
global.Page = c => { buildCfg = c; };
global.Component = () => {};
try {
  require(path.join(ROOT, 'pages/construction/construction.js'));
} catch (e) { /* 加载失败由下面的断言报红 */ }

if (buildCfg && typeof buildCfg.recount === 'function') {
  const mk = data => {
    const pg = {
      data: Object.assign(JSON.parse(JSON.stringify(buildCfg.data)), data),
      setData(o) { Object.assign(this.data, o); }
    };
    // 页面的方法挂在配置对象上，实例里要补齐，onPhotos 内部会调 this.recount
    Object.keys(buildCfg).forEach(k => {
      if (typeof buildCfg[k] === 'function') pg[k] = buildCfg[k];
    });
    return pg;
  };
  const one = { url: '/api/photos/PIC-1', label: '现场照片' };
  const meterOne = { url: '/api/photos/PIC-2', label: '电表照片' };

  const pg = mk({ photos: {} });
  buildCfg.onPhotos.call(pg, { detail: { photos: { site: [one] } } });
  check('顶部拍一张：齐备度 1/4', pg.data.ready.have === 1 && pg.data.ready.total === 4, JSON.stringify(pg.data.ready));

  buildCfg.onMeterPhotos.call(pg, { detail: { photos: { meter: [meterOne] } } });
  check('再拍电表照片：齐备度 2/4', pg.data.ready.have === 2, JSON.stringify(pg.data.ready));
  check('拍电表照片不会洗掉顶部照片', (pg.data.photos.site || []).length === 1);
  check('缺项只剩柜位与供电', pg.data.missing.join('、') === '柜位照片、供电照片', pg.data.missingText);

  buildCfg.onPhotos.call(pg, { detail: { photos: { site: [one], cabinet: [one], power: [one] } } });
  check('再动顶部照片：电表照片仍留着', (pg.data.photos.meter || []).length === 1);
  check('四类齐备', pg.data.ready.have === 4 && pg.data.missing.length === 0, JSON.stringify(pg.data.ready));
} else {
  check('建设页可加载并暴露 recount', false, 'Page 配置未加载');
}

console.log('\n[7] PC 端同步展示电表照片');
check('对照表区分「有数无图」', pcHtml.indexOf('有数无图') > -1);
check('对照表数出电表照片张数', /电表照片 ' \+ \(meterPhotos\.length/.test(pcHtml));
check('照片墙标题含电表', pcHtml.indexOf('完工照片（含电表读数）') > -1);
check('详情完工实测带读数照片张数', pcHtml.indexOf('读数照片 ') > -1);

console.log('\n完工实际用料页面自检：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
