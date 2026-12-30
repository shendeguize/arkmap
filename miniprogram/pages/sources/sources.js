const config = require('../../config.js');
const data = require('../../utils/data.js');
const geo = require('../../utils/geo.js');
const scope = require('../../utils/record-scope.js');

function dateText(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : '';
}

Page({
  data: {
    loading: true,
    error: '',
    cityName: '上海',
    updatedAt: '',
    storeCount: 0,
    observationCount: 0,
    branchObservationCount: 0,
    stale: false,
    showMore: false,
    freshness: { recent: 0, recentIntel: 0, confirmBeforeVisit: 0, historical: 0 },
    precision: { store: 0, mall: 0, area: 0 },
    schemaUrl: config.repoUrl + '/blob/main/docs/data-schema.md',
    issuesUrl: config.repoUrl + '/issues',
    privacyUrl: config.siteUrl + '/privacy.html',
    termsUrl: config.siteUrl + '/terms.html',
    licenseUrl: config.repoUrl + '/blob/main/docs/license-data.md',
  },

  onLoad() {
    this.load();
  },

  async onShow() {
    if (this.loaded) this.load();
  },

  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const city = getApp().globalData.city || config.defaultCity;
      const result = await data.loadCityData(city);
      this.loaded = true;
      const stores = result.cityPkg.stores || [];
      const observations = result.cityPkg.observations || [];
      // 分店级记录：排除品牌公告与迁址前旧目击，不能把品牌/旧址记录算作本店记录。
      let branchObservationCount = 0;
      for (const store of stores) {
        branchObservationCount += scope.branchObservations(store, observations).length;
      }
      const freshness = { recent: 0, recentIntel: 0, confirmBeforeVisit: 0, historical: 0 };
      for (const obs of observations) {
        const key = geo.freshness(obs.observed_at).key;
        if (key === 'recent') freshness.recent++;
        else if (key === 'recent-intel') freshness.recentIntel++;
        else if (key === 'confirm-before-visit') freshness.confirmBeforeVisit++;
        else freshness.historical++;
      }
      const precision = { store: 0, mall: 0, area: 0 };
      for (const store of stores) {
        const p = store.coordinate_precision || 'mall';
        if (precision[p] !== undefined) precision[p]++;
      }
      const cityName = result.cityPkg.city_name || (result.manifest && result.manifest.cities && result.manifest.cities[city] && result.manifest.cities[city].name) || '';
      this.setData({
        loading: false,
        cityName,
        updatedAt: dateText(result.cityPkg.updated_at) || dateText(result.manifest.generated_at) || '未知',
        storeCount: stores.length,
        observationCount: observations.length,
        branchObservationCount,
        stale: Boolean(result.stale),
        freshness,
        precision,
      });
    } catch (err) {
      this.setData({ loading: false, error: '来源说明暂时无法加载' });
    }
  },

  toggleMore() {
    this.setData({ showMore: !this.data.showMore });
  },

  copyLink(e) {
    const url = e.currentTarget.dataset.url;
    if (url) wx.setClipboardData({ data: url });
  },
});
