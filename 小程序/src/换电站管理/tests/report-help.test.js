'use strict';
/**
 * 初选上报帮助页 自检
 * 运行：node tests/report-help.test.js
 *
 * 查什么：
 *   ① 工作台「初选上报」入口区域有帮助按钮，点了能进帮助页；
 *   ② 帮助页已注册、四件套齐全，且只在有上报入口的身份下出现；
 *   ③ 三条硬要求必须在：照片 2 张起（近景+远景）/ 场地 2–3 台柜 / 供电实测；
 *   ④ 常见问题可展开收起，至少 8 条；
 *   ⑤ 提示语别写错口径：系统只查类别、2 张起是作业要求。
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
const exists = p => fs.existsSync(path.join(ROOT, p));

console.log('\n[1] 页面注册与文件');
const appJson = JSON.parse(read('app.json'));
check('app.json 注册了 pages/report-help/report-help',
  appJson.pages.indexOf('pages/report-help/report-help') >= 0);
['js', 'wxml', 'wxss', 'json'].forEach(ext => {
  check('report-help.' + ext + ' 存在', exists('pages/report-help/report-help.' + ext));
});
const helpJson = JSON.parse(read('pages/report-help/report-help.json'));
check('导航标题为「初选上报帮助」', helpJson.navigationBarTitleText === '初选上报帮助', helpJson.navigationBarTitleText);

console.log('\n[2] 首页入口区的帮助按钮');
const homeWxml = read('pages/home/home.wxml');
const homeJs = read('pages/home/home.js');
const homeWxss = read('pages/home/home.wxss');
check('帮助入口在初选上报卡片内部（entry-help）', homeWxml.indexOf('class="entry-help"') >= 0);
check('只在 key === report 的卡片上出现',
  /class="entry-help"[^>]*wx:if="\{\{item\.key === 'report'\}\}"/.test(homeWxml));
check('用 ❓ 图标', homeWxml.indexOf('❓ 怎么填') >= 0);
check('帮助入口用 catchtap 绑 goHelp（不触发卡片跳转）',
  /class="entry-help"[^>]*catchtap="goHelp"/.test(homeWxml));
check('帮助入口在卡片内容之前（绝对定位角标）',
  homeWxml.indexOf('entry-help') < homeWxml.indexOf('entry-ico'));
check('已不再使用整条 help-bar 通栏', homeWxml.indexOf('help-bar') < 0);
check('home.js 有 goHelp 且指向帮助页',
  /goHelp\(\)\s*\{[\s\S]{0,120}pages\/report-help\/report-help/.test(homeJs));
check('home.wxss 有 entry-help 定位样式',
  homeWxss.indexOf('.entry-help') >= 0 && homeWxss.indexOf('position: absolute') >= 0);

console.log('\n[3] 帮助页内容（静态）');
const helpWxml = read('pages/report-help/report-help.wxml');
const helpWxss = read('pages/report-help/report-help.wxss');

let pageObj = null;
global.Page = o => { pageObj = o; };
global.wx = { navigateTo: () => {} };
require(path.join(ROOT, 'pages/report-help/report-help.js'));

check('页面对象已注册', !!pageObj);
const rules = (pageObj && pageObj.data.rules) || [];
const checks = (pageObj && pageObj.data.checks) || [];
const faqs = (pageObj && pageObj.data.faqs) || [];

check('三条硬要求正好 3 条', rules.length === 3, rules.length);
check('要求 1 = 三类照片各 2 张起 + 近景/远景',
  !!rules[0] && rules[0].t.indexOf('2 张起') >= 0 && rules[0].d.indexOf('近景') >= 0 && rules[0].d.indexOf('远景') >= 0);
check('要求 2 = 场地 1×4 m 独立空间、能放 2–3 台柜（培训手册口径）',
  !!rules[1] && rules[1].t.indexOf('1×4') >= 0 && rules[1].d.indexOf('2–3 台') >= 0);
check('要求 2 写明柜前通道 ≥1.5 m', !!rules[1] && rules[1].d.indexOf('1.5 m') >= 0);
check('要求 3 = 线径按柜数、长度按走线实测',
  !!rules[2] && rules[2].d.indexOf('实测') >= 0 && rules[2].d.indexOf('6 方') >= 0);
check('要求 3 写明超 80 米升 16 方', !!rules[2] && rules[2].d.indexOf('80 米') >= 0 && rules[2].d.indexOf('16 方') >= 0);

check('红线块含消防一票否决', !!pageObj.data.redline && pageObj.data.redline.indexOf('一票否决') >= 0);
check('红线写明 6 米间距', pageObj.data.redline.indexOf('6 米') >= 0);
check('红线写明地下室 / 消防车道',
  pageObj.data.redline.indexOf('地下室') >= 0 && pageObj.data.redline.indexOf('消防车道') >= 0);

check('自检清单不少于 8 条', checks.length >= 8, checks.length);
check('自检含定位误差 20 米', checks.some(c => c.indexOf('20 米') >= 0));
check('自检含「各 ≥2 张」', checks.some(c => c.indexOf('≥2 张') >= 0));
check('自检含区县、名称地址、上传成功',
  checks.some(c => c.indexOf('区县') >= 0) &&
  checks.some(c => c.indexOf('名称') >= 0) &&
  checks.some(c => c.indexOf('上传') >= 0));
check('自检含备注四件事（权属/租金/容量/争议）',
  checks.some(c => c.indexOf('权属') >= 0 && c.indexOf('租金') >= 0));

check('常见问题不少于 10 条', faqs.length >= 10, faqs.length);
check('FAQ 每条都有问有答', faqs.every(f => f.q && f.a));
check('FAQ 回答都短（≤60 字，别啰嗦）', faqs.every(f => f.a.length <= 60),
  faqs.map(f => f.a.length).join(','));
check('FAQ 覆盖「系统过了还被退回」',
  faqs.some(f => f.q.indexOf('退回') >= 0 && f.a.indexOf('不查张数') >= 0));
check('FAQ 覆盖「只能放 1 台柜」', faqs.some(f => f.q.indexOf('1 台') >= 0));
check('FAQ 覆盖「只拍远景行不行」', faqs.some(f => f.q.indexOf('远景') >= 0));
check('FAQ 覆盖线径按柜数（6 方/10 方）', faqs.some(f => f.q.indexOf('6 方') >= 0));
check('FAQ 覆盖物业说 3 米（培训手册：一律 6 米）',
  faqs.some(f => f.q.indexOf('3 米') >= 0 && f.a.indexOf('6 米') >= 0));
check('FAQ 覆盖地下室一票否决', faqs.some(f => f.q.indexOf('地下室') >= 0));

console.log('\n[4] 交互与模板');
let navUrl = '';
global.wx.navigateTo = o => { navUrl = o.url; };
pageObj.goReport();
check('「去初选上报」跳 /pages/report/report', navUrl === '/pages/report/report', navUrl);

const ctx = Object.assign({}, pageObj, {
  data: JSON.parse(JSON.stringify(pageObj.data)),
  setData(p) { Object.assign(this.data, p); }
});
ctx.toggle({ currentTarget: { dataset: { i: 2 } } });
check('点问题展开（open=2）', ctx.data.open === 2, ctx.data.open);
ctx.toggle({ currentTarget: { dataset: { i: 2 } } });
check('再点一次收起（open=-1）', ctx.data.open === -1, ctx.data.open);
ctx.toggle({ currentTarget: { dataset: { i: '5' } } });
check('dataset 字符串索引也能正确展开', ctx.data.open === 5, ctx.data.open);

check('模板给每条 FAQ 绑了 toggle + data-i',
  /wx:for="\{\{faqs\}\}"[^>]*data-i="\{\{index\}\}"[^>]*bindtap="toggle"/.test(helpWxml));
check('答案用 wx:if 控制展开', helpWxml.indexOf('wx:if="{{open === index}}"') >= 0);
check('模板渲染三条要求和自检清单',
  helpWxml.indexOf('wx:for="{{rules}}"') >= 0 && helpWxml.indexOf('wx:for="{{checks}}"') >= 0);
check('橙色提醒写清「只查 1 张、2 张起是作业要求」',
  helpWxml.indexOf('不查张数') >= 0 && helpWxml.indexOf('作业要求') >= 0);
check('帮助页样式有 hero / 卡片 / 答案块', helpWxss.indexOf('.hr-hero') >= 0 &&
  helpWxss.indexOf('.hr-card') >= 0 && helpWxss.indexOf('.hr-a') >= 0);

console.log('\n' + (fail === 0 ? '全部通过' : '有失败项') + '：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail === 0 ? 0 : 1);
