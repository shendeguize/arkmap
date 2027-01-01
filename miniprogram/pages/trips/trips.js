const config = require('../../config.js');
const data = require('../../utils/data.js');
const national = require('../../utils/national.js');
const previewMode = require('../../utils/preview-mode.js');
const recordScope = require('../../utils/record-scope.js');
const trips = require('../../utils/trips.js');

const CURRENT_CITY_KEY = 'arkmap:currentCity';
const SHARE_BASE_PATH = '/pages/trips/trips';
const MAX_IMPORT_CHARS = trips.MAX_IMPORT_CHARS || 20000;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function dateText(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : '';
}

function hasUsableCoords(store) {
  if (!store) return false;
  const lat = Number(store.latitude);
  const lng = Number(store.longitude);
  return isFinite(lat) && isFinite(lng) && lat !== 0 && lng !== 0;
}

function isAreaPrecision(store) {
  return Boolean(store && store.coordinate_precision === 'area');
}

function safeName(store, id) {
  if (store && typeof store.name === 'string' && store.name.trim()) return store.name.trim();
  return id || '未命名门店';
}

function makeOtherCityList(city, savedCities, metaByName) {
  const list = [];
  (savedCities || []).forEach((entry) => {
    if (!entry || !trips.validCity(entry.id) || entry.id === city) return;
    if (!entry.favorites && !entry.route) return;
    list.push({
      id: entry.id,
      name: metaByName[entry.id] || entry.id,
      favorites: entry.favorites || 0,
      route: entry.route || 0,
      favoritesText: (entry.favorites || 0) + ' 收藏',
      routeText: (entry.route || 0) + ' 路线',
    });
  });
  return list;
}

function buildRouteGroups(route, routeItems, storeById, city) {
  const base = trips.groupByMallFloor(route, storeById || {}, city || '');
  const itemById = {};
  (routeItems || []).forEach((item) => {
    if (item && item.id) itemById[item.id] = item;
  });
  return base.map((group) => ({
    mall: group.mall,
    count: group.count,
    floors: group.floors.map((floorGroup) => ({
      floor: floorGroup.floor,
      count: floorGroup.ids.length,
      ids: floorGroup.ids.slice(),
      stops: floorGroup.ids.map((id) => {
        const item = itemById[id];
        return {
          order: item ? item.order : 0,
          name: item ? item.name : safeName(storeById[id], id),
        };
      }),
    })),
  }));
}

function hasUsefulFloorOverview(route, routeGroups) {
  if (!Array.isArray(route) || route.length < 2) return false;
  let buckets = 0;
  (routeGroups || []).forEach((group) => {
    buckets += group.floors.length;
  });
  return buckets >= 2;
}

function makeCityList(current) {
  let list = [];
  try {
    list = national.listCities();
  } catch (err) {
    list = [];
  }
  if (!Array.isArray(list)) list = [];
  return list.map((city) => ({
    id: city.id,
    name: city.name || city.id,
    count: typeof city.count === 'number' ? city.count : 0,
    isCurrent: city.id === current,
  }));
}

