'use strict';
/**
 * 测试环境隔离（每个测试文件第一行 require 本文件）。
 *
 * 测试收尾会 DB.reset()，把库文件覆盖成 seed.json。若这个库文件是正式的
 * data/db.json，后果不只是「测试数据多几条」：
 *   1) 部署前刚从线上 pull 回来的真实数据（区县、合作方、账号）被抹成种子；
 *   2) 下次部署再把这个「旧本地值」整包推上线，线上真实数据被冲掉；
 *   3) 现场看到的就是「新增合作方报：区域不存在：C-01」这种莫名报错。
 *
 * 所以测试一律用系统临时目录下、按进程号命名的独立库文件，跑完即弃。
 */
const os = require('os');
const path = require('path');

// 名字带随机后缀：Windows 上 PID 复用很常见，只按 pid 命名会读到上一轮跑剩的库，
// 表现为「单独跑通过、连着跑失败」的偶发红。
const _uniq = process.pid + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
process.env.DATA_FILE = path.join(os.tmpdir(), 'qs-test-db-' + _uniq + '.json');

module.exports = process.env.DATA_FILE;
