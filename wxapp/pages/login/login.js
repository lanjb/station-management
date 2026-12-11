const auth = require('../../utils/auth');
const store = require('../../utils/store');
const api = require('../../services/api');

const PHONE_RE = /^1[3-9]\d{9}$/;

Page({
  data: {
    loading: false,
    errMsg: '',
    tip: '',
    phone: '',
    canLogin: false,
    needPhone: false,      // 这个微信还没匹配账号：展开手机号输入
    showPhoneBtn: true,    // 手机号一键登录仅在「已认证非个人主体」的小程序可用
    wxConfigured: false,
    checking: true,        // 打开时正在后台试静默登录
    diag: '',              // 登录失败后的服务端诊断（免登录接口，直接说明为什么失败）
    diagTries: 0,
    diagAt: ''
  },

  onLoad() {
    store.init();
    // 已有登录态（且令牌还在）直接进；账号可能在 PC 端被停用，进入后第一次请求会被服务端拒绝并踢回本页
    const session = auth.getSession();
    if (session && api.getToken()) {
      /*
       * 「有会话」不等于「令牌有效」：令牌 7 天到期，过期后读接口会静默回落到本机缓存
       * （界面照常能翻），直到提交才报「登录已过期」；而本页又会因为「有会话」把人弹回首页，
       * 于是用户点回登录页也登不上，只剩一遍遍重试。
       * 启动时顺手续一次令牌，续到就换新的；续不到不打扰（真失效时请求层会再兜一次并重试）。
       */
      api.renewSession();
      this.redirect(session);
      return;
    }
    this.detect();
    // 打开就在后台试一次：已登录过的微信（openid 已记在账号上）根本看不到本页
    this.tryAuto();
  },

  /**
   * 探测服务端能力：没配 appid/secret 时（本地、云托管未配变量）自动展开手工输入，
   * 否则点按钮只会拿到一个换不到手机号的 code，现场会以为「坏了」。
   */
  detect() {
    api.authMethods().then(res => {
      if (!res || !res.ok) {
        this.setData({
          checking: false,
          wxConfigured: false,
          tip: '暂时连不上统一库：' + ((res && res.message) || '请检查网络与 request 合法域名')
        });
        this.showDiag();
        return;
      }
      const d = res.data || {};
      this.setData({
        checking: false,
        wxConfigured: !!d.wxConfigured,
        tip: d.wxConfigured ? '' : '当前环境未配置微信能力，可用上方手机号登录'
      });
    });
  },

  /**
   * 静默登录：wx.login 换 openid，服务端看这个微信有没有记在某个账号上。
   *   有 → 直接给令牌，不打扰用户
   *   没有 → needPhone，页面展开手机号输入（首次登录只需填一次）
   * auto=true 时不弹错误，只给一句提示 —— 打开页面就报红会让人以为坏了。
   */
  tryAuto(auto) {
    if (this.data.loading) return;
    this.setData({ loading: true, errMsg: '', diag: '' });
    api.openidLogin().then(res => {
      if (res && res.ok && res.data && res.data.token) {
        this.enter(res.data);
        return;
      }
      if (res && res.ok && res.needPhone) {
        this.setData({
          loading: false,
          checking: false,
          needPhone: true,
          tip: (res.data && res.data.hint) || '这个微信还没登录过：输入手机号完成首次登录'
        });
        return;
      }
      const msg = (res && res.message) || '登录失败，请稍后重试';
      if (auto) {
        this.setData({ loading: false, checking: false, tip: '自动登录未成功，请用手机号登录：' + msg });
      } else {
        this.setData({ loading: false, checking: false, errMsg: msg });
        this.showDiag();
      }
    });
  },

  /** 主按钮 / 「直接进入」：走一次微信静默登录（已绑定的微信不必再填手机号） */
  onWxLogin() {
    this.tryAuto(false);
  },

  /**
   * 登录失败后自动拉服务端诊断。
   *
   * 真机上「登录失败，请检查网络」既可能是域名没登记（请求根本没发出去），
   * 也可能是微信拒了 code（40029/40163）。服务端 /auth/diag 会把这两种情况分开说清楚，
   * 现场不用连开发者工具也能定位。
   */
  showDiag() {
    api.authDiag().then(r => {
      if (!r || !r.ok) {
        // 失败原因由 api.explainFail 翻译好了（域名未登记 / 超时 / 证书），
        // 这里不再追加「若提示 url not in domain list…」，否则同一件事说两遍。
        this.setData({
          diag: '连不上诊断接口：' + ((r && r.message) || api.lastLinkError() || '网络不可达'),
          diagTries: 0,
          diagAt: ''
        });
        return;
      }
      const d = r.data || {};
      this.setData({
        diag: d.hint || '',
        diagTries: d.tries || 0,
        diagAt: d.serverTime || ''
      });
    });
  },

  onCopyDiag() {
    const txt = [
      '登录诊断',
      '时间：' + (this.data.diagAt || ''),
      '服务端：' + (this.data.diag || ''),
      '已收到微信登录请求：' + this.data.diagTries + ' 次',
      '本机链路：' + (api.lastLinkError() || '无'),
      '报错：' + (this.data.errMsg || '')
    ].join('\n');
    wx.setClipboardData({
      data: txt,
      success: () => wx.showToast({ title: '诊断信息已复制', icon: 'none' }),
      fail: () => {}
    });
  },

  /**
   * 微信手机号授权回调：拿到 code 交给服务端换手机号（客户端拿不到真实号码，也无法伪造）。
   * 未认证的小程序会直接报 errno 102 —— 这里翻译成人话，并把用户引到手机号登录。
   */
  onGetPhone(e) {
    const d = (e && e.detail) || {};
    if (d.code) {
      this.doLogin({ code: d.code });
      return;
    }
    const msg = String(d.errMsg || '');
    const denied = /deny|cancel/i.test(msg);

    if (!denied && (d.errno === 102 || /no permission/i.test(msg))) {
      this.setData({
        errMsg: '',
        tip: '微信未向本小程序开放「手机号快速验证」（errno 102）：该能力要求小程序为非个人主体且已认证。请用上方手机号登录。'
      });
      return;
    }

    this.setData({
      errMsg: denied ? '已取消微信手机号授权' : '未取得手机号：' + (msg || '当前微信版本不支持'),
      tip: '可重新点击授权，或用上方手机号登录'
    });
  },

  onPhone(e) {
    const phone = String(e.detail.value || '').replace(/\D/g, '').slice(0, 11);
    this.setData({ phone: phone, errMsg: '', canLogin: PHONE_RE.test(phone) });
  },

  /** 手机号登录：与库里账号的手机号匹配上即登录，并把这个微信记在账号上 */
  onManualLogin() {
    const phone = this.data.phone;
    if (!PHONE_RE.test(phone)) {
      this.setData({ errMsg: '请输入 11 位手机号' });
      return;
    }
    this.doLogin({ phone: phone });
  },

  /**
   * 两条通道各自走对接口：
   *   { code }（微信手机号授权）→ /auth/wx-phone，服务端向微信换号再匹配账号
   *   { phone }（手填手机号）    → /auth/wx-openid，服务端按手机号匹配并记下这个微信
   * 混用会「拿到 code 却按 openid 送」，表现为一直要手机号——所以这里按 payload 分流。
   */
  doLogin(payload) {
    if (this.data.loading) return;
    this.setData({ loading: true, errMsg: '', diag: '' });
    const viaPhoneCode = !!(payload && payload.code);
    const p = viaPhoneCode ? api.wxLogin(payload) : api.openidLogin(payload);
    p.then(res => {
      if (res && res.ok && res.data && res.data.token) {
        this.enter(res.data);
        return;
      }
      if (res && res.ok && res.needPhone) {
        // 服务端仍要手机号：说明这次没带上（或格式被拒），让用户重填
        this.setData({
          loading: false, needPhone: true,
          errMsg: '请输入管理员为你开通的手机号',
          tip: (res.data && res.data.hint) || ''
        });
        return;
      }
      this.setData({
        loading: false,
        needPhone: true,
        errMsg: (res && res.message) || '登录失败，请稍后重试'
      });
    });
  },

  /** 登录成功：落身份 → 拉统一库 → 进页面 */
  enter(data) {
    const d = data || {};
    const user = auth.fromServer(d.user);
    if (!user) {
      this.setData({ loading: false, errMsg: '登录返回的身份不完整，请联系管理员检查账号角色与所属主体' });
      return;
    }
    auth.setSession(user);
    this.setData({ loading: false, needPhone: false });
    // 登录即拉统一库：先拿到数据再进页面，避免进去后每页各拉一次
    api.refresh(user, true).then(() => {
      wx.showToast({ title: '已登录 ' + user.name, icon: 'none', duration: 900 });
      setTimeout(() => this.redirect(user), 300);
    });
  },

  redirect(user) {
    if (user.role === 'tenant') {
      wx.reLaunch({ url: '/pages/tenant/tenant' });
      return;
    }
    wx.switchTab({ url: '/pages/home/home' });
  },

  /** 开发者选项：不走服务端，直接套用内置演示身份（上线前删除本入口） */
  onDevMode() {
    const names = auth.DEMO_USERS.map(u => u.name + '（' + u.roleLabel + '）');
    wx.showActionSheet({
      itemList: names.slice(0, 6),
      success: r => {
        const user = auth.DEMO_USERS[r.tapIndex];
        if (!user) return;
        auth.setSession(user);
        wx.showToast({ title: '演示身份：' + user.name, icon: 'none', duration: 900 });
        setTimeout(() => this.redirect(user), 300);
      },
      fail: () => {}
    });
  },

  onPrivacy() {
    wx.showModal({
      title: '定位与相机使用说明',
      content: '现场取点会调用微信定位能力获取点位坐标；拍照会调用相机或相册。上述信息仅用于点位初选上报与建设/巡检资料留存，不会用于其他用途。',
      showCancel: false,
      confirmText: '我知道了',
      confirmColor: '#1565C0'
    });
  }
});
