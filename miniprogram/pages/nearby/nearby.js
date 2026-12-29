const config = require('../../config.js');
const data = require('../../utils/data.js');
const { recordCountText } = require('../../utils/record-copy.js');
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
  { value: 'some-plus', label: '有方舟谷及以上' },
  { value: 'main-many', label: '主营或方舟谷较多' },
];
const MAX_MARKER_LOCATIONS = 50;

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

function coordinateKey(store) {
  return `${store.latitude},${store.longitude}`;
}

function groupTitle(stores) {
  if (stores.length === 1) return stores[0].name;
  const malls = stores.map((store) => store.mall).filter(Boolean);
  if (malls.length && malls.every((mall) => mall === malls[0])) return malls[0];
  return `${stores[0].name}等`;
}

// 按筛选后门店的实际坐标聚合，不修改、不偏移坐标；保持排序后的首次出现顺序
function groupStoresByCoordinate(stores) {
  const groups = [];
  const byKey = new Map();
  for (const store of stores) {
    const key = coordinateKey(store);
    let group = byKey.get(key);
    if (!group) {
      group = {
        key,
        latitude: store.latitude,
        longitude: store.longitude,
        stores: [],
        count: 0,
        title: '',
      };
      byKey.set(key, group);
      groups.push(group);
    }
    group.stores.push(store);
  }
  for (const group of groups) {
    group.count = group.stores.length;
    group.title = groupTitle(group.stores);
  }
  return groups;
}

function closedGroupPatch() {
  return {
    selectedGroupKey: '',
    selectedGroup: null,
    groupPanelOpen: false,
  };
}

Page({
  data: {
    city: config.defaultCity,
    cityName: '上海',
    stores: [],
    markers: [],
    markerStores: [],
    markerGroups: [],
    selectedGroupKey: '',
    selectedGroup: null,
    groupPanelOpen: false,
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
        recordText: recordCountText(store.observation_count),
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
    const markerGroups = groupStoresByCoordinate(sorted)
      .slice(0, MAX_MARKER_LOCATIONS)
      .map((group, index) => ({ ...group, id: index }));
    const markers = markerGroups.map((group) => {
      const marker = {
        id: group.id,
        latitude: group.latitude,
        longitude: group.longitude,
        title: group.title,
        iconPath: '/assets/marker.png',
        width: 30,
        height: 30,
        callout: {
          content:
            group.count > 1
              ? `${group.title} · ${group.count}家门店，点击选择`
              : group.stores[0].name,
          display: 'BYCLICK',
          padding: 6,
          borderRadius: 6,
          fontSize: 12,
        },
      };
      if (group.count > 1) {
        marker.label = {
          content: String(group.count),
          color: '#ffffff',
          fontSize: 11,
          bgColor: '#1e6b4c',
          borderRadius: 10,
          padding: 2,
          textAlign: 'center',
          anchorX: 12,
          anchorY: -6,
        };
      }
      return marker;
    });
    const markerStores = markerGroups.map((group) => group.stores[0]);
    this.setData({
      stores: sorted,
      markers,
      markerStores,
      markerGroups,
      ...closedGroupPatch(),
      mapCenter,
      visibleCount: sorted.length,
    });
  },

  setLevelFilter(e) {
    const value = e.currentTarget.dataset.value;
    if (!value || value === this.data.levelFilter) return;
    this.setData({ levelFilter: value, ...closedGroupPatch() }, () => this.applyFilters());
  },

  setMallFilter(e) {
    const value = e.currentTarget.dataset.value;
    if (!value || value === this.data.mallFilter) return;
    this.setData({ mallFilter: value, ...closedGroupPatch() }, () => this.applyFilters());
  },

  toggleVerifyFilter() {
    this.setData(
      { verifyFilter: this.data.verifyFilter === 'verified' ? 'all' : 'verified', ...closedGroupPatch() },
      () => this.applyFilters()
    );
  },

  clearFilters() {
    this.setData(
      { levelFilter: 'all', verifyFilter: 'all', mallFilter: 'all', ...closedGroupPatch() },
      () => this.applyFilters()
    );
  },

  markerIdFromEvent(e) {
    if (!e) return undefined;
    if (e.detail && e.detail.markerId !== undefined) return e.detail.markerId;
    return e.markerId;
  },

  onMarkerTap(e) {
    this.handleMarkerTap(e);
  },

  onCalloutTap(e) {
    this.handleMarkerTap(e);
  },

  handleMarkerTap(e) {
    const markerId = this.markerIdFromEvent(e);
    const group = (this.data.markerGroups || [])[markerId];
    if (!group) return;
    if (group.count === 1) {
      this.openStoreById(group.stores[0].id);
      return;
    }
    this.selectGroup(group.key);
  },

  selectGroup(key) {
    const group = (this.data.markerGroups || []).find((item) => item.key === key);
    if (!group) return;
    this.setData({
      selectedGroupKey: key,
      selectedGroup: group,
      groupPanelOpen: true,
    });
  },

  toggleGroupPanel() {
    if (!this.data.selectedGroup) return;
    this.setData({ groupPanelOpen: !this.data.groupPanelOpen });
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
