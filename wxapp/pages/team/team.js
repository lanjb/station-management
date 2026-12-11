const api = require('../../services/api');
const auth = require('../../utils/auth');
const pageUtil = require('../../utils/page');

const TITLES = ['负责人', '选址员', '施工员', '维保员', '对账员'];

Page({
  data: {
    user: {},
    partner: null,
    staff: [],
    activeCount: 0,
    stations: [],
    // 数据区域候选：本主体可见区域（管辖 + 下级），带层级缩进
    counties: [],
    loading: true,
    err: '',
    formOpen: false,
    saving: false,
    // 增删改人员仍是管理员专属；名单本身对合作方全员可见（2026-12-08 范围只跟主体）
    canManage: false,
    form: { name: '', phone: '', title: '选址员', countyIds: [], stationIds: [] },
    titles: TITLES
  },

  onShow() {
    const user = pageUtil.requireUser();
    if (!user) return;
    // 名单可见性与数据范围一致：合作方三种角色都能看本主体人员；
    // 新增/停用/重置密码等写操作仍按 isPartnerAdmin 判断（页面隐藏 + 服务端 403 双保险）
    if (!auth.isPartner(user)) {
      wx.redirectTo({ url: '/pages/forbidden/forbidden' });
      return;
    }
    this.setData({ user, canManage: auth.isPartnerAdmin(user) });
    this.load(user);
  },

  load(user) {
    this.setData({ loading: true });
    const partnerId = (user.scope && user.scope.partnerId) || '';
    if (!partnerId) {
      this.setData({ loading: false, err: '当前账号未绑定合作方主体，无法管理人员' });
      return;
    }
    Promise.all([
      api.partnerDetail(user, partnerId),
      api.listStations(user, '')
    ]).then(res => {
      const pd = res[0];
      const st = res[1];
      if (!pd.ok) {
        this.setData({ loading: false, err: pd.message || '需要连接统一库才能管理人员' });
        return;
      }
      const d = pd.data || {};
      const stations = d.stations || (st.ok ? st.data : []);
      // 区域选项按层级排序：父在前、子在后，前端只做缩进，归属与可见性判定在服务端
      const counties = (d.counties || []).map(c => Object.assign({}, c, {
        label: this.regionLabel(c, d.counties || [])
      })).sort((a, b) => a.level - b.level || String(a.id).localeCompare(String(b.id)));
      const list = (d.staff || []).map(u => Object.assign({}, u, {
        scopeText: this.scopeText(u, stations),
        regionText: this.regionText(u, counties)
      }));
      this.setData({
        loading: false,
        err: '',
        partner: d.partner || null,
        staff: list,
        activeCount: list.filter(u => u.status !== '停用').length,
        stations: stations,
        counties: counties
      });
    });
  },

  /** 参与站点文案：为空 = 全部站点；只影响派单，不影响可见范围 */
  scopeText(u, stations) {
    const ids = u.stationIds || [];
    if (!ids.length) return '全部站点';
    const names = ids.map(id => {
      const s = (stations || []).filter(x => x.id === id)[0];
      return s ? s.name : id;
    });
    return names.length > 2
      ? names.slice(0, 2).join('、') + ' 等 ' + names.length + ' 站'
      : names.join('、');
  },

  /** 区域层级：顶级为 1，用来给下拉/标签做缩进 */
  regionLevel(c, all) {
    let level = 1;
    let cur = c;
    const seen = {};
    while (cur && cur.parentId && !seen[cur.id] && level < 12) {
      seen[cur.id] = true;
      cur = (all || []).filter(x => x.id === cur.parentId)[0];
      if (cur) level++;
    }
    return level;
  },

  regionLabel(c, all) {
    const lv = this.regionLevel(c, all);
    return (lv > 1 ? new Array(lv).join('　') + '└ ' : '') + c.name;
  },

  /** 数据区域文案：空 = 本主体全部区域；上级区域自动含下级 */
  regionText(u, counties) {
    const ids = u.countyIds || [];
    if (!ids.length) return '全部区域';
    return ids.map(id => {
      const c = (counties || []).filter(x => x.id === id)[0];
      return c ? c.name : id;
    }).join('、');
  },

  onToggleForm() {
    this.setData({ formOpen: !this.data.formOpen, err: '' });
  },

  onInput(e) {
    const k = e.currentTarget.dataset.k;
    const form = Object.assign({}, this.data.form);
    form[k] = e.detail.value;
    this.setData({ form: form });
  },

  onPickTitle(e) {
    const form = Object.assign({}, this.data.form);
    form.title = this.data.titles[Number(e.detail.value)];
    this.setData({ form: form });
  },

  onToggleStation(e) {
    const id = e.currentTarget.dataset.id;
    const form = Object.assign({}, this.data.form);
    const ids = (form.stationIds || []).slice();
    const i = ids.indexOf(id);
    if (i > -1) ids.splice(i, 1); else ids.push(id);
    form.stationIds = ids;
    this.setData({ form: form });
  },

  onToggleCounty(e) {
    const id = e.currentTarget.dataset.id;
    const form = Object.assign({}, this.data.form);
    const ids = (form.countyIds || []).slice();
    const i = ids.indexOf(id);
    if (i > -1) ids.splice(i, 1); else ids.push(id);
    form.countyIds = ids;
    this.setData({ form: form });
  },

  onSubmit() {
    if (this.data.saving) return;
    const f = this.data.form;
    if (!f.name || !f.name.trim()) { pageUtil.toast('请填写姓名'); return; }
    if (!/^\d{6,}$/.test(String(f.phone || '').replace(/\D/g, ''))) { pageUtil.toast('请填写有效手机号'); return; }
    const user = this.data.user;
    const partnerId = this.data.partner ? this.data.partner.id : user.scope.partnerId;
    this.setData({ saving: true });
    api.createStaff(user, partnerId, {
      name: f.name.trim(),
      phone: f.phone.trim(),
      title: f.title,
      countyIds: f.countyIds || [],
      stationIds: f.stationIds || []
    }).then(res => {
      this.setData({ saving: false });
      if (!res.ok) {
        this.setData({ err: res.message || '新增失败' });
        return;
      }
      pageUtil.success('已开通 ' + f.name);
      this.setData({
        formOpen: false,
        form: { name: '', phone: '', title: '选址员', countyIds: [], stationIds: [] }
      });
      this.load(user);
    });
  },

  onToggleStatus(e) {
    const id = e.currentTarget.dataset.id;
    const cur = e.currentTarget.dataset.status;
    const name = e.currentTarget.dataset.name;
    const to = cur === '停用' ? '启用' : '停用';
    wx.showModal({
      title: to + '账号',
      content: '将把「' + name + '」设为' + to + (to === '停用' ? '，停用后不能登录，记录保留。' : '。'),
      confirmText: to === '停用' ? '停用' : '启用',
      confirmColor: to === '停用' ? '#C62828' : '#1565C0',
      success: r => {
        if (!r.confirm) return;
        api.setStaffStatus(this.data.user, id, to).then(res => {
          if (!res.ok) { pageUtil.toast(res.message || '操作失败'); return; }
          pageUtil.success('已' + to);
          this.load(this.data.user);
        });
      }
    });
  }
});
