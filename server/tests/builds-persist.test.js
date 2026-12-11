'use strict';
/**
 * 完工记录（builds）持久化：结构一旦错成数组，整条记录会在落盘时静默消失
 * 运行：node tests/builds-persist.test.js
 *
 * 真实事故：清库把 builds 写成 []，而它是「pointId → 完工记录」的对象。
 * d.builds[PT007] = {...} 变成往数组上挂命名属性——进程内读得到、bootstrap 也恰好
 * 能遍历到，所以页面看起来一切正常；但 JSON.stringify 只序列化下标项，save() 之后
 * 记录就没了，点位却还停在「验收」，区 A 显示「完工资料缺」。
 *
 * 守四件事：
 *   ① 装载时把 builds 纠正回对象（数组形态不能带进内存）；
 *   ② 提交建设结果 → save() → 重新 load()，记录与电表读数都还在；
 *   ③ 清库后 builds 是 {}，不是 []，且条数按 key 计；
 *   ④ 整库备份的条数与落盘数据一致（否则 pull 回来会以为没有完工记录）。
 */
require('./_env');
const fs = require('fs');
const DB_FILE = require('./_env');
const DB = require('../lib/store');

process.env.ALLOW_DEV_IDENTITY = '1';

let pass = 0;
const fails = [];
const test = (n, f) => {
  try { f(); pass++; console.log('  ✓ ' + n); }
  catch (e) { fails.push(n + ' → ' + e.message); console.log('  ✗ ' + n + '\n      ' + e.message); }
};
const ok = (cond, msg) => { if (!cond) throw new Error(msg); };

const admin = () => DB.load().users.find(u => u.role === 'admin' && u.status !== '停用') ||
  DB.load().users.find(u => u.role === 'admin');

/** 造一个「建设中、可提交完工资料」的点位，并把 builds 故意弄成数组 */
function mkPoint() {
  const d = DB.load();
  const base = d.points[0];
  if (!base) return null;
  const id = 'PT9B' + String(Object.keys(d.builds || {}).length + 1).padStart(2, '0');
  const p = JSON.parse(JSON.stringify(base));
  p.id = id; p.code = 'TEST-BP-' + id; p.name = '完工持久化点位 ' + id;
  p.stage = '建设'; p.planResult = '建设'; p.archive = ''; p.received = true;
  p.judges = [{ who: 'Admin', at: DB.now(), result: '建设', archive: '', basis: '联调' }];
  p.logs = []; p.photos = []; p.acceptance = [];
  delete p.hold; delete p.buildInfo; delete p.acceptedAt; delete p.acceptedBy; delete p.acceptedRound;
  d.points.push(p);
  (d.tasks || []).push({
    id: 'TK-' + id, pointId: id, planVersion: 'V1.0', cabinetCount: 2,
    powerCondition: '容量 20kW', requirement: '按图施工', status: '施工中', files: []
  });
  DB.save();
  return p;
}

const buildPhotos = () => [
  { cat: 'build', label: '柜位照片', url: '/api/photos/PIC-0001?k=aaaa1111' },
  { cat: 'build', label: '供电照片', url: '/api/photos/PIC-0002?k=bbbb2222' },
  { cat: 'build', label: '现场照片', url: '/api/photos/PIC-0003?k=cccc3333' }
];

/* ① 装载归一：把库文件里的 [] 纠正成 {} */
test('库文件里 builds 是数组时，装载后纠正为对象', () => {
  const d = DB.load();
  d.builds = [];                       // 模拟清库后的坏结构
  DB.save();
  const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  // 落盘确实是数组（这正是事故现场）
  ok(Array.isArray(raw.builds), '前置条件：文件里应是数组');
  const back = DB.load(true);          // 重新装载 = 容器重启
  ok(back.builds && !Array.isArray(back.builds) && typeof back.builds === 'object',
    '装载后 builds 必须是对象，实际：' + (Array.isArray(back.builds) ? '数组' : typeof back.builds));
});

/* ② 提交 → 落盘 → 重启，记录必在 */
test('提交建设结果后 save + reload，完工记录与电表读数仍在', () => {
  const p = mkPoint();
  if (!p) throw new Error('库中没有可用点位');
  const u = admin();
  DB.submitConstruction(u, {
    pointId: p.id,
    started: '2026-12-01', note: '按方案施工完成', photos: buildPhotos(),
    meterReading: '1234.5', meterNo: 'DD-0001', deviceCount: 2, deviceNos: 'GB-01、GB-02'
  }, '小程序');
  DB.save();
  const back = DB.load(true);
  const rec = back.builds[p.id];
  ok(rec, '重启后完工记录丢了（builds[' + p.id + '] 不存在）');
  ok(Number(rec.meterReading) === 1234.5, '电表首读未保留：' + rec.meterReading);
  ok(Number(rec.deviceCount) === 2, '柜位数未保留：' + rec.deviceCount);
  ok(rec.deviceNos === 'GB-01、GB-02', '柜体编号未保留：' + rec.deviceNos);
  ok(String(rec.note).indexOf('施工完成') > -1, '施工备注未保留：' + rec.note);
  ok(rec.photos >= 3, '完工照片张数不对：' + rec.photos);
});

/* ③ 清库：builds 是 {}，条数按 key 计 */
test('清库后 builds 为空对象而不是空数组', () => {
  const u = admin();
  DB.purgeBusiness(u, { confirm: 'PURGE', scope: 'business' });
  const d = DB.load(true);
  ok(d.builds && !Array.isArray(d.builds), '清库后 builds 应为对象，实际：' +
    (Array.isArray(d.builds) ? '数组' : typeof d.builds));
  ok(Object.keys(d.builds).length === 0, '清库后应为空');
  // 清库之后再提交，记录必须落得住（这是原事故的下一次踩点）
  const p = mkPoint();
  if (p) {
    DB.submitConstruction(admin(), {
      pointId: p.id, started: '2026-12-02', note: '清库后重提', photos: buildPhotos(), meterReading: 8
    }, '小程序');
    DB.save();
    const back = DB.load(true);
    ok(back.builds[p.id], '清库后再提交，重启即丢（结构又退化成数组了）');
  }
});

/* ④ 备份条数与内容一致 */
test('整库备份的 counts.builds 与落盘记录数一致', () => {
  const u = admin();
  const snap = DB.backupDb(u);
  const onDisk = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  const diskCount = onDisk.builds && !Array.isArray(onDisk.builds) ? Object.keys(onDisk.builds).length : 0;
  ok(snap.counts.builds === diskCount,
    '备份报 ' + snap.counts.builds + ' 条，落盘实际 ' + diskCount + ' 条（备份会把记录丢了）');
  ok(snap.db.builds && !Array.isArray(snap.db.builds), '备份里的 builds 也必须是对象');
});

console.log('\n完工记录持久化测试：' + pass + ' 通过 / ' + fails.length + ' 失败（共 ' + (pass + fails.length) + '）');
process.exit(fails.length ? 1 : 0);
