const previewMode = require('./utils/preview-mode.js');
const guideLink = require('./utils/guide-link.js');

function stableValue(value, depth) {
  if (depth > 3 || value === undefined) return '';
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => stableValue(item, depth + 1));
  const out = {};
  Object.keys(value)
    .sort()
    .forEach((key) => {
      if (key === 'query') return;
      out[key] = stableValue(value[key], depth + 1);
    });
  return out;
}

function guideOptionSignature(options) {
  if (!options || typeof options !== 'object') return '';
  let signature = '';
  try {
    signature = JSON.stringify(stableValue(options, 0));
  } catch (err) {
    signature = '';
  }
  return signature;
}

function hashSignature(text) {
  if (!text) return '';
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 = Math.imul(h2 ^ code, 0x85ebca6b);
    h2 ^= h2 >>> 13;
  }
  return (h1 >>> 0).toString(16) + '-' + (h2 >>> 0).toString(16);
}

function hasShareTicket(options) {
  return Boolean(
    options &&
      typeof options === 'object' &&
      typeof options.shareTicket === 'string' &&
      options.shareTicket
  );
}

function guideScene(options) {
  return options && typeof options === 'object' ? options.scene : undefined;
}

const SINGLE_CHAT_CARD_SCENE = 1007;

App({
  globalData: {
    city: 'shanghai',
  },
  isGuideReplay(options) {
    try {
      const query = guideLink.extractGuideQuery(options);
      if (!query) return false;
      const key = guideLink.guideQueryKey(query);
      const digest = hashSignature(guideOptionSignature(options));
      const matchesLaunch =
        Boolean(this._launchGuideKey) &&
        key === this._launchGuideKey &&
        digest === this._launchGuideDigest;
      const matchesLast =
        Boolean(this._lastGuideKey) &&
        key === this._lastGuideKey &&
        digest === this._lastGuideDigest;
      return matchesLaunch || matchesLast;
    } catch (err) {
      return false;
    }
  },
  captureGuideRoute(options) {
    try {
      const query = guideLink.extractGuideQuery(options);
      if (!query) return;
      const key = guideLink.guideQueryKey(query);
      const digest = hashSignature(guideOptionSignature(options));
      this._lastGuideKey = key;
      this._lastGuideDigest = digest;
      this._guideRouteSeq = (this._guideRouteSeq || 0) + 1;
      this.globalData.pendingGuideRoute = {
        query: query,
        token: this._guideRouteSeq,
      };
      delete this._guideEntryCandidate;
    } catch (err) {
      // ignore
    }
  },
  confirmGuideEntry(options) {
    try {
      const query = guideLink.extractGuideQuery(options);
      if (!query) return false;
      const candidate = this._guideEntryCandidate;
      if (!candidate || !candidate.key) return false;
      if (guideLink.guideQueryKey(query) !== candidate.key) return false;
      this._guideRouteSeq = (this._guideRouteSeq || 0) + 1;
      this.globalData.pendingGuideRoute = {
        query: candidate.query,
        token: this._guideRouteSeq,
      };
      delete this._guideEntryCandidate;
      return true;
    } catch (err) {
      return false;
    }
  },
  discardGuideEntryCandidate() {
    delete this._guideEntryCandidate;
  },
  clearGuideRoute() {
    if (this.globalData) delete this.globalData.pendingGuideRoute;
    delete this._guideEntryCandidate;
  },
  onShow(options) {
    const query = guideLink.extractGuideQuery(options);
    if (!query) {
      delete this._guideEntryCandidate;
      return;
    }
    if (!this.isGuideReplay(options)) {
      this.captureGuideRoute(options);
      return;
    }
    // 同一入口参数再次出现：有 shareTicket 视为同一分享上下文重放；
    // 无 ticket 的单聊卡片仅记录待确认候选，需页面真实入口信号确认，避免普通切回误开。
    if (!hasShareTicket(options) && guideScene(options) === SINGLE_CHAT_CARD_SCENE) {
      this._guideRouteSeq = (this._guideRouteSeq || 0) + 1;
      this._guideEntryCandidate = {
        query: query,
        token: this._guideRouteSeq,
        key: guideLink.guideQueryKey(query),
      };
      return;
    }
    delete this._guideEntryCandidate;
  },
  onLaunch(options) {
    try {
      const launchQuery = guideLink.extractGuideQuery(options);
      this._launchGuideKey = launchQuery ? guideLink.guideQueryKey(launchQuery) : '';
      this._launchGuideDigest = launchQuery
        ? hashSignature(guideOptionSignature(options))
        : '';
    } catch (err) {
      this._launchGuideKey = '';
      this._launchGuideDigest = '';
    }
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
    this.captureGuideRoute(options);
  },
});
