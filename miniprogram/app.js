const previewMode = require('./utils/preview-mode.js');

App({
  globalData: {
    city: 'shanghai',
  },
  onLaunch() {
    try {
      const saved = wx.getStorageSync('arkmap:currentCity');
      if (previewMode.isLocalPreview()) {
        const national = require('./utils/national.js');
        const cities = national.listCities();
        const validSaved = saved && cities.some((item) => item.id === saved);
        this.globalData.city = validSaved ? saved : national.defaultCity();
      } else if (saved) {
        this.globalData.city = saved;
      }
    } catch (e) {
      // ignore
    }
    // 预加载城市数据；后续页面命中内存缓存，避免重复请求/重复解析。
    try {
      const data = require('./utils/data.js');
      data.loadCityData(this.globalData.city).catch(() => {});
    } catch (e) {
      // ignore
    }
  },
});
