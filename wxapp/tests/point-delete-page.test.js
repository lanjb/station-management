'use strict';
/**
 * 小程序「删除初选点位」页面自检（静态检查，无需微信环境）
 * 运行：node tests/point-delete-page.test.js
 *
 * 查什么：
 *   ① 详情页在「待规划、未接收」时给删除入口，其余状态不出现；
 *   ② 删除必须二次确认，且说明不可恢复、照片留档；
 *   ③ 删除走 api.deletePoint（POST /points/:id/delete），成功后回点位列表；
 *   ④ 失败要把服务端原话弹出来（锁定原因、跨主体、非上报人），不能静默；
 *   ⑤ 本地兜底实现与服务端同口径，避免离线删掉、联网又回来。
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

const detailWxml = read('pages/point-detail/point-detail.wxml');
const detailJs = read('pages/point-detail/point-detail.js');
const apiJs = read('services/api.js');
const storeJs = read('utils/store.js');
const serverRoute = fs.readFileSync(path.resolve(ROOT, '../../../server/index.js'), 'utf8');
const serverStore = fs.readFileSync(path.resolve(ROOT, '../../../server/lib/store.js'), 'utf8');

console.log('\n[1] 详情页入口与状态闸门');
check('详情页有「删除这个点位」按钮', detailWxml.indexOf('删除这个点位') > -1 && detailWxml.indexOf('bindtap="onDelete"') > -1);
check('删除区块只在可删时出现', detailWxml.indexOf('wx:if="{{canDelete}}"') > -1);
check('说明块写清「不能恢复」', detailWxml.indexOf('不能恢复') > -1);
check('说明块写清「照片留档」', detailWxml.indexOf('留档') > -1);
check('说明块写清「进规划后只能走不建设」', detailWxml.indexOf('不建设') > -1);
check('canDelete 要求阶段为初选', detailJs.indexOf('canDelete:') > -1 && detailJs.indexOf("point.stage === '初选'") > -1);
check('canDelete 排除已接收', detailJs.indexOf('!point.received') > -1);
check('canDelete 排除已出结论', detailJs.indexOf('!point.planResult') > -1);
check('canDelete 限定现场与我方', detailJs.indexOf("user.role === 'partner' || user.role === 'our'") > -1);
check('data 里声明了 canDelete', /data:\s*\{[\s\S]*canDelete:\s*false/.test(detailJs));

console.log('\n[2] 二次确认与结果反馈');
check('删除前弹确认框', detailJs.indexOf('wx.showModal') > -1 && detailJs.indexOf('删除这个点位？') > -1);
check('确认按钮是危险色', detailJs.indexOf("confirmColor: '#C62828'") > -1);
check('取消文案不是「取消」而是「不删了」', detailJs.indexOf('不删了') > -1);
check('确认框带点位名称与编码', detailJs.indexOf('p.code') > -1 && detailJs.indexOf('p.name') > -1);
check('防重复点击', detailJs.indexOf('this.deleting') > -1);
check('删除中有 loading', detailJs.indexOf("title: '删除中'") > -1);
check('失败时弹出服务端原话', detailJs.indexOf("title: '删不掉'") > -1 && detailJs.indexOf('r.message') > -1);
check('成功后 toast 已删除', detailJs.indexOf('已删除') > -1);
check('成功后回点位列表 tab', detailJs.indexOf("wx.switchTab({ url: '/pages/points/points' })") > -1);

console.log('\n[3] 接口封装');
check('api 暴露 deletePoint', apiJs.indexOf('deletePoint:') > -1);
check('走 POST /points/:id/delete', apiJs.indexOf("'/points/' + payload.pointId + '/delete'") > -1);
check('请求带删除原因字段', apiJs.indexOf("reason: payload.reason || ''") > -1);
check('删除后走本地 store 兜底', apiJs.indexOf('store.deletePoint, [user, payload]') > -1);

console.log('\n[4] 服务端');
check('路由已注册', /\/api\/points\/(\[\^\/\]\+)\/delete/.test(serverRoute) || serverRoute.indexOf('/delete$/') > -1);
check('路由调 DB.deletePoint', serverRoute.indexOf('DB.deletePoint(user, m[1]') > -1);
check('store 有 deletePoint 实现', serverStore.indexOf('function deletePoint(user, id, input, source)') > -1);
check('已导出 deletePoint', serverStore.indexOf('revisePoint, deletePoint,') > -1);
check('状态闸门：接收/规划/结论三者都挡', serverStore.indexOf("if (p.received || p.stage !== '初选' || p.planResult)") > -1);
check('下游数据兜底回 HAS_DOWNSTREAM', serverStore.indexOf("'HAS_DOWNSTREAM'") > -1);
check('照片只解除归属不删记录', serverStore.indexOf("(d.photos || []).forEach(rec => { if (rec.pointId === p.id) rec.pointId = ''; });") > -1);
check('关联消息标已失效', serverStore.indexOf("m.status = '已失效'") > -1);
check('写审计日志', serverStore.indexOf("'删除初选点位：'") > -1);

console.log('\n[5] 本地兜底同口径');
check('本地也有 deletePoint', storeJs.indexOf('function deletePoint(user, payload)') > -1);
check('本地同样挡已接收/已出结论', storeJs.indexOf("if (point.stage !== '初选' || point.received || point.planResult)") > -1);
check('本地同样清关联消息', storeJs.indexOf("m.relType === 'point' && m.relId === point.id") > -1);
check('已导出到本地 store', /revisePoint,\s*deletePoint,/.test(storeJs));

console.log('\n删除初选点位页面自检：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
