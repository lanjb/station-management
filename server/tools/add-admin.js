#!/usr/bin/env node
/**
 * 建 / 重置一个「用户名 + 密码」登录的管理员账号（默认 Admin / Admin）。
 *
 * 为什么需要：
 *   系统默认只认手机号登录，且密码有强度校验。内部管理需要一个短名 + 短口令的入口，
 *   用脚本直接落库，不动业务接口。
 *
 * 为什么同时写 seed.json：
 *   tests/*.test.js 收尾会调用 DB.reset()，用 seed.json 覆盖 db.json。
 *   只写 db.json 的账号会在跑过一次测试后消失。所以两处都要写。
 *
 * 用法：
 *   node tools/add-admin.js                       # 建 Admin / Admin
 *   node tools/add-admin.js --name Admin --pwd Admin
 *   node tools/add-admin.js --phone 13800002210   # 指定占位手机号
 *   node tools/add-admin.js --dry                 # 只看会做什么，不写库
 *
 * 幂等：用户名已存在则只重置密码与角色，不重复建号。
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const DB = require(path.join(ROOT, 'lib', 'store.js'));
const R = require(path.join(ROOT, 'lib', 'rules.js'));
const AUTH = require(path.join(ROOT, 'lib', 'auth.js'));

const SEED_FILE = path.join(ROOT, 'data', 'seed.json');

function argOf(key, def) {
  const i = process.argv.indexOf('--' + key);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const USERNAME = argOf('name', 'Admin');
const PASSWORD = argOf('pwd', 'Admin');
const PHONE_ARG = argOf('phone', '');
const DRY = process.argv.indexOf('--dry') > -1;

const problem = AUTH.passwordProblem(PASSWORD);
if (problem) { console.error('✗ 密码不合规：' + problem); process.exit(1); }
if (!R.isUsername(USERNAME)) {
  console.error('✗ 用户名不合规：需 2–20 位、以字母开头，只能用字母数字与 _ . -');
  process.exit(1);
}

/** 在给定库对象上建号或重置，返回 { rec, created } */
function applyTo(d) {
  const exist = R.userByUsername(d, USERNAME);
  if (exist) {
    exist.passwordHash = AUTH.hashPassword(PASSWORD);
    exist.passwordAt = DB.now();
    exist.role = 'admin';
    exist.partnerRole = '';
    exist.partnerId = '';
    exist.tenantId = '';
    exist.status = '启用';
    exist.scope = R.scopeText(d, exist);
    return { rec: exist, created: false };
  }

  // 占位手机号：手机号在系统里是必填项（通知/联系用），
  // 用户名账号给一个明显是内部的占位号，之后可在 PC 端改成真实号。
  function pickPhone(prefer) {
    if (prefer) {
      const p = R.normPhone(prefer);
      if (!R.isPhone(p)) throw new Error('--phone 不是 11 位手机号：' + prefer);
      if (R.userByPhone(d, p)) throw new Error('手机号已被占用：' + p);
      return p;
    }
    for (let i = 0; i < 50; i++) {
      const p = '138000000' + String(i).padStart(2, '0');
      if (!R.userByPhone(d, p)) return p;
    }
    throw new Error('找不到可用的占位手机号，请用 --phone 指定');
  }
  const phone = pickPhone(PHONE_ARG);

  const ids = d.users.map(u => u.id).filter(x => /^U\d+$/.test(x)).map(x => parseInt(x.slice(1), 10));
  const uid = 'U' + String((ids.length ? Math.max.apply(null, ids) : 0) + 1).padStart(2, '0');

  const rec = {
    id: uid,
    name: USERNAME,
    role: 'admin',
    partnerRole: '',
    partnerId: '',
    tenantId: '',
    title: '',
    stationIds: [],
    status: '启用',
    scope: '',
    phone: phone,
    username: USERNAME,
    passwordHash: AUTH.hashPassword(PASSWORD),
    passwordAt: DB.now(),
    last: '未登录',
    createdAt: DB.now(),
    createdBy: 'system'
  };
  rec.scope = R.scopeText(Object.assign({}, d, { users: d.users.concat([rec]) }), rec);
  d.users.push(rec);
  return { rec, created: true };
}

/* ---------- 1. 主库 ---------- */
const d = DB.load();
const { rec, created } = applyTo(d);

if (DRY) {
  console.log('（--dry）主库：' + (created ? '新建 ' : '重置 ') + rec.id + ' / ' + rec.name +
    ' · 用户名 ' + rec.username + ' · 手机号 ' + rec.phone + ' · ' + rec.scope);
  console.log('（--dry）种子库：同步同一条记录，避免跑测试后丢失');
  process.exit(0);
}

if (created) DB.pushLog(rec, '新增管理员账号：' + rec.name + '（用户名 ' + USERNAME + '）', rec.id, '系统');
else DB.pushLog(rec, '重置管理员口令：' + USERNAME, rec.id, '系统');
DB.save();

/* ---------- 2. 种子库（DB.reset 的来源） ---------- */
if (fs.existsSync(SEED_FILE)) {
  const seed = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));
  const r2 = applyTo(seed);
  // 种子库保持干净：不改登录时间戳
  r2.rec.last = '未登录';
  fs.writeFileSync(SEED_FILE, JSON.stringify(seed, null, 2), 'utf8');
  console.log('· 已同步种子库 seed.json（跑测试 reset 后账号仍在）');
}

console.log('✓ 管理员账号就绪');
console.log('  登录名：' + USERNAME + '（也可用手机号 ' + rec.phone + '）');
console.log('  密码：  ' + PASSWORD);
console.log('  账号：  ' + rec.id + ' · 角色 admin · 数据范围 ' + rec.scope);
console.log('  ⚠ 内部演示口子：上线前请改口令，或在 PC 端停用该账号。');