Page({
  data: {
    city: '',
    cityName: '',
    tab: 'favorites',
    loading: true,
    error: '',
    notice: '',
    noticeKind: 'info',
    storageOk: true,
    cities: [],
    otherCities: [],
    originCity: '',
    originCityName: '',
    cityPickerOpen: false,
    directoryQuery: '',
    directory: [],
    directoryCount: 0,
    totalStoreCount: 0,
    favorites: [],
    favoriteCount: 0,
    route: [],
    routeCount: 0,
    routeGroups: [],
    showFloorOverview: false,
    floorOverviewOpen: false,
    routeSummary: '',
    importOpen: false,
    importText: '',
    importMax: MAX_IMPORT_CHARS,
    importPreview: null,
    importError: '',
    exportOpen: false,
    exportText: '',
    sharePath: '',
    sharePreview: null,
    shareError: '',
  },

  onLoad(options) {
    const opts = options || {};
    this._routeCity = trips.validCity(opts.city) ? opts.city : '';
    this._routeParam = typeof opts.route === 'string' ? opts.route : '';
    this._routeCityPinned = Boolean(this._routeCity && this._routeParam);
    this._entryGlobalCity = this.currentCity();
    this._handledShareKey = '';
    this._shareDismissed = false;
    this._shareApplied = false;
    this._importPreview = null;
    this._sharePreview = null;
    this._cityMetaById = {};
    this._viewCityOverride = '';
    this._viewCityBaseGlobal = '';
    this._loadSeq = 0;
    this._pendingCity = '';
    this._pendingPromise = null;
    this.city = '';
    this._loaded = false;
    const tab = opts.tab === 'route' ? 'route' : opts.tab === 'favorites' ? 'favorites' : (this._routeParam ? 'route' : 'favorites');
    this.setData({ tab: tab });
    return this.load();
  },

  onShow() {
    const globalCity = this.currentCity();
    if (trips.validCity(this._viewCityOverride)) {
      const base = trips.validCity(this._viewCityBaseGlobal) ? this._viewCityBaseGlobal : '';
      if (!base && trips.validCity(globalCity)) {
        this._viewCityBaseGlobal = globalCity;
      } else if (base && trips.validCity(globalCity) && globalCity !== base) {
        this.releaseViewCityOverride();
        let city = globalCity;
        if (this._routeCityPinned && trips.validCity(this._routeCity)) city = this._routeCity;
        return this.load(city);
      }
    }
    if (!this._loaded) return;
    let city = this.city;
    if (trips.validCity(this._viewCityOverride)) {
      city = this._viewCityOverride;
    } else if (!this._routeCityPinned) {
      const next = globalCity;
      const entryBase = trips.validCity(this._entryGlobalCity) ? this._entryGlobalCity : '';
      if (trips.validCity(next) && (!entryBase || next !== entryBase)) city = next;
    }
    return this.load(city);
  },

  clearCityViewState() {
    this._routeParam = '';
    this._sharePreview = null;
    this._handledShareKey = '';
    this._shareDismissed = false;
    this._shareApplied = false;
    this._importPreview = null;
    this.setData({
      sharePreview: null,
      shareError: '',
      importOpen: false,
      importText: '',
      importPreview: null,
      importError: '',
      exportOpen: false,
      exportText: '',
      sharePath: '',
      floorOverviewOpen: false,
      showFloorOverview: false,
      notice: '',
      noticeKind: 'info',
    });
  },

  releaseViewCityOverride() {
    this._viewCityOverride = '';
    this._viewCityBaseGlobal = '';
    this._originCity = '';
    this.clearCityViewState();
  },

  currentCity() {
    let appCity = '';
    try {
      const app = getApp();
      if (app && app.globalData && typeof app.globalData.city === 'string') appCity = app.globalData.city;
    } catch (err) {
      appCity = '';
    }
    let stored = '';
    try {
      stored = wx.getStorageSync(CURRENT_CITY_KEY);
    } catch (err) {
      stored = '';
    }
    const fallback = (national && typeof national.defaultCity === 'function' && national.defaultCity()) || config.defaultCity || 'shanghai';
    if (trips.validCity(appCity)) return appCity;
    if (trips.validCity(stored)) return stored;
    if (trips.validCity(fallback)) return fallback;
    return 'shanghai';
  },

  buildCityMetaMap() {
    const map = {};
    let list = [];
    try {
      list = national.listCities();
    } catch (err) {
      list = [];
    }
    (Array.isArray(list) ? list : []).forEach((item) => {
      if (item && trips.validCity(item.id)) map[item.id] = item.name || item.id;
    });
    return map;
  },

  resolveCity() {
    if (trips.validCity(this._viewCityOverride)) return this._viewCityOverride;
    if (trips.validCity(this.city)) return this.city;
    if (trips.validCity(this._routeCity)) return this._routeCity;
    if (this._routeCityPinned && trips.validCity(this._routeCity)) return this._routeCity;
    return this.currentCity();
  },

  async fetchCity(city) {
    const useNational = previewMode.isLocalPreview() || city !== 'shanghai';
    if (useNational) {
      return national.city(city);
    }
    return data.loadCityData(city);
  },

  load(cityOverride) {
    const city = trips.validCity(cityOverride) ? cityOverride : this.resolveCity();
    if (this._pendingCity === city && this._pendingPromise) return this._pendingPromise;
    const promise = this.doLoad(city);
    this._pendingCity = city;
    this._pendingPromise = promise;
    return promise;
  },

  async doLoad(city) {
    if (this.city && this.city !== city) {
      this._routeParam = '';
      this._sharePreview = null;
      this._handledShareKey = '';
      this._shareDismissed = false;
      this._shareApplied = false;
      this.setData({ sharePreview: null, shareError: '', floorOverviewOpen: false, showFloorOverview: false });
    }
    this.city = city;
    this._loadSeq += 1;
    const seq = this._loadSeq;
    this.setData({ city: city, loading: true, error: '', notice: '', noticeKind: 'info' });
    try {
      const loaded = await this.fetchCity(city);
      if (seq !== this._loadSeq) return;
      const cityPkg = loaded && loaded.cityPkg ? loaded.cityPkg : {};
      const catalog = loaded && loaded.catalog ? loaded.catalog : {};
      this.cityPkg = cityPkg;
      this.currentStores = Array.isArray(cityPkg.stores) ? cityPkg.stores : [];
      this.observations = Array.isArray(cityPkg.observations) ? cityPkg.observations : [];
      this.boxes = Array.isArray(catalog.boxes) ? catalog.boxes : [];
      this.storeById = {};
      this.staleIds = {};
      for (const store of this.currentStores) {
        if (!store || !trips.validId(store.id)) continue;
        this.storeById[store.id] = store;
        if (recordScope.isStaleRelocationStore(store)) this.staleIds[store.id] = true;
      }
      const staleIds = Object.keys(this.staleIds);
      this.trips = trips.create({
        storage: wx,
        allStores: () => this.currentStores,
      });
      const updateResult = this.trips.update(city, this.currentStores, { staleIds: staleIds });
      const cityMeta = this.findCityMeta(city);
      if (!this._cityMetaById || !Object.keys(this._cityMetaById).length) {
        this._cityMetaById = this.buildCityMetaMap();
      }
      this._loaded = true;
      this._importPreview = null;
      this._loadedCity = city;
      if (!trips.validCity(this._originCity)) this._originCity = city;
      this.setData({
        city: city,
        cityName: cityMeta ? cityMeta.name : (cityPkg.city_name || city),
        loading: false,
        error: '',
        cities: makeCityList(city),
        cityPickerOpen: false,
        storageOk: Boolean(updateResult && updateResult.storageOk),
        importOpen: false,
        importText: '',
        importPreview: null,
        importError: '',
        exportOpen: false,
        exportText: '',
        sharePath: '',
      });
      this.restoreSharePreview(city);
      this.refreshView();
    } catch (err) {
      if (seq !== this._loadSeq) return;
      this._loaded = false;
      this.setData({
        loading: false,
        error: '收藏与路线加载失败，请稍后重试',
        favorites: [],
        favoriteCount: 0,
        route: [],
        routeCount: 0,
        routeGroups: [],
        showFloorOverview: false,
        floorOverviewOpen: false,
        routeSummary: '',
        directory: [],
        directoryCount: 0,
        totalStoreCount: 0,
        otherCities: [],
        cities: makeCityList(city),
      });
    } finally {
      if (seq === this._loadSeq) {
        this._pendingCity = '';
        this._pendingPromise = null;
      }
    }
  },

  findCityMeta(city) {
    let list = [];
    try {
      list = national.listCities();
    } catch (err) {
      list = [];
    }
    for (const item of list) {
      if (item && item.id === city) return item;
    }
    return null;
  },

  restoreSharePreview(city) {
    if (!this._routeParam || this._shareDismissed || this._shareApplied) return;
    const key = city + '|' + this._routeParam;
    if (this._handledShareKey === key && this._sharePreview) return;
    this._handledShareKey = key;
    const query =
      'city=' +
      encodeURIComponent(city) +
      '&route=' +
      encodeURIComponent(this._routeParam);
    const preview = this.trips.previewShare(query);
    if (!preview.ok) {
      this._sharePreview = null;
      this.setData({ sharePreview: null, shareError: preview.error || '分享内容无法识别。' });
      return;
    }
    this._sharePreview = preview;
    this.setData({
      shareError: '',
      sharePreview: this.buildSharePreviewView(preview),
      tab: preview.empty ? this.data.tab : 'route',
    });
  },

  buildSharePreviewView(preview) {
    return {
      ids: preview.ids.slice(),
      names: preview.ids.map((id) => safeName(this.storeById[id], id)),
      ignored: preview.ignored,
      empty: preview.empty,
      replaces: preview.replaces,
      currentCount: preview.currentCount,
    };
  },

  buildItem(id, index) {
    const store = this.storeById[id] || null;
    const stale = Boolean(this.staleIds[id]);
    const item = {
      id: id,
      name: safeName(store, id),
      mall: store && typeof store.mall === 'string' ? store.mall : '',
      floor: store && typeof store.floor === 'string' ? store.floor : '',
      address: store && typeof store.address === 'string' ? store.address : '',
      stale: stale,
      hasCoords: !stale && hasUsableCoords(store),
      isAreaLocation: !stale && isAreaPrecision(store),
      isFavorite: Boolean(this.trips && this.trips.hasFavorite(id)),
      isStop: Boolean(this.trips && this.trips.hasStop(id)),
      index: index,
      isFirst: index === 0,
      isLast: false,
      order: index + 1,
    };
    if (stale) item.name = '已迁址门店';
    return item;
  },

  buildDirectory(query) {
    if (!this.trips) return [];
    const text = typeof query === 'string' ? query : this.data.directoryQuery;
    const base = this.currentStores.filter((store) => store && !recordScope.isStaleRelocationStore(store));
    const matched = recordScope.searchStores(base, this.boxes, this.observations, text);
    return matched.map((store) => ({
      id: store.id,
      name: safeName(store, store.id),
      mall: store.mall || '',
      floor: store.floor || '',
      address: store.address || '',
      hasCoords: hasUsableCoords(store),
      isAreaLocation: isAreaPrecision(store),
      isFavorite: this.trips.hasFavorite(store.id),
      isStop: this.trips.hasStop(store.id),
      observationCount: typeof store.observation_count === 'number' ? store.observation_count : 0,
      verifyDateText: dateText(store.last_verified_at) || '未知',
    }));
  },

  refreshDirectory(query) {
    const directory = this.buildDirectory(query);
    this.setData({ directory: directory, directoryCount: directory.length });
  },

  refreshView() {
    if (!this.trips) return;
    const state = this.trips.getState();
    const favorites = state.favorites.map((id, index) => this.buildItem(id, index));
    const route = state.route.map((id, index) => this.buildItem(id, index));
    for (let i = 0; i < route.length; i++) {
      route[i].isFirst = i === 0;
      route[i].isLast = i === route.length - 1;
    }
    const summary = route.map((item, i) => (i + 1) + '. ' + item.name).join(' → ');
    const stateCity = trips.validCity(state.city) ? state.city : '';
    const routeGroups = buildRouteGroups(
      state.route,
      route,
      this.storeById || {},
      stateCity || this.city || ''
    );
    const showFloorOverview = hasUsefulFloorOverview(route, routeGroups);
    const floorOverviewOpen = Boolean(showFloorOverview && this.data.floorOverviewOpen);
    const directory = this.buildDirectory(this.data.directoryQuery);
    let savedCities = [];
    try {
      savedCities = this.trips.listSavedCities ? this.trips.listSavedCities() : [];
    } catch (err) {
      savedCities = [];
    }
    const metaById = this._cityMetaById || {};
    const viewCity = stateCity || this.city;
    if (stateCity && !metaById[stateCity]) metaById[stateCity] = this.data.cityName || stateCity;
    this.setData({
      favorites: favorites,
      favoriteCount: favorites.length,
      route: route,
      routeCount: route.length,
      routeGroups: routeGroups,
      showFloorOverview: showFloorOverview,
      floorOverviewOpen: floorOverviewOpen,
      routeSummary: summary,
      directory: directory,
      directoryCount: directory.length,
      totalStoreCount: this.currentStores.length,
      storageOk: state.storageOk,
      otherCities: makeOtherCityList(viewCity, savedCities, metaById),
      isViewingOther: Boolean(stateCity && this._originCity && stateCity !== this._originCity),
      viewingCityName: metaById[stateCity] || this.data.cityName || stateCity,
      originCity: this._originCity || '',
      originCityName: this._originCity ? (metaById[this._originCity] || this._originCity) : '',
    });
  },

  selectViewCity(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const city = dataset.city;
    if (!trips.validCity(city)) {
      this.setNotice('城市参数无效。', 'error');
      return;
    }
    if (!this._cityMetaById || !Object.keys(this._cityMetaById).length) {
      this._cityMetaById = this.buildCityMetaMap();
    }
    if (!trips.validCity(this._viewCityOverride)) {
      this._viewCityBaseGlobal = this.currentCity();
    } else if (!trips.validCity(this._viewCityBaseGlobal)) {
      this._viewCityBaseGlobal = this.currentCity();
    }
    this._routeParam = '';
    this._sharePreview = null;
    this._handledShareKey = '';
    this._shareDismissed = false;
    this._shareApplied = false;
    this._importPreview = null;
    if (!this._viewCityOverride || !trips.validCity(this._originCity)) {
      this._originCity = this._loadedCity || this.city || '';
    }
    this._viewCityOverride = city;
    this.setData({
      city: city,
      cityName: this._cityMetaById[city] || city,
      sharePreview: null,
      shareError: '',
      importOpen: false,
      importText: '',
      importPreview: null,
      importError: '',
      exportOpen: false,
      exportText: '',
      sharePath: '',
      floorOverviewOpen: false,
      showFloorOverview: false,
      notice: '',
      noticeKind: 'info',
    });
    if (this.trips && this._loadedCity === city) {
      this._loadSeq += 1;
      this._pendingCity = '';
      this._pendingPromise = null;
      this.city = city;
      this._loaded = true;
      const staleIds = Object.keys(this.staleIds || {});
      const result = this.trips.update(city, this.currentStores, { staleIds: staleIds });
      this.setData({ city: city, loading: false, error: '', storageOk: Boolean(result && result.storageOk) });
      this.refreshView();
      return;
    }
    return this.load(city);
  },

  setNotice(text, kind) {
    this.setData({ notice: text || '', noticeKind: kind || 'info' });
  },

  syncStorageState() {
    if (!this.trips) return;
    const state = this.trips.getState();
    if (state.storageOk !== this.data.storageOk) this.setData({ storageOk: state.storageOk });
  },

  toggleCityPicker() {
    this.setData({ cityPickerOpen: !this.data.cityPickerOpen, cities: makeCityList(this.city) });
  },

  closeCityPicker() {
    this.setData({ cityPickerOpen: false });
  },

  selectCity(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const city = dataset.city;
    if (!trips.validCity(city)) {
      this.setNotice('城市参数无效。', 'error');
      return;
    }
    try {
      const app = getApp();
      if (app && app.globalData) app.globalData.city = city;
    } catch (err) {
      /* ignore */
    }
    try {
      wx.setStorageSync(CURRENT_CITY_KEY, city);
    } catch (err) {
      /* 存储失败不阻止本页切换 */
    }
    this._routeCityPinned = false;
    this._routeCity = '';
    this._viewCityOverride = '';
    this._viewCityBaseGlobal = '';
    this._originCity = '';
    this._routeParam = '';
    this._sharePreview = null;
    this._handledShareKey = '';
    this._shareDismissed = false;
    this._shareApplied = false;
    this.city = city;
    this.setData({
      cityPickerOpen: false,
      tab: 'favorites',
      sharePreview: null,
      shareError: '',
      floorOverviewOpen: false,
      showFloorOverview: false,
    });
    this.load(city);
  },

  goCities() {
    this._routeCityPinned = false;
    wx.navigateTo({ url: '/pages/cities/cities' });
  },

  toggleFloorOverview() {
    if (!this.data.showFloorOverview) {
      if (this.data.floorOverviewOpen) this.setData({ floorOverviewOpen: false });
      return;
    }
    this.setData({ floorOverviewOpen: !this.data.floorOverviewOpen });
  },

  switchTab(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const tab = dataset.tab === 'route' ? 'route' : 'favorites';
    this.setData({ tab: tab });
  },

  onDirectoryInput(e) {
    const raw = e && e.detail && typeof e.detail.value === 'string' ? e.detail.value : '';
    const value = raw.slice(0, 80);
    this.setData({ directoryQuery: value });
    this.refreshDirectory(value);
  },

  clearDirectoryQuery() {
    this.setData({ directoryQuery: '' });
    this.refreshDirectory('');
  },

  toggleFavorite(e) {
    const id = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    if (!this.trips) return;
    const result = this.trips.toggleFavorite(id);
    if (!result.ok) {
      this.setNotice(result.error || '收藏操作失败。', 'error');
      this.syncStorageState();
      return;
    }
    this.setNotice(result.active ? '已收藏。' : '已取消收藏。', 'info');
    this.refreshView();
  },

  toggleStop(e) {
    const id = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    if (!this.trips) return;
    const result = this.trips.toggleStop(id);
    if (!result.ok) {
      this.setNotice(result.error || '路线操作失败。', 'error');
      this.syncStorageState();
      return;
    }
    this.setNotice(result.active ? '已加入路线。' : '已移出路线。', 'info');
    this.refreshView();
  },

  removeStop(e) {
    const id = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    if (!this.trips) return;
    const result = this.trips.removeStop(id);
    if (!result.ok) {
      this.setNotice(result.error || '移除失败。', 'error');
      this.syncStorageState();
      return;
    }
    this.setNotice('已移出路线。', 'info');
    this.refreshView();
  },

  moveStop(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const id = dataset.id || '';
    const delta = Number(dataset.delta);
    if (!this.trips) return;
    const result = this.trips.moveStop(id, delta);
    if (!result.ok) {
      this.setNotice(result.error || '调整顺序失败。', 'error');
      this.syncStorageState();
      return;
    }
    if (result.moved) this.setNotice('已调整路线顺序。', 'info');
    this.refreshView();
  },

  clearRoute() {
    if (!this.trips || this.data.routeCount === 0) return;
    const cityAtOpen = this.city;
    wx.showModal({
      title: '清除路线',
      content: '确认清除当前城市的全部路线站点？',
      confirmText: '清除',
      success: (res) => {
        if (!res || !res.confirm) return;
        if (cityAtOpen !== this.city) return;
        const result = this.trips.clearRoute();
        if (!result.ok) {
          this.setNotice(result.error || '清除失败，请稍后重试。', 'error');
          this.syncStorageState();
          return;
        }
        this.setData({ floorOverviewOpen: false });
        this.setNotice('路线已清除。', 'info');
        this.refreshView();
      },
    });
  },

  clearFavorites() {
    if (!this.trips || this.data.favoriteCount === 0) return;
    const cityAtOpen = this.city;
    wx.showModal({
      title: '清除收藏',
      content: '确认清除当前城市的全部收藏门店？',
      confirmText: '清除',
      success: (res) => {
        if (!res || !res.confirm) return;
        if (cityAtOpen !== this.city) return;
        const result = this.trips.clearFavorites();
        if (!result.ok) {
          this.setNotice(result.error || '清除失败，请稍后重试。', 'error');
          this.syncStorageState();
          return;
        }
        this.setNotice('收藏已清除。', 'info');
        this.refreshView();
      },
    });
  },

  openStore(e) {
    const id = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    if (!trips.validId(id)) return;
    if (this.staleIds[id]) {
      this.setNotice('已迁址旧址不提供详情，请更新数据后查看。', 'error');
      return;
    }
    if (!this.storeById[id]) {
      this.setNotice('门店暂不可用。', 'error');
      return;
    }
    wx.navigateTo({ url: '/pages/store/store?id=' + encodeURIComponent(id) });
  },

  openLocation(e) {
    const id = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    if (!trips.validId(id)) return;
    if (this.staleIds[id]) {
      this.setNotice('已迁址旧址不提供导航。', 'error');
      return;
    }
    const store = this.storeById[id];
    if (!store) {
      this.setNotice('门店暂不可用。', 'error');
      return;
    }
    if (!hasUsableCoords(store)) {
      this.setNotice('该门店暂无可用坐标，无法导航。', 'error');
      return;
    }
    wx.openLocation({
      latitude: Number(store.latitude),
      longitude: Number(store.longitude),
      name: safeName(store, id),
      address: store.address || '',
      scale: 16,
    });
  },

  toggleImport() {
    if (this.data.importOpen) {
      this.closeImport();
      return;
    }
    this.setData({
      importOpen: true,
      importPreview: null,
      importError: '',
      exportOpen: false,
      sharePath: '',
    });
    this._importPreview = null;
  },

  closeImport() {
    this._importPreview = null;
    if (this.trips) this.trips.previewImport('');
    this.setData({ importOpen: false, importPreview: null, importError: '' });
  },

  onImportInput(e) {
    const raw = e && e.detail && typeof e.detail.value === 'string' ? e.detail.value : '';
    this._importPreview = null;
    if (this.trips) this.trips.previewImport('');
    this.setData({
      importText: raw.slice(0, MAX_IMPORT_CHARS + 1),
      importPreview: null,
      importError: '',
    });
  },

  previewImport() {
    if (!this.trips) return;
    const result = this.trips.previewImport(this.data.importText);
    if (!result.ok) {
      this._importPreview = null;
      this.setData({ importPreview: null, importError: result.error || '导入内容无法识别。' });
      return;
    }
    this._importPreview = result;
    this.setData({
      importError: '',
      importPreview: {
        ids: result.ids.slice(),
        names: result.ids.map((id) => safeName(this.storeById[id], id)),
        ignored: result.ignored,
        replaces: result.replaces,
        currentCount: result.currentCount,
        needsConfirm: result.needsConfirm,
      },
    });
  },

  cancelImportPreview() {
    this._importPreview = null;
    if (this.trips) this.trips.previewImport('');
    this.setData({ importPreview: null, importError: '' });
  },

  confirmImport() {
    const preview = this._importPreview;
    if (!preview) return;
    const content = preview.replaces
      ? '当前路线已有 ' + preview.currentCount + ' 站，确认用导入路线覆盖？'
      : '确认导入 ' + preview.ids.length + ' 站路线？';
    wx.showModal({
      title: '确认导入路线',
      content: content,
      confirmText: '导入',
      success: (res) => {
        if (!res || !res.confirm) return;
        this.applyImportPreview();
      },
    });
  },

  applyImportPreview() {
    const preview = this._importPreview;
    if (!preview || !this.trips) return;
    const result = this.trips.applyImport(preview, true);
    if (!result.ok) {
      this.syncStorageState();
      this.setData({ importError: result.error || '导入失败，请稍后重试。' });
      return;
    }
    this._importPreview = null;
    this.setData({
      importOpen: false,
      importText: '',
      importPreview: null,
      importError: '',
      tab: 'route',
    });
    this.setNotice('已导入路线，共 ' + result.route.length + ' 站。', 'info');
    this.refreshView();
  },

  toggleExport() {
    if (this.data.exportOpen) {
      this.setData({ exportOpen: false });
      return;
    }
    if (!this.trips || this.data.routeCount === 0) {
      this.setNotice('当前路线为空，无法导出。', 'error');
      return;
    }
    this.setData({
      exportOpen: true,
      exportText: this.trips.exportRouteJson(),
      importOpen: false,
      importPreview: null,
      importError: '',
      sharePath: '',
    });
  },

  closeExport() {
    this.setData({ exportOpen: false });
  },

  copyExport() {
    const text = this.data.exportText;
    if (!text) return;
    wx.setClipboardData({
      data: text,
      success: () => {
        this.setNotice('导出 JSON 已复制。', 'info');
      },
      fail: () => {
        this.setNotice('复制失败，请手动选择 JSON 文本复制。', 'error');
      },
    });
  },

  makeSharePath() {
    if (!this.trips) return { ok: false, error: '路线尚未加载。' };
    const built = this.trips.buildShareQuery();
    if (!built.ok) return { ok: false, error: built.error || '无法生成分享路径。' };
    return { ok: true, path: SHARE_BASE_PATH + '?' + built.query };
  },

  buildSharePath() {
    const built = this.makeSharePath();
    if (!built.ok) {
      this.setData({ sharePath: '', sharePreview: null, shareError: '' });
      this.setNotice(built.error, 'error');
      return built;
    }
    this.setData({ sharePath: built.path, shareError: '' });
    this.setNotice('已生成分享路径，仅含城市与门店 ID。', 'info');
    return built;
  },

  copySharePath() {
    let path = this.data.sharePath;
    if (!path) {
      const built = this.buildSharePath();
      if (!built.ok) return;
      path = built.path;
    }
    wx.setClipboardData({
      data: path,
      success: () => {
        this.setNotice('分享路径已复制。', 'info');
      },
      fail: () => {
        this.setNotice('复制失败，请手动复制分享路径。', 'error');
      },
    });
  },

  onShareAppMessage() {
    const built = this.makeSharePath();
    if (built.ok) return { title: 'arkmap 逛店路线', path: built.path };
    const city = trips.validCity(this.city) ? this.city : 'shanghai';
    return { title: 'arkmap 逛店路线', path: SHARE_BASE_PATH + '?city=' + encodeURIComponent(city) + '&tab=route' };
  },

  confirmShare() {
    const preview = this._sharePreview;
    if (!preview || preview.empty) return;
    const content = preview.replaces
      ? '当前路线已有 ' + preview.currentCount + ' 站，确认用分享路线覆盖？'
      : '确认导入分享路线，共 ' + preview.ids.length + ' 站？';
    wx.showModal({
      title: '确认导入分享路线',
      content: content,
      confirmText: '导入',
      success: (res) => {
        if (!res || !res.confirm) return;
        this.applySharePreview();
      },
    });
  },

  applySharePreview() {
    const preview = this._sharePreview;
    if (!preview || preview.empty || !this.trips) return;
    const result = this.trips.applyShare(preview, true);
    if (!result.ok) {
      this.syncStorageState();
      this.setData({ shareError: result.error || '导入分享路线失败，请稍后重试。' });
      return;
    }
    this._sharePreview = null;
    this._shareApplied = true;
    this.setData({ sharePreview: null, shareError: '', tab: 'route' });
    this.setNotice('已导入分享路线，共 ' + result.route.length + ' 站。', 'info');
    this.refreshView();
  },

  dismissShare() {
    this._sharePreview = null;
    this._shareDismissed = true;
    if (this.trips) this.trips.previewShare('');
    this.setData({ sharePreview: null, shareError: '' });
    this.setNotice('已忽略分享路线。', 'info');
  },
});
