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

Page({
  data: {
    id: '',
    loading: true,
    error: '',
    store: null,
    observations: [],
    observationsTitle: '相关记录',
    observationsMixed: false,
    observationsKind: 'neutral',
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
    const isRetry = Boolean(this._loadedOnce);
    this._loadedOnce = true;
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
          notesText: observationNoteText(obs.notes),
        };
      });
      const sources = (detail.sources || []).map((src) => {
        const title = sourceTitleText(src.title);
        const author = sourceAuthorText(src.author, src);
        const kind = recordKind({ source_type: src.type });
        const official = kind === 'official';
        return {
          ...src,
          title: recordTitleText(title, kind),
          author: official && author === '用户投稿' && /^目击记录/.test(title) ? '' : author,
          typeLabel: SOURCE_TYPE_LABELS[src.type] || src.type,
          publishedText: dateText(src.published_at) || '未知',
          accessedText: dateText(src.accessed_at) || '未知',
          noteText: sourceNoteText(src.note),
        };
      });
      const seenNotes = new Set();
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
      const kindDateLabel = (kind) =>
        kind === 'official' ? '来源日期' : kind === 'sighting' ? '目击日期' : '记录日期';
      // 各条日期按自身来源类型；混合标题/数量保持中性
      for (const item of observations) item.dateLabel = kindDateLabel(item.kind);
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
      const rawLevelLabel = LEVEL_LABELS[detail.arknights_level] || '';
      const levelLabel = rawLevelLabel === '方舟相关度待核实' || !rawLevelLabel ? '待核实' : rawLevelLabel;
      // “营业中”容易被理解为实时状态，明确限定为上次核对时的状态
      const statusLabel =
        detail.status === 'open'
          ? '上次核对时在营'
          : STATUS_LABELS[detail.status] || detail.status;
      this.setData({
        loading: false,
        store: detail,
        observations,
        observationsTitle,
        observationsMixed,
        observationsKind,
        sources,
        boxes,
        levelLabel,
        verifyLabel: VERIFY_LABELS[detail.verification] || detail.verification,
        statusLabel,
        productsText: (detail.product_types || []).map((p) => PRODUCT_LABELS[p] || p).join(' / '),
        precisionLabel,
        notesText: storeNoteText(detail.notes),
        isAreaLocation: detail.coordinate_precision !== 'store',
        source: result.source,
        stale: Boolean(result.stale),
        staleNotice: result.stale
          ? (result.error && isRetry ? '重试未成功，当前仍为可能过期的信息' : '当前信息可能过期')
          : '',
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
