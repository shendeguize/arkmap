const config = require('../../config.js');
const data = require('../../utils/data.js');
const search = require('../../utils/search.js');
const { recordCountText } = require('../../utils/record-copy.js');
const {
  LEVEL_LABELS,
  VERIFY_LABELS,
  PRODUCT_LABELS,
  BOX_STATUS_LABELS,
} = require('../../utils/constants.js');

function dateText(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : '';
}

function cleanNote(value) {
  if (typeof value !== 'string') return '';
  return value
    // 仅移除独立出现的内部来源编号（如 S1、S1/S12），保留 iOS16、PS5、Switch 2 等商品名
    .replace(/(^|[\s；;，,、。：:（(【\["'“”])S\d+(?:\s*\/\s*S?\d+)*(?=\s|$|[；;，,、。：:）)】\]])[ \t]*/g, '$1')
    .replace(/[；;]/g, '，')
    .replace(/\s+/g, ' ')
    .replace(/^[，,、\s]+/, '')
    .replace(/[，,、\s]+$/, '')
    .trim();
}

function withDates(store) {
  return {
    ...store,
    levelLabel: LEVEL_LABELS[store.arknights_level] || '方舟相关度待核实',
    verifyLabel: VERIFY_LABELS[store.verification] || store.verification,
    productsText: (store.product_types || []).map((p) => PRODUCT_LABELS[p] || p).join(' / '),
    verifyDateText: dateText(store.last_verified_at) || '未知',
    locationText:
      store.mall ? store.mall + (store.floor ? ' · ' + store.floor : '') : store.address || '',
    observationText: recordCountText(store.observation_count),
  };
}

Page({
  data: {
    loading: true,
    error: '',
    query: '',
    recentSearches: [],
    skeletonItems: [1, 2, 3],
    mode: 'store',
    allStores: [],
    allBoxes: [],
    stores: [],
    boxes: [],
    selectedBox: null,
    boxStores: [],
    city: config.defaultCity,
    version: '',
    updatedAt: '',
    source: 'bundled',
    stale: false,
  },

  onLoad() {
    this.loadRecent();
    this.load();
  },

  onShow() {
    this.loadRecent();
    const city = getApp().globalData.city || config.defaultCity;
    if (this.loaded && city !== this.city) {
      this.setData({ selectedBox: null, boxStores: [] });
      this.load();
    }
    try {
      const q = wx.getStorageSync('arkmap:searchQuery');
      if (q) {
        wx.removeStorageSync('arkmap:searchQuery');
        this.setData({ query: q, mode: 'box', selectedBox: null, boxStores: [] });
        if (this.loaded) this.runSearch();
      }
    } catch (err) {
      // ignore
    }
  },

  loadRecent() {
    try {
      const list = wx.getStorageSync('arkmap:recentSearches');
      if (Array.isArray(list)) this.setData({ recentSearches: list.slice(0, 5) });
    } catch (err) {
      // ignore
    }
  },

  saveRecent(value) {
    const q = String(value || '').trim();
    if (!q) return;
    const next = [q, ...(this.data.recentSearches || []).filter((x) => x !== q)].slice(0, 5);
    try {
      wx.setStorageSync('arkmap:recentSearches', next);
    } catch (err) {
      // ignore
    }
    this.setData({ recentSearches: next });
  },

  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const city = getApp().globalData.city || config.defaultCity;
      const result = await data.loadCityData(city);
      this.cityPkg = result.cityPkg;
      const allStores = (result.cityPkg.stores || []).map(withDates);
      const allBoxes = ((result.catalog && result.catalog.boxes) || []).map((box) => ({
        ...box,
        statusLabel: BOX_STATUS_LABELS[box.status] || box.status,
        operatorsText: (box.operators || []).join('、'),
        operatorsNoteText: cleanNote(box.operators_note),
        notesText: cleanNote(box.notes),
      }));
      this.loaded = true;
      this.setData(
        {
          loading: false,
          allStores,
          allBoxes,
          city,
          version: result.manifest.version,
          updatedAt:
            dateText(result.cityPkg.updated_at) ||
            dateText(result.manifest && result.manifest.generated_at) ||
            '未知',
          source: result.source,
          stale: Boolean(result.stale),
        },
        () => this.runSearch()
      );
    } catch (err) {
      this.setData({ loading: false, error: '搜索信息暂时无法加载，请检查网络后重试' });
    }
  },

  runSearch() {
    const query = this.data.query;
    if (this.data.mode === 'box') {
      const boxes = search.searchBoxes(this.data.allBoxes, query);
      const selectedStillVisible =
        this.data.selectedBox &&
        boxes.some((box) => box.id === this.data.selectedBox.id);
      this.setData({
        boxes,
        selectedBox: selectedStillVisible ? this.data.selectedBox : null,
        boxStores: selectedStillVisible ? this.data.boxStores : [],
      });
    } else {
      const stores = search.searchStores(this.data.allStores, query);
      this.setData({ stores });
    }
  },

  onInput(e) {
    this.setData({ query: e.detail.value || '', selectedBox: null, boxStores: [] }, () => this.runSearch());
  },

  onConfirm(e) {
    const q = (e && e.detail && e.detail.value) || this.data.query;
    this.saveRecent(q);
    const query = q || '';
    const patch = { query };
    if (query !== this.data.query) {
      patch.selectedBox = null;
      patch.boxStores = [];
    }
    this.setData(patch, () => this.runSearch());
  },

  useRecent(e) {
    const q = e.currentTarget.dataset.query;
    if (!q) return;
    this.setData({ query: q, selectedBox: null, boxStores: [] }, () => this.runSearch());
  },

  clearRecent() {
    try {
      wx.removeStorageSync('arkmap:recentSearches');
    } catch (err) {
      // ignore
    }
    this.setData({ recentSearches: [] });
  },

  clearQuery() {
    this.setData({ query: '', selectedBox: null, boxStores: [] }, () => this.runSearch());
  },

  switchMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (!mode || mode === this.data.mode) return;
    this.setData({ mode, selectedBox: null, boxStores: [] }, () => this.runSearch());
  },

  selectBox(e) {
    const id = e.currentTarget.dataset.id;
    const box = this.data.allBoxes.find((b) => b.id === id);
    if (!box) return;
    this.saveRecent(this.data.query);
    const boxStores = search
      .storesForBox(this.cityPkg, box.id)
      .map(withDates);
    this.setData({ selectedBox: box, boxStores });
  },

  clearSelectedBox() {
    this.setData({ selectedBox: null, boxStores: [] });
  },

  openStore(e) {
    const id = e.currentTarget.dataset.id;
    this.saveRecent(this.data.query);
    if (id) wx.navigateTo({ url: '/pages/store/store?id=' + encodeURIComponent(id) });
  },
});
