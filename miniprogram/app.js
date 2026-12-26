App({
  globalData: {
    city: 'shanghai',
    lastLocation: null,
  },
  onLaunch() {
    try {
      const saved = wx.getStorageSync('arkmap:currentCity');
      if (saved) this.globalData.city = saved;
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
