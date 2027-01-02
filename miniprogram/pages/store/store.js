const data = require('../../utils/data.js');
const geo = require('../../utils/geo.js');
const config = require('../../config.js');
const national = require('../../utils/national.js');
const recordScope = require('../../utils/record-scope.js');
const tripsUtil = require('../../utils/trips.js');
const previewMode = require('../../utils/preview-mode.js');
const mallGroup = require('../../utils/mall-group.js');
const guideLink = require('../../utils/guide-link.js');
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

function safeHttpUrl(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!/^https?:\/\/[^\s]+$/i.test(raw)) return '';
  return raw;
}

function cleanNote(value) {
  if (typeof value !== 'string') return '';
  return value
    // 仅移除独立出现的内部来源编号（如 S1、S1/S12），保留 iOS16、PS5、Switch 2 等商品名
    .replace(/(^|[\s；;，,、。：:（(【\["'“”])S\d+(?:\s*\/\s*S?\d+)*(?=\s|$|[；;，,、。：:）)】\]])[ \t]*/g, '$1')
    .replace(/[；;]/g, '，')
    .replace(/\s+/g, ' ')
    .replace(/^[，,、\s]+/, '')
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    .replace(/\s+([，,。；;：:）)])/g, '$1')
    .replace(/([（(])\s+/g, '$1')
    .replace(/[，,、\s]+$/, '')
    .trim();
}

// 旧线上数据兼容：GitHub Issue 投稿标题/作者/备注里的审核与追溯术语不面向用户展示
const ISSUE_TITLE_PREFIX = /^\s*Issue\s*#\d+\s*[:：]?\s*/i;
const ISSUE_BRACKET = /^\[([^\]]+)\]\s*/;

function isIssueSource(source) {
  if (!source || typeof source !== 'object') return false;
  const url = String(source.url || source.source_url || '');
  const title = String(source.title || source.source_title || '');
  const note = String(source.note || source.notes || '');
  return (
    /^https?:\/\/github\.com\/[^/]+\/[^/]+\/issues\/\d+(?:[/?#]|$)/i.test(url) ||
    ISSUE_TITLE_PREFIX.test(title) ||
    /GitHub\s*Issue\s*Form\s*投稿|审核人\s*@/.test(note)
  );
}

function sourceTitleText(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw || !ISSUE_TITLE_PREFIX.test(raw)) return raw;
  const rest = raw.replace(ISSUE_TITLE_PREFIX, '').trim();
  if (!rest) return '用户投稿';
  const bracket = rest.match(ISSUE_BRACKET);
  if (bracket) {
    const event = bracket[1].trim();
    const name = rest.slice(bracket[0].length).trim();
    if (!event) return name ? '用户投稿：' + name : '用户投稿';
    return name ? event + '：' + name : event;
  }
  return '用户投稿：' + rest;
}

function sourceAuthorText(author, source) {
  if (isIssueSource(source)) return '用户投稿';
  return typeof author === 'string' ? author : '';
}

// 仅依据结构化 source_type 区分官方信息与真实玩家目击；其余类型保持中性。
function recordKind(obs) {
  const type = obs && obs.source_type;
  if (type === 'official_account') return 'official';
  if (type === 'player_report') return 'sighting';
  return 'neutral';
}

function recordTitleText(title, kind) {
  if (typeof title !== 'string') return title;
  // 标准投稿投影前缀“目击记录：店名”只适用于可靠识别的玩家目击；
  // 官方/未知类型改为对应中性前缀，其他原始标题保持原样。
  const match = title.match(/^目击记录[：:]\s*(.+)$/);
  if (!match) return title;
  if (kind === 'sighting') return title;
  return (kind === 'official' ? '官方信息' : '相关记录') + '：' + match[1];
}

// 投稿/审核流程句子不面向用户展示；保留同段真实事实与风险提示
const ISSUE_PROCESS_SENTENCE =
  /(?:由\s*)?Issue\s*#\d+|GitHub\s*Issue\s*Form|审核人\s*@|payload\s*[0-9a-f]+|@auto-review|自愿确认|建议后续补充第二独立来源/;

function tidyPublicText(text) {
  return String(text || '')
    .replace(/[ \t]+/g, ' ')
    .replace(/，{2,}/g, '，')
    .replace(/。\s*，/g, '。')
    .replace(/，\s*。/g, '。')
    .replace(/（\s*）/g, '')
    .replace(/^[，,、。；;\s]+/, '')
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    .replace(/\s+([，,。；;：:）)])/g, '$1')
    .replace(/([（(])\s+/g, '$1')
    .replace(/[，,、\s]+$/, '')
    .trim();
}

function rewritePublicSentence(sentence, mode) {
  let s = sentence.trim();
  if (!s) return '';
  if (ISSUE_PROCESS_SENTENCE.test(s)) return '';

  if (/^探访日期字段含义：/.test(s)) {
    const date = (s.match(/\d{4}-\d{2}-\d{2}/) || [])[0];
    const label = /页面显示日期/.test(s) ? '公开来源页面显示日期' : '公开来源发布日期';
    return date
      ? '日期为' + label + ' ' + date + '，不代表到店日期。'
      : '日期为公开来源日期，不代表到店日期。';
  }
  if (/^(?:坐标|位置)依据：/.test(s)) {
    return '位置按商场/建筑大致标注，以现场为准。';
  }
  if (/^地址\/楼层依据：/.test(s)) {
    s = s.replace(/^地址\/楼层依据：/, '地址与楼层：').replace(/https?:\/\/\S+\s*/g, '');
    s = s.replace(/列明/g, '显示').replace(/[，,]?\s*不混用[。]?$/, '。');
    return tidyPublicText(s);
  }

  if (mode === 'store') {
    s = s
      .replace(/笔记称/g, '笔记写明')
      .replace(/([，,])\s*称\s*/g, '$1写明')
      .replace(/\s称\s*/g, ' 写明 ')
      .replace(/\s提到\s*/g, '显示')
      .replace(/笔记提到/g, '笔记显示');
  }
  s = s
    .replace(/非实地核实/g, '未经实地核实')
    .replace(/非本人实访/g, '未经实地核实')
    .replace(/不冒充亲访[，,。；;]?/g, '')
    .replace(/仅作历史回查/g, '仅作历史参考')
    .replace(/回查线索/g, '参考线索')
    .replace(/不作当前库存或目击入库依据/g, '不代表当前库存')
    .replace(/盒号说明：\s*(\d+(?:\.\d+)?)\s*未在当前盒号目录中[，,]\s*本条不填盒号[，,]\s*\1\s*/g, '盒号说明：$1 未在当前盒号目录中，')
    .replace(/本条不填盒号[，,]\s*/g, '')
    .replace(/（[^（）]*GCJ-02[^（）]*）/g, '');
  return tidyPublicText(s);
}

function sanitizePublicText(value, mode) {
  if (typeof value !== 'string') return '';
  const sentences = value.match(/[^。！？!?]+[。！？!?]?/g) || [];
  const kept = [];
  for (const sentence of sentences) {
    const out = rewritePublicSentence(sentence, mode);
    if (out) kept.push(out);
  }
  return tidyPublicText(kept.join(''));
}

// 门店 notes 多为采集/整理期备注（“称…”“摘要称…”“列于…”等），含内部表述时不对外展示
const RAW_STORE_NOTE = /称|(^|[，,。；;\s])列|摘要|写作|走访|提到|待补充|未核实|可能为|坐标先定位|作为目击来源|百度百科|主干来源|首版门店清单|辅助线索|AI\s*摘要|未点名/;

function storeNoteText(value) {
  const text = sanitizePublicText(cleanNote(value), 'store');
  if (!text || RAW_STORE_NOTE.test(text)) return '';
  return text;
}

// 宣传/评价类表述不对外展示，避免把来源转述包装成事实或商家背书
const PROMO_NOTE = /品质有保障|有保障|必去|最多|人少|余留|风格相似|谷多|推荐|值得|口碑|首选|圣地|宝藏|好吃|不错|最佳|最全|最好|一绝|靠谱|实惠|便宜/;

function observationNoteText(value) {
  const text = sanitizePublicText(cleanNote(value), 'observation');
  if (!text || /摘要/.test(text) || PROMO_NOTE.test(text)) return '';
  if (/^(?:称|提到)\s*/.test(text)) {
    const rest = text.replace(/^(?:称|提到)\s*/, '').replace(/^[，,、\s]+/, '').trim();
    if (!rest || PROMO_NOTE.test(rest)) return '';
    return (text.indexOf('提到') === 0 ? '来源提到：' : '来源称：') + rest;
  }
  return text;
}

// 来源备注里的整理口径/采集说明不对外展示，其余事实摘要保留
const RAW_SOURCE_NOTE = /主干来源|首版门店清单|辅助线索|AI\s*摘要|待补充|未点名|作为目击来源|摘要(?:称|也|提到)/;

function sourceNoteText(value) {
  const text = sanitizePublicText(cleanNote(value), 'source');
  if (!text || RAW_SOURCE_NOTE.test(text) || PROMO_NOTE.test(text)) return '';
  if (/^(?:提到|称)\s*/.test(text)) {
    const rest = text.replace(/^(?:提到|称)\s*/, '').replace(/^[，,、\s]+/, '').trim();
    return rest ? '来源提到：' + rest : '';
  }
  return text;
}

function mapObservation(obs, boxMap, kindLabel) {
  const fresh = geo.freshness(obs.observed_at);
  const kind = recordKind(obs);
  const official = kind === 'official';
  const title = sourceTitleText(obs.source_title);
  const author = sourceAuthorText(obs.source_author, {
    url: obs.source_url,
    title: obs.source_title,
    note: obs.notes,
  });
  return {
    ...obs,
    kind,
    observedText: dateText(obs.observed_at) || '未知',
    freshnessKey: fresh.key,
    freshnessLabel: fresh.label,
    freshnessTone: fresh.tone,
    boxText: (obs.box_ids || [])
      .map((id) => (boxMap[id] ? boxMap[id].box_no : id))
      .join('、'),
    productText: (obs.product_types || []).map((p) => PRODUCT_LABELS[p] || p).join(' / '),
    sourceTypeLabel: SOURCE_TYPE_LABELS[obs.source_type] || obs.source_type,
    source_title: recordTitleText(title, kind),
    source_author: official && author === '用户投稿' ? '' : author,
    source_url: safeHttpUrl(obs.source_url),
    notesText: observationNoteText(obs.notes),
    dateLabel: kindLabel(kind),
  };
}

function mapSource(src) {
  const title = sourceTitleText(src.title);
  const author = sourceAuthorText(src.author, src);
  const kind = recordKind({ source_type: src.type });
  const official = kind === 'official';
  return {
    ...src,
    title: recordTitleText(title, kind),
    author: official && author === '用户投稿' && /^目击记录/.test(title) ? '' : author,
    url: safeHttpUrl(src.url),
    typeLabel: SOURCE_TYPE_LABELS[src.type] || src.type,
    publishedText: dateText(src.published_at) || '未知',
    accessedText: dateText(src.accessed_at) || '未知',
    noteText: sourceNoteText(src.note),
  };
}

function mapBox(box) {
  return {
    ...box,
    statusLabel: BOX_STATUS_LABELS[box.status] || box.status,
    operatorsText: (box.operators || []).join('、'),
    operatorsNoteText: cleanNote(box.operators_note),
    notesText: cleanNote(box.notes),
  };
}

function mapBoxes(detail) {
  return (detail.boxes || []).map(mapBox);
}

function observationsSummary(observations, kindDateLabel) {
  const historicalCount = observations.filter((o) => o.freshnessKey === 'historical').length;
  const observationsAllHistorical =
    observations.length > 0 && historicalCount === observations.length;
  const observationsMixed =
    observations.length > 0 && historicalCount > 0 && historicalCount < observations.length;
  const kinds = new Set(observations.map((o) => o.kind));
  const kindsMixed = kinds.size > 1;
  const observationsKind = kindsMixed || observationsMixed ? 'neutral' : (kinds.size === 1 ? [...kinds][0] : 'neutral');
  const observationsTitle =
    observationsKind === 'official'
      ? (observationsAllHistorical ? '历史官方信息' : '官方信息')
      : observationsKind === 'sighting'
        ? (observationsAllHistorical ? '历史目击记录' : '目击记录')
        : (observationsAllHistorical ? '历史相关记录' : '相关记录');
  for (const item of observations) item.dateLabel = kindDateLabel(item.kind);
  return { observationsAllHistorical, observationsMixed, observationsKind, observationsTitle };
}

function dedupeNotes(lists) {
  const seenNotes = new Set();
  for (const list of lists) {
    for (const item of list) {
      const key = item.notesText !== undefined ? 'notesText' : 'noteText';
      const text = item[key];
      if (!text) continue;
      if (seenNotes.has(text)) item[key] = '';
      else seenNotes.add(text);
    }
  }
}

function precisionText(detail) {
  return detail.coordinate_precision === 'store'
    ? '门店位置'
    : detail.coordinate_precision === 'area'
      ? '大致区域'
      : '商场/建筑位置';
}

function statusText(detail) {
  // “营业中”容易被理解为实时状态，明确限定为上次核对时的状态
  return detail.status === 'open'
    ? '上次核对时在营'
    : STATUS_LABELS[detail.status] || detail.status;
}

function toTripStore(store) {
  if (!store || typeof store !== 'object' || typeof store.id !== 'string') return null;
  return {
    id: store.id,
    name: store.name || '',
    mall: store.mall || '',
    floor: store.floor || '',
    address: store.address || '',
    latitude: store.latitude,
    longitude: store.longitude,
  };
}

// DevTools/develop 本地预览与非上海门店直接使用离线 national 快照，不触发任何云/网络请求。
// 无设备信息的旧 Node 模拟与上海远程链路保持原 data.js 接口兼容。
function shouldUseNational(id) {
  if (previewMode.isLocalPreview()) return true;
  let cityId = '';
  try {
    cityId = national.cityOf(id) || '';
  } catch (err) {
    cityId = '';
  }
  return Boolean(cityId && cityId !== 'shanghai');
}


// 读取当前浏览城市（只读，不写存储、不改全局状态）；用于判断门店是否异地。
function readCurrentCity() {
  try {
    const app = getApp();
    if (app && app.globalData && typeof app.globalData.city === 'string' && app.globalData.city) {
      return app.globalData.city;
    }
  } catch (err) {
    // ignore
  }
  try {
    const saved = wx.getStorageSync('arkmap:currentCity');
    if (typeof saved === 'string' && saved) return saved;
  } catch (err) {
    // ignore
  }
  return config.defaultCity || 'shanghai';
}

function citySwitchName(cityId) {
  if (!cityId) return '';
  try {
    const pkg = national.city(cityId);
    return (pkg && pkg.cityPkg && pkg.cityPkg.city_name) || '';
  } catch (err) {
    return '';
  }
}

function toCompanionItem(store) {
  return {
    id: store.id,
    name: store.name || '',
    floor: store.floor || '',
    mall: store.mall || '',
  };
}

// 仅读取门店所属城市的离线公开快照；不可用或结构异常时返回空列表，不伪造同伴数量。
function cityStoresForMall(cityId) {
  if (!cityId || !guideLink.isKnownCity(cityId)) return [];
  try {
    const pkg = national.city(cityId);
    const stores = pkg && pkg.cityPkg && Array.isArray(pkg.cityPkg.stores) ? pkg.cityPkg.stores : [];
    return stores;
  } catch (err) {
    return [];
  }
}

// 同商场导览入口信息：严格限定同城 + 同一规范商场，排除自身，无同伴或资料不可用返回 null。
function buildSameMallInfo(detail, cityId) {
  if (!detail || !cityId) return null;
  const ownerCity = cityId;
  if (detail.city && detail.city !== ownerCity) return null;
  const canonical = mallGroup.canonicalMallName(detail.mall, ownerCity);
  if (!canonical) return null;
  const stores = cityStoresForMall(ownerCity);
  if (!stores.length) return null;
  const companions = mallGroup.sameMallCompanions(detail, stores, ownerCity);
  if (!companions.length) return null;
  const guide = guideLink.buildMallGuidePath(ownerCity, canonical);
  if (!guide.ok) return null;
  const cityName = detail.city_name || citySwitchName(ownerCity) || '';
  return {
    mall: guide.mall,
    city: guide.city,
    cityName: cityName,
    path: guide.path,
    others: companions.length,
    total: companions.length + 1,
    otherStores: companions.map(toCompanionItem),
  };
}

Page({
  data: {
    id: '',
    loading: true,
    error: '',
    emptyCity: false,
    cityName: '',
    crossCity: false,
    canSwitchCity: false,
    store: null,
    cityId: '',
    observations: [],
    observationsTitle: '相关记录',
    observationsMixed: false,
    observationsKind: 'neutral',
    brandAnnouncements: [],
    legacyObservations: [],
    relocation: null,
    relocationRecovered: false,
    relocationInvalid: false,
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
    staleNotice: '',
    showAllSources: false,
    isFavorite: false,
    isRoute: false,
    tripCity: '',
    sameMall: null,
  },

  onLoad(options) {
    const opts = options || {};
    const id = opts.id || '';
    this._pendingMallGuideLock = false;
    this._openingMallGuide = false;
    try {
      const app = getApp();
      if (app && typeof app === 'object') guideLink.clearPendingMallGuideEntry(app);
    } catch (err) {
      // ignore
    }
    this.setData({ id });
    if (!id) {
      this.handleMissingId(opts.city || '');
      return;
    }
    this.load();
  },

  onShow() {
    // 门店详情重新展示时清掉尚未消费的临时导览交接，避免残留到其它入口或重启后的流程。
    this._pendingMallGuideLock = false;
    this._openingMallGuide = false;
    try {
      const app = getApp();
      if (app && typeof app === 'object') guideLink.clearPendingMallGuideEntry(app);
    } catch (err) {
      // ignore
    }
    // 每次回到页面重新读取本机存储，不覆盖其他页面（如行程页）写入的收藏/路线更新。
    if (this._tripStores && this._tripCity) {
      this.createTrips(this._tripCity, this._tripStores);
      this.refreshTripState();
    }
    // 其他页面可能已切换全局城市：回到详情时按当前城市只读重算跨城提示/切城按钮。
    this.refreshCrossCityState();
  },

  refreshCrossCityState() {
    const cityId = this.data.cityId;
    const cityName = this.data.cityName;
    if (!cityId || !cityName) return;
    const currentCity = readCurrentCity();
    const crossCity = Boolean(currentCity && currentCity !== cityId);
    let cityPkg = null;
    try {
      cityPkg = national.city(cityId).cityPkg;
    } catch (err) {
      cityPkg = null;
    }
    const canSwitchCity = Boolean(crossCity && cityPkg && citySwitchName(cityId));
    if (crossCity === this.data.crossCity && canSwitchCity === this.data.canSwitchCity) return;
    this.setData({ crossCity, canSwitchCity });
  },

  handleMissingId(cityOption) {
    let emptyCity = false;
    let cityName = '';
    if (cityOption) {
      try {
        const pkg = national.city(cityOption);
        cityName = (pkg.cityPkg && pkg.cityPkg.city_name) || '';
        emptyCity = (pkg.cityPkg.stores || []).length === 0;
      } catch (err) {
        emptyCity = false;
      }
    }
    if (emptyCity) {
      this.setData({
        loading: false,
        emptyCity: true,
        cityName,
        error: '该城市暂未收录门店，可切换其他城市查看',
        showAllSources: false,
      });
      return;
    }
    this.setData({ loading: false, error: '缺少门店信息，请返回重试', showAllSources: false });
  },

  async load() {
    if (!this.data.id) {
      this.setData({ loading: false, error: '缺少门店信息，请返回重试', showAllSources: false });
      return;
    }
    this.setData({ loading: true, error: '', showAllSources: false, emptyCity: false });
    const isRetry = Boolean(this._loadedOnce);
    this._loadedOnce = true;
    const id = this.data.id;
    const useNational = shouldUseNational(id);
    try {
      let detail = null;
      let source = 'bundled';
      let stale = false;
      let staleError = '';
      let boxMap = {};
      let manifestGeneratedAt = '';
      let relocationRecovered = false;
      let relocationInvalid = false;

      if (useNational) {
        let result = null;
        try {
          result = national.detail(id);
        } catch (err) {
          result = null;
        }
        if (!result || !result.detail) {
          this.setData({ loading: false, error: '这家门店暂未收录，可能还在整理中' });
          return;
        }
        detail = result.detail;
        source = result.source || 'bundled';
        stale = Boolean(result.stale);
        try {
          manifestGeneratedAt = national.version();
        } catch (err) {
          manifestGeneratedAt = '';
        }
        try {
          for (const box of national.boxes()) boxMap[box.id] = box;
        } catch (err) {
          boxMap = {};
        }
      } else {
        const result = await data.getStoreDetail(id);
        if (!result || !result.detail) {
          this.setData({
            loading: false,
            error: '这家门店暂未收录，可能还在整理中',
          });
          return;
        }
        detail = result.detail;
        source = result.source;
        stale = Boolean(result.stale);
        staleError = result.error || '';
        if (recordScope.isStaleRelocationStore(detail)) {
          // 旧缓存/旧远程仍指向已迁址旧址：禁止用旧址导航或复制，改用现址公开数据。
          let current = null;
          try {
            current = national.detail(id);
          } catch (err) {
            current = null;
          }
          if (current && current.detail && !recordScope.isStaleRelocationStore(current.detail)) {
            detail = current.detail;
            source = 'bundled';
            stale = false;
            staleError = '';
            relocationRecovered = true;
          } else {
            relocationInvalid = true;
          }
        }
        if (!relocationInvalid) {
          const manifestResult = await data.getManifest();
          const catalogResult = await data.getCatalog(manifestResult.manifest);
          for (const box of (catalogResult.catalog && catalogResult.catalog.boxes) || []) {
            boxMap[box.id] = box;
          }
          manifestGeneratedAt = (manifestResult.manifest && manifestResult.manifest.generated_at) || '';
        }
      }

      const boxes = mapBoxes(detail);
      const relocation = recordScope.relocation(detail);
      const cityId = detail.city || national.cityOf(id) || getApp().globalData.city || config.defaultCity;
      const cityPkg = (() => {
        try {
          return national.city(cityId).cityPkg;
        } catch (err) {
          return null;
        }
      })();
      const cityName = detail.city_name || (cityPkg && cityPkg.city_name) || '';
      // 仅展示与切换入口；打开详情不写当前城市、不自动跳转。
      const currentCity = readCurrentCity();
      const crossCity = Boolean(cityId && cityName && currentCity && currentCity !== cityId);
      const canSwitchCity = Boolean(crossCity && cityPkg && citySwitchName(cityId));

      let observations = [];
      let brandAnnouncements = [];
      let legacyObservations = [];
      let observationsTitle = '相关记录';
      let observationsMixed = false;
      let observationsKind = 'neutral';
      let levelLabel = '';
      let verifyLabel = '';

      if (useNational || relocationRecovered) {
        const rawObs = detail.observations || [];
        const brandRaw = rawObs.filter((obs) => recordScope.isBrandAnnouncement(obs));
        const legacyRaw = rawObs.filter(
          (obs) => !recordScope.isBrandAnnouncement(obs) && recordScope.isLegacyObservation(detail, obs)
        );
        const branchRaw = recordScope.branchObservations(detail, rawObs);
        observations = branchRaw.map((obs) => mapObservation(obs, boxMap, (kind) =>
          kind === 'official' ? '来源日期' : kind === 'sighting' ? '目击日期' : '记录日期'
        ));
        const summary = observationsSummary(observations, (kind) =>
          kind === 'official' ? '来源日期' : kind === 'sighting' ? '目击日期' : '记录日期'
        );
        observationsTitle = summary.observationsTitle;
        observationsMixed = summary.observationsMixed;
        observationsKind = summary.observationsKind;
        brandAnnouncements = brandRaw.map((obs) => {
          const item = mapObservation(obs, boxMap, () => '公告日期');
          return item;
        });
        legacyObservations = legacyRaw.map((obs) => {
          const item = mapObservation(obs, boxMap, () => '旧址目击日期');
          return item;
        });
        const rawLevelLabel = LEVEL_LABELS[detail.arknights_level] || '';
        levelLabel = rawLevelLabel === '方舟相关度待核实' || !rawLevelLabel ? '方舟待核实' : rawLevelLabel;
        const rawVerify = VERIFY_LABELS[detail.verification] || detail.verification;
        verifyLabel = rawVerify === '已核实' ? '门店已核实' : rawVerify;
      } else {
        observations = (detail.observations || []).map((obs) => mapObservation(obs, boxMap, (kind) =>
          kind === 'official' ? '来源日期' : kind === 'sighting' ? '目击日期' : '记录日期'
        ));
        const summary = observationsSummary(observations, (kind) =>
          kind === 'official' ? '来源日期' : kind === 'sighting' ? '目击日期' : '记录日期'
        );
        observationsTitle = summary.observationsTitle;
        observationsMixed = summary.observationsMixed;
        observationsKind = summary.observationsKind;
        const rawLevelLabel = LEVEL_LABELS[detail.arknights_level] || '';
        levelLabel = rawLevelLabel === '方舟相关度待核实' || !rawLevelLabel ? '待核实' : rawLevelLabel;
        verifyLabel = VERIFY_LABELS[detail.verification] || detail.verification;
      }

      const sources = (detail.sources || []).map(mapSource);
      dedupeNotes([observations, brandAnnouncements, legacyObservations, boxes, sources]);

      let relocationData = null;
      if (relocation) {
        relocationData = {
          movedOn: relocation.movedOn,
          fromLabel: relocation.fromLabel,
          oldAddress: relocation.oldAddress,
          toArea: relocation.toArea,
          toMall: relocation.toMall,
          toFloor: relocation.toFloor,
          toAddress: relocation.toAddress,
          notice: relocation.notice,
        };
      }

      const sameMall = buildSameMallInfo(detail, cityId);

      this.setData({
        loading: false,
        store: detail,
        cityId,
        cityName,
        crossCity,
        canSwitchCity,
        sameMall,
        observations,
        observationsTitle,
        observationsMixed,
        observationsKind,
        brandAnnouncements,
        legacyObservations,
        relocation: relocationData,
        relocationRecovered,
        relocationInvalid,
        sources,
        boxes,
        levelLabel,
        verifyLabel,
        statusLabel: statusText(detail),
        productsText: (detail.product_types || []).map((p) => PRODUCT_LABELS[p] || p).join(' / '),
        precisionLabel: precisionText(detail),
        notesText: storeNoteText(detail.notes),
        isAreaLocation: detail.coordinate_precision !== 'store',
        source,
        stale,
        staleNotice: stale
          ? (staleError && isRetry ? '重试未成功，当前仍为可能过期的信息' : '当前信息可能过期')
          : '',
        verifyDateText: dateText(detail.last_verified_at) || '未知',
        updatedText:
          dateText(detail.updated_at) ||
          dateText(manifestGeneratedAt) ||
          '未知',
      });

      this.setupTrips(cityId, detail, useNational || relocationRecovered || relocationInvalid);
    } catch (err) {
      this.setData({ loading: false, error: '门店信息暂时无法加载，请检查网络后重试' });
    }
  },

  setupTrips(cityId, detail, preferNational) {
    let stores = [];
    let city = cityId;
    if (tripsUtil.validCity(city)) {
      try {
        const pkg = national.city(city);
        stores = (pkg.cityPkg.stores || []).slice();
      } catch (err) {
        stores = [];
      }
    } else {
      city = '';
    }
    // 旧上海链路兼容：无设备信息的 Node 模拟中，仅以当前详情（含合成测试门店）构造收藏上下文，
    // 避免把 national 快照里的其他门店写入/清理旧存储；本地预览/跨城则使用所属城完整 national 列表。
    if (!preferNational) {
      const single = toTripStore(detail);
      stores = single ? [single] : [];
    } else {
      const exists = stores.some((item) => item && item.id === detail.id);
      if (!exists) {
        const extra = toTripStore(detail);
        if (extra) stores = stores.concat([extra]);
      }
    }
    this._tripStores = stores;
    this._tripCity = city;
    this.createTrips(city, stores);
    this.refreshTripState();
  },

  createTrips(city, stores) {
    try {
      this.trips = tripsUtil.create({ city: city, allStores: stores, storage: wx });
    } catch (err) {
      this.trips = null;
    }
  },

  refreshTripState() {
    if (!this.trips) {
      this.setData({ isFavorite: false, isRoute: false, tripCity: this._tripCity || '' });
      return;
    }
    this.setData({
      isFavorite: Boolean(this.trips.hasFavorite(this.data.id)),
      isRoute: Boolean(this.trips.hasStop(this.data.id)),
      tripCity: this._tripCity || '',
    });
  },

  toggleFavorite() {
    if (!this.trips) return;
    const result = this.trips.toggleFavorite(this.data.id);
    if (!result || !result.ok) {
      wx.showToast({ title: (result && result.error) || '收藏失败，请稍后重试', icon: 'none' });
      return;
    }
    this.setData({ isFavorite: Boolean(result.active) });
    wx.showToast({ title: result.active ? '已收藏' : '已取消收藏', icon: 'none' });
  },

  toggleRoute() {
    if (!this.trips) return;
    const result = this.trips.toggleStop(this.data.id);
    if (!result || !result.ok) {
      wx.showToast({ title: (result && result.error) || '加入路线失败，请稍后重试', icon: 'none' });
      return;
    }
    this.setData({ isRoute: Boolean(result.active) });
    wx.showToast({ title: result.active ? '已加入路线' : '已移出路线', icon: 'none' });
  },

  openRoute() {
    const city = this._tripCity || this.data.cityId || '';
    if (!city) {
      wx.showToast({ title: '暂无可查看的城市路线', icon: 'none' });
      return;
    }
    wx.navigateTo({
      url: '/pages/trips/trips?city=' + encodeURIComponent(city) + '&tab=route',
    });
  },

  openFavorites() {
    const city = this._tripCity || this.data.cityId || '';
    if (!city) {
      wx.showToast({ title: '暂无可查看的城市收藏', icon: 'none' });
      return;
    }
    wx.navigateTo({
      url: '/pages/trips/trips?city=' + encodeURIComponent(city) + '&tab=favorites',
    });
  },

  // 明确点击后复用现有城市切换方式（globalData.city + arkmap:currentCity + 附近页），
  // 任意失败均恢复原城市状态并提示，可重试。
  switchCityMap() {
    if (this._switchingCity) return;
    const city = this.data.cityId;
    const cityName = citySwitchName(city) || this.data.cityName || '';
    if (!this.data.crossCity || !this.data.canSwitchCity || !city || !cityName) {
      wx.showToast({ title: '暂不支持切换到这个城市', icon: 'none' });
      return;
    }
    let prevGlobalCity = '';
    let hasGlobalData = false;
    try {
      const app = getApp();
      if (app && app.globalData) {
        hasGlobalData = true;
        prevGlobalCity = app.globalData.city;
      }
    } catch (err) {
      hasGlobalData = false;
    }
    let prevSaved = '';
    let hadSaved = false;
    try {
      const raw = wx.getStorageSync('arkmap:currentCity');
      if (typeof raw === 'string' && raw) {
        hadSaved = true;
        prevSaved = raw;
      }
    } catch (err) {
      hadSaved = false;
    }
    const restore = () => {
      if (hasGlobalData) {
        try {
          const app = getApp();
          if (app && app.globalData) app.globalData.city = prevGlobalCity;
        } catch (err) {
          // ignore
        }
      }
      try {
        if (hadSaved) wx.setStorageSync('arkmap:currentCity', prevSaved);
        else wx.removeStorageSync('arkmap:currentCity');
      } catch (err) {
        // ignore
      }
    };
    this._switchingCity = true;
    try {
      if (hasGlobalData) {
        const app = getApp();
        if (app && app.globalData) app.globalData.city = city;
      }
      wx.setStorageSync('arkmap:currentCity', city);
    } catch (err) {
      restore();
      this._switchingCity = false;
      wx.showToast({ title: '切换失败，请重试', icon: 'none' });
      return;
    }
    let settled = false;
    const onFail = () => {
      if (settled) return;
      settled = true;
      this._switchingCity = false;
      restore();
      wx.showToast({ title: '切换失败，请重试', icon: 'none' });
    };
    try {
      wx.switchTab({
        url: '/pages/nearby/nearby',
        success: () => {
          settled = true;
          this._switchingCity = false;
        },
        fail: onFail,
      });
    } catch (err) {
      onFail();
    }
  },

  goCities() {
    wx.navigateTo({ url: '/pages/cities/cities' });
  },

  // 经 tabBar 跳附近页不能直接带 query：仅通过 App 内存一次性交接给附近页，
  // 不写本地存储，不改当前城市/全局城市/筛选偏好；失败或异常时清除本次入口并可重试。
  openMallGuide() {
    if (this._pendingMallGuideLock) return;
    const sameMall = this.data.sameMall;
    const fresh = sameMall ? buildSameMallInfo(this.data.store, this.data.cityId) : null;
    const guide =
      fresh && fresh.others > 0
        ? guideLink.buildMallGuidePath(this.data.cityId, fresh.mall)
        : { ok: false, path: '' };
    if (!guide.ok || !guide.path) {
      wx.showToast({ title: '该商场暂不可打开楼层导览', icon: 'none' });
      return;
    }
    let app = null;
    try {
      app = getApp();
    } catch (err) {
      app = null;
    }
    this._mallGuideSeq = (this._mallGuideSeq || 0) + 1;
    const token = Date.now().toString(36) + '-' + this._mallGuideSeq;
    const pending = guideLink.setPendingMallGuideEntry(app, {
      city: fresh.city,
      mall: fresh.mall,
      id: this.data.id,
      ts: Date.now(),
      token: token,
    });
    if (!pending) {
      guideLink.clearPendingMallGuideEntry(app, token);
      wx.showToast({ title: '暂时无法打开商场导览', icon: 'none' });
      return;
    }
    const restore = () => {
      this._pendingMallGuideLock = false;
      guideLink.clearPendingMallGuideEntry(app, token);
      this._openingMallGuide = false;
      wx.showToast({ title: '暂时无法打开商场导览', icon: 'none' });
    };
    const releaseLock = () => {
      this._pendingMallGuideLock = false;
      this._openingMallGuide = false;
    };
    this._pendingMallGuideLock = true;
    this._openingMallGuide = true;
    try {
      wx.switchTab({
        url: guideLink.SHARE_BASE_PATH,
        success: releaseLock,
        fail: restore,
        complete: releaseLock,
      });
    } catch (err) {
      restore();
    }
  },

  toggleSources() {
    this.setData({ showAllSources: !this.data.showAllSources });
  },

  openLocation() {
    const store = this.data.store;
    if (!store) return;
    if (this.data.relocationInvalid) {
      wx.showToast({ title: '旧址信息已失效，不能导航到旧址', icon: 'none' });
      return;
    }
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
    if (this.data.relocationInvalid) {
      wx.showToast({ title: '旧址信息已失效，不能复制旧地址', icon: 'none' });
      return;
    }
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
    const raw = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.url) || '').trim();
    const url = safeHttpUrl(raw);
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
    const boxNo = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.boxno;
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
