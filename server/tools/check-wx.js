'use strict';
/**
 * 微信手机号登录能力自检
 * 运行：node tools/check-wx.js
 *
 * 排查顺序：配置在不在 → 能不能取到 access_token → 换手机号接口通不通。
 * 最后一步故意用一个假 code 去调微信：微信返回 40029 invalid code 属正常，
 * 说明「服务端 → 微信 → 换手机号接口」这段是通的；返回其他错误则按其说明处理。
 */
const WX = require('../lib/wx');

function mask(s) {
  const v = String(s || '');
  return v.length <= 8 ? v : v.slice(0, 4) + '****' + v.slice(-4);
}

async function trialToken(c) {
  const r = await fetch('https://api.weixin.qq.com/cgi-bin/stable_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ grant_type: 'client_credential', appid: c.appid, secret: c.secret, force_refresh: false })
  }).then(x => x.json());
  if (r.access_token) return { token: r.access_token };
  return { error: (r.errcode ? r.errcode + ' ' : '') + (r.errmsg || '未知错误') };
}

(async () => {
  let bad = 0;

  const c = WX.conf();
  if (!c) {
    console.log('✗ 未配置：请设环境变量 WX_APPID / WX_SECRET，或写 server/data/wx.json');
    process.exit(1);
  }
  const src = String(process.env.WX_SECRET || '').trim() ? '环境变量' : 'server/data/wx.json';
  console.log('✓ 已配置  appid=' + c.appid + '  secret=' + mask(c.secret) + '  来源=' + src);

  try {
    const t = await trialToken(c);
    if (t.token) console.log('✓ access_token 可获取（' + mask(t.token) + '）');
    else {
      bad++;
      console.log('✗ access_token 获取失败：' + t.error);
      console.log('  常见原因：secret 填错、该 appid 未开通小程序、被 IP 白名单限制');
    }
  } catch (e) {
    bad++;
    console.log('✗ 无法连接微信服务器：' + e.message);
  }

  try {
    await WX.phoneByCode('fake-code-for-probe');
    bad++;
    console.log('✗ 假 code 竟然换到了手机号，请检查 phoneByCode 实现');
  } catch (e) {
    if (/invalid code/i.test(e.message)) {
      console.log('✓ 换手机号接口连通（假 code 被微信按预期拒绝）');
    } else {
      bad++;
      console.log('✗ 换手机号接口异常：' + e.message);
    }
  }

  console.log(bad === 0
    ? '\n结论：服务端侧已就绪，小程序点击「微信手机号一键登录」即可换到手机号。'
    : '\n结论：存在 ' + bad + ' 处问题，按上面提示处理后重试。');
  process.exit(bad === 0 ? 0 : 1);
})();
