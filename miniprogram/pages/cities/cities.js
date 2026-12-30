const config = require('../../config.js');
const data = require('../../utils/data.js');
const national = require('../../utils/national.js');
const previewMode = require('../../utils/preview-mode.js');

function dateText(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : '';
}

// 与附近页一致：DevTools/develop 预览或非上海城市走离线全国快照，不发起云端/HTTP 请求；
// 无设备信息的旧 Node 模拟且当前为上海时保留原远程数据链路。
function useNational(city) {
  let info;
  try {
    info = previewMode.getEnvironmentInfo();
  } catch (err) {
    info = { preview: false, known: false };
  }
  return info.preview === true || city !== 'shanghai';
}

Page({
  data: {
    loading: true,
    error: '',
    cities: [],
    currentCity: config.defaultCity,
  },

  onLoad() {
    this.load();
  },

  async load() {
    const seq = (this.loadSeq || 0) + 1;
    this.loadSeq = seq;
    this.setData({ loading: true, error: '' });
    try {
      const current = getApp().globalData.city || config.defaultCity;
      let cities;
      if (useNational(current)) {
        cities = national.listCities().map((city) => {
          const pkg = national.city(city.id).cityPkg;
          return {
            key: city.id,
            name: city.name,
            storeCount: city.count,
            updatedAt:
              dateText(pkg.updated_at) ||
              dateText(pkg.generated_at) ||
              '未知',
            isCurrent: city.id === current,
            isNational: true,
          };
        });
      } else {
        const result = await data.getManifest();
        const manifest = result.manifest;
        cities = Object.entries(manifest.cities || {}).map(([key, info]) => ({
          key,
          name: info.name,
          storeCount: info.store_count,
          updatedAt: dateText(info.updated_at) || dateText(manifest.generated_at) || '未知',
          isCurrent: key === current,
          isNational: false,
        }));
      }
      if (seq !== this.loadSeq) return;
      this.setData({
        loading: false,
        cities,
        currentCity: current,
      });
    } catch (err) {
      if (seq !== this.loadSeq) return;
      this.setData({ loading: false, error: '城市列表加载失败' });
    }
  },

  chooseCity(e) {
    const city = e.currentTarget.dataset.city;
    if (!city) return;
    getApp().globalData.city = city;
    try {
      wx.setStorageSync('arkmap:currentCity', city);
    } catch (err) {
      // ignore
    }
    wx.switchTab({ url: '/pages/nearby/nearby' });
  },

  clearCache() {
    data.clearCache();
    wx.showToast({ title: '正在重新获取最新数据', icon: 'none' });
    this.load();
  },
});
