import path from 'node:path';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { PATHS, CITY_NAMES, CITY_PREFIX, CITY_BOUNDS, VISIBLE_VERIFICATIONS } from './constants.mjs';
import { readJson, uniqueSources, scanObjectForPrivacy, parseDateOnly, isNameSimilar } from './io.mjs';
import { haversineKm, isInBounds } from './geo.mjs';

let cached = null;

export function getValidators(root = PATHS.root) {
  if (cached && cached.root === root) return cached;
  const ajv = new Ajv({ allErrors: true, strict: false });
  addFormats(ajv);
  const schemaDir = path.join(root, 'schemas');
  const defs = readJson(path.join(schemaDir, 'defs.schema.json'));
  ajv.addSchema(defs);
  const store = ajv.compile(readJson(path.join(schemaDir, 'store.schema.json')));
  const observation = ajv.compile(readJson(path.join(schemaDir, 'observation.schema.json')));
  const box = ajv.compile(readJson(path.join(schemaDir, 'box.schema.json')));
  const submission = ajv.compile(readJson(path.join(schemaDir, 'submission.schema.json')));
  const manifest = ajv.compile(readJson(path.join(schemaDir, 'manifest.schema.json')));
  cached = { root, store, observation, box, submission, manifest };
  return cached;
}

function ajvMessages(errors) {
  return (errors || []).map((err) => {
    const at = err.instancePath || '/';
    const extra = err.params && err.params.allowedValues
      ? ` (allowed: ${err.params.allowedValues.join(', ')})`
      : '';
    return `${at} ${err.message}${extra}`;
  });
}

export function todayString(now) {
  const base = now === undefined ? new Date() : now instanceof Date ? now : new Date(now);
  const shifted = new Date(base.getTime() + 8 * 3600000);
  return shifted.toISOString().slice(0, 10);
}

// Returns the Asia/Shanghai natural day (YYYY-MM-DD) of an absolute timestamp.
// Stored timestamps stay absolute; only the day comparison uses UTC+8. Legacy
// date-only values are treated as-is.
export function shanghaiDayOf(value) {
  if (value === undefined || value === null) return '';
  const raw = String(value).trim();
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const base = value instanceof Date ? value : new Date(raw);
  if (Number.isNaN(base.getTime())) return '';
  return todayString(base);
}

// Canonicalizes only formatting (whitespace, full/half width punctuation,
// case) while preserving branch names in parentheses. Shared by validation
// and apply so name-only linkage binds the same unique store in both places.
export function exactNameKey(value) {
  return String(value || '')
    .trim()
    .replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/　/g, ' ')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/\s+/g, '')
    .toLowerCase();
}

// Returns stores in the same city whose exact name key equals the submitted
// name. Manual name-only links must bind a single exact store; fuzzy/substring
// matching is deliberately not used for store linkage.
function matchStoresByExactName(stores, city, name) {
  const key = exactNameKey(name);
  if (!key) return [];
  return stores.filter((s) => s.city === city && exactNameKey(s.name) === key);
}

function findDuplicateCandidates(store, stores) {
  const out = [];
  for (const other of stores) {
    if (other.id === store.id) continue;
    const distanceKm = haversineKm(
      store.latitude,
      store.longitude,
      other.latitude,
      other.longitude
    );
    if (distanceKm <= 0.08 && isNameSimilar(store.name, other.name)) {
      out.push({
        id: other.id,
        name: other.name,
        mall: other.mall,
        distance_km: Number(distanceKm.toFixed(3)),
        reason: '距离小于 80 米且名称相似',
      });
    }
  }
  return out;
}

// Splits data into one city's Shanghai-compatible snapshot (the legacy
// WeChat/map-data build scope): stores in the city, observations linked to
// those stores, and catalog boxes that are not exclusive to other cities.
export function partitionDataByCity(data, city) {
  const allStores = data.stores || [];
  const stores = allStores.filter((s) => s.city === city);
  const storeIds = new Set(stores.map((s) => s.id));
  const observations = [];
  const cityBoxes = new Set();
  const otherBoxes = new Set();
  for (const obs of data.observations || []) {
    if (storeIds.has(obs.store_id)) {
      observations.push(obs);
      for (const boxId of obs.box_ids || []) cityBoxes.add(boxId);
    } else {
      for (const boxId of obs.box_ids || []) otherBoxes.add(boxId);
    }
  }
  const boxes = (data.boxes || []).filter(
    (box) => !otherBoxes.has(box.id) || cityBoxes.has(box.id)
  );
  return { stores, observations, boxes };
}

