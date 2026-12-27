const config = require('../../config.js');
const data = require('../../utils/data.js');
const geo = require('../../utils/geo.js');
const {
  LEVEL_LABELS,
  VERIFY_LABELS,
  PRODUCT_LABELS,
  STATUS_LABELS,
} = require('../../utils/constants.js');

const LEVEL_WEIGHT = { main: 0, many: 1, some: 2, formerly: 3, unknown: 4, none: 5 };
const VERIFY_WEIGHT = { reviewed: 0, published: 0, corroborated: 1, dormant: 2 };
const LEVEL_FILTERS = [
  { value: 'all', label: '全部' },
  { value: 'some-plus', label: '有方舟谷+' },
  { value: 'main-many', label: '主营/较多' },
];
const RADIUS_FILTERS = [
  { value: 0, label: '不限距离' },
  { value: 3, label: '3km 内' },
  { value: 10, label: '10km 内' },
];
const LOCATE_TIMEOUT_MS = 15000;

function isExplicitLocationDenial(err) {
  const msg = String((err && (err.errMsg || err.message)) || '').toLowerCase();
  return /auth\s*den(?:y|ied)/.test(msg) || /user\s*den(?:y|ied)/.test(msg);
}

function dateText(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : '';
}

function sortStores(stores, hasLocation) {
  return [...stores].sort((a, b) => {
    if (hasLocation && a.distance != null && b.distance != null) {
      if (a.distance !== b.distance) return a.distance - b.distance;
    }
    const lv = (LEVEL_WEIGHT[a.arknights_level] ?? 9) - (LEVEL_WEIGHT[b.arknights_level] ?? 9);
    if (lv !== 0) return lv;
    const vv = (VERIFY_WEIGHT[a.verification] ?? 9) - (VERIFY_WEIGHT[b.verification] ?? 9);
    if (vv !== 0) return vv;
    return String(b.last_verified_at || '').localeCompare(String(a.last_verified_at || ''));
  });
}

