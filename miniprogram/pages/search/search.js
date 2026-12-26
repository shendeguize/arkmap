const config = require('../../config.js');
const data = require('../../utils/data.js');
const search = require('../../utils/search.js');
const {
  LEVEL_LABELS,
  VERIFY_LABELS,
  PRODUCT_LABELS,
  BOX_STATUS_LABELS,
} = require('../../utils/constants.js');

Page({
  data: {
    loading: true,
    error: '',
    query: '',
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
  },

  onLoad() {
    this.load();
  },

  onShow() {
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

  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const city = getApp().globalData.city || config.defaultCity;
      const result = await data.loadCityData(city);
      this.cityPkg = result.cityPkg;
      const allStores = (result.cityPkg.stores || []).map((store) => ({
        ...store,
        levelLabel: LEVEL_LABELS[store.arknights_level] || '方舟相关度待核实',
        verifyLabel: VERIFY_LABELS[store.verification] || store.verification,
        productsText: (store.product_types || []).map((p) => PRODUCT_LABELS[p] || p).join(' / '),
      }));
      const allBoxes = ((result.catalog && result.catalog.boxes) || []).map((box) => ({
        ...box,
        statusLabel: BOX_STATUS_LABELS[box.status] || box.status,
        operatorsText: (box.operators || []).join('、'),
      }));
      this.loaded = true;
      this.setData(
        {
          loading: false,
          allStores,
          allBoxes,
          city,
          version: result.manifest.version,
          updatedAt: result.cityPkg.updated_at || result.manifest.generated_at,
          source: result.source,
        },
        () => this.runSearch()
      );
    } catch (err) {
      this.setData({ loading: false, error: '搜索数据加载失败：' + ((err && err.message) || err) });
    }
  },

  runSearch() {
    const query = this.data.query;
    if (this.data.mode === 'box') {
      const boxes = search.searchBoxes(this.data.allBoxes, query);
      this.setData({ boxes });
    } else {
      const stores = search.searchStores(this.data.allStores, query);
      this.setData({ stores });
    }
  },

  onInput(e) {
    this.setData({ query: e.detail.value || '', selectedBox: null, boxStores: [] }, () => this.runSearch());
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
    const boxStores = search
      .storesForBox(this.cityPkg, box.id)
      .map((store) => ({
        ...store,
        levelLabel: LEVEL_LABELS[store.arknights_level] || '方舟相关度待核实',
        verifyLabel: VERIFY_LABELS[store.verification] || store.verification,
        productsText: (store.product_types || []).map((p) => PRODUCT_LABELS[p] || p).join(' / '),
      }));
    this.setData({ selectedBox: box, boxStores });
  },

  clearSelectedBox() {
    this.setData({ selectedBox: null, boxStores: [] });
  },

  openStore(e) {
    const id = e.currentTarget.dataset.id;
    if (id) wx.navigateTo({ url: '/pages/store/store?id=' + encodeURIComponent(id) });
  },
});