export function validateData(data, options = {}) {
  const root = options.root || PATHS.root;
  const now = options.now || new Date();
  const validators = getValidators(root);
  const errors = [];
  const warnings = [];
  const seenIds = new Map();

  const registerId = (id, kind) => {
    if (seenIds.has(id)) {
      errors.push(`[${kind}] 重复 ID: ${id}（已存在于 ${seenIds.get(id)}）`);
    } else {
      seenIds.set(id, kind);
    }
  };

  for (const store of data.stores || []) {
    const ok = validators.store(store);
    if (!ok) {
      for (const msg of ajvMessages(validators.store.errors)) {
        errors.push(`[store ${store.id || '?'}] ${msg}`);
      }
    }
    registerId(store.id, 'store');
    if (!CITY_NAMES[store.city]) {
      errors.push(`[store ${store.id}] 未配置的城市: ${store.city}`);
    } else {
      const bounds = CITY_BOUNDS[store.city];
      if (bounds && !isInBounds(store.latitude, store.longitude, bounds)) {
        errors.push(
          `[store ${store.id}] 坐标 (${store.latitude}, ${store.longitude}) 不在 ${CITY_NAMES[store.city]} 范围内，可能写错城市或坐标系`
        );
      }
      if (store.city_name !== CITY_NAMES[store.city]) {
        errors.push(
          `[store ${store.id}] city_name=${store.city_name} 与城市契约 ${store.city}（${CITY_NAMES[store.city]}）不一致`
        );
      }
      const prefix = CITY_PREFIX[store.city];
      if (prefix && !new RegExp(`^store-${prefix}-[0-9]{3}$`).test(String(store.id || ''))) {
        errors.push(
          `[store ${store.id}] ID 前缀与城市 ${store.city} 不一致（应为 store-${prefix}-NNN）`
        );
      }
    }
    const sources = uniqueSources(store.sources);
    if (sources.length !== (store.sources || []).length) {
      warnings.push(`[store ${store.id}] sources 中存在重复 URL，构建时会自动去重`);
    }
    if (store.verification === 'corroborated' && sources.length < 2) {
      errors.push(
        `[store ${store.id}] verification=corroborated 但独立来源少于 2 个（${sources.length}）`
      );
    }
    if (store.last_verified_at > todayString(now)) {
      warnings.push(`[store ${store.id}] last_verified_at 晚于今天`);
    }
    const privacy = scanObjectForPrivacy({
      name: store.name,
      mall: store.mall,
      floor: store.floor,
      address: store.address,
      notes: store.notes,
      sources: (store.sources || []).map((s) => ({
        title: s.title,
        author: s.author,
        note: s.note,
      })),
    });
    for (const finding of privacy) {
      errors.push(`[store ${store.id}] 疑似隐私内容（${finding.type}）于 ${finding.path}`);
    }
  }

  for (const obs of data.observations || []) {
    const ok = validators.observation(obs);
    if (!ok) {
      for (const msg of ajvMessages(validators.observation.errors)) {
        errors.push(`[observation ${obs.id || '?'}] ${msg}`);
      }
    }
    registerId(obs.id, 'observation');
    const obsStore = (data.stores || []).find((s) => s.id === obs.store_id) || null;
    if (!obsStore) {
      errors.push(`[observation ${obs.id}] store_id 不存在: ${obs.store_id}`);
    } else if (CITY_PREFIX[obsStore.city]) {
      const prefix = CITY_PREFIX[obsStore.city];
      if (!new RegExp(`^obs-${prefix}-[0-9]{3}$`).test(String(obs.id || ''))) {
        errors.push(
          `[observation ${obs.id}] ID 前缀与门店城市 ${obsStore.city} 不一致（应为 obs-${prefix}-NNN）`
        );
      }
    }
    for (const boxId of obs.box_ids || []) {
      if (!data.boxes.some((b) => b.id === boxId)) {
        errors.push(`[observation ${obs.id}] box_id 不存在: ${boxId}`);
      }
    }
    if (obs.observed_at > todayString(now)) {
      errors.push(`[observation ${obs.id}] observed_at 不能晚于今天`);
    }
    const privacy = scanObjectForPrivacy({
      source_title: obs.source_title,
      source_author: obs.source_author,
      notes: obs.notes,
    });
    for (const finding of privacy) {
      errors.push(`[observation ${obs.id}] 疑似隐私内容（${finding.type}）于 ${finding.path}`);
    }
  }

  const boxKeys = new Map();
  for (const box of data.boxes || []) {
    const ok = validators.box(box);
    if (!ok) {
      for (const msg of ajvMessages(validators.box.errors)) {
        errors.push(`[box ${box.id || '?'}] ${msg}`);
      }
    }
    registerId(box.id, 'box');
    const key = `${box.series}::${box.box_no}`;
    if (boxKeys.has(key)) {
      errors.push(`[box ${box.id}] 系列与盒号重复: ${box.series} ${box.box_no}（已存在于 ${boxKeys.get(key)}）`);
    } else {
      boxKeys.set(key, box.id);
    }
    const privacy = scanObjectForPrivacy({
      name: box.name,
      notes: box.notes,
      operators_note: box.operators_note,
      sources: (box.sources || []).map((s) => ({ title: s.title, author: s.author, note: s.note })),
    });
    for (const finding of privacy) {
      errors.push(`[box ${box.id}] 疑似隐私内容（${finding.type}）于 ${finding.path}`);
    }
  }

  // 疑似重复门店（警告，不阻断）
  for (const store of data.stores || []) {
    for (const candidate of findDuplicateCandidates(store, data.stores || [])) {
      if (store.id < candidate.id) {
        warnings.push(
          `[store ${store.id}] 与 ${candidate.id}（${candidate.name}）疑似重复：${candidate.reason}，相距 ${candidate.distance_km}km`
        );
      }
    }
  }

  const stats = {
    stores: (data.stores || []).length,
    visible_stores: (data.stores || []).filter((s) => VISIBLE_VERIFICATIONS.has(s.verification)).length,
    community_reported: (data.stores || []).filter((s) => s.verification === 'community-reported').length,
    observations: (data.observations || []).length,
    boxes: (data.boxes || []).length,
    errors: errors.length,
    warnings: warnings.length,
  };
  return { errors, warnings, stats };
}

