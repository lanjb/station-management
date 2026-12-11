const api = require('../../services/api');
const auth = require('../../utils/auth');
const pageUtil = require('../../utils/page');
const C = require('../../utils/constants');

/* 2026-12-08：合作方账号的可见范围 = 所属主体 + 数据区域（含下级），与角色无关。
   差别只在写操作：管理员多一项管人能力。这里把共同范围抽出来，避免两套说法打架。 */
const PARTNER_VIEW = [
  '可见范围：所属主体 + 数据区域（上级区域含下级，下级看不到上级）',
  '区域未设 = 本主体全部区域；别家主体一律看不到',
  '初选上报（现场取点 + 三类照片）',
  '建设结果拍照上传（柜位 / 供电 / 现场）',
  '验收现场配合（拍照 / 整改复拍，不判定结论）',
  '月巡检打卡、工单接单与回单'
];

const ROLE_SCOPE = {
  partnerAdmin: PARTNER_VIEW.concat([
    '额外能力：新增 / 停用本主体人员，分配数据区域与参与站点',
    '不能跨主体建号；不能接收点位、判定规划与验收（我方专属）'
  ]),
  partner: PARTNER_VIEW.concat([
    '不能管人：新增 / 停用人员、重置密码仅合作方管理员可操作'
  ]),
  our: [
    '初选上报（9.21：含我方现场人员）',
    '本范围点位 / 站点 / 柜位只读',
    '工单处理进度只读',
    '不可在 PC 端之外判定验收 / 启用'
  ],
  tenant: [
    '本人所租柜位查询',
    '本人账单查询（按账期独立列示）',
    '柜体故障报修（进入派单流程）',
    '其他租户数据不可见'
  ]
};

Page({
  data: {
    user: {},
    params: [],
    roleScope: [],
    canManageTeam: false,
    showTeam: false,
    version: 'v1.0.0',
    link: { ok: false, title: '正在检测链路…', desc: '', error: '' }
  },

  onShow() {
    pageUtil.setTab(this, 4);
    const user = pageUtil.requireUser();
    if (!user) return;
    const params = C.PARAMS.map(p => ({
      key: p.key,
      name: p.name,
      unit: p.unit,
      valueText: p.value === null ? '待确认' : String(p.value),
      pending: p.value === null
    }));
    this.setData({
      user,
      params,
      roleScope: auth.isPartnerAdmin(user) ? ROLE_SCOPE.partnerAdmin : (ROLE_SCOPE[user.role] || []),
      canManageTeam: auth.isPartnerAdmin(user),
      showTeam: auth.isPartner(user)
    });
    this.renderLink();
    // 未连上统一库时进页面自动探一次，让用户一眼看出数据是否在同步
    if (api.linkState() !== 'online') this.doRefresh(user, false);
  },

  /** 把链路诊断结果映射成卡片文案 */
  renderLink() {
    const info = api.linkInfo();
    const ok = info.mode === 'online';
    this.setData({
      link: {
        ok,
        title: ok ? '已连接统一库 · 实时同步'
          : (info.mode === 'offline' ? '未连接统一库 · 本机缓存模式' : '正在检测链路…'),
        desc: ok ? '与 PC 端读写同一份数据'
          : (info.mode === 'offline' ? '当前读写暂存本机，恢复后点「刷新」回灌统一库' : ''),
        error: ok ? '' : (info.error || ''),
        // 域名未登记时给一键复制，长域名手打必错（2026-12-11 现场反馈后新增）
        showHost: !ok && !!info.error && info.error.indexOf('服务器域名未登记') >= 0,
        host: api.apiHost()
      }
    });
  },

  /** 复制后端域名：现场把它粘到微信后台的「服务器域名」里，避免手抄出错 */
  onCopyHost() {
    const host = api.apiHost();
    if (!host) return;
    wx.setClipboardData({
      data: host,
      success: () => pageUtil.toast('域名已复制，去小程序后台粘贴'),
      fail: () => pageUtil.toast('复制失败，请手动记录：' + host)
    });
  },

  doRefresh(user, toast) {
    api.refresh(user, true).then(linked => {
      this.renderLink();
      if (toast) {
        if (linked) pageUtil.success('已同步统一库');
        else pageUtil.toast('仍无法连接，已保留本机数据');
      }
    });
  },

  onSync() {
    const user = pageUtil.requireUser();
    if (!user) return;
    pageUtil.toast('正在同步…');
    this.doRefresh(user, true);
  },

  onTeam() {
    wx.navigateTo({ url: '/pages/team/team' });
  },

  /** 退出登录：清掉本机登录态，回到手机号登录页 */
  onLogout() {
    pageUtil.confirm('退出后需重新用微信手机号登录，是否继续？', '退出登录').then(ok => {
      if (!ok) return;
      api.logout();          // 清令牌 + 清本机回灌标记，避免换号后看到上一个账号的数据
      auth.clearSession();
      wx.reLaunch({ url: '/pages/login/login' });
    });
  },

  /**
   * 开发者选项：用内置演示账号的手机号换一次真实登录态（走服务端 /auth/wx-phone）。
   * 之所以不再直接 setSession：没有令牌就取不到数据，直接套身份只会看到空列表。
   * 仅用于验收各角色视角，上线前连同登录页入口一起删除。
   */
  onDevSwitch() {
    const users = auth.DEMO_USERS;
    wx.showActionSheet({
      itemList: users.map(u => u.name + '（' + u.roleLabel + '）').slice(0, 6),
      success: r => {
        const pick = users[r.tapIndex];
        if (!pick) return;
        if (!pick.phone) {
          wx.showToast({ title: '该演示账号未登记手机号', icon: 'none' });
          return;
        }
        wx.showLoading({ title: '演示登录中', mask: true });
        api.wxLogin({ phone: pick.phone }).then(res => {
          wx.hideLoading();
          if (!res || !res.ok) {
            wx.showToast({ title: (res && res.message) || '演示登录失败', icon: 'none', duration: 2200 });
            return;
          }
          const user = auth.fromServer(res.data.user);
          if (!user) return;
          auth.setSession(user);
          api.refresh(user, true).then(() => {
            wx.reLaunch({ url: user.role === 'tenant' ? '/pages/tenant/tenant' : '/pages/home/home' });
          });
        });
      },
      fail: () => {}
    });
  },

  onReset() {
    pageUtil.confirm('只清空本机缓存并重新同步，不影响 PC 端与统一库数据，是否继续？', '重置本机缓存').then(ok => {
      if (!ok) return;
      api.resetDemo().then(() => {
        api.refresh(this.data.user, true).then(linked => {
          this.renderLink();
          pageUtil.success(linked ? '已重新同步' : '已重置本机缓存');
        });
      });
    });
  },

  onAbout() {
    const info = api.linkInfo();
    wx.showModal({
      title: '关于',
      content: '换电站管理（小程序端）\n业务口径：《换电站管理-需求文档》v0.3.1\n覆盖功能：F-101～F-112\n数据来源：' + (info.mode === 'online' ? '统一库（与 PC 端同一数据库）' : '本机缓存（统一库不可达时降级）'),
      showCancel: false,
      confirmColor: '#1565C0'
    });
  }
});
