/**
 * 列表筛选公共逻辑（2026-12-31）
 *
 * 需求：小程序里展示点位的页面（我的初选点位 / 站点建设）要能按区域直接筛选，
 * 且区域只能从「登录人员拥有的区域」里选：
 *   - 我方、平台最高方：全部区域（按列表里实际出现的区县归集，不出现空区域）
 *   - 合作方账号：账号数据区域（含下级）或本主体管辖区域 —— 列表已被服务端裁剪，
 *     这里再用 scope.counties 兜一道，避免离线缓存或切换身份后混入别家区域
 *   - 租户：不进入这两个页面，无需处理
 *
 * 状态筛选仍由各页面自己的筛选条负责（points 用 statusKey 段选、tasks 用分组/状态段选），
 * 本文件只统一「区域」这一段，保证两个页面的口径一致。
 */
const ALL = '全部区域';

/**
 * 区域下拉选项：[全部区域, 区县名...]
 * @param {Array} list 当前已加载的记录（点位/任务，字段 county 为区县名）
 * @param {Object} user 登录身份（user.scope.counties 为本人可见区县名，空 = 不限）
 */
function countyOptions(list, user) {
  const scope = (user && user.scope) || {};
  const limited = Array.isArray(scope.counties) && scope.counties.length ? scope.counties : null;
  const names = [];
  (list || []).forEach(x => {
    const c = x && x.county;
    if (!c || c === '—') return;
    if (limited && limited.indexOf(c) === -1) return;
    if (names.indexOf(c) === -1) names.push(c);
  });
  return [ALL].concat(names);
}

/** 选中的区县名：0 / 越界 / 选到「全部区域」都返回空串（= 不按区域过滤） */
function countyOf(options, index) {
  const i = Number(index) || 0;
  if (i <= 0 || !options || !options[i] || options[i] === ALL) return '';
  return options[i];
}

/** 区域是否命中：未选区域 = 全部命中 */
function matchCounty(item, county) {
  return !county || ((item && item.county) || '') === county;
}

/** 按「已选区县名」回算下拉下标：区县不在本人范围/已无数据时退回 0（全部区域），不会因选项顺序变化串到别区 */
function indexOfCounty(options, county) {
  if (!county || !options) return 0;
  const i = options.indexOf(county);
  return i > 0 ? i : 0;
}

module.exports = { ALL, countyOptions, countyOf, matchCounty, indexOfCounty };
