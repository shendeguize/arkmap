const config = require('../../config.js');
const data = require('../../utils/data.js');
const geo = require('../../utils/geo.js');
const national = require('../../utils/national.js');
const previewMode = require('../../utils/preview-mode.js');
const recordScope = require('../../utils/record-scope.js');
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
  { label: '微信号', re: /(?:微信号?|wechat|weixin|vx)\s*[:：]\s*[A-Za-z][A-Za-z0-9_-]{5,20}/i },
  { label: 'QQ号', re: /(?:qq|扣扣)\s*[:：]\s*[1-9][0-9]{4,11}/i },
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

function typeOptionFor(value) {
  for (let i = 0; i < TYPE_OPTIONS.length; i++) {
    if (TYPE_OPTIONS[i].value === value) return TYPE_OPTIONS[i];
  }
  return TYPE_OPTIONS[0];
}

function optionLabel(options, value) {
  for (let i = 0; i < options.length; i++) {
    if (options[i].value === value) return options[i].label;
  }
  return value ? String(value) : '';
}

function productLabelsFor(values) {
  const list = Array.isArray(values) ? values : [];
  const labels = [];
  for (let i = 0; i < list.length; i++) {
    const label = optionLabel(PRODUCT_TYPE_OPTIONS, list[i]);
    if (label) labels.push(label);
  }
  return labels.join('、');
}

function typeOptionsFor(emptyCity) {
  if (emptyCity) return [TYPE_OPTIONS[0]];
  return TYPE_OPTIONS;
}

function cityListSafe() {
  try {
    return national.listCities();
  } catch (err) {
    return [];
  }
}

function cityExists(id) {
  const list = cityListSafe();
  for (let i = 0; i < list.length; i++) {
    if (list[i].id === id) return true;
  }
  return false;
}

function buildLocalSummary(form, cityName) {
  const f = form || {};
  const lines = [];
  const push = (label, value) => {
    const text = String(value === undefined || value === null ? '' : value).trim();
    if (text) lines.push(label + '：' + text);
  };
  push('城市', cityName);
  push('投稿类型', typeOptionFor(f.type).label);
  if (f.type === 'new-store') {
    push('门店名称', f.name);
    push('商场或建筑', f.mall);
    push('楼层', f.floor);
    push('地址', f.address);
    push('方舟相关度', optionLabel(ARKNIGHTS_LEVEL_OPTIONS, f.arknights_level));
    push('商品类型', productLabelsFor(f.product_types));
    push('盒号', f.box_nos);
  } else {
    const storeText = f.store_id ? f.store_id + (f.name ? ' ' + f.name : '') : f.name;
    push('关联门店', storeText);
    if (f.type === 'update') {
      push('商场或建筑', f.mall);
      push('楼层', f.floor);
      push('地址', f.address);
      push('定位精度', optionLabel(PRECISION_OPTIONS, f.coordinate_precision));
      if (f.latitude !== '' && f.longitude !== '') push('定位坐标', f.latitude + ', ' + f.longitude);
      push('方舟相关度', optionLabel(ARKNIGHTS_LEVEL_OPTIONS, f.arknights_level));
      push('商品类型', productLabelsFor(f.product_types));
      push('盒号', f.box_nos);
    } else if (f.type === 'observation') {
      push('定位精度', optionLabel(PRECISION_OPTIONS, f.coordinate_precision));
      if (f.latitude !== '' && f.longitude !== '') push('定位坐标', f.latitude + ', ' + f.longitude);
      push('方舟相关度', optionLabel(ARKNIGHTS_LEVEL_OPTIONS, f.arknights_level));
      push('商品类型', productLabelsFor(f.product_types));
      push('盒号', f.box_nos);
    } else if (f.type === 'closure') {
      push('定位精度', optionLabel(PRECISION_OPTIONS, f.coordinate_precision));
      if (f.latitude !== '' && f.longitude !== '') push('定位坐标', f.latitude + ', ' + f.longitude);
      push('方舟相关度', optionLabel(ARKNIGHTS_LEVEL_OPTIONS, f.arknights_level));
      push('商品类型', productLabelsFor(f.product_types));
      push('盒号', f.box_nos);
    } else if (f.type === 'move') {
      push('新商场或建筑', f.mall);
      push('新楼层', f.floor);
      push('新地址', f.address);
      push('方舟相关度', optionLabel(ARKNIGHTS_LEVEL_OPTIONS, f.arknights_level));
      push('商品类型', productLabelsFor(f.product_types));
      push('盒号', f.box_nos);
    }
  }
  push('探访日期', f.visited_at);
  push('公开来源链接', f.source_url);
  push('来源类型', optionLabel(SOURCE_TYPE_OPTIONS, f.source_type));
  push('补充说明', f.notes);
  if (f.privacy_ack) push('隐私确认', '已勾选');
  return lines;
}

