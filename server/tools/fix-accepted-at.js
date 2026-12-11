'use strict';
/**
 * 一次性数据修补：给「已判定合格」的历史点位补验收落点
 * 运行：node tools/fix-accepted-at.js [--write]
 *
 * 背景：早期版本的验收判定只往 accepts 追加记录，没有在点位上留 acceptedAt，
 *      结果是合格后两端都还显示「待验收」，而且能反复点出多条合格记录。
 * 本脚本按最后一次合格记录回填 acceptedAt / acceptedBy / acceptedRound，
 * 并把任务单对齐到「已验收」。幂等：已有 acceptedAt 的不动。
 */
const fs = require('fs');
const path = require('path');

const DATA = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'db.json');
const WRITE = process.argv.indexOf('--write') > -1;

const d = JSON.parse(fs.readFileSync(DATA, 'utf8'));
const accepts = d.accepts || [];
const points = d.points || [];
const tasks = d.tasks || [];

let fixed = 0;
const report = [];

points.forEach(p => {
  if (p.acceptedAt) return;
  const mine = accepts.filter(a => a.pointId === p.id);
  if (!mine.length) return;
  const last = mine[mine.length - 1];
  if (last.result !== '合格') return;

  p.acceptedAt = last.at;
  p.acceptedBy = last.who;
  p.acceptedRound = last.round || mine.length;
  // 有合格结论却停在建设态属于历史脏数据，一并推回验收（等启用）
  if (p.stage !== '验收' && p.stage !== '启用') p.stage = '验收';
  p.updatedAt = p.updatedAt || last.at;

  const task = tasks.filter(t => t.pointId === p.id).pop();
  const taskBefore = task ? task.status : '(无任务单)';
  if (task && task.status !== '已验收') task.status = '已验收';

  fixed += 1;
  report.push({
    id: p.id, code: p.code, stage: p.stage,
    acceptedAt: p.acceptedAt, acceptedBy: p.acceptedBy, acceptedRound: p.acceptedRound,
    task: taskBefore + ' → ' + (task ? task.status : '—'),
    rounds: mine.map(a => a.round + ':' + a.result).join(',')
  });
});

console.log('数据文件：' + DATA);
console.log('需要回填的点位：' + fixed);
report.forEach(r => console.log('  ' + r.id + ' ' + r.code + ' | ' + r.acceptedAt + ' ' + r.acceptedBy +
  ' 第' + r.acceptedRound + '轮 | 任务单 ' + r.task + ' | 记录 ' + r.rounds));

if (!WRITE) {
  console.log('\n（演练模式，未写盘；确认无误后加 --write 执行）');
  process.exit(0);
}
if (!fixed) {
  console.log('\n没有需要修补的数据');
  process.exit(0);
}
fs.writeFileSync(DATA, JSON.stringify(d, null, 2), 'utf8');
console.log('\n已写回 ' + DATA);
