'use strict';
/**
 * 生成「PC 端登录页」静态预览
 * 运行：node tests/gen-login-preview.js
 *
 * 只抽 index.html 里的 <style> 与登录层节点，不连后端、不执行脚本，
 * 因此打开就能看到真实样式（表单不可提交）。
 */
const fs = require('fs');
const path = require('path');

const SRC = path.resolve(__dirname, '../index.html');
const OUT = path.resolve(__dirname, '../预览-登录页.html');
const html = fs.readFileSync(SRC, 'utf8');

const style = (html.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || '';
const start = html.indexOf('<div id="loginRoot"');
if (start < 0) throw new Error('未找到登录层节点，可能已被改动');
const end = html.indexOf('<div id="toasts">', start);
const loginHtml = html.slice(start, end > start ? end : start + 4000);

const out = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>PC 端登录页 · 预览</title>
<style>${style}
/* 预览用：把登录层强制显示，并加一条说明条 */
html,body{height:100%}
.login-wrap{display:flex !important;position:absolute !important}
.pv-bar{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:1000;
  background:rgba(22,35,58,.9);color:#fff;font-size:12px;padding:8px 16px;border-radius:20px;letter-spacing:.3px}
.pv-tip{position:fixed;right:16px;top:16px;z-index:1000;max-width:280px;background:#fff;border:1px solid #E6EDF6;
  border-radius:12px;padding:12px 14px;font-size:12px;color:#5A6779;line-height:1.8;box-shadow:0 10px 30px rgba(21,101,192,.12)}
.pv-tip b{color:#16233A}
</style>
</head>
<body>
<div class="pv-tip">
  <b>这是登录页静态预览</b><br />
  账号由管理员在「系统 → 用户与角色」注册<br />
  PC 端：手机号 + 密码<br />
  小程序：微信手机号一键登录（同一手机号）
</div>
${loginHtml}
<div class="pv-bar">换电站管理 · PC 端登录页（静态预览，输入无效）</div>
</body>
</html>`;

fs.writeFileSync(OUT, out);
console.log('已生成预览：' + OUT + '（' + Math.round(out.length / 1024) + ' KB）');