Page({
  data: {
    city: config.defaultCity,
    cityName: '上海',
    stores: [],
    markers: [],
    markerStores: [],
    mapCenter: { lat: 31.2304, lng: 121.4737 },
    mapScale: 12,
    loading: true,
    error: '',
    locationState: 'idle',
    hasLocation: false,
    locationText: '推荐排序',
    source: 'bundled',
    stale: false,
    version: '',
    updatedAt: '',
    visibleCount: 0,
    totalCount: 0,
    levelFilter: 'all',
    verifyFilter: 'all',
    radiusFilter: 0,
    levelFilters: LEVEL_FILTERS,
    radiusFilters: RADIUS_FILTERS,
    skeletonItems: [1, 2, 3],
  },

  onLoad() {
    this.load();
  },

  onShow() {
    if (this.loaded) this.load();
  },

  onUnload() {
    this.cancelPendingLocate();
  },

  async onPullDownRefresh() {
    await this.load();
    wx.stopPullDownRefresh();
  },

  cancelPendingLocate() {
    if (this._locateTimer) {
      clearTimeout(this._locateTimer);
      this._locateTimer = null;
    }
    this._locatePending = false;
    this._locateSeq = (this._locateSeq || 0) + 1;
    return this._locateSeq;
  },

  async load() {
    this.cancelPendingLocate();
    const patch = { loading: true, error: '' };
    if (this.data.locationState === 'loading') {
      patch.locationState = this.data.hasLocation ? 'granted' : 'idle';
    }
    this.setData(patch);
    try {
      const city = getApp().globalData.city || config.defaultCity;
      const result = await data.loadCityData(city);
      this.cityPkg = result.cityPkg;
      this.city = city;
      this.loaded = true;
      const userLoc = getApp().globalData.lastLocation;
      const baseStores = (result.cityPkg.stores || []).map((store) => ({
        ...store,
        distance: null,
        distanceText: '',
        levelLabel: LEVEL_LABELS[store.arknights_level] || '方舟相关度待核实',
        verifyLabel: VERIFY_LABELS[store.verification] || store.verification,
        statusLabel: STATUS_LABELS[store.status] || store.status,
        productsText: (store.product_types || []).map((p) => PRODUCT_LABELS[p] || p).join(' / '),
        verifyDateText: dateText(store.last_verified_at) || '未知',
        trusted: ['reviewed', 'published', 'corroborated'].includes(store.verification),
      }));
      this.allStores = baseStores.map((store) => this.withDistance(store, userLoc));
      this.setData(
        {
          city,
          cityName: result.cityPkg.city_name || city,
          loading: false,
          error: '',
          source: result.source,
          stale: Boolean(result.stale),
          version: result.manifest.version,
          updatedAt:
            dateText(result.cityPkg.updated_at) ||
            dateText(result.manifest && result.manifest.generated_at) ||
            '未知',
          hasLocation: Boolean(userLoc),
          locationState: userLoc ? 'granted' : 'idle',
          locationText: userLoc ? '已按距离排序' : '推荐排序',
          radiusFilter: userLoc ? this.data.radiusFilter : 0,
          mapCenter: userLoc
            ? { lat: userLoc.latitude, lng: userLoc.longitude }
            : this.cityCenter(baseStores),
          mapScale: userLoc ? 13 : 12,
          totalCount: baseStores.length,
        },
        () => this.applyFilters()
      );
    } catch (err) {
      this.setData({
        loading: false,
        error: '门店信息加载失败',
      });
    }
  },

  cityCenter(stores) {
    const list = stores && stores.length ? stores : this.cityPkg?.stores || [];
    if (!list.length) return { lat: 31.2304, lng: 121.4737 };
    return {
      lat: list.reduce((sum, s) => sum + s.latitude, 0) / list.length,
      lng: list.reduce((sum, s) => sum + s.longitude, 0) / list.length,
    };
  },

  withDistance(store, loc) {
    if (!loc) return { ...store, distance: null, distanceText: '' };
    const km = geo.haversineKm(loc.latitude, loc.longitude, store.latitude, store.longitude);
    return { ...store, distance: km, distanceText: geo.formatDistance(km) };
  },

  applyFilters() {
    const { levelFilter, verifyFilter, radiusFilter, hasLocation } = this.data;
    const filtered = (this.allStores || []).filter((store) => {
      if (levelFilter === 'some-plus' && !['some', 'many', 'main'].includes(store.arknights_level)) {
        return false;
      }
      if (levelFilter === 'main-many' && !['main', 'many'].includes(store.arknights_level)) {
        return false;
      }
      if (verifyFilter === 'verified' && !store.trusted) {
        return false;
      }
      if (hasLocation && radiusFilter > 0 && (store.distance == null || store.distance > radiusFilter)) {
        return false;
      }
      return true;
    });
    const sorted = sortStores(filtered, hasLocation);
    const topMarkers = sorted.slice(0, 50);
    const markers = topMarkers.map((store, index) => ({
      id: index,
      latitude: store.latitude,
      longitude: store.longitude,
      title: store.name,
      iconPath: '/assets/marker.png',
      width: 30,
      height: 30,
      callout: {
        content: store.name,
        display: 'BYCLICK',
        padding: 6,
        borderRadius: 6,
        fontSize: 12,
      },
    }));
    this.setData({
      stores: sorted,
      markers,
      markerStores: topMarkers,
      visibleCount: sorted.length,
    });
  },

  locate() {
    if (this._locatePending || this.data.locationState === 'loading') return;
    if (!this.cityPkg) {
      wx.showToast({ title: '门店信息还在加载', icon: 'none' });
      return;
    }
    const seq = this.cancelPendingLocate();
    const startedCity = getApp().globalData.city || config.defaultCity;
    this._locatePending = true;
    this.setData({ locationState: 'loading' });

    const cityChanged = () => (getApp().globalData.city || config.defaultCity) !== startedCity;
    const settle = () => {
      if (!this._locatePending || this._locateSeq !== seq) return false;
      this._locatePending = false;
      if (this._locateTimer) {
        clearTimeout(this._locateTimer);
        this._locateTimer = null;
      }
      return true;
    };
    const applySuccess = (loc) => {
      if (!settle()) return;
      if (cityChanged()) {
        this.setData({ locationState: this.data.hasLocation ? 'granted' : 'idle' });
        return;
      }
      getApp().globalData.lastLocation = { latitude: loc.latitude, longitude: loc.longitude };
      this.allStores = (this.allStores || []).map((store) =>
        this.withDistance(store, getApp().globalData.lastLocation)
      );
      this.setData(
        {
          locationState: 'granted',
          hasLocation: true,
          locationText: '已按距离排序',
          mapCenter: { lat: loc.latitude, lng: loc.longitude },
          mapScale: 13,
        },
        () => this.applyFilters()
      );
      wx.showToast({ title: '已按距离排序', icon: 'none' });
    };
    const applyFailure = (err) => {
      if (!settle()) return;
      if (cityChanged()) {
        this.setData({ locationState: this.data.hasLocation ? 'granted' : 'idle' });
        return;
      }
      const denied = isExplicitLocationDenial(err);
      const text = denied ? '未授权定位，可手动选城市' : '定位暂不可用，可手动选城市';
      getApp().globalData.lastLocation = null;
      this.allStores = (this.allStores || []).map((store) => this.withDistance(store, null));
      this.setData(
        {
          locationState: denied ? 'denied' : 'unavailable',
          hasLocation: false,
          radiusFilter: 0,
          locationText: text,
          mapCenter: this.cityCenter(this.allStores),
          mapScale: 12,
        },
        () => this.applyFilters()
      );
      wx.showToast({ title: text, icon: 'none' });
    };

    this._locateTimer = setTimeout(() => {
      this._locateTimer = null;
      applyFailure(null);
    }, LOCATE_TIMEOUT_MS);

    try {
      wx.getLocation({
        type: 'gcj02',
        success: applySuccess,
        fail: applyFailure,
      });
    } catch (err) {
      applyFailure(err);
    }
  },

  clearLocation() {
    this.cancelPendingLocate();
    getApp().globalData.lastLocation = null;
    this.allStores = (this.allStores || []).map((store) =>
      this.withDistance(store, null)
    );
    this.setData(
      {
        hasLocation: false,
        locationState: 'idle',
        radiusFilter: 0,
        locationText: '推荐排序',
        mapCenter: this.cityCenter(this.allStores),
        mapScale: 12,
      },
      () => this.applyFilters()
    );
  },

  setLevelFilter(e) {
    const value = e.currentTarget.dataset.value;
    if (!value || value === this.data.levelFilter) return;
    this.setData({ levelFilter: value }, () => this.applyFilters());
  },

  setRadiusFilter(e) {
    const value = Number(e.currentTarget.dataset.value) || 0;
    if (!this.data.hasLocation) {
      wx.showToast({ title: '先定位才能按距离筛选', icon: 'none' });
      return;
    }
    if (value === this.data.radiusFilter) return;
    this.setData({ radiusFilter: value }, () => this.applyFilters());
  },

  toggleVerifyFilter() {
    this.setData(
      { verifyFilter: this.data.verifyFilter === 'verified' ? 'all' : 'verified' },
      () => this.applyFilters()
    );
  },

  clearFilters() {
    this.setData({ levelFilter: 'all', verifyFilter: 'all', radiusFilter: 0 }, () => this.applyFilters());
  },

  onMarkerTap(e) {
    const store = (this.data.markerStores || [])[e.markerId];
    if (store) this.openStoreById(store.id);
  },

  openStore(e) {
    this.openStoreById(e.currentTarget.dataset.id);
  },

  openStoreById(id) {
    if (!id) return;
    wx.navigateTo({ url: '/pages/store/store?id=' + encodeURIComponent(id) });
  },

  goCities() {
    wx.navigateTo({ url: '/pages/cities/cities' });
  },

  goSearch() {
    wx.switchTab({ url: '/pages/search/search' });
  },

  goSources() {
    wx.switchTab({ url: '/pages/sources/sources' });
  },

  onShareAppMessage() {
    return {
      title: 'arkmap：明日方舟非官方玩家共建谷店地图',
      path: '/pages/nearby/nearby',
    };
  },
});
