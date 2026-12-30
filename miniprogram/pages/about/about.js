const config = require('../../config.js');
const data = require('../../utils/data.js');
const session = require('../../utils/submission-session.js');
const trips = require('../../utils/trips.js');

Page({
  data: {
    issuesUrl: config.repoUrl + '/issues',
    privacyUrl: config.siteUrl + '/privacy.html',
    termsUrl: config.siteUrl + '/terms.html',
    licenseUrl: config.repoUrl + '/blob/main/docs/license-data.md',
    showMore: false,
  },

  toggleMore() {
    this.setData({ showMore: !this.data.showMore });
  },

  copyLink(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const url = dataset.url;
    if (!url) {
      wx.showToast({ title: '暂无可复制的链接', icon: 'none' });
      return;
    }
    wx.setClipboardData({
      data: url,
      fail: () => {
        wx.showToast({ title: '复制失败，请稍后重试', icon: 'none' });
      },
    });
  },

  clearLocalData() {
    wx.showModal({
      title: '清理本机数据',
      content:
        '将清除本机保存的城市、搜索记录与地图数据、收藏与逛店路线，以及未确认的投稿恢复记录；不会影响已公开的投稿，也不能撤回已公开内容，也不会修改微信授权设置。',
      confirmText: '清理',
      success: (res) => {
        if (res && res.confirm) this.confirmClearLocalData();
      },
      fail: () => {
        wx.showToast({ title: '操作失败，请稍后重试', icon: 'none' });
      },
    });
  },

  confirmClearLocalData() {
    try {
      data.clearCache();
      try {
        wx.removeStorageSync(trips.STORAGE_KEY);
      } catch (err) {
        // 存储清理失败时由外层统一提示
        throw err;
      }
      const app = getApp();
      if (app && app.globalData) {
        app.globalData.city = config.defaultCity;
      }
      wx.showToast({ title: '已清理本机数据', icon: 'none' });
    } catch (err) {
      wx.showToast({ title: '清理失败，请稍后重试', icon: 'none' });
    } finally {
      session.clearAll();
    }
  },
});
