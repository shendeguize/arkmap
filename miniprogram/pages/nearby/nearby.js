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
    source: 'bundled',
    stale: false,
    version: '',
    updatedAt: '',
    visibleCount: 0,
  },

  onLoad() {
    this.load();
  },

  onShow() {
    if (this.loaded) this.load();
  },

  async onPullDownRefresh() {
    await this.load();
    wx.stopPullDownRefresh();
  },

  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const city = getApp().globalData.city || config.defaultCity;
      const result = await data.loadCityData(city);
      this.cityPkg = result.cityPkg;
      this.loaded = true;
      const stores = (result.cityPkg.stores || []).map((store) => ({
        ...store,
        distance: null,
        distanceText: '',
        levelLabel: LEVEL_LABELS[store.arknights_level] || '方舟相关度待核实',
        verifyLabel: VERIFY_LABELS[store.verification] || store.verification,
        statusLabel: STATUS_LABELS[store.status] || store.status,
        productsText: (store.product_types || []).map((p) => PRODUCT_LABELS[p] || p).join(' / '),
      }));
      const userLoc = getApp().globalData.lastLocation;
      if (userLoc) {
        this.applyStores(stores, userLoc, result, city);
      } else {
        this.applyStores(stores, null, result, city);
      }
    } catch (err) {
      this.setData({
        loading: false,
        error: '数据加载失败：' + ((err && err.message) || err),
      });
    }
  },

  applyStores(stores, userLoc, result, city) {
    const withDistance = stores.map((store) => {
      if (!userLoc) return store;
      const km = geo.haversineKm(userLoc.latitude, userLoc.longitude, store.latitude, store.longitude);
      return { ...store, distance: km, distanceText: geo.formatDistance(km) };
    });
    const sorted = sortStores(withDistance, Boolean(userLoc));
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
    const center = userLoc
      ? { lat: userLoc.latitude, lng: userLoc.longitude }
      : {
          lat: (result.cityPkg.stores || []).reduce((sum, s) => sum + s.latitude, 0) /
            Math.max(1, (result.cityPkg.stores || []).length) || 31.2304,
          lng: (result.cityPkg.stores || []).reduce((sum, s) => sum + s.longitude, 0) /
            Math.max(1, (result.cityPkg.stores || []).length) || 121.4737,
        };
    this.setData({
      city,
      cityName: result.cityPkg.city_name || city,
      stores: sorted,
      markers,
      markerStores: topMarkers,
      mapCenter: center,
      mapScale: userLoc ? 13 : 12,
      loading: false,
      error: '',
      hasLocation: Boolean(userLoc),
      locationState: userLoc ? 'granted' : this.data.locationState,
      source: result.source,
      stale: Boolean(result.stale),
      version: result.manifest.version,
      updatedAt: result.cityPkg.updated_at || result.manifest.generated_at,
      visibleCount: sorted.length,
    });
  },

  locate() {
    if (this.data.locationState === 'loading') return;
    if (!this.cityPkg) {
      wx.showToast({ title: '数据尚未加载完成', icon: 'none' });
      return;
    }
    this.setData({ locationState: 'loading' });
    wx.getLocation({
      type: 'gcj02',
      success: (loc) => {
        getApp().globalData.lastLocation = { latitude: loc.latitude, longitude: loc.longitude };
        const stores = (this.data.stores || []).map((s) => ({ ...s }));
        const result = {
          cityPkg: this.cityPkg,
          manifest: { version: this.data.version, generated_at: this.data.updatedAt },
          source: this.data.source,
          stale: this.data.stale,
        };
        this.setData({ locationState: 'granted' });
        this.applyStores(stores, getApp().globalData.lastLocation, result, this.data.city);
        wx.showToast({ title: '已按距离排序', icon: 'none' });
      },
      fail: () => {
        this.setData({ locationState: 'denied', hasLocation: false });
        wx.showToast({ title: '未授权定位，可手动选城市', icon: 'none' });
      },
    });
  },

  clearLocation() {
    getApp().globalData.lastLocation = null;
    this.setData({ hasLocation: false, locationState: 'idle' });
    this.load();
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
