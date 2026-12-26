const config = require('../../config.js');
const data = require('../../utils/data.js');
const geo = require('../../utils/geo.js');
const {
  ARKNIGHTS_LEVEL_OPTIONS,
  PRODUCT_TYPE_OPTIONS,
  SOURCE_TYPE_OPTIONS,
} = require('../../utils/constants.js');

const TYPE_OPTIONS = [
  { value: 'new-store', label: '新增门店', template: 'new-store.yml' },
  { value: 'update', label: '门店信息修正', template: 'update-store.yml' },
  { value: 'observation', label: '商品/盒号目击记录', template: 'observation.yml' },
  { value: 'closure', label: '闭店反馈', template: 'closure-move.yml' },
  { value: 'move', label: '搬迁反馈', template: 'closure-move.yml' },
];

const PRECISION_OPTIONS = [
  { value: 'mall', label: '商场/建筑位置' },
  { value: 'store', label: '门店位置' },
  { value: 'area', label: '大致区域' },
];

function makeRequestId() {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

Page({
  data: {
    typeOptions: TYPE_OPTIONS,
    typeIndex: 0,
    typeLabel: TYPE_OPTIONS[0].label,
    precisionOptions: PRECISION_OPTIONS,
    precisionIndex: 0,
    precisionLabel: PRECISION_OPTIONS[0].label,
    arknightsOptions: ARKNIGHTS_LEVEL_OPTIONS,
    arknightsIndex: 0,
    arknightsLabel: ARKNIGHTS_LEVEL_OPTIONS[0].label,
    productOptions: PRODUCT_TYPE_OPTIONS.map((o) => ({ ...o, checked: o.value === 'official_goods' })),
    sourceTypeOptions: SOURCE_TYPE_OPTIONS,
    sourceTypeIndex: 0,
    sourceTypeLabel: SOURCE_TYPE_OPTIONS[0].label,
    cloudConfigured: Boolean(config.cloudEnv),
    submitting: false,
    errors: [],
    today: geo.todayString(),
    form: {
      type: 'new-store',
      city: 'shanghai',
      store_id: '',
      name: '',
      mall: '',
      floor: '',
      address: '',
      latitude: '',
      longitude: '',
      coordinate_precision: 'mall',
      arknights_level: 'some',
      product_types: ['official_goods'],
      box_nos: '',
      visited_at: geo.todayString(),
      source_url: '',
      source_type: 'web_note',
      notes: '',
      privacy_ack: false,
      requestId: makeRequestId(),
    },
  },

  onLoad(options) {
    const type = (options && options.type) || 'new-store';
    const typeIndex = Math.max(0, TYPE_OPTIONS.findIndex((o) => o.value === type));
    const form = { ...this.data.form };
    form.type = TYPE_OPTIONS[typeIndex].value;
    form.requestId = makeRequestId();
    if (options && options.storeId) form.store_id = decodeURIComponent(options.storeId);
    if (options && options.storeName) form.name = decodeURIComponent(options.storeName);
    this.setData({ typeIndex, typeLabel: TYPE_OPTIONS[typeIndex].label, form }, () => {
      if (form.store_id) this.prefillStore(form.store_id);
    });
  },

  async prefillStore(storeId) {
    try {
      const result = await data.getStoreDetail(storeId);
      if (!result || !result.detail) return;
      const s = result.detail;
      const form = { ...this.data.form };
      if (form.type === 'new-store') return;
      form.name = form.name || s.name;
      form.mall = s.mall || '';
      form.floor = s.floor || '';
      form.address = s.address || '';
      form.latitude = String(s.latitude);
      form.longitude = String(s.longitude);
      form.coordinate_precision = s.coordinate_precision || 'mall';
      form.arknights_level = s.arknights_level || 'unknown';
      form.product_types = s.product_types || [];
      this.syncPickers(form);
      this.setData({ form });
    } catch (err) {
      // 预填失败不阻断手动填写
    }
  },

  syncPickers(form) {
    const precisionIndex = Math.max(
      0,
      PRECISION_OPTIONS.findIndex((o) => o.value === form.coordinate_precision)
    );
    const arknightsIndex = Math.max(
      0,
      ARKNIGHTS_LEVEL_OPTIONS.findIndex((o) => o.value === form.arknights_level)
    );
    const sourceTypeIndex = Math.max(
      0,
      SOURCE_TYPE_OPTIONS.findIndex((o) => o.value === form.source_type)
    );
    const productOptions = PRODUCT_TYPE_OPTIONS.map((o) => ({
      ...o,
      checked: (form.product_types || []).includes(o.value),
    }));
    this.setData({
      precisionIndex,
      precisionLabel: PRECISION_OPTIONS[precisionIndex].label,
      arknightsIndex,
      arknightsLabel: ARKNIGHTS_LEVEL_OPTIONS[arknightsIndex].label,
      sourceTypeIndex,
      sourceTypeLabel: SOURCE_TYPE_OPTIONS[sourceTypeIndex].label,
      productOptions,
    });
  },

  onTypeChange(e) {
    const index = Number(e.detail.value);
    const option = TYPE_OPTIONS[index] || TYPE_OPTIONS[0];
    const form = { ...this.data.form, type: option.value };
    this.setData({ typeIndex: index, typeLabel: option.label, form });
  },

  onPrecisionChange(e) {
    const index = Number(e.detail.value);
    const option = PRECISION_OPTIONS[index] || PRECISION_OPTIONS[0];
    this.setData({
      precisionIndex: index,
      precisionLabel: option.label,
      form: { ...this.data.form, coordinate_precision: option.value },
    });
  },

  onArknightsChange(e) {
    const index = Number(e.detail.value);
    const option = ARKNIGHTS_LEVEL_OPTIONS[index] || ARKNIGHTS_LEVEL_OPTIONS[0];
    this.setData({
      arknightsIndex: index,
      arknightsLabel: option.label,
      form: { ...this.data.form, arknights_level: option.value },
    });
  },

  onSourceTypeChange(e) {
    const index = Number(e.detail.value);
    const option = SOURCE_TYPE_OPTIONS[index] || SOURCE_TYPE_OPTIONS[0];
    this.setData({
      sourceTypeIndex: index,
      sourceTypeLabel: option.label,
      form: { ...this.data.form, source_type: option.value },
    });
  },

  onProductsChange(e) {
    const values = e.detail.value || [];
    const productOptions = PRODUCT_TYPE_OPTIONS.map((o) => ({
      ...o,
      checked: values.includes(o.value),
    }));
    this.setData({ productOptions, form: { ...this.data.form, product_types: values } });
  },

  onPrivacyChange(e) {
    const values = e.detail.value || [];
    this.setData({ form: { ...this.data.form, privacy_ack: values.length > 0 } });
  },

  onFieldInput(e) {
    const field = e.currentTarget.dataset.field;
    if (!field) return;
    this.setData({ ['form.' + field]: e.detail.value, errors: [] });
  },

  buildIssueMarkdown() {
    const f = this.data.form;
    const lines = [];
    const add = (heading, value) => {
      if (value !== undefined && value !== null && value !== '') {
        lines.push('### ' + heading, String(value), '');
      }
    };
    const optionLabel = (options, value, fallback) => {
      const found = options.find((o) => o.value === value);
      return found ? found.label : fallback || value;
    };
    if (f.type === 'closure' || f.type === 'move') {
      add('反馈类型', f.type === 'move' ? '搬迁' : '闭店');
    }
    add('关联门店ID（可选）', f.store_id);
    add('门店名称', f.name);
    if (f.type === 'new-store' || f.type === 'update') {
      add('商场或建筑', f.mall);
      add('楼层', f.floor);
    }
    if (f.type === 'move') {
      add('新商场或建筑', f.mall);
      add('新楼层', f.floor);
      add('新地址', f.address);
      add('新纬度', f.latitude);
      add('新经度', f.longitude);
    } else if (f.type !== 'closure') {
      add('地址', f.address);
      add('纬度', f.latitude);
      add('经度', f.longitude);
    }
    if (f.coordinate_precision) {
      add('坐标精度', optionLabel(PRECISION_OPTIONS, f.coordinate_precision));
    }
    if (f.arknights_level) {
      add('方舟相关度', optionLabel(ARKNIGHTS_LEVEL_OPTIONS, f.arknights_level));
    }
    if (f.product_types && f.product_types.length) {
      add(
        '商品类型',
        f.product_types
          .map((p) => '- [x] ' + optionLabel(PRODUCT_TYPE_OPTIONS, p))
          .join('\n')
      );
    }
    if (f.box_nos) add('盒号（可选）', f.box_nos);
    add('探访日期', f.visited_at);
    add('公开来源链接', f.source_url);
    add('来源类型', optionLabel(SOURCE_TYPE_OPTIONS, f.source_type));
    add('补充说明（可选）', f.notes);
    lines.push(
      '### 隐私确认',
      '- [x] 我确认不包含手机号、微信号、OpenID、精确当前位置等隐私信息，且来源为公开链接',
      ''
    );
    return lines.join('\n');
  },

  chooseLocation() {
    wx.chooseLocation({
      success: (res) => {
        const form = {
          ...this.data.form,
          address: res.address || this.data.form.address,
          latitude: String(res.latitude),
          longitude: String(res.longitude),
          coordinate_precision: 'store',
        };
        this.setData({ form, precisionIndex: 1, precisionLabel: '门店位置' });
      },
      fail: () => {
        wx.showToast({ title: '未选择位置，可手动填写经纬度', icon: 'none' });
      },
    });
  },

  validate() {
    const f = this.data.form;
    const errors = [];
    const needStore = ['update', 'observation', 'closure', 'move'].includes(f.type);
    if (needStore && !f.store_id && !f.name) errors.push('请填写关联门店ID或门店名称');
    if (f.type === 'new-store') {
      if (!f.name) errors.push('请填写门店名称');
      if (!f.address) errors.push('请填写地址');
      if (!f.latitude || !f.longitude) errors.push('请填写纬度/经度');
      if (!f.arknights_level) errors.push('请选择方舟相关度');
    }
    if (['new-store', 'update', 'observation'].includes(f.type) && (!f.product_types || f.product_types.length === 0)) {
      errors.push('请至少选择一种商品类型');
    }
    if (f.type === 'move') {
      if (!f.address) errors.push('搬迁请填写新地址');
      if (!f.latitude || !f.longitude) errors.push('搬迁请填写新经纬度');
    }
    const lat = Number(f.latitude);
    const lng = Number(f.longitude);
    if (f.latitude !== '' && (!Number.isFinite(lat) || lat < -90 || lat > 90)) errors.push('纬度格式不正确');
    if (f.longitude !== '' && (!Number.isFinite(lng) || lng < -180 || lng > 180)) errors.push('经度格式不正确');
    if (!f.visited_at || !/^\d{4}-\d{2}-\d{2}$/.test(f.visited_at)) errors.push('探访日期格式应为 YYYY-MM-DD');
    if (!f.source_url || !/^https?:\/\//i.test(f.source_url)) errors.push('请填写 http/https 开头的公开来源链接');
    if (!f.privacy_ack) errors.push('请勾选隐私确认');
    return errors;
  },

  async submit() {
    if (this.data.submitting) return;
    const errors = this.validate();
    if (errors.length > 0) {
      this.setData({ errors });
      wx.showModal({ title: '还需要补充', content: errors.join('\n'), showCancel: false });
      return;
    }
    const f = this.data.form;
    const payload = {
      type: f.type,
      city: f.city,
      store_id: f.store_id || undefined,
      name: f.name,
      mall: f.mall || undefined,
      floor: f.floor || undefined,
      address: f.address || undefined,
      latitude: f.latitude === '' ? undefined : Number(f.latitude),
      longitude: f.longitude === '' ? undefined : Number(f.longitude),
      coordinate_precision: f.coordinate_precision,
      arknights_level: f.arknights_level,
      product_types: f.product_types,
      box_nos: String(f.box_nos || '')
        .split(/[,，、\s]+/)
        .map((s) => s.trim())
        .filter(Boolean),
      visited_at: f.visited_at,
      source_url: f.source_url,
      source_type: f.source_type,
      notes: f.notes || undefined,
      privacy_ack: f.privacy_ack,
      requestId: f.requestId,
    };

    if (!this.data.cloudConfigured) {
      const option = TYPE_OPTIONS.find((o) => o.value === f.type) || TYPE_OPTIONS[0];
      const url =
        config.repoUrl + '/issues/new?template=' + encodeURIComponent(option.template);
      wx.showModal({
        title: '投稿云函数尚未配置',
        content:
          '当前版本尚未配置微信云开发环境。可先复制 GitHub Issue Form 链接，在浏览器中提交同样的结构化线索。',
        confirmText: '复制链接',
        cancelText: '取消',
        success: (res) => {
          if (res.confirm) this.copyMarkdown();
        },
      });
      return;
    }

    this.setData({ submitting: true });
    try {
      if (!wx.cloud) throw new Error('当前基础库不支持云开发');
      wx.cloud.init({ env: config.cloudEnv, traceUser: false });
      const res = await wx.cloud.callFunction({
        name: 'submitStoreIssue',
        data: payload,
      });
      const result = (res && res.result) || {};
      if (!result.ok) {
        throw new Error(result.message || '提交失败');
      }
      wx.showModal({
        title: '提交成功',
        content: result.issue_number
          ? '线索已进入社区协作台（Issue #' + result.issue_number + '），将在自动检查后等待有权限的协作者顺手确认。'
          : '线索已进入社区协作台，将在自动检查后等待有权限的协作者顺手确认。',
        showCancel: false,
      });
      this.setData({
        submitting: false,
        errors: [],
        form: {
          ...this.data.form,
          store_id: '',
          name: '',
          mall: '',
          floor: '',
          address: '',
          latitude: '',
          longitude: '',
          box_nos: '',
          source_url: '',
          notes: '',
          privacy_ack: false,
          requestId: makeRequestId(),
        },
      });
    } catch (err) {
      this.setData({ submitting: false });
      wx.showModal({
        title: '提交失败',
        content: (err && err.message) || '请稍后重试；也可以改用 GitHub Issue Form 提交。',
        showCancel: false,
      });
    }
  },

  copyIssueLink() {
    const option = TYPE_OPTIONS[this.data.typeIndex] || TYPE_OPTIONS[0];
    const url = config.repoUrl + '/issues/new?template=' + encodeURIComponent(option.template);
    wx.setClipboardData({ data: url });
  },

  copyMarkdown() {
    const option = TYPE_OPTIONS[this.data.typeIndex] || TYPE_OPTIONS[0];
    const url = config.repoUrl + '/issues/new?template=' + encodeURIComponent(option.template);
    const markdown = this.buildIssueMarkdown();
    wx.setClipboardData({ data: url + '\n\n' + markdown });
  },
});
