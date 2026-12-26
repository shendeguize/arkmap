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
  },
});
