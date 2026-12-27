const config = require('../../config.js');
const data = require('../../utils/data.js');

function dateText(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : '';
}

Page({
  data: {
    loading: true,
    error: '',
    cities: [],
    currentCity: config.defaultCity,
    version: '',
    source: 'bundled',
  },

  onLoad() {
    this.load();
  },

  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const result = await data.getManifest();
      const manifest = result.manifest;
      const current = getApp().globalData.city || config.defaultCity;
      const cities = Object.entries(manifest.cities || {}).map(([key, info]) => ({
        key,
        name: info.name,
        storeCount: info.store_count,
        updatedAt: dateText(info.updated_at) || dateText(manifest.generated_at) || '未知',
        version: info.version,
        isCurrent: key === current,
      }));
      this.setData({
        loading: false,
        cities,
        currentCity: current,
        version: manifest.version,
        source: result.source,
      });
    } catch (err) {
      this.setData({ loading: false, error: '城市列表加载失败：' + ((err && err.message) || err) });
    }
  },

  chooseCity(e) {
    const city = e.currentTarget.dataset.city;
    if (!city) return;
    getApp().globalData.city = city;
    getApp().globalData.lastLocation = null;
    try {
      wx.setStorageSync('arkmap:currentCity', city);
    } catch (err) {
      // ignore
    }
    wx.switchTab({ url: '/pages/nearby/nearby' });
  },

  clearCache() {
    data.clearCache();
    wx.showToast({ title: '已清除数据缓存', icon: 'none' });
    this.load();
  },
});