export function validateSubmission(submission, data, options = {}) {
  const root = options.root || PATHS.root;
  const now = options.now || new Date();
  const validators = getValidators(root);
  const errors = [];
  const warnings = [];

  if (!validators.submission(submission)) {
    errors.push(...ajvMessages(validators.submission.errors));
  }

  const cityName = CITY_NAMES[submission.city];
  if (!cityName) {
    errors.push(`暂不支持的城市: ${submission.city || '（空）'}`);
  } else {
    const bounds = CITY_BOUNDS[submission.city];
    if (
      typeof submission.latitude === 'number' &&
      typeof submission.longitude === 'number' &&
      bounds &&
      !isInBounds(submission.latitude, submission.longitude, bounds)
    ) {
      errors.push('坐标不在所选城市范围内，请检查纬度/经度是否填反或使用了错误坐标系');
    }
  }

  if (submission.source_url && !/^https?:\/\//i.test(submission.source_url)) {
    errors.push('来源链接必须是公开的 http/https 链接');
  }
  if (submission.visited_at && submission.visited_at > todayString(now)) {
    errors.push('探访日期不能晚于今天');
  }

  const privacy = scanObjectForPrivacy({
    name: submission.name,
    mall: submission.mall,
    floor: submission.floor,
    address: submission.address,
    notes: submission.notes,
    source_url: submission.source_url,
    box_nos: submission.box_nos || [],
  });
  for (const finding of privacy) {
    errors.push(`疑似包含隐私内容（${finding.type}）于 ${finding.path}`);
  }

  let matchedStore = null;
  if (['update', 'observation', 'closure', 'move'].includes(submission.type)) {
    if (submission.store_id) {
      matchedStore = data.stores.find((s) => s.id === submission.store_id) || null;
      if (!matchedStore) errors.push(`关联门店ID不存在: ${submission.store_id}`);
      else if (matchedStore.city && submission.city && matchedStore.city !== submission.city) {
        errors.push(
          `关联门店ID ${submission.store_id} 属于 ${matchedStore.city_name || matchedStore.city}，与所选城市不一致，不能跨城绑定`
        );
        matchedStore = null;
      }
    } else {
      // 允许按名称+城市精确匹配唯一门店；模糊或同名歧义须填写关联门店ID
      const matches = matchStoresByExactName(data.stores || [], submission.city, submission.name);
      if (matches.length === 1) matchedStore = matches[0];
      else if (matches.length > 1) {
        errors.push('门店名称匹配到多家门店，请填写关联门店ID');
      } else {
        errors.push('找不到关联门店，请填写正确的关联门店ID或门店名称');
      }
    }
  }

  let duplicateCandidates = [];
  if (['new-store', 'update', 'move'].includes(submission.type)) {
    const probe = {
      id: '__probe__',
      name: submission.name,
      mall: submission.mall,
      latitude: submission.latitude,
      longitude: submission.longitude,
    };
    duplicateCandidates = findDuplicateCandidates(probe, data.stores || []);
    // An update/move linked to an existing store (by ID or unique exact name)
    // naturally matches that store itself; exclude only that store.
    if (['update', 'move'].includes(submission.type) && matchedStore) {
      duplicateCandidates = duplicateCandidates.filter((c) => c.id !== matchedStore.id);
    }
    if (duplicateCandidates.length > 0) {
      warnings.push(
        `疑似与已有门店重复: ${duplicateCandidates
          .map((c) => `${c.id}(${c.name}, ${c.distance_km}km)`)
          .join('; ')}`
      );
    }
  }

  for (const boxNo of submission.box_nos || []) {
    const found = (data.boxes || []).some((b) => b.box_no === boxNo || b.box_no === `${boxNo}.0`);
    if (!found) warnings.push(`盒号 ${boxNo} 尚未收录到目录，发布时会保留文字说明`);
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    duplicateCandidates,
    matchedStore,
  };
}

export function validateManifest(manifest, root = PATHS.root) {
  const validators = getValidators(root);
  const errors = [];
  if (!validators.manifest(manifest)) {
    errors.push(...ajvMessages(validators.manifest.errors));
  }
  return { valid: errors.length === 0, errors };
}
