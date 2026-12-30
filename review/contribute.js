/* arkmap 独立投稿页：本地校验、预览、复制 Markdown 与 GitHub Issue Form 预填链接。
 * 纯原生 JS，无依赖；所有数据读取均使用同站相对路径；不持久化任何草稿或隐私勾选状态。
 */
(function (global) {
  'use strict';

  var REPO_ISSUES_NEW = 'https://github.com/shendeguize/arkmap/issues/new';
  var WEB_MAP_BASE = './web-map-data/';
  var MAX_URL_LENGTH = 6000;
  var BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

  // 城市名单唯一来源：同站公开包 ./web-map-data/index.json（由 data/cities.json 生成）。
  // 本脚本不内置任何城市名单；索引读取失败时明确提示重试，绝不使用猜测或错误授权。
  var CITY_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
  var CITY_PREFIX_RE = /^[a-z]{2}$/;

  var TYPES = ['new-store', 'update-store', 'observation', 'closure-move'];

  var TEMPLATE_FOR_TYPE = {
    'new-store': 'new-store.yml',
    'update-store': 'update-store.yml',
    observation: 'observation.yml',
    'closure-move': 'closure-move.yml',
  };

  var PRODUCT_OPTIONS = ['通行证/通行认证', '官方周边', '盲抽/盲盒', '中古', '其他'];
  var ARKNIGHTS_OPTIONS = ['有方舟谷', '方舟谷较多', '主营方舟谷', '曾经有售', '目前无方舟谷', '方舟相关度待核实'];
  var PRECISION_OPTIONS = ['商场/建筑位置', '门店位置', '大致区域'];
  var SOURCE_TYPE_OPTIONS = ['小红书笔记', '新闻/公众号', '官方账号/商品页', '玩家实拍', '其他公开来源'];
  var FEEDBACK_OPTIONS = ['闭店', '搬迁'];

  // 字段顺序与四张 Issue 模板的字段 ID、标题保持一致。
  var FIELD_LABELS = {
    'new-store': [
      ['city', '城市'],
      ['store-name', '门店名称'],
      ['mall', '商场或建筑'],
      ['floor', '楼层'],
      ['address', '地址'],
      ['latitude', '纬度（管理员可选公开店址坐标）'],
      ['longitude', '经度（管理员可选公开店址坐标）'],
      ['precision', '坐标精度（可选）'],
      ['arknights-level', '方舟相关度'],
      ['product-types', '商品类型'],
      ['visited-at', '探访日期'],
      ['source-url', '公开来源链接'],
      ['source-type', '来源类型'],
      ['box-nos', '盒号（可选）'],
      ['notes', '补充说明（可选）'],
      ['privacy', '隐私确认'],
    ],
    'update-store': [
      ['city', '城市'],
      ['store-id', '关联门店ID（可选）'],
      ['store-name', '门店名称'],
      ['mall', '商场或建筑'],
      ['floor', '楼层'],
      ['address', '地址'],
      ['latitude', '纬度'],
      ['longitude', '经度'],
      ['precision', '坐标精度'],
      ['arknights-level', '方舟相关度'],
      ['product-types', '商品类型'],
      ['visited-at', '探访日期'],
      ['source-url', '公开来源链接'],
      ['source-type', '来源类型'],
      ['notes', '补充说明（可选）'],
      ['privacy', '隐私确认'],
    ],
    observation: [
      ['city', '城市'],
      ['store-id', '关联门店ID（可选）'],
      ['store-name', '门店名称'],
      ['product-types', '商品类型'],
      ['box-nos', '盒号（可选）'],
      ['visited-at', '探访日期'],
      ['source-url', '公开来源链接'],
      ['source-type', '来源类型'],
      ['notes', '补充说明（可选）'],
      ['privacy', '隐私确认'],
    ],
    'closure-move': [
      ['city', '城市'],
      ['store-id', '关联门店ID（可选）'],
      ['store-name', '门店名称'],
      ['feedback-type', '反馈类型'],
      ['new-address', '新地址'],
      ['new-latitude', '新纬度（管理员可选公开新店址坐标）'],
      ['new-longitude', '新经度（管理员可选公开新店址坐标）'],
      ['new-mall', '新商场或建筑'],
      ['new-floor', '新楼层'],
      ['visited-at', '探访日期'],
      ['source-url', '公开来源链接'],
      ['source-type', '来源类型'],
      ['notes', '补充说明（可选）'],
      ['privacy', '隐私确认'],
    ],
  };

  var PRIVACY_LABEL =
    '我已知悉内容会公开显示在 GitHub Issue（需登录 GitHub 账号、不匿名），并确认不包含手机号、微信号、OpenID、邮箱、精确当前位置等隐私信息，且来源为公开链接';

  var MAX_LENGTH = {
    'store-id': 40,
    'store-name': 80,
    mall: 80,
    floor: 40,
    address: 200,
    'box-nos': 200,
    'new-address': 200,
    'new-mall': 80,
    'new-floor': 40,
    notes: 1000,
    'source-url': 500,
    latitude: 20,
    longitude: 20,
    'new-latitude': 20,
    'new-longitude': 20,
  };

  // 哪些字段参与 GitHub 预填链接；商品类型（多选）与隐私确认永不自动预填/勾选。
  var PREFILL_FIELDS = [
    'store-id',
    'store-name',
    'mall',
    'floor',
    'address',
    'latitude',
    'longitude',
    'precision',
    'arknights-level',
    'feedback-type',
    'new-address',
    'new-latitude',
    'new-longitude',
    'new-mall',
    'new-floor',
    'visited-at',
    'source-url',
    'source-type',
    'box-nos',
    'notes',
  ];

  var UNSUPPORTED_PREFILL_LABELS = ['商品类型（多选）', '隐私确认（必须由你手动勾选）'];

  var PRIVACY_PATTERNS = [
    { name: '手机号', regex: /(?<!\d)1[3-9][0-9](?:[ -]?[0-9]{4}){2}(?!\d)/g },
    { name: '身份证号', regex: /(?<!\d)[0-9]{17}[0-9Xx](?!\d)/g },
    {
      name: 'OpenID/wxid',
      regex: /(wxid[_-]|(?<![A-Za-z0-9])openid(?:[\s:=：_-]+[A-Za-z0-9_-]{6,}|(?![A-Za-z0-9_-]))|(?<![A-Za-z0-9])o[A-Za-z0-9_-]{27,})/gi,
    },
    { name: 'URL凭据', regex: /https?:\/\/[^/\s@]+@[^/\s]+/gi },
    { name: '邮箱', regex: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi },
    { name: '微信号', regex: /(?:微信号?|wechat|weixin|vx)\s*[:：]\s*[A-Za-z][A-Za-z0-9_-]{5,20}/gi },
    { name: 'QQ号', regex: /(?:qq|扣扣)\s*[:：]\s*[1-9][0-9]{4,11}/gi },
  ];

  // ---- 纯函数（可独立测试） ----

  function trim(value) {
    return typeof value === 'string' ? value.trim() : value === undefined || value === null ? '' : String(value).trim();
  }

  function cityList(cities) {
    return Array.isArray(cities) ? cities : [];
  }

  // 严格校验 ./web-map-data/index.json：{version, cities:[{id,name,prefix,bounds,target,count}]}。
  // 任何字段不合法都整体拒绝，不做部分授权或静默回退；count=0 的城市保留。
  function parseIndex(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('城市索引不是对象');
    }
    if (typeof data.version !== 'string' || !data.version.trim()) {
      throw new Error('城市索引缺少 version');
    }
    if (!Array.isArray(data.cities) || data.cities.length === 0) {
      throw new Error('城市索引缺少城市列表');
    }
    var seenId = Object.create(null);
    var seenPrefix = Object.create(null);
    var seenName = Object.create(null);
    var out = [];
    for (var i = 0; i < data.cities.length; i++) {
      var item = data.cities[i];
      var where = 'cities[' + i + ']';
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(where + ' 不是对象');
      var id = item.id;
      var name = item.name;
      var prefix = item.prefix;
      var bounds = item.bounds;
      var target = item.target;
      var count = item.count;
      if (typeof id !== 'string' || !CITY_ID_RE.test(id)) throw new Error(where + '.id 不合法');
      if (typeof name !== 'string' || !name || name !== name.trim() || name.endsWith('市')) {
        throw new Error(where + '.name 不合法');
      }
      if (typeof prefix !== 'string' || !CITY_PREFIX_RE.test(prefix)) throw new Error(where + '.prefix 不合法');
      if (
        !Array.isArray(bounds) ||
        bounds.length !== 4 ||
        !bounds.every(function (n) { return typeof n === 'number' && isFinite(n); }) ||
        !(bounds[0] < bounds[2] && bounds[1] < bounds[3])
      ) {
        throw new Error(where + '.bounds 不合法');
      }
      if (typeof target !== 'number' || !isFinite(target) || target <= 0 || Math.floor(target) !== target) {
        throw new Error(where + '.target 不合法');
      }
      if (typeof count !== 'number' || !isFinite(count) || count < 0 || Math.floor(count) !== count) {
        throw new Error(where + '.count 不合法');
      }
      if (seenId[id] || seenPrefix[prefix] || seenName[name]) throw new Error(where + ' 重复');
      seenId[id] = true;
      seenPrefix[prefix] = true;
      seenName[name] = true;
      out.push({
        id: id,
        name: name,
        prefix: prefix,
        bounds: [bounds[0], bounds[1], bounds[2], bounds[3]],
        target: target,
        count: count,
      });
    }
    return { version: data.version.trim(), cities: out };
  }

  function cityByIdOrName(value, cities) {
    var raw = trim(value);
    if (!raw) return null;
    var list = cityList(cities);
    var lower = raw.toLowerCase();
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (c.id === lower || c.name === raw) return c;
    }
    return null;
  }

  function cityByPrefix(prefix, cities) {
    var list = cityList(cities);
    for (var i = 0; i < list.length; i++) {
      if (list[i].prefix === prefix) return list[i];
    }
    return null;
  }

  function storeIdPrefix(storeId) {
    var m = /^store-([a-z]{2,4})-\d{3}$/.exec(trim(storeId));
    return m ? m[1] : '';
  }

  function inferCityFromStoreId(storeId, cities) {
    var prefix = storeIdPrefix(storeId);
    if (!prefix) return null;
    return cityByPrefix(prefix, cities);
  }

  // 解析 URL 查询参数：?city=shanghai&type=new-store&store=store-sh-xxx（兼容旧 ?store= 链接）。
  function parseQuery(search, cities) {
    var params;
    try {
      params = new URLSearchParams(search || '');
    } catch (err) {
      params = null;
    }
    var rawType = params ? trim(params.get('type')) : '';
    var rawCity = params ? trim(params.get('city')) : '';
    var rawStore = params ? trim(params.get('store')) : '';
    var result = {
      type: 'new-store',
      typeWasValid: true,
      cityId: '',
      cityInvalid: false,
      store: '',
      storeInvalid: false,
      storeIgnored: false,
      legacyStore: false,
      inferredCityFromStore: false,
    };
    var storeMatch = /^[a-z0-9][a-z0-9-]{2,80}$/.exec(rawStore);
    if (rawStore) {
      if (storeMatch) result.store = rawStore;
      else result.storeInvalid = true;
    }
    if (rawType) {
      if (TYPES.indexOf(rawType) !== -1) {
        result.type = rawType;
      } else {
        result.typeWasValid = false;
      }
    } else if (result.store) {
      // 旧 ?store= 链接没有 type，默认进入门店信息修正并预填该门店。
      result.type = 'update-store';
      result.legacyStore = true;
    }
    // 新增门店不关联已有门店：误带的旧 store 参数一律忽略，避免预填已存在同名门店。
    if (result.type === 'new-store' && result.store) {
      result.store = '';
      result.storeIgnored = true;
    }
    var city = cityByIdOrName(rawCity, cities);
    if (rawCity) {
      if (city) result.cityId = city.id;
      else result.cityInvalid = true;
    }
    if (!result.cityId && result.store) {
      var inferred = inferCityFromStoreId(result.store, cities);
      if (inferred) {
        result.cityId = inferred.id;
        result.inferredCityFromStore = true;
      }
    }
    return result;
  }

  function todayString(now) {
    var base = now === undefined ? new Date() : now instanceof Date ? now : new Date(now);
    if (Number.isNaN(base.getTime())) base = new Date();
    return new Date(base.getTime() + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
  }

  function isValidDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    var y = Number(m[1]);
    var mo = Number(m[2]);
    var d = Number(m[3]);
    var dt = new Date(Date.UTC(y, mo - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
  }

  function scanPrivacy(text) {
    var findings = [];
    if (typeof text !== 'string' || !text) return findings;
    for (var i = 0; i < PRIVACY_PATTERNS.length; i++) {
      var p = PRIVACY_PATTERNS[i];
      p.regex.lastIndex = 0;
      if (p.regex.test(text)) {
        p.regex.lastIndex = 0;
        findings.push(p.name);
      }
    }
    return findings;
  }

  function parseNumber(value) {
    var raw = trim(value);
    if (!raw) return { empty: true, valid: true, value: null };
    if (!/^[+-]?\d+(\.\d+)?$/.test(raw)) return { empty: false, valid: false, value: null };
    var num = Number(raw);
    if (!isFinite(num)) return { empty: false, valid: false, value: null };
    return { empty: false, valid: true, value: num };
  }

  function splitBoxNos(value) {
    return trim(value)
      .split(/[,，、\s]+/)
      .map(function (s) {
        return s.replace(/^通行认证/i, '').replace(/^v/i, '').trim();
      })
      .filter(Boolean);
  }

  function visibleFields(type) {
    return FIELD_LABELS[type] || FIELD_LABELS['new-store'];
  }

  function fieldLabel(type, field) {
    var fields = visibleFields(type);
    for (var i = 0; i < fields.length; i++) {
      if (fields[i][0] === field) return fields[i][1];
    }
    return field;
  }

  function emptyValues(type) {
    return {
      type: type,
      city: '',
      'store-id': '',
      'store-name': '',
      mall: '',
      floor: '',
      address: '',
      latitude: '',
      longitude: '',
      precision: '',
      'arknights-level': '',
      'product-types': [],
      'box-nos': '',
      'visited-at': '',
      'source-url': '',
      'source-type': '',
      notes: '',
      'feedback-type': '',
      'new-address': '',
      'new-latitude': '',
      'new-longitude': '',
      'new-mall': '',
      'new-floor': '',
      privacy: false,
    };
  }

  function pushError(errors, field, message) {
    for (var i = 0; i < errors.length; i++) {
      if (errors[i].field === field && errors[i].message === message) return;
    }
    errors.push({ field: field, message: message });
  }

  function checkLength(errors, fallbacks, field, value, type) {
    var max = MAX_LENGTH[field];
    if (!max) return;
    var text = trim(value);
    if (text.length > max) {
      var label = fieldLabel(type, field);
      pushError(errors, field, label + '超过 ' + max + ' 个字符（当前 ' + text.length + ' 个），请精简');
      fallbacks.push(label + '超过 Issue 表单限制（' + max + ' 字符），未写入预填链接与 Markdown，请精简后再试');
    }
  }

  function checkCoordinatePair(errors, fallbacks, values, latField, lngField, city, type) {
    var lat = parseNumber(values[latField]);
    var lng = parseNumber(values[lngField]);
    var latLabel = fieldLabel(type, latField);
    var lngLabel = fieldLabel(type, lngField);
    if (lat.empty && lng.empty) return null;
    if (lat.empty || lng.empty) {
      if (lat.empty) pushError(errors, latField, '纬度与经度需成对填写；不确定时两项都留空');
      if (lng.empty) pushError(errors, lngField, '纬度与经度需成对填写；不确定时两项都留空');
      return null;
    }
    var ok = true;
    if (!lat.valid) {
      pushError(errors, latField, latLabel + '必须是数字');
      ok = false;
    } else if (lat.value < -90 || lat.value > 90) {
      pushError(errors, latField, latLabel + '需在 -90 ~ 90 之间');
      ok = false;
    }
    if (!lng.valid) {
      pushError(errors, lngField, lngLabel + '必须是数字');
      ok = false;
    } else if (lng.value < -180 || lng.value > 180) {
      pushError(errors, lngField, lngLabel + '需在 -180 ~ 180 之间');
      ok = false;
    }
    if (!ok) return null;
    if (city && Array.isArray(city.bounds) && city.bounds.length === 4) {
      var west = city.bounds[0];
      var south = city.bounds[1];
      var east = city.bounds[2];
      var north = city.bounds[3];
      if (lng.value < west || lng.value > east || lat.value < south || lat.value > north) {
        pushError(errors, latField, '坐标不在所选城市范围内，请检查纬度/经度是否填反或使用了错误坐标系');
        pushError(errors, lngField, '坐标不在所选城市范围内，请检查纬度/经度是否填反或使用了错误坐标系');
        return null;
      }
    }
    return { latitude: lat.value, longitude: lng.value };
  }

  function checkUrl(errors, fallbacks, values, type) {
    var raw = trim(values['source-url']);
    if (!raw) {
      pushError(errors, 'source-url', '请填写公开来源链接（http/https）');
      return;
    }
    checkLength(errors, fallbacks, 'source-url', raw, type);
    if (/\s/.test(raw)) {
      pushError(errors, 'source-url', '来源链接不能包含空格');
      return;
    }
    var parsed = null;
    try {
      parsed = new URL(raw);
    } catch (err) {
      parsed = null;
    }
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      pushError(errors, 'source-url', '来源链接必须是公开的 http/https 链接');
      return;
    }
    if (parsed.username || parsed.password) {
      pushError(errors, 'source-url', '来源链接疑似包含账号或密码，请删除后再填写');
    }
    var privacy = scanPrivacy(raw);
    if (privacy.length > 0) {
      pushError(errors, 'source-url', '来源链接疑似包含隐私内容（' + privacy.join('、') + '），请删除');
    }
  }

  /**
   * 校验表单。values 为字段 ID 到值的映射；options:
   * { cities, today, stores, selectedStore, now }
   * 返回 { valid, errors:[{field,message}], warnings:[...], fallbacks:[...] }。
   */
  function validateForm(values, options) {
    options = options || {};
    var cities = cityList(options.cities);
    var type = TYPES.indexOf(values.type) !== -1 ? values.type : 'new-store';
    var today = options.today || todayString(options.now);
    var errors = [];
    var warnings = [];
    var fallbacks = [];
    var v = values || {};

    // 城市：必选，无默认值；只能使用已通过校验的城市索引，不猜测、不默认。
    var city = cityByIdOrName(v.city, cities);
    if (!city) {
      pushError(errors, 'city', trim(v.city) ? '暂不支持的城市：' + trim(v.city) : '请选择城市（必选）');
    }

    // 仅校验当前类型可见的字段；隐藏字段可能残留其他类型的输入，不参与校验/输出。
    var visible = {};
    visibleFields(type).forEach(function (pair) {
      visible[pair[0]] = true;
    });
    var fieldInput = { 'store-name': 'store-name', city: 'city' };

    // 文本长度检查（当前类型可见的文本字段）
    Object.keys(MAX_LENGTH).forEach(function (field) {
      if (!visible[field]) return;
      if (field === 'latitude' || field === 'longitude' || field === 'new-latitude' || field === 'new-longitude') return;
      if (typeof v[field] === 'string' && v[field].length > 0) checkLength(errors, fallbacks, field, v[field], type);
    });

    var storeId = trim(v['store-id']);
    if (storeId && (type === 'update-store' || type === 'observation' || type === 'closure-move')) {
      if (!/^store-[a-z]{2,4}-\d{3}$/.test(storeId)) {
        pushError(errors, 'store-id', '关联门店ID格式应类似 store-sh-001');
      } else if (city && storeIdPrefix(storeId) !== city.prefix) {
        pushError(errors, 'store-id', '关联门店ID前缀与所选城市不一致（' + city.name + '应为 store-' + city.prefix + '-NNN）');
      }
      if (options.stores && options.stores.length > 0) {
        var found = false;
        for (var si = 0; si < options.stores.length; si++) {
          if (options.stores[si].id === storeId) {
            found = true;
            break;
          }
        }
        if (!found) warnings.push('门店ID ' + storeId + ' 不在当前城市的公开门店包中（可能是待核实或已下架门店），请确认填写正确。');
      }
    }

    var storeName = trim(v['store-name']);
    var productTypes = Array.isArray(v['product-types']) ? v['product-types'].filter(function (x) { return PRODUCT_OPTIONS.indexOf(x) !== -1; }) : [];
    var arknights = trim(v['arknights-level']);
    var precision = trim(v.precision);
    var sourceType = trim(v['source-type']);
    var feedbackType = trim(v['feedback-type']);

    // 通用必填项
    var visitedAt = trim(v['visited-at']);
    if (!visitedAt) {
      pushError(errors, 'visited-at', '请填写探访日期（YYYY-MM-DD）');
    } else if (!isValidDate(visitedAt)) {
      pushError(errors, 'visited-at', '探访日期格式应为 YYYY-MM-DD 的有效日期');
    } else if (visitedAt > today) {
      pushError(errors, 'visited-at', '探访日期不能晚于今天（' + today + '）');
    }
    checkUrl(errors, fallbacks, v, type);
    if (!sourceType) {
      pushError(errors, 'source-type', '请选择来源类型');
    } else if (SOURCE_TYPE_OPTIONS.indexOf(sourceType) === -1) {
      pushError(errors, 'source-type', '来源类型不在支持范围内');
    }

    if (type === 'new-store') {
      if (!storeName) pushError(errors, 'store-name', '请填写门店名称');
      if (!trim(v.mall)) pushError(errors, 'mall', '请填写商场或建筑');
      if (!trim(v.address)) pushError(errors, 'address', '请填写地址');
      if (!arknights) pushError(errors, 'arknights-level', '请选择方舟相关度');
      else if (ARKNIGHTS_OPTIONS.indexOf(arknights) === -1) pushError(errors, 'arknights-level', '方舟相关度不在支持范围内');
      if (productTypes.length === 0) pushError(errors, 'product-types', '请至少选择一项商品类型');
      if (precision && PRECISION_OPTIONS.indexOf(precision) === -1) pushError(errors, 'precision', '坐标精度不在支持范围内');
      checkCoordinatePair(errors, fallbacks, v, 'latitude', 'longitude', city, type);
    } else if (type === 'update-store') {
      if (!storeId && !storeName) {
        pushError(errors, 'store-id', '请填写关联门店ID或门店名称，以便匹配要修正的门店');
        pushError(errors, 'store-name', '请填写关联门店ID或门店名称，以便匹配要修正的门店');
      }
      var hasCorrection = Boolean(
        trim(v.mall) ||
          trim(v.floor) ||
          trim(v.address) ||
          trim(v.latitude) ||
          trim(v.longitude) ||
          precision ||
          arknights ||
          productTypes.length > 0
      );
      if (!hasCorrection && storeId && storeName) {
        var originalName = options.selectedStore && options.selectedStore.id === storeId ? trim(options.selectedStore.name) : '';
        if (!originalName || originalName !== storeName) hasCorrection = true;
      }
      if (!hasCorrection) {
        pushError(errors, 'store-id', '请至少填写一项需要修正的字段（名称、商场、楼层、地址、坐标、精度、方舟相关度或商品类型）');
      }
      if (precision && PRECISION_OPTIONS.indexOf(precision) === -1) pushError(errors, 'precision', '坐标精度不在支持范围内');
      if (arknights && ARKNIGHTS_OPTIONS.indexOf(arknights) === -1) pushError(errors, 'arknights-level', '方舟相关度不在支持范围内');
      checkCoordinatePair(errors, fallbacks, v, 'latitude', 'longitude', city, type);
    } else if (type === 'observation') {
      if (!storeId && !storeName) {
        pushError(errors, 'store-id', '请填写关联门店ID或门店名称，以便匹配门店');
        pushError(errors, 'store-name', '请填写关联门店ID或门店名称，以便匹配门店');
      }
      if (productTypes.length === 0) pushError(errors, 'product-types', '请至少选择一项商品类型');
    } else if (type === 'closure-move') {
      if (!storeId && !storeName) {
        pushError(errors, 'store-id', '请填写关联门店ID或门店名称，以便匹配门店');
        pushError(errors, 'store-name', '请填写关联门店ID或门店名称，以便匹配门店');
      }
      if (!feedbackType) pushError(errors, 'feedback-type', '请选择反馈类型（闭店或搬迁）');
      else if (FEEDBACK_OPTIONS.indexOf(feedbackType) === -1) pushError(errors, 'feedback-type', '反馈类型不在支持范围内');
      if (feedbackType === '搬迁' && !trim(v['new-address'])) {
        pushError(errors, 'new-address', '搬迁反馈请填写新地址');
      }
      checkCoordinatePair(errors, fallbacks, v, 'new-latitude', 'new-longitude', city, type);
    }

    // 盒号（新增门店、目击记录）
    if (type === 'new-store' || type === 'observation') {
      var boxNos = splitBoxNos(v['box-nos']);
      if (boxNos.length > 0) {
        var tooLong = boxNos.filter(function (b) { return b.length > 20; });
        if (tooLong.length > 0) {
          pushError(errors, 'box-nos', '每个盒号最多 20 个字符：' + tooLong.join('、').slice(0, 40));
          fallbacks.push('盒号过长（单个最多 20 字符），未写入预填链接与 Markdown，请精简后再试');
        }
      }
    }

    // 隐私内容扫描（当前类型可见的文本字段）
    var scanFields = [
      'store-name',
      'mall',
      'floor',
      'address',
      'box-nos',
      'notes',
      'new-address',
      'new-mall',
      'new-floor',
    ];
    scanFields.forEach(function (field) {
      if (!visible[field]) return;
      var text = trim(v[field]);
      if (!text) return;
      var findings = scanPrivacy(text);
      if (findings.length > 0) {
        pushError(errors, field, fieldLabel(type, field) + '疑似包含隐私内容（' + findings.join('、') + '），请删除后再提交');
      }
    });

    // 隐私确认：必须手动勾选，永不自动勾选
    if (v.privacy !== true) {
      pushError(errors, 'privacy', '请阅读并手动勾选隐私确认（本页不会自动勾选）');
    }

    return { valid: errors.length === 0, errors: errors, warnings: warnings, fallbacks: fallbacks };
  }

  function markdownValue(type, field, values, cities) {
    if (field === 'product-types') {
      var selected = Array.isArray(values['product-types']) ? values['product-types'] : [];
      if (selected.length === 0) return '_No response_';
      return PRODUCT_OPTIONS.map(function (opt) {
        return '- [' + (selected.indexOf(opt) !== -1 ? 'X' : ' ') + '] ' + opt;
      }).join('\n');
    }
    if (field === 'privacy') {
      return '- [' + (values.privacy === true ? 'X' : ' ') + '] ' + PRIVACY_LABEL;
    }
    if (field === 'city') {
      var city = cityByIdOrName(values.city, cities);
      return city ? city.name : trim(values.city) || '_No response_';
    }
    var text = trim(values[field]);
    return text || '_No response_';
  }

  // 生成与 GitHub Issue Form 正文结构一致的 Markdown（### 字段标题）。
  // options.cities 可传入已校验城市列表；不传时城市字段仅回显所选值，不内置城市名单。
  function buildMarkdown(values, typeOverride, options) {
    var type = typeOverride || (values && values.type) || 'new-store';
    if (TYPES.indexOf(type) === -1) type = 'new-store';
    var cities = options && Array.isArray(options.cities) ? options.cities : null;
    var fields = visibleFields(type);
    var parts = [];
    for (var i = 0; i < fields.length; i++) {
      var field = fields[i][0];
      var label = fields[i][1];
      parts.push('### ' + label + '\n\n' + markdownValue(type, field, values || {}, cities));
    }
    return parts.join('\n\n') + '\n';
  }

  function buildPreviewRows(values, typeOverride, options) {
    var type = typeOverride || (values && values.type) || 'new-store';
    if (TYPES.indexOf(type) === -1) type = 'new-store';
    var cities = options && Array.isArray(options.cities) ? options.cities : null;
    var fields = visibleFields(type);
    var rows = [];
    for (var i = 0; i < fields.length; i++) {
      var field = fields[i][0];
      var value = markdownValue(type, field, values || {}, cities);
      rows.push({
        field: field,
        label: fields[i][1],
        value: value === '_No response_' ? '' : value,
        empty: value === '_No response_',
      });
    }
    return rows;
  }

  /**
   * 构造 GitHub Issue Form 预填链接。隐私确认与多选商品类型不预填。
   * 返回 { url, truncated, omitted:[label...], minimalUrl }。
   */
  function buildGitHubUrl(values, validation, options) {
    options = options || {};
    var type = TYPES.indexOf(values.type) !== -1 ? values.type : 'new-store';
    var template = TEMPLATE_FOR_TYPE[type];
    var params = new URLSearchParams();
    params.set('template', template);
    var city = cityByIdOrName(values.city, options.cities);
    if (city) params.set('city', city.name);

    var errorFields = {};
    var list = validation && Array.isArray(validation.errors) ? validation.errors : [];
    for (var i = 0; i < list.length; i++) errorFields[list[i].field] = true;

    var omitted = UNSUPPORTED_PREFILL_LABELS.slice();
    var visible = visibleFields(type).map(function (f) { return f[0]; });
    var full = new URLSearchParams(params.toString());
    var anyIncluded = false;
    for (var j = 0; j < PREFILL_FIELDS.length; j++) {
      var field = PREFILL_FIELDS[j];
      if (visible.indexOf(field) === -1) continue;
      if (errorFields[field]) {
        omitted.push(fieldLabel(type, field));
        continue;
      }
      var value = trim(values[field]);
      if (!value) continue;
      if (field === 'source-url' && scanPrivacy(value).length > 0) continue;
      full.append(field, value);
      anyIncluded = true;
    }
    var fullUrl = REPO_ISSUES_NEW + '?' + full.toString();
    var minimal = new URLSearchParams();
    minimal.set('template', template);
    if (city) minimal.set('city', city.name);
    var minimalUrl = REPO_ISSUES_NEW + '?' + minimal.toString();
    if (fullUrl.length > MAX_URL_LENGTH) {
      return {
        url: minimalUrl,
        truncated: true,
        omitted: omitted.concat(['其余字段（内容较长，链接未预填）']),
        minimalUrl: minimalUrl,
      };
    }
    return {
      url: anyIncluded || city ? fullUrl : minimalUrl,
      truncated: false,
      omitted: omitted,
      minimalUrl: minimalUrl,
    };
  }

  var api = {
    REPO_ISSUES_NEW: REPO_ISSUES_NEW,
    WEB_MAP_BASE: WEB_MAP_BASE,
    MAX_URL_LENGTH: MAX_URL_LENGTH,
    TYPES: TYPES,
    TEMPLATE_FOR_TYPE: TEMPLATE_FOR_TYPE,
    PRODUCT_OPTIONS: PRODUCT_OPTIONS,
    ARKNIGHTS_OPTIONS: ARKNIGHTS_OPTIONS,
    PRECISION_OPTIONS: PRECISION_OPTIONS,
    SOURCE_TYPE_OPTIONS: SOURCE_TYPE_OPTIONS,
    FEEDBACK_OPTIONS: FEEDBACK_OPTIONS,
    FIELD_LABELS: FIELD_LABELS,
    PRIVACY_LABEL: PRIVACY_LABEL,
    MAX_LENGTH: MAX_LENGTH,
    parseIndex: parseIndex,
    cityByIdOrName: cityByIdOrName,
    inferCityFromStoreId: inferCityFromStoreId,
    storeIdPrefix: storeIdPrefix,
    parseQuery: parseQuery,
    todayString: todayString,
    isValidDate: isValidDate,
    scanPrivacy: scanPrivacy,
    splitBoxNos: splitBoxNos,
    visibleFields: visibleFields,
    fieldLabel: fieldLabel,
    emptyValues: emptyValues,
    validateForm: validateForm,
    buildMarkdown: buildMarkdown,
    buildPreviewRows: buildPreviewRows,
    buildGitHubUrl: buildGitHubUrl,
  };

  global.ArkContribute = api;

  // ---- DOM 交互（仅在浏览器页面存在表单时启用） ----
  if (typeof document === 'undefined') return;
  if (!document.getElementById || !document.getElementById('contribute-form')) return;

  var state = {
    cities: [],
    cityCounts: {},
    indexVersion: '',
    indexState: 'loading',
    stores: [],
    storesCity: '',
    storesState: 'idle',
    selectedStore: null,
    type: 'new-store',
    touched: false,
    blurred: false,
    attempted: false,
    storesRequestSeq: 0,
    lastResult: null,
    lastUrlInfo: null,
  };

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function showToast(message) {
    var toast = $('toast');
    if (!toast) return;
    toast.textContent = message;
    toast.hidden = false;
    if (showToast.timer) clearTimeout(showToast.timer);
    showToast.timer = setTimeout(function () {
      toast.hidden = true;
    }, 2600);
  }

  function currentCity() {
    return cityByIdOrName($('f-city').value, state.cities);
  }

  function currentType() {
    var checked = document.querySelector('input[name="type"]:checked');
    var value = checked ? checked.value : 'new-store';
    return TYPES.indexOf(value) !== -1 ? value : 'new-store';
  }

  function collectValues() {
    var type = currentType();
    var values = emptyValues(type);
    values.city = $('f-city').value;
    values['store-id'] = $('f-store-id').value;
    values['store-name'] = $('f-store-name').value;
    values.mall = $('f-mall').value;
    values.floor = $('f-floor').value;
    values.address = $('f-address').value;
    values.latitude = $('f-latitude').value;
    values.longitude = $('f-longitude').value;
    values.precision = $('f-precision').value;
    values['arknights-level'] = $('f-arknights-level').value;
    values['product-types'] = Array.prototype.slice
      .call(document.querySelectorAll('input[name="product-types"]:checked'))
      .map(function (input) { return input.value; });
    values['box-nos'] = $('f-box-nos').value;
    values['visited-at'] = $('f-visited-at').value;
    values['source-url'] = $('f-source-url').value;
    values['source-type'] = $('f-source-type').value;
    values.notes = $('f-notes').value;
    values['feedback-type'] = $('f-feedback-type').value;
    values['new-address'] = $('f-new-address').value;
    values['new-latitude'] = $('f-new-latitude').value;
    values['new-longitude'] = $('f-new-longitude').value;
    values['new-mall'] = $('f-new-mall').value;
    values['new-floor'] = $('f-new-floor').value;
    values.privacy = $('f-privacy').checked === true;
    return values;
  }

  function applyTypeVisibility(type) {
    var fields = document.querySelectorAll('[data-field]');
    for (var i = 0; i < fields.length; i++) {
      var node = fields[i];
      var types = (node.getAttribute('data-types') || '').split(/\s+/);
      var visible = types.indexOf(type) !== -1;
      node.hidden = !visible;
      if (!visible) {
        var invalid = node.querySelectorAll('[aria-invalid="true"]');
        for (var k = 0; k < invalid.length; k++) invalid[k].removeAttribute('aria-invalid');
        var err = node.querySelector('.c-error');
        if (err) err.textContent = '';
      }
    }
    var options = document.querySelectorAll('.c-type-option');
    for (var j = 0; j < options.length; j++) {
      var input = options[j].querySelector('input');
      options[j].classList.toggle('is-active', Boolean(input && input.checked));
    }
    // 更新必填星号显示
    var requiredByType = {
      city: ['new-store', 'update-store', 'observation', 'closure-move'],
      'store-name': ['new-store'],
      mall: ['new-store'],
      address: ['new-store'],
      'arknights-level': ['new-store'],
      'product-types': ['new-store', 'observation'],
      'feedback-type': ['closure-move'],
      'visited-at': ['new-store', 'update-store', 'observation', 'closure-move'],
      'source-url': ['new-store', 'update-store', 'observation', 'closure-move'],
      'source-type': ['new-store', 'update-store', 'observation', 'closure-move'],
      privacy: ['new-store', 'update-store', 'observation', 'closure-move'],
    };
    Object.keys(requiredByType).forEach(function (field) {
      var wrap = document.querySelector('[data-field="' + field + '"]');
      if (!wrap) return;
      var star = wrap.querySelector('.c-req');
      if (star) star.hidden = requiredByType[field].indexOf(type) === -1;
    });
    var newAddressWrap = document.querySelector('[data-field="new-address"]');
    if (newAddressWrap) {
      var starNew = newAddressWrap.querySelector('.c-req');
      if (starNew) starNew.hidden = !(type === 'closure-move' && $('f-feedback-type').value === '搬迁');
    }
  }

  function renderErrors(result) {
    var errorMap = {};
    var show = state.blurred || state.attempted;
    for (var i = 0; show && i < result.errors.length; i++) {
      var e = result.errors[i];
      if (!errorMap[e.field]) errorMap[e.field] = [];
      errorMap[e.field].push(e.message);
    }
    var errorNodes = document.querySelectorAll('[data-error-for]');
    for (var j = 0; j < errorNodes.length; j++) {
      var node = errorNodes[j];
      var field = node.getAttribute('data-error-for');
      var msgs = errorMap[field];
      node.textContent = msgs ? msgs[0] : '';
    }
    var inputs = document.querySelectorAll('#contribute-form input, #contribute-form select, #contribute-form textarea');
    for (var k = 0; k < inputs.length; k++) {
      var input = inputs[k];
      var id = input.id || '';
      var fieldId = id.indexOf('f-') === 0 ? id.slice(2) : '';
      // 商品类型复选框组：错误挂在 fieldset 内的错误段落上，不对单个 checkbox 设 aria-invalid。
      if (input.name === 'product-types') continue;
      if (fieldId && errorMap[fieldId]) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }
  }

  function renderSummary(result) {
    var summary = $('error-summary');
    var list = $('error-summary-list');
    if (!summary || !list) return;
    clear(list);
    var show = state.attempted && result.errors.length > 0;
    summary.hidden = !show;
    if (!show) return;
    $('error-summary-title').textContent = '请先修正以下 ' + result.errors.length + ' 项';
    result.errors.forEach(function (err) {
      var li = el('li');
      var btn = el('button', '', err.message);
      btn.type = 'button';
      btn.addEventListener('click', function () {
        focusField(err.field);
      });
      li.appendChild(btn);
      list.appendChild(li);
    });
  }

  function focusField(field) {
    var target = null;
    if (field === 'product-types') target = document.querySelector('input[name="product-types"]');
    else if (field === 'privacy') target = $('f-privacy');
    else target = $('f-' + field);
    if (!target) return;
    var fold = target.closest ? target.closest('details') : null;
    if (fold) fold.open = true;
    try {
      target.focus({ preventScroll: true });
    } catch (err) {
      target.focus();
    }
    if (target.scrollIntoView) target.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function renderPreview(values, result, urlInfo) {
    var rows = buildPreviewRows(values, null, { cities: state.cities });
    var listEl = $('preview-list');
    clear(listEl);
    var filled = rows.filter(function (row) { return !row.empty; });
    filled.forEach(function (row) {
      var dt = el('dt', '', row.label);
      var dd = el('dd', 'c-preview-val', row.value);
      listEl.appendChild(dt);
      listEl.appendChild(dd);
    });
    var emptyHint = $('preview-empty');
    if (emptyHint) emptyHint.hidden = filled.length > 0;

    var statusEl = $('preview-status');
    var statusText = $('preview-status-text');
    if (!state.blurred && !state.attempted && !result.valid) {
      statusEl.setAttribute('data-state', '');
      statusText.textContent = '填写后会在这里实时预览，只在本机生成。';
    } else if (result.valid) {
      statusEl.setAttribute('data-state', 'ok');
      statusText.textContent = '校验通过，可复制 Markdown 或前往 GitHub 填写。隐私确认仍需你在 GitHub 页面手动勾选。';
    } else {
      statusEl.setAttribute('data-state', 'error');
      statusText.textContent = '还有 ' + result.errors.length + ' 项需要修正，修正后才能复制或前往 GitHub。';
    }

    var markdownEl = $('markdown-output');
    markdownEl.value = buildMarkdown(values, null, { cities: state.cities });

    var fallbackEl = $('fallback-note');
    var notes = [];
    if (urlInfo && urlInfo.truncated) {
      notes.push('内容较长，GitHub 链接仅预填模板与城市；请复制上方 Markdown 粘贴到 GitHub Issue 正文。');
    }
    var unique = {};
    var all = (result.fallbacks || []).concat(result.warnings || [], urlInfo ? urlInfo.omitted : []);
    all.forEach(function (note) {
      if (!note || unique[note]) return;
      unique[note] = true;
      notes.push(note);
    });
    clear(fallbackEl);
    if (notes.length === 0) {
      fallbackEl.hidden = true;
    } else {
      fallbackEl.hidden = false;
      fallbackEl.appendChild(el('strong', '', '预填说明'));
      var ul = el('ul');
      notes.forEach(function (note) {
        ul.appendChild(el('li', '', note));
      });
      fallbackEl.appendChild(ul);
    }
  }

  function updateAll(options) {
    options = options || {};
    var values = collectValues();
    var city = currentCity();
    var result = validateForm(values, {
      cities: state.cities,
      stores: state.storesCity === values.city ? state.stores : null,
      selectedStore: state.selectedStore,
    });
    var urlInfo = buildGitHubUrl(values, result, { cities: state.cities });
    state.lastResult = result;
    state.lastUrlInfo = urlInfo;
    renderErrors(result);
    if (options.showSummary !== false) renderSummary(result);
    renderPreview(values, result, urlInfo);
    var link = $('open-github');
    if (link) link.setAttribute('href', urlInfo.url);
    var warnEl = $('warning-summary');
    if (warnEl) {
      if ((state.blurred || state.attempted) && result.warnings.length > 0) {
        warnEl.hidden = false;
        warnEl.textContent = result.warnings.join(' ');
      } else {
        warnEl.hidden = true;
        warnEl.textContent = '';
      }
    }
    return { values: values, result: result, urlInfo: urlInfo };
  }

  function setDataStatus(text, stateName) {
    var node = $('data-status');
    if (!node) return;
    node.textContent = text;
    node.setAttribute('data-state', stateName || '');
  }

  function populateCities() {
    var select = $('f-city');
    var current = select.value;
    clear(select);
    var placeholder = '请选择城市';
    if (state.indexState === 'loading') placeholder = '正在读取城市列表…';
    else if (state.indexState === 'error') placeholder = '城市列表读取失败，请重试';
    select.appendChild(el('option', '', placeholder)).value = '';
    state.cities.forEach(function (city) {
      var opt = el('option', '', city.name);
      opt.value = city.id;
      select.appendChild(opt);
    });
    select.disabled = state.cities.length === 0;
    if (current && state.cities.some(function (c) { return c.id === current; })) select.value = current;
    var retry = $('retry-index');
    if (retry) retry.hidden = state.indexState !== 'error';
  }

  function populateStorePicker() {
    var picker = $('f-store-picker');
    if (!picker) return;
    var city = currentCity();
    clear(picker);
    if (!city) {
      picker.appendChild(el('option', '', '请先选择城市')).value = '';
      picker.disabled = true;
      return;
    }
    picker.disabled = false;
    if (state.storesState === 'loading') {
      picker.appendChild(el('option', '', '正在读取门店列表…')).value = '';
      return;
    }
    if (state.storesState === 'error') {
      picker.appendChild(el('option', '', '门店列表暂不可用，可手动填写门店ID')).value = '';
      return;
    }
    picker.appendChild(el('option', '', '不选择（手动填写门店ID/名称）')).value = '';
    state.stores.forEach(function (store) {
      var label = store.id + ' · ' + (store.name || '未命名门店');
      if (store.mall) label += '（' + store.mall + '）';
      var opt = el('option', '', label);
      opt.value = store.id;
      picker.appendChild(opt);
    });
    var selectedId = trim($('f-store-id').value);
    if (selectedId && state.stores.some(function (s) { return s.id === selectedId; })) {
      picker.value = selectedId;
    }
  }

  function renderStoreInfo() {
    var info = $('store-info');
    if (!info) return;
    var store = state.selectedStore;
    var storeId = trim($('f-store-id').value);
    if (store && store.id === storeId) {
      clear(info);
      var strong = el('strong', '', store.name || store.id);
      info.appendChild(strong);
      var parts = [];
      if (store.mall) parts.push('商场：' + store.mall);
      if (store.floor) parts.push('楼层：' + store.floor);
      if (store.address) parts.push('地址：' + store.address);
      if (parts.length > 0) info.appendChild(document.createTextNode(' · ' + parts.join(' · ')));
      info.hidden = false;
      return;
    }
    if (storeId && state.storesCity === $('f-city').value && state.storesState === 'ready') {
      var exists = state.stores.some(function (s) { return s.id === storeId; });
      if (!exists) {
        info.textContent = '该门店ID不在当前城市的公开门店包中（可能是待核实或已下架门店），仍可提交，请确认门店ID正确。';
        info.hidden = false;
        return;
      }
    }
    info.hidden = true;
    info.textContent = '';
  }

  function selectStore(store) {
    state.selectedStore = store || null;
    if (!store) {
      renderStoreInfo();
      return;
    }
    $('f-store-id').value = store.id;
    $('f-store-name').value = store.name || '';
    renderStoreInfo();
    updateAll();
  }

  function loadCityStores(cityId) {
    state.stores = [];
    state.selectedStore = null;
    state.storesCity = cityId;
    state.storesState = 'idle';
    populateStorePicker();
    renderStoreInfo();
    if (!cityId || !/^[a-z0-9-]{2,32}$/.test(cityId)) return Promise.resolve();
    var seq = ++state.storesRequestSeq;
    state.storesState = 'loading';
    populateStorePicker();
    var url = WEB_MAP_BASE + 'cities/' + cityId + '.json';
    return fetchJson(url)
      .then(function (data) {
        if (seq !== state.storesRequestSeq) return;
        var stores = data && Array.isArray(data.stores) ? data.stores : null;
        if (!stores || (data.city && data.city !== cityId)) throw new Error('invalid city package');
        state.stores = stores
          .filter(function (s) { return s && typeof s.id === 'string' && /^[a-z0-9][a-z0-9-]{2,80}$/.test(s.id); })
          .map(function (s) {
            return {
              id: s.id,
              name: typeof s.name === 'string' ? s.name : '',
              mall: typeof s.mall === 'string' ? s.mall : '',
              floor: typeof s.floor === 'string' ? s.floor : '',
              address: typeof s.address === 'string' ? s.address : '',
            };
          });
        state.storesState = 'ready';
        populateStorePicker();
        var wanted = trim($('f-store-id').value);
        if (wanted && currentType() !== 'new-store') {
          var match = state.stores.filter(function (s) { return s.id === wanted; })[0];
          if (match) {
            state.selectedStore = match;
            if (!$('f-store-name').value) $('f-store-name').value = match.name;
          }
        }
        renderStoreInfo();
        updateAll();
      })
      .catch(function () {
        if (seq !== state.storesRequestSeq) return;
        state.stores = [];
        state.storesState = 'error';
        populateStorePicker();
        renderStoreInfo();
        updateAll();
      });
  }

  function fetchJson(url) {
    if (typeof fetch !== 'function') return Promise.reject(new Error('fetch unavailable'));
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, 8000) : null;
    return fetch(url, { cache: 'no-store', signal: controller ? controller.signal : undefined })
      .then(function (res) {
        if (!res || !res.ok) throw new Error('http ' + (res ? res.status : 'error'));
        return res.json();
      })
      .then(
        function (data) {
          if (timer) clearTimeout(timer);
          return data;
        },
        function (err) {
          if (timer) clearTimeout(timer);
          throw err;
        }
      );
  }

  function loadIndex() {
    var url = WEB_MAP_BASE + 'index.json';
    state.indexState = 'loading';
    populateCities();
    return fetchJson(url)
      .then(function (data) {
        var parsed = parseIndex(data);
        state.cities = parsed.cities;
        state.cityCounts = {};
        state.indexVersion = parsed.version;
        state.indexState = 'ready';
        parsed.cities.forEach(function (c) { state.cityCounts[c.id] = c.count; });
        populateCities();
        setDataStatus('已加载城市列表。', '');
        return true;
      })
      .catch(function () {
        // 索引缺失或不合法时绝不再使用内置名单/猜测：清空城市，要求重试。
        state.cities = [];
        state.cityCounts = {};
        state.indexVersion = '';
        state.indexState = 'error';
        populateCities();
        setDataStatus('城市列表加载失败，请点击重试；加载成功前不能选择城市或提交。', 'warn');
        return false;
      });
  }

  function onCityChange() {
    var cityId = $('f-city').value;
    state.selectedStore = null;
    var storeId = trim($('f-store-id').value);
    var city = cityByIdOrName(cityId, state.cities);
    if (storeId && city && storeIdPrefix(storeId) && storeIdPrefix(storeId) !== city.prefix) {
      // 切换城市后，旧城市的门店ID前缀不匹配：清空门店ID与自动预填的店名，避免误提交。
      $('f-store-id').value = '';
      $('f-store-name').value = '';
      var info = $('store-info');
      if (info) info.hidden = true;
    }
    state.touched = true;
    loadCityStores(cityId).then(function () {
      updateAll();
    });
    updateAll();
  }

  function onTypeChange() {
    var active = document.activeElement;
    var type = currentType();
    state.type = type;
    applyTypeVisibility(type);
    if (type === 'new-store') {
      state.selectedStore = null;
      $('f-store-id').value = '';
      renderStoreInfo();
    }
    // 若焦点位于被隐藏的字段内，移回当前选中的类型单选，保持键盘焦点。
    if (active && active !== document.body && active.closest && active.closest('[data-field]') && active.closest('[data-field]').hidden) {
      var checked = document.querySelector('input[name="type"]:checked');
      if (checked) checked.focus();
    }
    state.touched = true;
    updateAll();
  }

  function copyMarkdown() {
    state.touched = true;
    state.attempted = true;
    var out = updateAll();
    if (!out.result.valid) {
      var summary = $('error-summary');
      if (summary && !summary.hidden) {
        summary.focus();
        if (summary.scrollIntoView) summary.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
      showToast('请先修正表单中的 ' + out.result.errors.length + ' 项错误');
      return;
    }
    var text = buildMarkdown(out.values, null, { cities: state.cities });
    var done = function () {
      showToast('已复制 Markdown，可粘贴到 GitHub Issue 正文');
    };
    var fail = function () {
      var area = $('markdown-output');
      try {
        area.focus();
        area.select();
        var ok = document.execCommand && document.execCommand('copy');
        if (ok) {
          done();
          return;
        }
      } catch (err) {
        /* ignore */
      }
      showToast('无法自动复制，请选中预览框内容手动复制');
    };
    if (global.navigator && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fail);
    } else {
      fail();
    }
  }

  function init() {
    populateCities();
    populateStorePicker();

    var typeInputs = document.querySelectorAll('input[name="type"]');
    for (var i = 0; i < typeInputs.length; i++) {
      typeInputs[i].addEventListener('change', onTypeChange);
    }

    $('f-city').addEventListener('change', onCityChange);

    var picker = $('f-store-picker');
    if (picker) {
      picker.addEventListener('change', function () {
        var id = picker.value;
        var store = state.stores.filter(function (s) { return s.id === id; })[0] || null;
        state.touched = true;
        if (store) {
          selectStore(store);
        } else if (id === '') {
          // 仅清空选择时同步清空门店ID/名称（手动输入后选择“不选择”视为取消门店选择）。
          state.selectedStore = null;
          $('f-store-id').value = '';
          $('f-store-name').value = '';
          renderStoreInfo();
          updateAll();
        }
      });
    }
    var reloadBtn = $('reload-stores');
    if (reloadBtn) {
      reloadBtn.addEventListener('click', function () {
        loadCityStores($('f-city').value).then(function () { updateAll(); });
      });
    }

    var storeIdInput = $('f-store-id');
    if (storeIdInput) {
      storeIdInput.addEventListener('input', function () {
        var id = trim(storeIdInput.value);
        var match = state.stores.filter(function (s) { return s.id === id; })[0] || null;
        state.selectedStore = match;
        if (match && !trim($('f-store-name').value)) $('f-store-name').value = match.name;
        renderStoreInfo();
      });
    }

    var feedback = $('f-feedback-type');
    if (feedback) {
      feedback.addEventListener('change', function () {
        applyTypeVisibility(currentType());
      });
    }

    var form = $('contribute-form');
    form.addEventListener('input', function () {
      state.touched = true;
      updateAll();
    });
    form.addEventListener('change', function () {
      state.touched = true;
      updateAll();
    });
    form.addEventListener('focusout', function (ev) {
      var t = ev.target;
      if (!t || !t.id || t.id.indexOf('f-') !== 0) return;
      if (t.type === 'radio' || t.type === 'hidden') return;
      state.touched = true;
      state.blurred = true;
      updateAll();
    });

    var copyBtn = $('copy-markdown');
    if (copyBtn) copyBtn.addEventListener('click', copyMarkdown);

    var openLink = $('open-github');
    if (openLink) {
      openLink.addEventListener('click', function (ev) {
        state.touched = true;
        state.attempted = true;
        var out = updateAll();
        if (!out.result.valid) {
          ev.preventDefault();
          var summary = $('error-summary');
          if (summary && !summary.hidden) summary.focus();
          showToast('请先修正表单中的 ' + out.result.errors.length + ' 项错误');
          return;
        }
        // 预填链接不包含隐私勾选；目标页需要用户登录并手动确认。
      });
    }

    // 读取 URL 参数（兼容旧 ?store= 链接）。城市索引尚未读取完成时先保留原始参数，索引就绪后再解析授权。
    var rawQuery = parseQuery(global.location ? global.location.search : '', []);
    var pendingQuery = {
      type: rawQuery.type,
      typeWasValid: rawQuery.typeWasValid,
      rawCity: '',
      store: rawQuery.store,
      storeInvalid: rawQuery.storeInvalid,
    };
    try {
      var qp = new URLSearchParams(global.location ? global.location.search : '');
      pendingQuery.rawCity = trim(qp.get('city'));
    } catch (err) {
      pendingQuery.rawCity = '';
    }
    if (pendingQuery.type) {
      var radio = document.querySelector('input[name="type"][value="' + pendingQuery.type + '"]');
      if (radio) radio.checked = true;
    }
    state.type = currentType();
    applyTypeVisibility(state.type);
    if (pendingQuery.store && pendingQuery.type !== 'new-store') $('f-store-id').value = pendingQuery.store;

    updateAll();

    function applyQueryWithIndex() {
      var query = parseQuery(global.location ? global.location.search : '', state.cities);
      var notes = [];
      if (query.typeWasValid === false) notes.push('链接中的 type 无效，已切换为“新增门店”。');
      if (query.cityInvalid) notes.push('链接中的城市无效，请重新选择城市。');
      if (query.storeInvalid) notes.push('链接中的门店参数无效，已忽略。');
      if (query.storeIgnored) notes.push('新增门店不关联已有门店，链接中的门店参数已忽略。');
      if (query.cityId) $('f-city').value = query.cityId;
      if (query.store) $('f-store-id').value = query.store;
      var cityId = $('f-city').value;
      var finish = function () {
        if (notes.length > 0) {
          var status = $('data-status');
          if (status) status.textContent = status.textContent + ' ' + notes.join(' ');
        }
        updateAll();
      };
      if (cityId) {
        loadCityStores(cityId).then(finish);
      } else {
        finish();
      }
    }

    function startIndexLoad() {
      updateAll();
      loadIndex().then(function (ok) {
        if (!ok) return;
        applyQueryWithIndex();
      });
    }

    var retryBtn = $('retry-index');
    if (retryBtn) {
      retryBtn.addEventListener('click', function () {
        startIndexLoad();
        retryBtn.focus();
      });
    }

    startIndexLoad();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof window !== 'undefined' ? window : globalThis);