Page({
  data: {
    typeOptions: TYPE_OPTIONS,
    typeIndex: 0,
    typeLabel: TYPE_OPTIONS[0].label,
    cityOptions: [],
    cityIndex: 0,
    cityName: '上海',
    cityLocked: false,
    cityStoreCount: 0,
    emptyCity: false,
    isLocalPreview: false,
    localOnly: false,
    previewNotice: '本地验证，不会公开提交',
    previewSummary: [],
    previewValidated: false,
    showWebFallback: false,
    webSubmitUrl: '',
    relocationNotice: '',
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

  currentCityForLoad(options, storeId) {
    const app = typeof getApp === 'function' ? getApp() : null;
    const appCity = (app && app.globalData && app.globalData.city) || '';
    const requested = options && options.city ? decodeURIComponent(String(options.city)) : '';
    if (storeId) {
      let storeCity = null;
      try {
        storeCity = national.cityOf(storeId);
      } catch (err) {
        storeCity = null;
      }
      if (storeCity) return { city: storeCity, locked: true };
      const prefix = /^store-([a-z]{2,4})-\d{3}$/.exec(storeId);
      if (prefix) {
        const list = cityListSafe();
        for (let i = 0; i < list.length; i++) {
          if (list[i].prefix === prefix[1]) return { city: list[i].id, locked: true };
        }
      }
    }
    if (requested && cityExists(requested)) return { city: requested, locked: false };
    if (appCity && cityExists(appCity)) return { city: appCity, locked: false };
    return { city: national.defaultCity(), locked: false };
  },

  cityViewFor(city) {
    const list = cityListSafe();
    const options = [];
    let index = 0;
    let name = city;
    let count = 0;
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      const label = item.name + (item.count > 0 ? '（' + item.count + ' 家）' : '（暂无门店）');
      options.push({ id: item.id, name: item.name, count: item.count, label: label });
      if (item.id === city) {
        index = options.length - 1;
        name = item.name;
        count = item.count;
      }
    }
    return { cityOptions: options, cityIndex: index, cityName: name, cityStoreCount: count, emptyCity: count === 0 };
  },

  canSendNow() {
    try {
      return previewMode.canSendSubmission() === true;
    } catch (e) {
      return false;
    }
  },

  useNationalFor(city) {
    return Boolean(this.data.localOnly) || city !== 'shanghai';
  },

  onLoad(options) {
    const today = geo.todayString();
    const previousToday = this.data.today;
    const isLocalPreview = previewMode.isLocalPreview();
    const localOnly = !this.canSendNow();
    const rawStoreId = options && options.storeId ? decodeURIComponent(options.storeId) : '';
    const cityInfo = this.currentCityForLoad(options, rawStoreId);
    const city = cityInfo.city;
    const view = this.cityViewFor(city);
    const type = (options && options.type) || 'new-store';
    const typeList = typeOptionsFor(view.emptyCity);
    let typeIndex = typeList.findIndex((o) => o.value === type);
    if (typeIndex < 0) typeIndex = 0;
    const form = { ...this.data.form };
    form.type = typeList[typeIndex].value;
    form.city = city;
    form.requestId = makeRequestId();
    if (!form.visited_at || form.visited_at === previousToday) form.visited_at = today;
    if (rawStoreId) form.store_id = rawStoreId;
    if (options && options.storeName) form.name = decodeURIComponent(options.storeName);
    let manualStoreName = Boolean(options && options.storeName && !rawStoreId);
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
    const restored = localOnly ? null : this.currentSessionFor(form, manualStoreName, form.name);
    this._pendingSession = restored;
    if (restored) {
      Object.assign(form, restored.snapshot);
      form.requestId = restored.requestId;
      manualStoreName = Boolean(restored.manualStoreName);
    }
    this.syncPickers(form);
    this.setData(
      {
        isLocalPreview,
        localOnly,
        typeOptions: typeList,
        typeIndex,
        typeLabel: typeList[typeIndex].label,
        cityOptions: view.cityOptions,
        cityIndex: view.cityIndex,
        cityName: view.cityName,
        cityLocked: Boolean(cityInfo.locked),
        cityStoreCount: view.cityStoreCount,
        emptyCity: view.emptyCity,
        showWebFallback: !localOnly && city !== 'shanghai',
        webSubmitUrl: (config.siteUrl || '') + '/contribute.html?city=' + encodeURIComponent(city),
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
      city: f.city || '',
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
      previewValidated: false,
      previewSummary: [],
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
    if (this.data.localOnly || !this.canSendNow()) {
      this._pendingSession = null;
      if (this.data.pendingSubmission !== null || this.data.sessionLocked !== false) {
        this.setData({ pendingSubmission: null, sessionLocked: false });
      }
      return null;
    }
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
    if (!this.data.localOnly && this.canSendNow()) this.syncCityFromApp();
    this.refreshPending();
    if (this.data.submitting && !this.currentSessionFor(this.data.form)) {
      this.setData({ submitting: false });
    }
    if (this.data.form && this.data.form.type !== 'new-store') this.loadStores();
  },

  syncCityFromApp() {
    const app = typeof getApp === 'function' ? getApp() : null;
    const appCity = (app && app.globalData && app.globalData.city) || '';
    if (!appCity || appCity === this.data.form.city || this.data.cityLocked) return;
    if (!cityExists(appCity)) return;
    if (this.data.sessionLocked) return;
    this.applyCity(appCity, false);
  },

  applyCity(cityId, persist) {
    if (!cityExists(cityId)) return false;
    if (persist) {
      try {
        const app = typeof getApp === 'function' ? getApp() : null;
        if (app && app.globalData) app.globalData.city = cityId;
        if (typeof wx !== 'undefined' && typeof wx.setStorageSync === 'function') {
          wx.setStorageSync('arkmap:currentCity', cityId);
        }
      } catch (err) {
        // ignore
      }
    }
    const view = this.cityViewFor(cityId);
    const typeList = typeOptionsFor(view.emptyCity);
    let type = this.data.form.type;
    if (view.emptyCity && type !== 'new-store') type = 'new-store';
    const typeIndex = Math.max(0, typeList.findIndex((o) => o.value === type));
    const form = {
      ...this.data.form,
      ...blankStoreFields(),
      city: cityId,
      type: typeList[typeIndex].value,
      store_id: '',
      name: '',
      box_nos: '',
      latitude: '',
      longitude: '',
      previewValidated: false,
      previewSummary: [],
      requestId: makeRequestId(),
    };
    this._pendingSession = null;
    this.submitRecord = null;
    this.storeList = [];
    this.storesLoaded = false;
    this.storeLoading = false;
    this.syncPickers(form);
    this.setData(
      {
        cityOptions: view.cityOptions,
        cityIndex: view.cityIndex,
        cityName: view.cityName,
        cityStoreCount: view.cityStoreCount,
        emptyCity: view.emptyCity,
        typeOptions: typeList,
        typeIndex,
        typeLabel: typeList[typeIndex].label,
        publicFields: publicFieldsFor(form.type),
        manualStoreName: false,
        locationName: '',
        showRenameStore: false,
        pendingSubmission: null,
        sessionLocked: false,
        relocationNotice: '',
        errors: [],
        showWebFallback: !this.data.localOnly && cityId !== 'shanghai',
        webSubmitUrl: (config.siteUrl || '') + '/contribute.html?city=' + encodeURIComponent(cityId),
        form,
      },
      () => {
        this.applyStoreOptions();
        if (form.type !== 'new-store') this.loadStores();
      }
    );
    return true;
  },

  onCityChange(e) {
    if (this.syncSessionEpoch()) return;
    if (this.data.cityLocked) {
      wx.showModal({
        title: '城市已按门店锁定',
        content: '当前门店属于' + this.data.cityName + '，不能在此切换城市。',
        showCancel: false,
      });
      return;
    }
    if (this.isSessionLocked(this.currentSessionFor(this.data.form))) {
      this.showLockedModal();
      this.refreshPending();
      return;
    }
    const index = Number(e.detail.value);
    const option = (this.data.cityOptions || [])[index];
    if (!option || option.id === this.data.form.city) return;
    this.applyCity(option.id, true);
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
      const city = this.data.form.city || national.defaultCity();
      let raw = [];
      if (this.useNationalFor(city)) {
        const result = national.city(city);
        raw = (result && result.cityPkg && result.cityPkg.stores) || [];
      } else {
        const result = await data.loadCityData(city);
        raw = (result && result.cityPkg && result.cityPkg.stores) || [];
      }
      this.storeList = raw
        .filter((s) => s && s.id && s.name && s.status !== 'closed' && !recordScope.isStaleRelocationStore(s))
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
      const city = this.data.form.city || national.defaultCity();
      let detail = null;
      if (this.useNationalFor(city)) {
        const found = national.detail(storeId);
        detail = found && found.detail ? found.detail : null;
      } else {
        const result = await data.getStoreDetail(storeId);
        detail = result && result.detail ? result.detail : null;
      }
      if (!detail) return;
      const s = detail;
      const form = { ...this.data.form };
      if (form.type === 'new-store') return;
      if (form.store_id !== storeId) return;
      const storeCity = s.city || national.cityOf(storeId);
      if (storeCity && form.city && storeCity !== form.city) return;
      form.name = overwrite ? s.name || form.name : form.name || s.name;
      form.mall = s.mall || '';
      form.floor = s.floor || '';
      form.address = s.address || '';
      form.latitude = s.latitude != null ? String(s.latitude) : '';
      form.longitude = s.longitude != null ? String(s.longitude) : '';
      form.coordinate_precision = s.coordinate_precision || 'mall';
      form.arknights_level = s.arknights_level || 'unknown';
      form.product_types = Array.isArray(s.product_types) ? s.product_types.slice() : [];
      const rel = recordScope.relocation(s);
      const relocationNotice = rel ? rel.notice : '';
      this.syncPickers(form);
      this.setData({ form, locationName: s.name || '', relocationNotice }, () => {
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
    const typeList = this.data.typeOptions || TYPE_OPTIONS;
    if (this.data.emptyCity && Number(e.detail.value) !== 0) {
      wx.showModal({
        title: '当前城市暂无门店',
        content: '该城市还没有已收录门店，只能提交新增门店。',
        showCancel: false,
      });
      return;
    }
    const index = Number(e.detail.value);
    const option = typeList[index] || typeList[0] || TYPE_OPTIONS[0];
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
      previewValidated: false,
      previewSummary: [],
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
        relocationNotice: '',
        previewValidated: false,
        previewSummary: [],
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
        relocationNotice: '',
        previewValidated: false,
        previewSummary: [],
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
      previewValidated: false,
      previewSummary: [],
    });
  },

  onArknightsChange(e) {
    const index = Number(e.detail.value);
    const option = ARKNIGHTS_LEVEL_OPTIONS[index] || ARKNIGHTS_LEVEL_OPTIONS[0];
    this.setData({
      arknightsIndex: index,
      arknightsLabel: option.label,
      form: { ...this.data.form, arknights_level: option.value },
      previewValidated: false,
      previewSummary: [],
    });
  },

  onSourceTypeChange(e) {
    const index = Number(e.detail.value);
    const option = SOURCE_TYPE_OPTIONS[index] || SOURCE_TYPE_OPTIONS[0];
    this.setData({
      sourceTypeIndex: index,
      sourceTypeLabel: option.label,
      form: { ...this.data.form, source_type: option.value },
      previewValidated: false,
      previewSummary: [],
    });
  },

  onDateChange(e) {
    this.setData({
      'form.visited_at': e.detail.value,
      errors: [],
      previewValidated: false,
      previewSummary: [],
    });
  },

  onProductsChange(e) {
    const values = e.detail.value || [];
    const productOptions = PRODUCT_TYPE_OPTIONS.map((o) => ({
      ...o,
      checked: values.includes(o.value),
    }));
    this.setData({
      productOptions,
      form: { ...this.data.form, product_types: values },
      previewValidated: false,
      previewSummary: [],
    });
  },

  onPrivacyChange(e) {
    const values = e.detail.value || [];
    this.setData({
      form: { ...this.data.form, privacy_ack: values.length > 0 },
      previewValidated: false,
      previewSummary: [],
    });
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
    const patch = {
      ['form.' + field]: value,
      errors: [],
      previewValidated: false,
      previewSummary: [],
    };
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
    if (!f.city || !cityExists(f.city)) {
      errors.push('城市数据不存在，请重新选择城市');
    }
    if (this.data.emptyCity && f.type !== 'new-store') {
      errors.push('当前城市暂无门店，只能提交新增门店');
    }
    if (f.store_id) {
      let storeCity = null;
      try {
        storeCity = national.cityOf(f.store_id);
      } catch (err) {
        storeCity = null;
      }
      if (!storeCity) {
        const prefix = /^store-([a-z]{2,4})-\d{3}$/.exec(f.store_id);
        if (prefix) {
          const list = cityListSafe();
          for (let i = 0; i < list.length; i++) {
            if (list[i].prefix === prefix[1]) storeCity = list[i].id;
          }
        }
      }
      if (storeCity && storeCity !== f.city) errors.push('关联门店与所选城市不一致，请重新选择门店');
      else if (!storeCity && !f.name) errors.push('关联门店不存在，请重新选择门店');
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
    if (!this.canSendNow()) {
      this.blockLocalOnly();
      return;
    }
    const currentPayload = this.buildPayload(this.data.form, record.requestId);
    const sameContent = payloadSignature(currentPayload) === record.signature;
    const payload = sameContent ? currentPayload : record.payload;
    const snapshot = sameContent ? this.buildFormSnapshot() : record.snapshot;
    snapshot.requestId = record.requestId;
    if (!sameContent) this.restoreFormSnapshot(snapshot);
    this.setData({ 'form.requestId': record.requestId });
    await this.sendSubmission(payload, snapshot, record, true);
  },

  blockLocalOnly() {
    if (this.data.localOnly !== true) this.setData({ localOnly: true });
    this._pendingSession = null;
    if (this.data.pendingSubmission !== null || this.data.sessionLocked !== false) {
      this.setData({ pendingSubmission: null, sessionLocked: false });
    }
    wx.showModal({
      title: '本地验证模式',
      content: '当前环境无法确认正式版发送，只做本地校验，不会发送投稿，也不会生成待发送队列。',
      showCancel: false,
    });
  },

  async retryPending() {
    if (this.data.submitting) return;
    if (this.syncSessionEpoch()) return;
    if (this.data.localOnly || !this.canSendNow()) {
      this.blockLocalOnly();
      return;
    }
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
    if (this.data.localOnly || !this.canSendNow()) {
      if (this.data.localOnly !== true) this.setData({ localOnly: true, pendingSubmission: null, sessionLocked: false });
      const previewErrors = this.validate();
      if (previewErrors.length > 0) {
        this.setData({ errors: previewErrors, previewValidated: false, previewSummary: [] });
        wx.showModal({ title: '还需要补充', content: previewErrors.join('\n'), showCancel: false });
        return;
      }
      this.showLocalPreviewResult(this.data.form);
      return;
    }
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
      this.setData({ errors, previewValidated: false, previewSummary: [] });
      wx.showModal({ title: '还需要补充', content: errors.join('\n'), showCancel: false });
      return;
    }
    const f = this.data.form;
    if (f.city !== 'shanghai') {
      this.setData({ errors: [], showWebFallback: true, previewValidated: false, previewSummary: [] });
      wx.showModal({
        title: '当前城市暂不支持小程序提交',
        content: '小程序暂只支持上海投稿。' + this.data.cityName + '投稿请复制网页投稿地址，在浏览器中自愿填写并提交。',
        showCancel: false,
      });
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

  showLocalPreviewResult(form) {
    const summary = buildLocalSummary(form, this.data.cityName);
    this.submitRecord = null;
    this._pendingSession = null;
    this.setData({
      errors: [],
      previewValidated: true,
      previewSummary: summary,
      submitting: false,
      pendingSubmission: null,
      sessionLocked: false,
    });
    wx.showModal({
      title: '本地验证通过',
      content: '本地验证，不会公开提交。字段摘要见页面，未发送任何内容。',
      showCancel: false,
    });
  },

  copyWebSubmitUrl() {
    const url = this.data.webSubmitUrl;
    if (!url) return;
    wx.setClipboardData({
      data: url,
      success: () => {
        wx.showToast({ title: '已复制网页投稿地址', icon: 'none' });
      },
      fail: () => {
        wx.showToast({ title: '复制失败，请手动打开网页投稿', icon: 'none' });
      },
    });
  },

  async sendSubmission(payload, snapshot, record, isRetry) {
    if (this.data.localOnly || !this.canSendNow()) {
      this.blockLocalOnly();
      return;
    }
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
