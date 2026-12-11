'use strict';
/**
 * 迁移：把账号手机号从「展示用打码值」补成「完整 11 位」。
 *
 * 背景：小程序端改为手机号 + 验证码登录后，users.phone 必须同时承担两个角色——
 *   ① 对外展示的联系方式（接口下发时打码）；
 *   ② 登录凭据（服务端库里必须是完整号，否则无法按手机号找到账号）。
 * 原数据里存的是 138****2210 这种打码值，字段本身被当成了展示字段用。
 *
 * 处理规则（幂等，可重复执行）：
 *   - 已是 11 位合法手机号 → 不动；
 *   - 打码值形如 138****2210 → 还原为 138 + 0000 + 后四位；
 *   - 空值 → 按序号补 138000000xx；
 *   - 与已有号冲突 → 中间四位递增，直到唯一。
 *
 * 运行：node tools/migrate-phone-login.js  （同时处理 seed.json 与 db.json）
 */
const fs = require('fs');
const path = require('path');

const DIR = path.resolve(__dirname, '../data');
const FILES = ['seed.json', 'db.json'];

const norm = v => String(v == null ? '' : v).replace(/\D/g, '');
const isFull = v => /^1[3-9]\d{9}$/.test(norm(v));

function phoneFrom(raw, seq) {
  const p = norm(raw);
  if (isFull(p)) return p;
  // 打码值：前三位 + 后四位可用（138****2210 → 138 + 0000 + 2210）
  if (p.length >= 7) return (p.slice(0, 3) + '0000' + p.slice(-4)).slice(0, 11);
  return '138000000' + String(seq).padStart(2, '0');
}

function unique(base, used) {
  if (!used.has(base)) return base;
  // 冲突时改中间四位：1380000xxxx 递增
  const head = base.slice(0, 3);
  const tail = base.slice(-4);
  for (let i = 1; i < 10000; i++) {
    const mid = String(i).padStart(4, '0');
    const cand = head + mid + tail;
    if (!used.has(cand)) return cand;
  }
  throw new Error('手机号空间用尽：' + base);
}

function migrate(obj, tag) {
  const users = obj.users || [];
  const d = obj;
  // 先把已经是完整号的占位登记下来，避免被后补的号撞掉
  const used = new Set(users.map(u => norm(u.phone)).filter(isFull));
  let changed = 0;

  users.forEach((u, i) => {
    const before = u.phone;
    const base = phoneFrom(before, i + 1);
    let next = isFull(before) ? norm(before) : base;
    if (!isFull(before)) {
      // 自己占的坑先让出来，避免和 used 里自己的旧值冲突
      used.delete(norm(before));
      next = unique(next, used);
    }
    used.add(next);
    if (u.phone !== next) { u.phone = next; changed++; }
  });

  // 顺带确认角色字典里有 user.manage 的归属（admin 为 *，无需逐个加）
  const admin = (d.roles || []).find(r => r.id === 'admin');
  if (admin && admin.caps.indexOf('*') === -1 && admin.caps.indexOf('user.manage') === -1) {
    admin.caps.push('user.manage');
  }
  return { changed, tag };
}

let total = 0;
FILES.forEach(f => {
  const fp = path.join(DIR, f);
  if (!fs.existsSync(fp)) return console.log('跳过（不存在）：' + f);
  const original = fs.readFileSync(fp, 'utf8');      // 先留原样，作 .bak
  const obj = JSON.parse(original);
  const r = migrate(obj, f);
  if (r.changed) {
    fs.writeFileSync(fp + '.bak', original);
    fs.writeFileSync(fp, JSON.stringify(obj, null, 2));
  }
  total += r.changed;
  console.log(f + '：更新手机号 ' + r.changed + ' 条');
});
console.log('合计更新 ' + total + ' 条');
