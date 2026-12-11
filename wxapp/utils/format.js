/**
 * 通用格式化与展示工具
 */

function pad(n) {
  return n < 10 ? '0' + n : '' + n;
}

/** 时间戳 / ISO → YYYY-MM-DD HH:mm */
function formatTime(value, withTime) {
  if (!value) return '—';
  const d = value instanceof Date ? value : new Date(value);
  if (isNaN(d.getTime())) return '—';
  const date = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  if (withTime === false) return date;
  return date + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

/** 仅日期 */
function formatDate(value) {
  return formatTime(value, false);
}

/** 相对时间（今天 / 昨天 / N 天前） */
function relativeTime(value) {
  if (!value) return '—';
  const d = new Date(value).getTime();
  if (isNaN(d)) return '—';
  const diff = Date.now() - d;
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return min + ' 分钟前';
  const hour = Math.floor(min / 60);
  if (hour < 24) return hour + ' 小时前';
  const day = Math.floor(hour / 24);
  if (day === 1) return '昨天';
  if (day < 7) return day + ' 天前';
  return formatDate(value);
}

/** 账期展示：2026Q4 / 2026-11 / 2026 年度 */
function periodLabel(period) {
  return period || '—';
}

/** 金额：参数未取到 → 返回 null（调用方展示「待确认」） */
function money(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (isNaN(num)) return null;
  return num.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 坐标展示：保留 6 位小数 */
function coord(lng, lat) {
  if (lng === null || lng === undefined || lat === null || lat === undefined) return null;
  return Number(lng).toFixed(6) + ', ' + Number(lat).toFixed(6);
}

/** 校验：是否在现场取到了有效坐标 */
function isValidLocation(loc) {
  return !!(loc && typeof loc.lng === 'number' && typeof loc.lat === 'number' &&
    !isNaN(loc.lng) && !isNaN(loc.lat));
}

/** 生成幂等令牌（同一初选记录重复提交至多生效一次） */
function makeToken(prefix) {
  return (prefix || 'tk') + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
}

/** 当前月份 YYYY-MM */
function currentMonth(date) {
  const d = date ? new Date(date) : new Date();
  return d.getFullYear() + '-' + pad(d.getMonth() + 1);
}

/** 当前季度 YYYYQn */
function currentQuarter(date) {
  const d = date ? new Date(date) : new Date();
  return d.getFullYear() + 'Q' + (Math.floor(d.getMonth() / 3) + 1);
}

/** 数组非空判断 */
function hasItems(arr) {
  return Array.isArray(arr) && arr.length > 0;
}

module.exports = {
  formatTime,
  formatDate,
  relativeTime,
  periodLabel,
  money,
  coord,
  isValidLocation,
  makeToken,
  currentMonth,
  currentQuarter,
  hasItems
};
