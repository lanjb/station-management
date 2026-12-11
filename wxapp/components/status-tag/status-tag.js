Component({
  options: { styleIsolation: 'apply-shared' },
  properties: {
    label: { type: String, value: '' },
    tone: { type: String, value: 'gray' },
    dot: { type: Boolean, value: false },
    size: { type: String, value: 'md' }
  }
});
