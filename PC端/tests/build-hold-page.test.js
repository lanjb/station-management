'use strict';
/**
 * PC 端「站点挂起 / 建设实测」展示自检（无需浏览器）
 * 运行：node tests/build-hold-page.test.js
 *
 * 查什么：
 *   ① 现场挂起后，建设与验收页要出现挂起横幅（原因 / 说明 / 申请人）与「恢复建设」按钮；
 *   ② 挂起态下验收按钮禁用，不能绕过恢复直接判定；
 *   ③ 建设结果里的电表首读、柜体编号要进资料链与摘要。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = path.resolve(__dirname, '../index.html');
const html = fs.readFileSync(FILE, 'utf8');
const code = html.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/\/\* 启动 \*\/[\s\S]*$/, '');

function makeEl() {
  return {
    innerHTML: '', textContent: '', value: '', scrollTop: 0, style: {}, dataset: {}, children: [], onclick: null,
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    appendChild(n) { this.children.push(n); }, remove() {}, setAttribute() {}, focus() {},
    querySelector() { return makeEl(); }, querySelectorAll() { return []; },
    addEventListener() {}, closest() { return null; }
  };
}
const cache = {};
const cached = sel => (cache[sel] = cache[sel] || makeEl());
global.document = {
  querySelector: sel => cached(sel),
  getElementById: id => cached('#' + id),
  createElement: () => makeEl(),
  addEventListener() {},
  body: { dataset: {} },
  hidden: false
};
global.window = { addEventListener() {}, scrollTo() {} };
global.location = { hash: '', protocol: 'http:', search: '', href: 'http://x/' };
try { Object.defineProperty(global, 'navigator', { value: { userAgent: 'node' }, configurable: true }); } catch (e) {}
global.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve({ ok: false }) });
global.setTimeout = fn => { try { fn && fn(); } catch (e) {} return 0; };

const runnable = code + '\n;globalThis.__T = { POINTS, SCHEMES, BUILDS, ACCEPT, ACTIONS, S, stagePill, setIdentity, pointById };';
vm.runInThisContext(runnable, { filename: 'pc-inline.js' });
const T = globalThis.__T;

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 260))); }
};

const p = T.POINTS[0];
p.plan = '建设';
p.stage = '建设';
p.received = true;
p.hold = { active: true, reason: '供电容量不足', note: '现场只有单相 220V，方案要求 380V', at: '2026-11-30T16:00:00', by: '张伟', photos: 0 };
T.SCHEMES.length = 0;
T.SCHEMES.push({ id: 'SC01', pointId: p.id, ver: 'V1.0', cabinets: 2, power: '380V 60kW', spec: '按图施工', issuedAt: '2026-11-30 15:00', files: [] });
Object.keys(T.BUILDS).forEach(k => delete T.BUILDS[k]);
T.ACCEPT.length = 0;
T.S.f.buildSel = p.id;

console.log('\n[1] 挂起态在建设与验收页');
let out = global['page_build']();
check('出现挂起横幅', out.indexOf('现场已申请挂起，暂不建设') > -1);
check('写明原因与说明', out.indexOf('供电容量不足') > -1 && out.indexOf('现场只有单相 220V') > -1);
check('有「恢复建设」按钮', out.indexOf('data-act="resumeBuild"') > -1);
check('挂起时验收按钮禁用', /data-act="judgeAccept"[^>]*disabled/.test(out));
check('提示先恢复建设', out.indexOf('站点处于挂起状态，验收按钮已锁定') > -1);
check('列表阶段标签带「已挂起」', out.indexOf('已挂起') > -1);

console.log('\n[2] 恢复建设动作已注册');
check('ACTIONS.resumeBuild 存在', typeof T.ACTIONS.resumeBuild === 'function');
check('恢复需要建设管理权限', (() => {
  T.setIdentity('U06'); // 合作方现场人员：没有 scheme.issue
  T.ACTIONS.resumeBuild({ id: p.id });
  return p.hold.active === true;
})());
T.setIdentity('U01');

console.log('\n[3] 建设实测字段');
p.hold = Object.assign({}, p.hold, { active: false });
T.BUILDS[p.id] = {
  pointId: p.id, started: '2026-11-28', finished: '2026-11-30', submittedAt: '2026-11-30 16:10',
  photos: 5, note: '按方案施工完成', meterReading: 1234.5, meterNo: 'DD-8899',
  deviceCount: 2, deviceNos: 'GB-001、GB-002'
};
out = global['page_build']();
check('资料链出现电表首读', out.indexOf('电表首读与柜体信息') > -1 && out.indexOf('1234.5 kWh') > -1, out.slice(0, 200));
check('摘要写电表首读与柜体编号', out.indexOf('电表首读') > -1 && out.indexOf('GB-001、GB-002') > -1);
check('没有挂起横幅了', out.indexOf('现场已申请挂起') === -1);

console.log('\n[4] 阶段标签');
check('挂起的点位带黄标', T.stagePill({ stage: '建设', plan: '建设', hold: { active: true, reason: '其他', note: 'x' } }).indexOf('已挂起') > -1);
check('挂起关闭后不带标', T.stagePill({ stage: '建设', plan: '建设', hold: { active: false } }).indexOf('已挂起') === -1);

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
