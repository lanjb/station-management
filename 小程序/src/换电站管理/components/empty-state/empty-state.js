Component({
  options: { styleIsolation: 'apply-shared' },
  properties: {
    title: { type: String, value: '暂无数据' },
    desc: { type: String, value: '' },
    actionText: { type: String, value: '' },
    glyph: { type: String, value: '—' }
  },
  methods: {
    onAction() {
      this.triggerEvent('action');
    }
  }
});
