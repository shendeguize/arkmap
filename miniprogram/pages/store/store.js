const data = require('../../utils/data.js');
const geo = require('../../utils/geo.js');
const {
  LEVEL_LABELS,
  VERIFY_LABELS,
  PRODUCT_LABELS,
  STATUS_LABELS,
  BOX_STATUS_LABELS,
  SOURCE_TYPE_LABELS,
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

Page({
  data: {
    id: '',
    loading: true,
    error: '',
    store: null,
    observations: [],
    sources: [],
    boxes: [],
    levelLabel: '',
    verifyLabel: '',
    statusLabel: '',
    productsText: '',
    precisionLabel: '',
    notesText: '',
    isAreaLocation: false,
    verifyDateText: '未知',
    updatedText: '未知',
    source: 'bundled',
    stale: false,
    showAllSources: false,
  },

  onLoad(options) {
    this.setData({ id: (options && options.id) || '' });
    this.load();
  },

  async load() {
    if (!this.data.id) {
      this.setData({ loading: false, error: '缺少门店信息，请返回重试', showAllSources: false });
      return;
    }
    this.setData({ loading: true, error: '', showAllSources: false });
    try {
      const result = await data.getStoreDetail(this.data.id);
      if (!result || !result.detail) {
        this.setData({
          loading: false,
          error: '这家门店暂未收录，可能还在整理中',
        });
        return;
      }
      const detail = result.detail;
      const manifestResult = await data.getManifest();
      const catalogResult = await data.getCatalog(manifestResult.manifest);
      const boxMap = {};
      for (const box of (catalogResult.catalog && catalogResult.catalog.boxes) || []) {
        boxMap[box.id] = box;
      }
      const boxes = (detail.boxes || []).map((box) => ({
        ...box,
        statusLabel: BOX_STATUS_LABELS[box.status] || box.status,
        operatorsText: (box.operators || []).join('、'),
        operatorsNoteText: cleanNote(box.operators_note),
        notesText: cleanNote(box.notes),
      }));
      const observations = (detail.observations || []).map((obs) => {
        const fresh = geo.freshness(obs.observed_at);
        return {
          ...obs,
          observedText: dateText(obs.observed_at) || '未知',
          freshnessLabel: fresh.label,
          freshnessTone: fresh.tone,
          boxText: (obs.box_ids || [])
            .map((id) => (boxMap[id] ? boxMap[id].box_no : id))
            .join('、'),
          productText: (obs.product_types || []).map((p) => PRODUCT_LABELS[p] || p).join(' / '),
          sourceTypeLabel: SOURCE_TYPE_LABELS[obs.source_type] || obs.source_type,
          notesText: cleanNote(obs.notes),
        };
      });
      const sources = (detail.sources || []).map((src) => ({
        ...src,
        typeLabel: SOURCE_TYPE_LABELS[src.type] || src.type,
        publishedText: dateText(src.published_at) || '未知',
        accessedText: dateText(src.accessed_at) || '未知',
        noteText: cleanNote(src.note),
      }));
      const seenNotes = new Set();
      for (const item of [...observations, ...boxes, ...sources]) {
        const key = item.notesText !== undefined ? 'notesText' : 'noteText';
        const text = item[key];
        if (!text) continue;
        if (seenNotes.has(text)) item[key] = '';
        else seenNotes.add(text);
      }
      const precisionLabel =
        detail.coordinate_precision === 'store'
          ? '门店位置'
          : detail.coordinate_precision === 'area'
            ? '大致区域'
            : '商场/建筑位置';
      this.setData({
        loading: false,
        store: detail,
        observations,
        sources,
        boxes,
        levelLabel: LEVEL_LABELS[detail.arknights_level] || '方舟相关度待核实',
        verifyLabel: VERIFY_LABELS[detail.verification] || detail.verification,
        statusLabel: STATUS_LABELS[detail.status] || detail.status,
        productsText: (detail.product_types || []).map((p) => PRODUCT_LABELS[p] || p).join(' / '),
        precisionLabel,
        notesText: cleanNote(detail.notes),
        isAreaLocation: detail.coordinate_precision !== 'store',
        source: result.source,
        stale: Boolean(result.stale),
        verifyDateText: dateText(detail.last_verified_at) || '未知',
        updatedText:
          dateText(detail.updated_at) ||
          dateText(manifestResult.manifest && manifestResult.manifest.generated_at) ||
          '未知',
      });
    } catch (err) {
      this.setData({ loading: false, error: '门店信息暂时无法加载，请检查网络后重试' });
    }
  },

  toggleSources() {
    this.setData({ showAllSources: !this.data.showAllSources });
  },

  openLocation() {
    const store = this.data.store;
    if (!store) return;
    const hasLat = store.latitude !== null && store.latitude !== undefined && store.latitude !== '';
    const hasLng = store.longitude !== null && store.longitude !== undefined && store.longitude !== '';
    const latitude = Number(store.latitude);
    const longitude = Number(store.longitude);
    if (!hasLat || !hasLng || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      wx.showToast({ title: '暂无可用的门店坐标', icon: 'none' });
      return;
    }
    wx.openLocation({
      latitude,
      longitude,
      name: store.name || '',
      address: store.address || '',
      scale: 18,
      fail: () => {
        wx.showToast({ title: '无法打开地图导航', icon: 'none' });
      },
    });
  },

  copyAddress() {
    const store = this.data.store;
    if (!store) return;
    const address = String(store.address || '').trim();
    if (!address) {
      wx.showToast({ title: '暂无地址可复制', icon: 'none' });
      return;
    }
    wx.setClipboardData({
      data: address,
      success: () => {
        wx.showToast({ title: '地址已复制', icon: 'none' });
      },
      fail: () => {
        wx.showToast({ title: '复制失败，请手动选择地址', icon: 'none' });
      },
    });
  },

  copySource(e) {
    const url = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.url) || '').trim();
    if (!url) {
      wx.showToast({ title: '暂无来源链接可复制', icon: 'none' });
      return;
    }
    wx.setClipboardData({
      data: url,
      success: () => {
        wx.showToast({ title: '来源链接已复制', icon: 'none' });
      },
      fail: () => {
        wx.showToast({ title: '复制失败，请手动打开来源', icon: 'none' });
      },
    });
  },

  submitCorrection() {
    const store = this.data.store;
    if (!store) return;
    wx.navigateTo({
      url:
        '/pages/submit/submit?type=update&storeId=' +
        encodeURIComponent(store.id) +
        '&storeName=' +
        encodeURIComponent(store.name),
    });
  },

  submitObservation() {
    const store = this.data.store;
    if (!store) return;
    wx.navigateTo({
      url:
        '/pages/submit/submit?type=observation&storeId=' +
        encodeURIComponent(store.id) +
        '&storeName=' +
        encodeURIComponent(store.name),
    });
  },

  openBox(e) {
    const boxNo = e.currentTarget.dataset.boxno;
    if (!boxNo) return;
    try {
      wx.setStorageSync('arkmap:searchQuery', boxNo);
    } catch (err) {
      // ignore
    }
    wx.switchTab({ url: '/pages/search/search' });
  },

  onShareAppMessage() {
    const store = this.data.store;
    return {
      title: store ? store.name + ' · arkmap' : 'arkmap 门店详情',
      path: '/pages/store/store?id=' + encodeURIComponent(this.data.id),
    };
  },
});
