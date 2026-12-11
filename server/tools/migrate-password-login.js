'use strict';
/**
 * 迁移：给存量账号补 PC 端登录密码（幂等，可重复执行）。
 *
 * 只补没有 passwordHash 的账号；已有密码的不动（避免把用户改过的密码重置掉）。
 * 初始密码取 DEFAULT_PASSWORD，默认 Qs@123456。
 *
 * 用法：node tools/migrate-password-login.js
 */
const fs = require('fs');
const path = require('path');
const AUTH = require('../lib/auth');

const DIR = path.join(__dirname, '..', 'data');
const FILES = ['seed.json', 'db.json'];
const DEFAULT = process.env.DEFAULT_PASSWORD || 'Qs@123456';
const STAMP = new Date().toISOString().slice(0, 16).replace('T', ' ');

let total = 0;
const rows = [];

FILES.forEach(f => {
  const fp = path.join(DIR, f);
  if (!fs.existsSync(fp)) return console.log('跳过（不存在）：' + f);
  const db = JSON.parse(fs.readFileSync(fp, 'utf8'));
  let n = 0;
  (db.users || []).forEach(u => {
    if (u.passwordHash) return;
    if (!u.phone) { console.log('  ! 无手机号，无法设密码：' + u.id + ' ' + u.name); return; }
    u.passwordHash = AUTH.hashPassword(DEFAULT);
    u.passwordAt = STAMP;
    n++;
    if (f === 'db.json') rows.push([u.id, u.name, u.role, u.phone]);
  });
  if (n) {
    fs.writeFileSync(fp + '.bak', JSON.stringify(db, null, 2));
    fs.writeFileSync(fp, JSON.stringify(db, null, 2));
  }
  total += n;
  console.log(f + '：补密码 ' + n + ' 条');
});

console.log('\n合计 ' + total + ' 条，初始密码：' + DEFAULT);
if (rows.length) {
  console.log('\n账号清单（PC 端用手机号 + 初始密码登录；小程序用同一手机号的微信一键登录）');
  rows.forEach(r => console.log('  ' + r[0].padEnd(4) + r[1].padEnd(10) + String(r[2]).padEnd(16) + r[3]));
}
