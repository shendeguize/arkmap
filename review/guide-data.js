/* 静态游客查店站公开数据层：只读同站 ./map-data/ 的公开白名单文件。
 * 无依赖、无 import；加载失败时回退最后一份经过校验的本地快照，门店详情按版本按需读取。
 */
(function (global) {
  'use strict';

  var SNAPSHOT_KEY = 'arkmap.guide.snapshot.v1';
  var DETAIL_KEY = 'arkmap.guide.details.v1';
  var CITY_KEY = 'shanghai';
  var DEFAULT_CITY_FILE = 'cities/shanghai.json';
  var DEFAULT_CATALOG_FILE = 'catalog/boxes.json';
  var DEFAULT_TIMEOUT = 8000;
  var MAX_DETAIL_ENTRIES = 100;

  var SAFE_ID_RE = /^[a-z0-9][a-z0-9-]{2,80}$/;
  var SAFE_CITY_FILE_RE = /^cities\/[a-z0-9-]{2,32}\.json$/;
  var SAFE_CATALOG_FILE_RE = /^catalog\/[a-z0-9_-]+\.json$/;
  var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  var latestVersion = '';
  var inflightLoad = null;
  var inflightDetails = {};

  function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  }

  function nonEmptyString(value) {
    return typeof value === 'string' && value.length > 0;
  }

  function isFiniteNumber(value) {
    return typeof value === 'number' && isFinite(value);
  }

  function isNonNegInt(value) {
    return typeof value === 'number' && isFinite(value) && value >= 0 && Math.floor(value) === value;
  }

  function safeId(value) {
    return typeof value === 'string' && SAFE_ID_RE.test(value);
  }

  function timeoutMs() {
    var configured = global && global.ARKMAP_GUIDE_TIMEOUT_MS;
    return isFiniteNumber(configured) && configured > 0 ? configured : DEFAULT_TIMEOUT;
  }

  // 可选数据（manifest/目录）只给很短汇合窗口，超时不阻塞首屏，也不打断其后续完成。
  function optionalGraceMs() {
    var configured = global && global.ARKMAP_GUIDE_OPTIONAL_GRACE_MS;
    return isFiniteNumber(configured) && configured >= 0 ? configured : 400;
  }

  function waitSettled(promise, ms) {
    return new Promise(function (resolve) {
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        resolve();
      }, ms);
      promise.then(function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      });
    });
  }

  function dataBase() {
    try {
      if (typeof document !== 'undefined' && document && document.baseURI) {
        return new URL('./map-data/', document.baseURI).href;
      }
    } catch (e) {
      /* 回退到 location */
    }
    try {
      if (typeof location !== 'undefined' && location && location.href) {
        return new URL('./map-data/', location.href).href;
      }
    } catch (e) {
      /* 回退到相对路径 */
    }
    return './map-data/';
  }

  function dataUrl(rel) {
    return new URL(rel, dataBase()).href;
  }

  function requestJson(url, timeout) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      var controller = null;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        if (controller) {
          try {
            controller.abort();
          } catch (e) {
            /* ignore */
          }
        }
        reject(new Error('请求超时'));
      }, timeout);
      function finish(fn, value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(value);
      }
      var init = { method: 'GET' };
      try {
        if (typeof AbortController === 'function') {
          controller = new AbortController();
          init.signal = controller.signal;
        }
      } catch (e) {
        controller = null;
      }
      var pending;
      try {
        pending = fetch(url, init);
      } catch (err) {
        finish(reject, err instanceof Error ? err : new Error('网络请求失败'));
        return;
      }
      Promise.resolve(pending)
        .then(function (res) {
          if (!res || !res.ok) throw new Error('HTTP ' + (res && res.status));
          return res.json();
        })
        .then(
          function (value) {
            finish(resolve, value);
          },
          function (err) {
            finish(reject, err instanceof Error ? err : new Error('响应解析失败'));
          }
        );
    });
  }

  function isValidStoreSummary(store) {
    return (
      isPlainObject(store) &&
      safeId(store.id) &&
      nonEmptyString(store.name) &&
      isFiniteNumber(store.latitude) &&
      isFiniteNumber(store.longitude)
    );
  }

  function isValidObservation(obs) {
    return isPlainObject(obs) && nonEmptyString(obs.id) && nonEmptyString(obs.store_id);
  }

  function isValidBox(box) {
    return isPlainObject(box) && nonEmptyString(box.id);
  }

  function isValidCityPackage(pkg, cityKey) {
    if (!isPlainObject(pkg)) return false;
    if (pkg.city !== cityKey) return false;
    if (!nonEmptyString(pkg.version)) return false;
    if (!Array.isArray(pkg.stores) || !Array.isArray(pkg.observations)) return false;
    if (isNonNegInt(pkg.store_count) && pkg.store_count !== pkg.stores.length) return false;
    if (isNonNegInt(pkg.observation_count) && pkg.observation_count !== pkg.observations.length) return false;
    if (!pkg.stores.every(isValidStoreSummary)) return false;
    if (!pkg.observations.every(isValidObservation)) return false;
    var seen = Object.create(null);
    for (var i = 0; i < pkg.stores.length; i++) {
      if (seen[pkg.stores[i].id]) return false;
      seen[pkg.stores[i].id] = true;
    }
    return true;
  }

  function isValidCatalog(catalog) {
    return (
      isPlainObject(catalog) &&
      nonEmptyString(catalog.version) &&
      Array.isArray(catalog.boxes) &&
      catalog.boxes.every(isValidBox)
    );
  }

  function isValidManifest(manifest) {
    if (!isPlainObject(manifest) || !nonEmptyString(manifest.version)) return false;
    if (!isPlainObject(manifest.cities) || !isPlainObject(manifest.catalog)) return false;
    var city = manifest.cities[CITY_KEY];
    if (!isPlainObject(city) || typeof city.file !== 'string' || !SAFE_CITY_FILE_RE.test(city.file)) return false;
    var catalogFile = manifest.catalog.file;
    return typeof catalogFile === 'string' && SAFE_CATALOG_FILE_RE.test(catalogFile);
  }

  function isValidDetail(detail, id) {
    return (
      isPlainObject(detail) &&
      detail.id === id &&
      nonEmptyString(detail.name) &&
      isFiniteNumber(detail.latitude) &&
      isFiniteNumber(detail.longitude) &&
      Array.isArray(detail.observations) &&
      Array.isArray(detail.boxes) &&
      Array.isArray(detail.sources)
    );
  }

  function formatDate(value) {
    if (typeof value !== 'string') return '';
    var m = value.match(/\d{4}-\d{2}-\d{2}/);
    if (!m || !DATE_RE.test(m[0])) return '';
    var parsed = new Date(m[0] + 'T00:00:00Z');
    if (!parsed || isNaN(parsed.getTime())) return '';
    return m[0];
  }

  function todayDate() {
    try {
      return new Date().toISOString().slice(0, 10);
    } catch (e) {
      return '1970-01-01';
    }
  }

  function getStorage() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.getItem === 'function') {
        return localStorage;
      }
    } catch (e) {
      /* 本地存储不可用 */
    }
    return null;
  }

  function removeItem(key) {
    var storage = getStorage();
    if (!storage) return;
    try {
      if (typeof storage.removeItem === 'function') storage.removeItem(key);
    } catch (e) {
      /* ignore */
    }
  }

  function isValidSnapshot(value) {
    return (
      isPlainObject(value) &&
      nonEmptyString(value.version) &&
      typeof value.updatedAt === 'string' &&
      DATE_RE.test(value.updatedAt) &&
      Array.isArray(value.stores) &&
      value.stores.every(isValidStoreSummary) &&
      Array.isArray(value.observations) &&
      value.observations.every(isValidObservation) &&
      Array.isArray(value.boxes) &&
      value.boxes.every(isValidBox)
    );
  }

  function readSnapshot() {
    var storage = getStorage();
    if (!storage) return null;
    var raw;
    try {
      raw = storage.getItem(SNAPSHOT_KEY);
    } catch (e) {
      return null;
    }
    if (!raw) return null;
    try {
      var value = JSON.parse(raw);
      if (isValidSnapshot(value)) return value;
    } catch (e) {
      /* 损坏快照按不存在处理 */
    }
    removeItem(SNAPSHOT_KEY);
    return null;
  }

  function writeSnapshot(snapshot) {
    var storage = getStorage();
    if (!storage) return;
    try {
      if (typeof storage.setItem === 'function') {
        storage.setItem(
          SNAPSHOT_KEY,
          JSON.stringify({
            version: snapshot.version,
            updatedAt: snapshot.updatedAt,
            stores: snapshot.stores,
            observations: snapshot.observations,
            boxes: snapshot.boxes,
          })
        );
      }
    } catch (e) {
      /* 配额或隐私模式失败时忽略缓存写入 */
    }
  }

  function readDetailMap() {
    var storage = getStorage();
    if (!storage) return {};
    var raw;
    try {
      raw = storage.getItem(DETAIL_KEY);
    } catch (e) {
      return {};
    }
    if (!raw) return {};
    try {
      var value = JSON.parse(raw);
      if (isPlainObject(value)) return value;
    } catch (e) {
      /* 损坏详情缓存直接清理 */
    }
    removeItem(DETAIL_KEY);
    return {};
  }

  function readCachedDetail(id, version) {
    if (!version) return null;
    var map = readDetailMap();
    var entry = map[id];
    if (!isPlainObject(entry) || entry.version !== version) return null;
    return isValidDetail(entry.detail, id) ? entry.detail : null;
  }

  function writeCachedDetail(id, version, detail) {
    if (!version) return;
    if (latestVersion && version !== latestVersion) return;
    var storage = getStorage();
    if (!storage || typeof storage.setItem !== 'function') return;
    var map = readDetailMap();
    var keys = Object.keys(map);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (key !== id && (!isPlainObject(map[key]) || map[key].version !== version)) delete map[key];
    }
    map[id] = { version: version, detail: detail };
    keys = Object.keys(map);
    while (keys.length > MAX_DETAIL_ENTRIES) {
      delete map[keys.shift()];
    }
    try {
      storage.setItem(DETAIL_KEY, JSON.stringify(map));
    } catch (e) {
      /* ignore */
    }
  }

  async function loadFresh() {
    var timeout = timeoutMs();
    var manifestBox = { done: false, value: null };
    var catalogBox = { done: false, value: null };
    var manifestReq = requestJson(dataUrl('manifest.json'), timeout).then(
      function (v) { manifestBox.done = true; manifestBox.value = v; },
      function () { manifestBox.done = true; }
    );
    var catalogReq = requestJson(dataUrl(DEFAULT_CATALOG_FILE), timeout).then(
      function (v) { catalogBox.done = true; catalogBox.value = v; },
      function () { catalogBox.done = true; }
    );
    var cityPkg = null;
    var version = '';
    var updatedAt = '';

    async function readCity(rel) {
      var pkg = await requestJson(dataUrl(rel), timeout).catch(function () {
        return null;
      });
      if (!isValidCityPackage(pkg, CITY_KEY)) return false;
      cityPkg = pkg;
      version = pkg.version;
      updatedAt = formatDate(pkg.updated_at) || formatDate(pkg.generated_at) || '';
      return true;
    }

    // 城市 JSON 独立支撑首屏：默认路径并行直读，不等待 manifest。
    var cityOk = await readCity(DEFAULT_CITY_FILE);
    if (!cityOk) {
      // 默认路径失败时尝试 manifest 声明的其他同城文件；manifest 挂起不得拖死首屏。
      await Promise.race([
        manifestReq,
        new Promise(function (resolve) {
          setTimeout(resolve, timeout);
        }),
      ]);
      if (manifestBox.done && isValidManifest(manifestBox.value) && manifestBox.value.cities[CITY_KEY].file !== DEFAULT_CITY_FILE) {
        cityOk = await readCity(manifestBox.value.cities[CITY_KEY].file);
      }
    }
    if (!cityOk) throw new Error('城市公开数据加载失败');

    // 可选数据（manifest 版本一致性、盒号目录）仅等待很短汇合窗口，超时不拖累首屏。
    if (!manifestBox.done) await waitSettled(manifestReq, optionalGraceMs());
    var manifest = manifestBox.done && isValidManifest(manifestBox.value) ? manifestBox.value : null;
    if (!catalogBox.done) await waitSettled(catalogReq, optionalGraceMs());
    var catalog = catalogBox.done && isValidCatalog(catalogBox.value) ? catalogBox.value : null;

    if (!catalog && manifest && manifest.catalog.file !== DEFAULT_CATALOG_FILE) {
      var altCatalog = await requestJson(dataUrl(manifest.catalog.file), timeout).catch(function () {
        return null;
      });
      if (isValidCatalog(altCatalog)) catalog = altCatalog;
    }

    var manifestMatches = Boolean(manifest && manifest.version === version);
    if (catalog && catalog.version !== version) catalog = null;
    if (!updatedAt && manifestMatches) updatedAt = formatDate(manifest.generated_at);

    var cached = readSnapshot();
    var boxes = [];
    if (catalog) {
      boxes = catalog.boxes;
    } else if (cached && cached.version === version) {
      // 可选目录失败时只复用同版本快照中的盒号，不混用其他版本。
      boxes = cached.boxes;
    }

    var snapshot = {
      version: version,
      updatedAt: updatedAt || todayDate(),
      stores: cityPkg.stores,
      observations: cityPkg.observations,
      boxes: boxes,
    };
    latestVersion = version;
    writeSnapshot(snapshot);
    return {
      version: snapshot.version,
      updatedAt: snapshot.updatedAt,
      stores: snapshot.stores,
      observations: snapshot.observations,
      boxes: snapshot.boxes,
      cached: false,
    };
  }

  async function doLoad() {
    var freshError = null;
    try {
      return await loadFresh();
    } catch (err) {
      freshError = err;
    }
    var cached = readSnapshot();
    if (cached) {
      latestVersion = cached.version;
      return {
        version: cached.version,
        updatedAt: cached.updatedAt,
        stores: cached.stores,
        observations: cached.observations,
        boxes: cached.boxes,
        cached: true,
      };
    }
    throw freshError || new Error('公开数据加载失败');
  }

  function load() {
    if (inflightLoad) return inflightLoad;
    inflightLoad = doLoad().then(
      function (result) {
        inflightLoad = null;
        return result;
      },
      function (err) {
        inflightLoad = null;
        throw err;
      }
    );
    return inflightLoad;
  }

  function detail(store, data) {
    return Promise.resolve().then(function () {
      if (!isPlainObject(store) || !safeId(store.id)) throw new Error('门店 id 无效');
      var id = store.id;
      var version = isPlainObject(data) && typeof data.version === 'string' ? data.version : '';
      if (latestVersion && version && latestVersion !== version) {
        throw new Error('数据版本已更新，请重新加载');
      }
      var key = version + '|' + id;
      if (inflightDetails[key]) return inflightDetails[key];
      var request = requestJson(dataUrl('stores/' + encodeURIComponent(id) + '.json'), timeoutMs()).then(
        function (value) {
          if (latestVersion && version && latestVersion !== version) {
            throw new Error('数据版本已更新，请重新加载');
          }
          if (!isValidDetail(value, id)) throw new Error('门店详情数据无效');
          writeCachedDetail(id, version, value);
          return value;
        }
      );
      var promise = request
        .catch(function (err) {
          if (latestVersion && version && latestVersion !== version) throw err;
          var cached = readCachedDetail(id, version);
          if (cached) return cached;
          throw err;
        })
        .then(
          function (value) {
            delete inflightDetails[key];
            return value;
          },
          function (err) {
            delete inflightDetails[key];
            throw err;
          }
        );
      inflightDetails[key] = promise;
      return promise;
    });
  }

  /* ---------- 检索：沿用小程序同义词、商圈别名、全半角、多词与盒号规则 ---------- */

  var PINYIN = {
    三: 'san', 月: 'yue', 兽: 'shou', 百: 'bai', 联: 'lian', 创: 'chuang', 趣: 'qu',
    场: 'chang', 店: 'dian', 上: 'shang', 海: 'hai', 市: 'shi', 黄: 'huang', 浦: 'pu',
    区: 'qu', 南: 'nan', 京: 'jing', 东: 'dong', 路: 'lu', 号: 'hao', 通: 'tong',
    行: 'xing', 证: 'zheng', 认: 'ren', 官: 'guan', 方: 'fang', 周: 'zhou', 边: 'bian',
    盲: 'mang', 抽: 'chou', 盒: 'he', 模: 'mo', 玩: 'wan', 熊: 'xiong', 其: 'qi',
    他: 'ta', 猫: 'mao', 受: 'shou', 屋: 'wu', 萌: 'meng', 果: 'guo', 酱: 'jiang',
    万: 'wan', 代: 'dai', 魂: 'hun', 潮: 'chao', 星: 'xing', 球: 'qiu', 新: 'xin',
    世: 'shi', 界: 'jie', 城: 'cheng', 西: 'xi', 肆: 'si', 街: 'jie', 主: 'zhu',
    题: 'ti', 餐: 'can', 厅: 'ting', 墟: 'xu', 弥: 'mi', 谷: 'gu', 乐: 'le',
    漫: 'man', 二: 'er', 次: 'ci', 番: 'fan', 领: 'ling', 汇: 'hui', 中: 'zhong',
    古: 'gu', 魔: 'mo', 伊: 'yi', 岛: 'dao', 光: 'guang', 荣: 'rong', 特: 'te',
    库: 'ku', 摩: 'mo', 心: 'xin', 卡: 'ka', 普: 'pu', 空: 'kong', 静: 'jing',
    安: 'an', 大: 'da', 悦: 'yue', 北: 'bei', 座: 'zuo', 藏: 'cang', 樱: 'ying',
    书: 'shu', 多: 'duo', 八: 'ba', 吉: 'ji', 徐: 'xu', 肇: 'zhao', 嘉: 'jia',
    浜: 'bang', 胶: 'jiao', 布: 'bu', 五: 'wu', 角: 'jiao', 达: 'da', 广: 'guang',
    待: 'dai', 确: 'que', 杨: 'yang', 邯: 'han', 郸: 'dan', 学: 'xue', 具: 'ju',
    体: 'ti', 门: 'men', 牌: 'pai', 迪: 'di', 美: 'mei', 陀: 'tuo', 金: 'jin',
    沙: 'sha', 江: 'jiang', 明: 'ming', 日: 'ri', 舟: 'zhou', 亚: 'ya', 克: 'ke',
    力: 'li', 挂: 'gua', 件: 'jian', 再: 'zai', 贩: 'fan', 塔: 'ta', 露: 'lu',
    拉: 'la', 陈: 'chen', 兰: 'lan', 德: 'de', 子: 'zi', 干: 'gan', 员: 'yuan',
    色: 'se', 手: 'shou', 狗: 'gou', 姐: 'jie', 系: 'xi', 列: 'lie', 第: 'di',
    弹: 'dan', 期: 'qi', 卷: 'juan', 动: 'dong', 元: 'yuan', 办: 'ban', 型: 'xing',
    人: 'ren', 物: 'wu', 复: 'fu', 刻: 'ke', 返: 'fan', 版: 'ban', 蛋: 'dan',
    着: 'zhe', 游: 'you', 萨: 'sa', 斯: 'si', 群: 'qun', 档: 'dang', 罗: 'luo',
    阿: 'a', 米: 'mi', 娅: 'ya', 凯: 'kai', 尔: 'er', 希: 'xi', 银: 'yin', 灰: 'hui',
    能: 'neng', 天: 'tian', 使: 'shi', 塞: 'sai', 雷: 'lei', 白: 'bai', 艾: 'ai',
    雅: 'ya', 法: 'fa', 煌: 'huang', 山: 'shan', 棘: 'ji', 刺: 'ci', 风: 'feng',
    笛: 'di', 温: 'wen', 蒂: 'di', 傀: 'kui', 影: 'ying', 莫: 'mo', 提: 'ti',
    马: 'ma', 泥: 'ni', 岩: 'yan', 俄: 'e', 柏: 'bai', 黑: 'hei', 键: 'jian',
    龙: 'long', 羊: 'yang', 送: 'song', 葬: 'zang', 临: 'lin', 瑕: 'xia', 令: 'ling',
    年: 'nian', 夕: 'xi', 重: 'zhong', 岳: 'yue', 炼: 'lian', 澄: 'cheng', 闪: 'shan',
    焰: 'yan', 苇: 'wei', 草: 'cao', 仇: 'chou', 丰: 'feng', 锏: 'jian', 左: 'zuo',
    黍: 'shu', 余: 'yu', 佩: 'pei', 逻: 'luo', 各: 'ge', 维: 'wei', 娜: 'na',
    什: 'shi', 戴: 'dai', 托: 'tuo', 菲: 'fei', 梅: 'mei', 莱: 'lai', 妮: 'ni',
    死: 'si', 芒: 'mang', 赫: 'he', 烛: 'zhu', 遥: 'yao', 丝: 'si', 仁: 'ren',
    图: 'tu', 耶: 'ye', 望: 'wang', 荒: 'huang', 芜: 'wu', 圣: 'sheng', 约: 'yue',
    啊: 'a', 末: 'mo', 的: 'de', 了: 'le', 在: 'zai', 有: 'you',
  };

  var ALIAS_GROUPS = [
    ['通行证', '通行认证', '通行认证盲盒', '通行证盲盒'],
    ['谷子', '谷', '谷店', '谷子店', '周边', '动漫周边', '二次元周边', '官方周边', '官谷', 'goods', '商品'],
    ['谷店', '周边店', '动漫店', '二次元店', '模型店', '手办店', '潮玩', '潮玩店'],
    ['明日方舟', '方舟', '舟游', 'arknights', 'ark', '明日方舟周边'],
    ['角色', '干员', '人物', '角色名', '干员名', 'operators'],
    ['盲盒', '盲抽', '抽盒', '盒蛋', '盲盒挂件'],
    ['中古', '二手', '二手中古', '古着', 'second hand', 'secondhand'],
    ['再贩', '复刻', '返场', '再版', 'reprint'],
    ['亚克力', 'acrylic', '亚克力挂件', '挂件'],
    ['拉普兰德', '拉狗', '拉普', 'lapulande', 'lpld'],
    ['塔露拉', '塔姐', 'taluola'],
    ['陈', '陈sir', '陈晖洁', 'chen'],
    ['明日方舟', 'mrfz'],
  ];

  var BOX_SERIES_ALIASES = {
    通行认证: ['通行证', '通行认证', '通行证盲盒', '通行认证盲盒'],
  };

  var DISTRICT_RULES = [
    {
      places: ['人民广场', '华盛小亭', '华盛街', '百米香榭', '迪美购物中心', '新世界城', '第一百货'],
      aliases: ['人广', '人民广场', '华盛小亭', '华盛街'],
    },
    {
      places: ['五角场', '百联ZX造趣场'],
      aliases: ['五角场'],
    },
  ];

  var PRODUCT_LABELS = {
    pass: '通行证/通行认证',
    official_goods: '官方周边',
    blind_box: '盲抽/盲盒',
    second_hand: '中古',
    other: '其他',
  };

  var LEVEL_LABELS = {
    main: '主营方舟谷',
    many: '方舟谷较多',
    some: '有方舟谷',
    formerly: '曾经有售',
    none: '目前无方舟谷',
    unknown: '方舟相关度待核实',
  };

  function toHalfWidth(value) {
    return String(value || '')
      .replace(/[！-～]/g, function (ch) {
        return String.fromCharCode(ch.charCodeAt(0) - 0xfee0);
      })
      .replace(/　/g, ' ');
  }

  function districtAliases() {
    var values = [];
    for (var i = 0; i < arguments.length; i++) values.push(arguments[i]);
    var norm = toHalfWidth(values.filter(Boolean).join(' ')).toLowerCase().replace(/\s+/g, '');
    if (!norm) return [];
    var out = [];
    for (var r = 0; r < DISTRICT_RULES.length; r++) {
      var rule = DISTRICT_RULES[r];
      var hit = rule.places.some(function (place) {
        return norm.indexOf(toHalfWidth(place).toLowerCase()) !== -1;
      });
      if (hit) out = out.concat(rule.aliases);
    }
    return out;
  }

  function pinyinFull(value) {
    var text = String(value || '');
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (/[a-z0-9]/i.test(ch)) out += ch.toLowerCase();
      else if (ch === '³') out += '3';
      else if (PINYIN[ch]) out += PINYIN[ch];
      else if (/[一-鿿]/.test(ch)) out += ' ';
    }
    return out;
  }

  function pinyinInitials(value) {
    var text = String(value || '');
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (/[a-z0-9]/i.test(ch)) out += ch.toLowerCase();
      else if (ch === '³') out += '3';
      else if (PINYIN[ch]) out += PINYIN[ch].charAt(0);
      else if (/[一-鿿]/.test(ch)) out += ' ';
    }
    return out;
  }

  function boxIdVariants(boxId) {
    var raw = String(boxId || '');
    var out = [raw];
    var m = raw.match(/(?:^|[-_])(\d+)(?:\.0)?$/);
    if (m) {
      var n = m[1];
      out.push(n + '.0', n + '弹', '第' + n + '弹', n + '期', n + '卷');
    }
    return out;
  }

  function aliasExpand(text) {
    var norm = toHalfWidth(text).toLowerCase().replace(/\s+/g, '');
    if (!norm) return [];
    var out = [];
    for (var gi = 0; gi < ALIAS_GROUPS.length; gi++) {
      var members = ALIAS_GROUPS[gi].map(function (x) {
        return toHalfWidth(x).toLowerCase().replace(/\s+/g, '');
      });
      if (members.some(function (x) { return x && norm.indexOf(x) !== -1; })) {
        out = out.concat(members);
      }
    }
    Object.keys(BOX_SERIES_ALIASES).forEach(function (key) {
      var keyNorm = toHalfWidth(key).toLowerCase().replace(/\s+/g, '');
      var group = BOX_SERIES_ALIASES[key].map(function (x) {
        return toHalfWidth(x).toLowerCase().replace(/\s+/g, '');
      });
      if (norm.indexOf(keyNorm) !== -1 || group.some(function (x) { return norm.indexOf(x) !== -1; })) {
        out.push(keyNorm);
        out = out.concat(group);
      }
    });
    var tokens = toHalfWidth(text).toLowerCase().split(/\s+/).filter(Boolean);
    var nums = [];
    for (var ti = 0; ti < tokens.length; ti++) {
      var token = tokens[ti];
      var whole = token.match(/^(?:第?(\d{1,3})(?:\.0)?(?:弹|期|卷)?|box-?pass-?(\d{1,3}))$/i);
      if (whole) {
        nums.push(whole[1] || whole[2]);
        continue;
      }
      var embedded = token.match(/(?:第?(\d{1,3})(?:\.0|弹|期|卷)|box-?pass-?(\d{1,3}))/i);
      if (embedded) nums.push(embedded[1] || embedded[2]);
    }
    for (var ni = 0; ni < nums.length; ni++) {
      var num = nums[ni];
      out.push(num + '.0', num + '弹', '第' + num + '弹', num + '期', num + '卷', 'boxpass' + num);
    }
    return out;
  }

  function normalize(value) {
    return toHalfWidth(value)
      .toLowerCase()
      .replace(/\s+/g, '')
      .replace(/[（）()【】\[\]「」『』·•,，.。_\-/\\|:：;；'"“”‘’、]/g, '');
  }

  function splitTokens(value) {
    return toHalfWidth(value)
      .replace(/³/g, '3')
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
  }

  function numericTokens(raw) {
    var text = toHalfWidth(raw).toLowerCase();
    var out = [];
    var re = /\d+(?:\.\d+)?/g;
    var m;
    while ((m = re.exec(text))) {
      var token = m[0];
      if (/^\d+\.0$/.test(token)) out.push(token.slice(0, -2));
      else if (/^\d+$/.test(token)) out.push(token);
    }
    return Array.from(new Set(out));
  }

  function boxTokenInfo(token) {
    var text = toHalfWidth(token).toLowerCase().replace(/\s+/g, '');
    if (!text) return null;
    var m = text.match(/^(?:第?(\d{1,3})(?:\.0)?(?:弹|期|卷)?|box-?pass-?(\d{1,3}))$/);
    if (m) {
      return { num: m[1] || m[2], pureNumeric: /^\d{1,3}$/.test(text) };
    }
    m = text.match(/box-?pass-?(\d{1,3})/);
    if (m) return { num: m[1], pureNumeric: false };
    m = text.match(/第?\s*(\d{1,3})\s*(?:\.0|弹|期|卷)/);
    if (m) return { num: m[1], pureNumeric: false };
    if (/通行证|通行认证/.test(text)) {
      m = text.match(/(\d{1,3})/);
      if (m) return { num: m[1], pureNumeric: false };
    }
    return null;
  }

  function buildIndex(parts, boxNumbers) {
    var raw = parts.filter(function (x) { return x !== undefined && x !== null && x !== ''; }).join(' ');
    var norm = normalize(raw);
    var expanded = aliasExpand(raw).map(normalize).filter(Boolean);
    return {
      raw: raw,
      norm: norm,
      extended: [norm].concat(expanded).join('|'),
      pinyin: pinyinFull(raw),
      initials: pinyinInitials(raw),
      numbers: numericTokens(raw),
      boxNumbers: Array.from(new Set(boxNumbers || [])),
    };
  }

  function matchToken(index, token, joined) {
    var qNorm = normalize(token);
    if (!qNorm) return true;
    if (joined) return index.extended.indexOf(qNorm) !== -1;
    var expanded = aliasExpand(token).map(normalize).filter(Boolean);
    var candidates = [qNorm].concat(expanded).filter(Boolean);
    var boxInfo = boxTokenInfo(token);
    if (boxInfo) {
      var exactBox = index.boxNumbers.indexOf(boxInfo.num) !== -1;
      if (boxInfo.pureNumeric) {
        if (exactBox) return true;
        return index.numbers.indexOf(boxInfo.num) !== -1;
      }
      if (!exactBox) return false;
      if (/[一-鿿]/.test(token)) {
        return candidates.some(function (c) {
          return /[一-鿿]/.test(c) && index.extended.indexOf(c) !== -1;
        });
      }
      return true;
    }
    for (var i = 0; i < candidates.length; i++) {
      if (index.extended.indexOf(candidates[i]) !== -1) return true;
    }
    var isAsciiWord = /^[a-z0-9]+$/.test(qNorm);
    if (isAsciiWord && /[a-z]/.test(qNorm)) {
      var py = pinyinFull(token).replace(/\s+/g, '');
      if (py && index.pinyin.indexOf(py) !== -1) return true;
      if (qNorm.length >= 2 && index.initials.indexOf(qNorm) !== -1) return true;
    }
    return false;
  }

  function matchIndex(index, query) {
    var tokens = splitTokens(query);
    if (tokens.length === 0) return true;
    if (tokens.every(function (token) { return matchToken(index, token, false); })) return true;
    if (tokens.some(function (token) { return boxTokenInfo(token); })) return false;
    return tokens.length > 1 && matchToken(index, tokens.join(''), true);
  }

  function boxNumbersOfStore(store) {
    return (store.box_ids || [])
      .map(function (id) {
        var m = String(id).match(/(\d+)$/);
        return m ? m[1] : '';
      })
      .filter(Boolean);
  }

  function storeIndex(store) {
    var boxVariants = [];
    (store.box_ids || []).forEach(function (id) {
      boxVariants = boxVariants.concat(boxIdVariants(id));
    });
    var types = Array.isArray(store.product_types) ? store.product_types : [];
    var level = LEVEL_LABELS[store.arknights_level];
    return buildIndex(
      [
        store.name,
        store.mall,
      ]
        .concat(districtAliases(store.mall, store.address))
        .concat([
          store.floor,
          store.address,
          PRODUCT_LABELS[types[0]] || '',
        ])
        .concat(types.map(function (p) { return PRODUCT_LABELS[p] || p; }))
        .concat(types.indexOf('pass') !== -1 ? ['通行证'] : [])
        .concat(Array.isArray(store.box_ids) ? store.box_ids : [])
        .concat(boxVariants)
        .concat([
          store.arknights_level && store.arknights_level !== 'none' ? level || '' : '',
          store.arknights_level && store.arknights_level !== 'none' ? '明日方舟 方舟 舟游 干员 角色' : '',
        ]),
      boxNumbersOfStore(store)
    );
  }

  // 仅去掉“盒号”引导前缀（紧接数字或空格/全半角冒号+数字），不改原查询值。
  function stripBoxCodePrefix(query) {
    return String(query).replace(/^\s*盒号(?:\s*[:：]\s*|\s*)(?=[0-9０-９])/, '');
  }

  function search(data, query) {
    var source = Array.isArray(data) ? data : data && Array.isArray(data.stores) ? data.stores : [];
    var normalizedQuery = stripBoxCodePrefix(query);
    var tokens = splitTokens(normalizedQuery);
    if (tokens.length === 0) return source;
    var indexed = source
      .filter(isPlainObject)
      .map(function (store) {
        return { store: store, index: storeIndex(store) };
      });
    var boxNums = tokens
      .map(function (token) { return boxTokenInfo(token); })
      .filter(Boolean)
      .map(function (info) { return info.num; });
    if (boxNums.length > 0) {
      var exact = indexed
        .filter(function (item) {
          return boxNums.every(function (n) { return item.index.boxNumbers.indexOf(n) !== -1; });
        })
        .filter(function (item) { return matchIndex(item.index, normalizedQuery); });
      if (exact.length > 0) return exact.map(function (item) { return item.store; });
    }
    return indexed
      .filter(function (item) { return matchIndex(item.index, normalizedQuery); })
      .map(function (item) { return item.store; });
  }

  global.ArkData = {
    load: load,
    search: search,
    detail: detail,
  };
})(typeof window !== 'undefined' ? window : this);
