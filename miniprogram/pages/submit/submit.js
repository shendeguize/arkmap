const config = require('../../config.js');
const data = require('../../utils/data.js');
const geo = require('../../utils/geo.js');
const session = require('../../utils/submission-session.js');
const {
  ARKNIGHTS_LEVEL_OPTIONS,
  PRODUCT_TYPE_OPTIONS,
  SOURCE_TYPE_OPTIONS,
} = require('../../utils/constants.js');

const TYPE_OPTIONS = [
  { value: 'new-store', label: '新增门店' },
  { value: 'update', label: '修正门店信息' },
  { value: 'observation', label: '补充目击' },
  { value: 'closure', label: '反馈闭店' },
  { value: 'move', label: '反馈搬迁' },
];

const MANUAL_STORE_LABEL = '找不到门店，手动填写完整店名';

const SUBMIT_TIMEOUT_MS = 15000;

const PRIVACY_PATTERNS = [
  { label: '手机号', re: /(^|[^0-9])1[3-9][0-9](?:[ -]?[0-9]{4}){2}(?![0-9])/ },
  { label: '身份证号', re: /(^|[^0-9])[0-9]{17}[0-9Xx](?![0-9])/ },
  {
    label: 'OpenID/wxid',
    // 允许普通链接中的 openid-guide 之类路径，但拦截疑似微信 OpenID/wxid 值。
    re: /(wxid[_-]|(?:^|[^A-Za-z0-9])openid(?:[\s:=：_-]+[A-Za-z0-9_-]{6,}|(?![A-Za-z0-9_-]))|(?:^|[^A-Za-z0-9])o[A-Za-z0-9_-]{27,})/i,
  },
  { label: 'URL凭据', re: /https?:\/\/[^/\s@]+@[^/\s]+/i },
  { label: '邮箱', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
];

function privacyFindings(text) {
  const out = [];
  if (typeof text !== 'string' || !text) return out;
  for (const item of PRIVACY_PATTERNS) {
    if (item.re.test(text) && !out.includes(item.label)) out.push(item.label);
  }
  return out;
}

const PRECISION_OPTIONS = [
  { value: 'mall', label: '商场/建筑' },
  { value: 'store', label: '门店' },
  { value: 'area', label: '大致区域' },
];

function publicFieldsFor(type) {
  const sourceFields = ['探访日期、公开来源链接、来源类型', '补充说明（如有）'];
  if (type === 'observation') {
    return [
      '投稿类型、关联门店',
      '关联门店的信息、定位坐标与定位精度',
      '方舟相关度、商品类型、盒号',
      ...sourceFields,
    ];
  }
  if (type === 'closure') {
    return ['投稿类型、关联门店', '坐标精度', '方舟相关度、商品类型、盒号', ...sourceFields];
  }
  if (type === 'move') {
    return [
      '投稿类型、关联门店',
      '新商场、新楼层、新地址',
      '方舟相关度、商品类型、盒号',
      ...sourceFields,
    ];
  }
  if (type === 'update') {
    return [
      '投稿类型、关联门店',
      '商场、楼层、地址',
      '定位坐标与定位精度',
      '方舟相关度、商品类型、盒号',
      ...sourceFields,
    ];
  }
  return [
    '投稿类型',
    '门店名称、商场、楼层、地址（无需填写坐标）',
    '方舟相关度、商品类型、盒号',
    ...sourceFields,
  ];
}

function blankStoreFields() {
  return {
    mall: '',
    floor: '',
    address: '',
    latitude: '',
    longitude: '',
    coordinate_precision: 'mall',
    arknights_level: 'some',
    product_types: ['official_goods'],
  };
}

function makeRequestId() {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

function payloadSignature(payload) {
  // 保持用户实际提交的字段顺序与文本语义；仅对无序数组（商品类型）按值排序以稳定签名。
  const UNORDERED_ARRAY_KEYS = { product_types: true };
  const normalized = {};
  Object.keys(payload || {})
    .filter((key) => key !== 'requestId' && payload[key] !== undefined)
    .forEach((key) => {
      const value = payload[key];
      if (Array.isArray(value)) {
        const items = value.slice();
        if (UNORDERED_ARRAY_KEYS[key]) items.sort();
        normalized[key] = items;
      } else {
        normalized[key] = value;
      }
    });
  return JSON.stringify(normalized);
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
    publicFields: publicFieldsFor('new-store'),
    storeOptions: [{ id: '', name: '', label: '请选择门店' }, { id: '', manual: true, label: MANUAL_STORE_LABEL }],
    storeIndex: 0,
    storeLabel: '请选择门店',
    manualStoreName: false,
    locationName: '',
    showRenameStore: false,
    submitting: false,
    pendingSubmission: null,
    sessionLocked: false,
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
    const today = geo.todayString();
    const previousToday = this.data.today;
    const type = (options && options.type) || 'new-store';
    const typeIndex = Math.max(0, TYPE_OPTIONS.findIndex((o) => o.value === type));
    const form = { ...this.data.form };
    form.type = TYPE_OPTIONS[typeIndex].value;
    form.requestId = makeRequestId();
    if (!form.visited_at || form.visited_at === previousToday) form.visited_at = today;
    if (options && options.storeId) form.store_id = decodeURIComponent(options.storeId);
    if (options && options.storeName) form.name = decodeURIComponent(options.storeName);
    let manualStoreName = Boolean(options && options.storeName && !options.storeId);
    this.submitRecord = null;
    this._submitSeq = 0;
    this.storeList = [];
    this.storesLoaded = false;
    this.storeLoading = false;
    this.entry = (options && options.entry) || 'submit';
    this.loadOptions = options || {};
    this._pageId = session.newPageId();
    this._sessionEpoch = session.getEpoch();
    this._unloaded = false;
    this._hidden = false;
    session.claimActivePage(this._pageId);
    const restored = this.currentSessionFor(form, manualStoreName, form.name);
    this._pendingSession = restored;
    if (restored) {
      Object.assign(form, restored.snapshot);
      form.requestId = restored.requestId;
      manualStoreName = Boolean(restored.manualStoreName);
    }
    this.syncPickers(form);
    this.setData(
      {
        typeIndex,
        typeLabel: TYPE_OPTIONS[typeIndex].label,
        today,
        form,
        publicFields: publicFieldsFor(form.type),
        manualStoreName,
        pendingSubmission: this.pendingView(restored),
        sessionLocked: this.isSessionLocked(restored),
      },
      () => {
        this.applyStoreOptions();
        if (restored) return;
        if (form.type !== 'new-store') {
          if (form.store_id) this.prefillStore(form.store_id, false);
          else this.loadStores();
        }
      }
    );
  },

  sessionKeyFor(form, manualStoreName, storeName) {
    const f = form || this.data.form || {};
    const manual =
      manualStoreName !== undefined ? Boolean(manualStoreName) : Boolean(this.data.manualStoreName);
    return session.makeSessionKey({
      entry: this.entry || 'submit',
      storeId: f.store_id || '',
      type: f.type || 'new-store',
      manualStoreName: manual,
      storeName: storeName !== undefined ? storeName : f.name,
    });
  },

  currentSessionFor(form, manualStoreName, storeName) {
    const key = this.sessionKeyFor(form, manualStoreName, storeName);
    const record = session.get(key, this._sessionNow());
    if (!record) return null;
    return record;
  },

  isSessionLocked(record) {
    return Boolean(record && (record.state === 'pending' || record.state === 'unknown'));
  },

  isPageActive(seq) {
    if (this._unloaded || this._hidden) return false;
    if (this._sessionEpoch !== session.getEpoch()) return false;
    if (!session.isActivePage(this._pageId)) return false;
    if (seq !== undefined && seq !== this._submitSeq) return false;
    return true;
  },

  syncSessionEpoch() {
    const epoch = session.getEpoch();
    if (this._sessionEpoch === epoch) return false;
    this._sessionEpoch = epoch;
    this._pendingSession = null;
    this.submitRecord = null;
    this._submitSeq = (this._submitSeq || 0) + 1;
    const resetForm = {
      ...this.data.form,
      ...blankStoreFields(),
      store_id: '',
      name: '',
      box_nos: '',
      visited_at: geo.todayString(),
      source_url: '',
      notes: '',
      privacy_ack: false,
      requestId: makeRequestId(),
    };
    this.setData(
      {
        submitting: false,
        errors: [],
        pendingSubmission: null,
        sessionLocked: false,
        locationName: '',
        showRenameStore: false,
        manualStoreName: false,
        form: resetForm,
      },
      () => {
        this.syncPickers(resetForm);
        this.applyStoreOptions();
      }
    );
    return true;
  },

  pendingView(record) {
    if (!record) return null;
    return {
      state: record.state,
      requestId: record.requestId,
      cooldown: Boolean(record.cooldownUntil > this._sessionNow()),
    };
  },

  refreshPending() {
    const record = this.currentSessionFor(this.data.form);
    this._pendingSession = record;
    const view = this.pendingView(record);
    const locked = this.isSessionLocked(record);
    const prev = this.data.pendingSubmission;
    if (JSON.stringify(prev) !== JSON.stringify(view) || this.data.sessionLocked !== locked) {
      this.setData({ pendingSubmission: view, sessionLocked: locked });
    }
    return record;
  },

  _sessionNow() {
    return Date.now();
  },

  onShow() {
    this._hidden = false;
    this.syncSessionEpoch();
    session.claimActivePage(this._pageId);
    const today = geo.todayString();
    if (today !== this.data.today) {
      const patch = { today };
      if (this.data.form && this.data.form.visited_at === this.data.today) {
        patch['form.visited_at'] = today;
      }
      this.setData(patch);
    }
    this.refreshPending();
    if (this.data.submitting && !this.currentSessionFor(this.data.form)) {
      this.setData({ submitting: false });
    }
    if (this.data.form && this.data.form.type !== 'new-store') this.loadStores();
  },

  onHide() {
    this._hidden = true;
    session.releaseActivePage(this._pageId);
  },

  onUnload() {
    this._unloaded = true;
    session.releaseActivePage(this._pageId);
  },

  async loadStores() {
    if (this.storesLoaded || this.storeLoading) return;
    this.storeLoading = true;
    try {
      const app = typeof getApp === 'function' ? getApp() : null;
      const city = (app && app.globalData && app.globalData.city) || config.defaultCity || 'shanghai';
      const result = await data.loadCityData(city);
      const raw = (result && result.cityPkg && result.cityPkg.stores) || [];
      this.storeList = raw
        .filter((s) => s && s.id && s.name)
        .map((s) => ({ id: s.id, name: s.name, label: s.name }));
    } catch (err) {
      this.storeList = [];
    } finally {
      this.storeLoading = false;
      this.storesLoaded = true;
      this.applyStoreOptions();
    }
  },

  applyStoreOptions() {
    const form = this.data.form || {};
    const selectedId = form.store_id || '';
    const selectedName = form.name || '';
    const options = [{ id: '', name: '', label: '请选择门店' }];
    let foundIndex = -1;
    (this.storeList || []).forEach((store) => {
      options.push(store);
      if (store.id === selectedId) foundIndex = options.length - 1;
    });
    if (selectedId && foundIndex === -1) {
      options.push({ id: selectedId, name: selectedName, label: selectedName || '已选门店' });
      foundIndex = options.length - 1;
    }
    options.push({ id: '', manual: true, label: MANUAL_STORE_LABEL });
    let storeIndex = foundIndex;
    if (storeIndex < 0) storeIndex = this.data.manualStoreName ? options.length - 1 : 0;
    this.setData({
      storeOptions: options,
      storeIndex,
      storeLabel: options[storeIndex].label,
    });
  },

  async prefillStore(storeId, overwrite) {
    if (this._pendingSession) return;
    try {
      const result = await data.getStoreDetail(storeId);
      if (!result || !result.detail) return;
      const s = result.detail;
      const form = { ...this.data.form };
      if (form.type === 'new-store') return;
      if (form.store_id !== storeId) return;
      form.name = overwrite ? s.name || form.name : form.name || s.name;
      form.mall = s.mall || '';
      form.floor = s.floor || '';
      form.address = s.address || '';
      form.latitude = s.latitude != null ? String(s.latitude) : '';
      form.longitude = s.longitude != null ? String(s.longitude) : '';
      form.coordinate_precision = s.coordinate_precision || 'mall';
      form.arknights_level = s.arknights_level || 'unknown';
      form.product_types = Array.isArray(s.product_types) ? s.product_types.slice() : [];
      this.syncPickers(form);
      this.setData({ form, locationName: s.name || '' }, () => {
        if (form.store_id) this.applyStoreOptions();
      });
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

  showLockedModal() {
    wx.showModal({
      title: '上次投稿结果未确认',
      content: '请先重试原投稿或选择“放弃并新建”，再切换投稿类型或门店。',
      showCancel: false,
    });
  },

  onTypeChange(e) {
    if (this.syncSessionEpoch()) return;
    if (this.isSessionLocked(this.currentSessionFor(this.data.form))) {
      this.showLockedModal();
      this.refreshPending();
      return;
    }
    const index = Number(e.detail.value);
    const option = TYPE_OPTIONS[index] || TYPE_OPTIONS[0];
    const prevType = this.data.form.type;
    const form = { ...this.data.form, type: option.value };
    let manualStoreName = this.data.manualStoreName;
    let locationName = this.data.locationName;
    if (prevType === 'new-store' && option.value !== 'new-store') {
      Object.assign(form, blankStoreFields(), { store_id: '', name: '' });
      manualStoreName = false;
      locationName = '';
    } else if (prevType !== 'new-store' && option.value === 'new-store') {
      Object.assign(form, blankStoreFields(), { store_id: '', name: '' });
      manualStoreName = false;
      locationName = '';
    }
    this.syncPickers(form);
    this.setData({
      typeIndex: index,
      typeLabel: option.label,
      form,
      publicFields: publicFieldsFor(option.value),
      manualStoreName,
      locationName,
      errors: [],
    });
    this.refreshPending();
    if (option.value !== 'new-store') this.loadStores();
  },

  onStoreChange(e) {
    if (this.syncSessionEpoch()) return;
    if (this.isSessionLocked(this.currentSessionFor(this.data.form))) {
      this.showLockedModal();
      this.refreshPending();
      return;
    }
    const index = Number(e.detail.value);
    const option = (this.data.storeOptions || [])[index];
    if (!option) return;
    if (option.manual || !option.id) {
      const form = { ...this.data.form, ...blankStoreFields(), store_id: '', name: '' };
      this.syncPickers(form);
      this.setData({
        storeIndex: index,
        storeLabel: option.label,
        manualStoreName: Boolean(option.manual),
        form,
        errors: [],
        locationName: '',
      });
      this.refreshPending();
      return;
    }
    const form = {
      ...this.data.form,
      ...blankStoreFields(),
      store_id: option.id,
      name: option.name,
    };
    this.syncPickers(form);
    this.setData(
      {
        storeIndex: index,
        storeLabel: option.label,
        manualStoreName: false,
        form,
        errors: [],
        locationName: '',
      },
      () => {
        this.prefillStore(option.id, true);
      }
    );
    this.refreshPending();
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

  onDateChange(e) {
    this.setData({ 'form.visited_at': e.detail.value, errors: [] });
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
    if (
      this.data.sessionLocked &&
      field === 'name' &&
      (this.data.manualStoreName || (this.data.form && this.data.form.type !== 'new-store'))
    ) {
      this.showLockedModal();
      return;
    }
    if (this.data.form.type === 'observation' && (field === 'mall' || field === 'floor')) return;
    const value = e.detail.value;
    const patch = { ['form.' + field]: value, errors: [] };
    this.setData(patch);
  },

  toggleRenameStore() {
    this.setData({ showRenameStore: !this.data.showRenameStore });
  },

  validate() {
    const f = this.data.form;
    const errors = [];
    const needStore = ['update', 'observation', 'closure', 'move'].includes(f.type);
    if (needStore && !f.store_id && !f.name) errors.push('请选择门店或填写包含分店名的完整店名');
    const trimmed = (value) => String(value || '').trim();
    if (f.type === 'new-store') {
      if (!trimmed(f.name)) errors.push('请填写门店名称');
      if (!trimmed(f.address)) errors.push('请填写地址');
      if (!f.arknights_level) errors.push('请选择方舟相关度');
    }
    if (['new-store', 'update', 'observation'].includes(f.type) && (!f.product_types || f.product_types.length === 0)) {
      errors.push('请至少选择一种商品类型');
    }
    if (f.type === 'move') {
      if (!trimmed(f.address)) errors.push('请填写新地址');
    }
    const latRaw = trimmed(f.latitude);
    const lngRaw = trimmed(f.longitude);
    const lat = Number(latRaw);
    const lng = Number(lngRaw);
    if (latRaw !== '' && (!Number.isFinite(lat) || lat < -90 || lat > 90)) errors.push('纬度格式不正确');
    if (lngRaw !== '' && (!Number.isFinite(lng) || lng < -180 || lng > 180)) errors.push('经度格式不正确');
    if (!f.visited_at || !/^\d{4}-\d{2}-\d{2}$/.test(f.visited_at)) errors.push('请选择探访日期');
    if (!trimmed(f.source_url) || !/^https?:\/\/[^\s]+$/i.test(trimmed(f.source_url))) {
      errors.push('请填写以 http:// 或 https:// 开头的公开链接');
    }
    const findings = [];
    for (const key of Object.keys(f)) {
      if (key === 'requestId' || key === 'product_types') continue;
      for (const item of privacyFindings(f[key])) {
        if (!findings.includes(item)) findings.push(item);
      }
    }
    if (findings.length > 0) {
      errors.push('内容疑似包含隐私信息（' + findings.join('、') + '），请删除后再提交');
    }
    if (!f.privacy_ack) errors.push('请勾选隐私确认');
    return errors;
  },

  buildFormSnapshot() {
    const f = this.data.form;
    const snapshot = {};
    for (const key of [
      'type',
      'city',
      'store_id',
      'name',
      'mall',
      'floor',
      'address',
      'latitude',
      'longitude',
      'coordinate_precision',
      'arknights_level',
      'product_types',
      'box_nos',
      'visited_at',
      'source_url',
      'source_type',
      'notes',
      'privacy_ack',
      'requestId',
    ]) {
      snapshot[key] = f[key];
    }
    return snapshot;
  },

  restoreFormSnapshot(snapshot) {
    if (!snapshot) return;
    const form = { ...this.data.form, ...snapshot };
    this.syncPickers(form);
    this.setData({ form, publicFields: publicFieldsFor(form.type) });
  },

  buildPayload(form, requestId) {
    const f = form;
    const text = (value) => String(value || '').trim();
    const allowsCoords = f.type !== 'new-store' && f.type !== 'move';
    const latRaw = allowsCoords ? text(f.latitude) : '';
    const lngRaw = allowsCoords ? text(f.longitude) : '';
    const hasCoords = latRaw !== '' && lngRaw !== '';
    return {
      type: f.type,
      city: f.city,
      store_id: text(f.store_id) || undefined,
      name: text(f.name),
      mall: f.type === 'observation' ? undefined : text(f.mall) || undefined,
      floor: f.type === 'observation' ? undefined : text(f.floor) || undefined,
      address: text(f.address) || undefined,
      latitude: hasCoords ? Number(latRaw) : undefined,
      longitude: hasCoords ? Number(lngRaw) : undefined,
      coordinate_precision:
        !allowsCoords || !hasCoords ? undefined : f.coordinate_precision,
      arknights_level: f.arknights_level,
      product_types: f.product_types,
      box_nos: String(f.box_nos || '')
        .split(/[,，、\s]+/)
        .map((s) => s.trim())
        .filter(Boolean),
      visited_at: f.visited_at,
      source_url: text(f.source_url),
      source_type: f.source_type,
      notes: text(f.notes) || undefined,
      privacy_ack: f.privacy_ack,
      requestId,
    };
  },

  async retrySession(record) {
    const currentPayload = this.buildPayload(this.data.form, record.requestId);
    const sameContent = payloadSignature(currentPayload) === record.signature;
    const payload = sameContent ? currentPayload : record.payload;
    const snapshot = sameContent ? this.buildFormSnapshot() : record.snapshot;
    snapshot.requestId = record.requestId;
    if (!sameContent) this.restoreFormSnapshot(snapshot);
    this.setData({ 'form.requestId': record.requestId });
    await this.sendSubmission(payload, snapshot, record, true);
  },

  async retryPending() {
    if (this.data.submitting) return;
    if (this.syncSessionEpoch()) return;
    const record = this.currentSessionFor(this.data.form);
    if (!record) {
      this.setData({ pendingSubmission: null });
      this._pendingSession = null;
      return;
    }
    if (record.cooldownUntil > this._sessionNow()) {
      wx.showModal({
        title: '请稍后重试',
        content: '上次投稿结果尚未确认，请稍等片刻再重试。',
        showCancel: false,
      });
      return;
    }
    const currentPayload = this.buildPayload(this.data.form, record.requestId);
    if (payloadSignature(currentPayload) !== record.signature) {
      wx.showModal({
        title: '上次投稿结果未确认',
        content: '你已修改投稿内容，请选择“放弃并新建”后再提交新内容。',
        showCancel: false,
      });
      return;
    }
    await this.retrySession(record);
  },

  async abandonPending() {
    if (this.data.submitting) return;
    if (this.syncSessionEpoch()) return;
    const record = this.currentSessionFor(this.data.form);
    if (record) session.clearIfCurrent(record.key, record.requestId, this._sessionNow());
    this._pendingSession = null;
    this.submitRecord = null;
    this.setData({
      pendingSubmission: null,
      sessionLocked: false,
      'form.requestId': makeRequestId(),
    });
  },

  async submit() {
    if (this.data.submitting) return;
    if (this.syncSessionEpoch()) return;
    const pending = this.currentSessionFor(this.data.form);
    if (pending && pending.state === 'pending') {
      this._pendingSession = pending;
      this.setData({ pendingSubmission: this.pendingView(pending), sessionLocked: true });
      wx.showModal({
        title: '投稿正在处理中',
        content: '上次投稿结果尚未确认，请勿重复提交。可稍后重试原投稿，或放弃后新建。',
        showCancel: false,
      });
      return;
    }
    const errors = this.validate();
    if (errors.length > 0) {
      this.setData({ errors });
      wx.showModal({ title: '还需要补充', content: errors.join('\n'), showCancel: false });
      return;
    }
    const existing = pending;
    if (existing) {
      const currentPayload = this.buildPayload(this.data.form, existing.requestId);
      if (payloadSignature(currentPayload) !== existing.signature) {
        session.clearIfCurrent(existing.key, existing.requestId, this._sessionNow());
        this._pendingSession = null;
        this.setData({ pendingSubmission: null, sessionLocked: false, 'form.requestId': makeRequestId() });
      } else if (existing.cooldownUntil > this._sessionNow()) {
        this._pendingSession = existing;
        this.setData({ pendingSubmission: this.pendingView(existing), sessionLocked: true });
        wx.showModal({
          title: '请稍后重试',
          content: '上次投稿结果尚未确认，请稍等片刻再重试。',
          showCancel: false,
        });
        return;
      } else {
        await this.retrySession(existing);
        return;
      }
    }
    const f = this.data.form;
    const payload = this.buildPayload(f, f.requestId);
    const signature = payloadSignature(payload);
    const previous = this.submitRecord;
    const requestId =
      previous && previous.signature === signature
        ? previous.requestId
        : previous
          ? makeRequestId()
          : payload.requestId || makeRequestId();
    payload.requestId = requestId;
    this.submitRecord = { signature, requestId };
    if (f.requestId !== requestId) {
      this.setData({ 'form.requestId': requestId });
    }
    const snapshot = this.buildFormSnapshot();
    snapshot.requestId = requestId;

    if (!this.data.cloudConfigured) {
      wx.showModal({
        title: '投稿服务暂不可用',
        content: '已保留你填写的内容，请稍后重试。',
        showCancel: false,
      });
      return;
    }

    const saved = session.save({
      key: this.sessionKeyFor(f),
      entry: this.entry || 'submit',
      storeId: f.store_id || '',
      type: f.type || 'new-store',
      requestId,
      payload,
      snapshot,
      signature,
      manualStoreName: Boolean(this.data.manualStoreName),
      state: 'pending',
      now: this._sessionNow(),
      cooldownMs: 0,
    });
    this._pendingSession = saved;
    this.setData({ pendingSubmission: this.pendingView(saved), sessionLocked: true });
    await this.sendSubmission(payload, snapshot, saved, false);
  },

  async sendSubmission(payload, snapshot, record, isRetry) {
    const seq = (this._submitSeq || 0) + 1;
    let callRejected = false;
    this._submitSeq = seq;
    this.setData({ submitting: true });
    try {
      if (!wx.cloud) {
        const unavailable = new Error('提交暂不可用');
        unavailable.code = 'UNSENT';
        throw unavailable;
      }
      try {
        wx.cloud.init({ env: config.cloudEnv, traceUser: false });
      } catch (initErr) {
        const unavailable = new Error('提交暂不可用');
        unavailable.code = 'UNSENT';
        throw unavailable;
      }
      const timeoutMs =
        Number(this.submitTimeoutMs) > 0 ? Number(this.submitTimeoutMs) : SUBMIT_TIMEOUT_MS;
      let timer = null;
      const callPromise = wx.cloud.callFunction({
        name: 'submitStoreIssue',
        data: payload,
      });
      // 迟到响应（例如超时后才返回）不得覆盖当前表单或后续提交状态。
      callPromise.then(
        () => {},
        () => {
          callRejected = true;
        }
      );
      const res = await Promise.race([
        callPromise,
        new Promise((resolve, reject) => {
          timer = setTimeout(() => {
            const timeoutError = new Error('提交超时');
            timeoutError.code = 'TIMEOUT';
            reject(timeoutError);
          }, timeoutMs);
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });
      if (seq !== this._submitSeq) return;
      if (this._sessionEpoch !== session.getEpoch()) return;
      const result = res && typeof res === 'object' ? res.result : null;
      const issueNumber = result ? Number(result.issue_number) : NaN;
      const hasIssueNumber = Number.isInteger(issueNumber) && issueNumber > 0;
      if (!result || result.ok !== true) {
        const error = new Error('提交失败');
        error.code = (result && result.code) || '';
        throw error;
      }
      if (!hasIssueNumber) {
        const error = new Error('回执无效');
        error.code = 'INVALID_RECEIPT';
        throw error;
      }
      if (record && record.key) {
        session.clearIfCurrent(record.key, record.requestId, this._sessionNow());
      }
      if (!this.isPageActive(seq)) return;
      this.submitRecord = null;
      this._pendingSession = null;
      wx.showModal({
        title: '提交成功',
        content: '投稿编号：#' + issueNumber,
        showCancel: false,
      });
      const resetForm = {
        ...this.data.form,
        ...blankStoreFields(),
        store_id: '',
        name: '',
        box_nos: '',
        visited_at: geo.todayString(),
        source_url: '',
        notes: '',
        privacy_ack: false,
        requestId: makeRequestId(),
      };
      this.setData(
        {
          submitting: false,
          errors: [],
          locationName: '',
          showRenameStore: false,
          manualStoreName: false,
          pendingSubmission: null,
          sessionLocked: false,
          form: resetForm,
        },
        () => {
          this.syncPickers(resetForm);
          this.applyStoreOptions();
        }
      );
    } catch (err) {
      if (seq !== this._submitSeq) return;
      const epochStale = this._sessionEpoch !== session.getEpoch();
      const pageActive = !epochStale && this.isPageActive(seq);
      if (pageActive) {
        this.restoreFormSnapshot(snapshot);
      }
      if (!this._unloaded) this.setData({ submitting: false });
      const code = err && err.code;
      let nextState = 'unknown';
      let cooldownMs = 0;
      if (code === 'PENDING') {
        nextState = 'pending';
        cooldownMs = session.RETRY_COOLDOWN_MS;
      } else if (
        code === 'UNSENT' ||
        code === 'RATE_LIMITED' ||
        code === 'VALIDATION_FAILED' ||
        code === 'NO_IDENTITY'
      ) {
        nextState = 'failed';
      }
      let updated = null;
      if (!epochStale && record && record.key) {
        if (nextState === 'failed') {
          session.clearIfCurrent(record.key, record.requestId, this._sessionNow());
        } else {
          updated =
            session.updateIfCurrent(record.key, record.requestId, {
              state: nextState,
              cooldownMs,
              now: this._sessionNow(),
            }) || null;
        }
      }
      if (!pageActive) return;
      this._pendingSession = updated;
      this.setData({
        pendingSubmission: this.pendingView(updated),
        sessionLocked: this.isSessionLocked(updated),
      });
      if (code === 'PENDING') {
        wx.showModal({
          title: '投稿正在处理中',
          content: '已保留你填写的内容，请勿重复提交，请稍后重试。',
          showCancel: false,
        });
        return;
      }
      if (code === 'TIMEOUT') {
        wx.showModal({
          title: '提交失败',
          content: '提交超时，已保留你填写的内容，请稍后重试。',
          showCancel: false,
        });
        return;
      }
      if (code === 'INVALID_RECEIPT') {
        wx.showModal({
          title: '提交失败',
          content: '提交结果暂未确认，已保留你填写的内容，请稍后重试。',
          showCancel: false,
        });
        return;
      }
      if (code === 'RATE_LIMITED') {
        wx.showModal({
          title: '提交失败',
          content: '今天提交次数已达上限，明天再来吧。已保留你填写的内容。',
          showCancel: false,
        });
        return;
      }
      if (code === 'VALIDATION_FAILED') {
        wx.showModal({
          title: '提交失败',
          content: '提交内容未通过校验，已保留你填写的内容，请检查后重试。',
          showCancel: false,
        });
        return;
      }
      wx.showModal({
        title: '提交失败',
        content: '已保留你填写的内容，请稍后重试。',
        showCancel: false,
      });
    }
  },
});
