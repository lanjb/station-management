'use strict';
/**
 * 小程序「我的初选点位」状态筛选栏自检（静态检查，无需微信环境）
 * 运行：node tests/points-filter.test.js
 *
 * 背景（2026-12-17）：
 *   建设阶段挂起的点位 statusKey='HOLD'（已挂起），字典里早就有，但筛选栏 FILTERS 里没有这一项，
 *   现场在状态栏找不到「已挂起」，挂起的点位只在「全部」里出现，容易被当成丢了。
 *   同一类漏项还有「验收合格」（PASSED）：合格点位在「待验收」和「已启用」里都查不到。
 *
 * 查什么：
 *   ① FILTERS 必须有 HOLD / PASSED，且标签与状态字典一致；
 *   ② 覆盖性：STATUS_DICT 里点位可能出现的每个 key 都要有筛选项（防以后再加状态又漏）；
 *   ③ 顺序：已挂起跟在建设中之后（建设阶段的子状态，不跑到别处）；
 *   ④ 「待推进」是现场要动手的集合，挂起等平台处理、验收合格等启用，都不应混进去；
 *   ⑤ 筛选按 statusKey 精确匹配，不靠文案。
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

const pointsJs = read('pages/points/points.js');
const pointsWxml = read('pages/points/points.wxml');
const constantsJs = read('utils/constants.js');
const storeJs = read('utils/store.js');

// 从 points.js 里抽出 FILTERS 数组：{ key: 'X', label: 'Y' }
const filterBlock = (pointsJs.match(/const FILTERS = \[([\s\S]*?)\];/) || [])[1] || '';
const filters = [];
filterBlock.replace(/\{\s*key:\s*'([^']+)'\s*,\s*label:\s*'([^']+)'\s*\}/g, (m, k, l) => {
  filters.push({ key: k, label: l });
  return m;
});
const keys = filters.map(f => f.key);
const labelOf = k => (filters.find(f => f.key === k) || {}).label;

// 从 constants.js 里抽出 STATUS_DICT 的 key
const dictBlock = (constantsJs.match(/const STATUS_DICT = \{([\s\S]*?)\n\};/) || [])[1] || '';
const dictKeys = [];
dictBlock.replace(/^\s*([A-Z_]+):\s*\{/gm, (m, k) => { dictKeys.push(k); return m; });

console.log('\n[1] 两个漏掉的筛选项已补上');
check('解析到 FILTERS 共 ' + filters.length + ' 项', filters.length >= 10, filters.length);
check('有「已挂起」筛选项（HOLD）', labelOf('HOLD') === '已挂起', labelOf('HOLD'));
check('有「验收合格」筛选项（PASSED）', labelOf('PASSED') === '验收合格', labelOf('PASSED'));
check('标签与状态字典一致', constantsJs.indexOf("HOLD: { label: '已挂起'") > -1 && constantsJs.indexOf("PASSED: { label: '验收合格'") > -1);

console.log('\n[2] 覆盖性：字典里的点位状态都有筛选项');
// UNKNOWN 是兜底态（数据异常才出现），不需要单独筛
const expect = dictKeys.filter(k => k !== 'UNKNOWN');
const missing = expect.filter(k => keys.indexOf(k) === -1);
check('字典 key 数 ' + dictKeys.length + '，缺筛选的：' + (missing.length ? missing.join(',') : '无'), missing.length === 0, missing);
check('pointStatus 会产出的 key 全部可筛',
  ['PENDING_PLAN', 'PLANNING', 'APPROVED', 'BUILDING', 'HOLD', 'RECTIFY', 'TO_ACCEPT', 'PASSED', 'ENABLED', 'SPARE', 'INVALID']
    .every(k => keys.indexOf(k) > -1));

console.log('\n[3] 顺序与语义');
check('已挂起紧跟在「建设中」之后', keys.indexOf('HOLD') === keys.indexOf('BUILDING') + 1, keys.join(','));
check('验收合格在「待验收」之后、「已启用」之前',
  keys.indexOf('PASSED') === keys.indexOf('TO_ACCEPT') + 1 && keys.indexOf('ENABLED') === keys.indexOf('PASSED') + 1, keys.join(','));
check('「待推进」不含已挂起（等平台处理，不是现场动作）',
  pointsJs.indexOf("'BUILDING', 'RECTIFY'") > -1 && !/\[[^\]]*'HOLD'[^\]]*\]\.indexOf/.test(pointsJs));
check('「待推进」不含验收合格与已启用', !/todo[\s\S]{0,200}'PASSED'/.test(pointsJs) && !/todo[\s\S]{0,200}'ENABLED'/.test(pointsJs));
check('筛选按 statusKey 精确匹配', pointsJs.indexOf('p.statusKey === key') > -1);
check('状态字典里 HOLD 由 hold.active 推导', storeJs.indexOf("point.hold && point.hold.active") > -1 && storeJs.indexOf("key: 'HOLD'") > -1);

console.log('\n[4] 页面文案');
check('计数用 counts[item.key]，新项自动带数字', pointsWxml.indexOf('counts[item.key]') > -1);
check('底部说明解释「已挂起」', pointsWxml.indexOf('已挂起＝建设阶段现场条件暂不满足') > -1);

console.log('\n────────────────────────────────────');
console.log('点位状态筛选栏：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
