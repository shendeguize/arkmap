const config = require('../../config.js');
const data = require('../../utils/data.js');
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
function dateText(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : '';
}

function sortStores(stores) {
  return [...stores].sort((a, b) => {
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
    source: 'bundled',
    stale: false,
    version: '',
    updatedAt: '',
    visibleCount: 0,
    totalCount: 0,
    levelFilter: 'all',
    verifyFilter: 'all',
    mallFilter: 'all',
    levelFilters: LEVEL_FILTERS,
    mallFilters: [{ value: 'all', label: '全部商圈' }],
    skeletonItems: [1, 2, 3],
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

  async load(options = {}) {
    const city = getApp().globalData.city || config.defaultCity;
    const cityChanged = Boolean(this.loaded && this.city && this.city !== city);
    const resetFilters = Boolean(options.resetFilters || !this.loaded || cityChanged);
    this.setData({ loading: true, error: '' });
    try {
      const result = await data.loadCityData(city);
      this.cityPkg = result.cityPkg;
      this.city = city;
      this.loaded = true;
      const baseStores = (result.cityPkg.stores || []).map((store) => ({
        ...store,
        levelLabel: LEVEL_LABELS[store.arknights_level] || '方舟相关度待核实',
        verifyLabel: VERIFY_LABELS[store.verification] || store.verification,
        statusLabel: STATUS_LABELS[store.status] || store.status,
        productsText: (store.product_types || []).map((p) => PRODUCT_LABELS[p] || p).join(' / '),
        verifyDateText: dateText(store.last_verified_at) || '未知',
        trusted: ['reviewed', 'published', 'corroborated'].includes(store.verification),
      }));
      this.allStores = baseStores;
      const malls = [];
      for (const store of baseStores) {
        if (store.mall && !malls.includes(store.mall)) malls.push(store.mall);
      }
      const mallFilters = [
        { value: 'all', label: '全部商圈' },
        ...malls.map((mall) => ({ value: mall, label: mall })),
      ];
      const keepMall =
        !resetFilters && mallFilters.some((item) => item.value === this.data.mallFilter)
          ? this.data.mallFilter
          : 'all';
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
          levelFilter: resetFilters ? 'all' : this.data.levelFilter,
          verifyFilter: resetFilters ? 'all' : this.data.verifyFilter,
          mallFilter: keepMall,
          mallFilters,
          mapCenter: this.cityCenter(baseStores),
          mapScale: 12,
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

  applyFilters() {
    const { levelFilter, verifyFilter, mallFilter } = this.data;
    const filtered = (this.allStores || []).filter((store) => {
      if (mallFilter !== 'all' && store.mall !== mallFilter) {
        return false;
      }
      if (levelFilter === 'some-plus' && !['some', 'many', 'main'].includes(store.arknights_level)) {
        return false;
      }
      if (levelFilter === 'main-many' && !['main', 'many'].includes(store.arknights_level)) {
        return false;
      }
      if (verifyFilter === 'verified' && !store.trusted) {
        return false;
      }
      return true;
    });
    const sorted = sortStores(filtered);
    const mapCenter = this.cityCenter(sorted.length ? sorted : this.allStores || []);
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
      mapCenter,
      visibleCount: sorted.length,
    });
  },

  setLevelFilter(e) {
    const value = e.currentTarget.dataset.value;
    if (!value || value === this.data.levelFilter) return;
    this.setData({ levelFilter: value }, () => this.applyFilters());
  },

  setMallFilter(e) {
    const value = e.currentTarget.dataset.value;
    if (!value || value === this.data.mallFilter) return;
    this.setData({ mallFilter: value }, () => this.applyFilters());
  },

  toggleVerifyFilter() {
    this.setData(
      { verifyFilter: this.data.verifyFilter === 'verified' ? 'all' : 'verified' },
      () => this.applyFilters()
    );
  },

  clearFilters() {
    this.setData({ levelFilter: 'all', verifyFilter: 'all', mallFilter: 'all' }, () => this.applyFilters());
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

  onShareAppMessage() {
    return {
      title: 'arkmap：明日方舟非官方玩家共建谷店地图',
      path: '/pages/nearby/nearby',
    };
  },
});
