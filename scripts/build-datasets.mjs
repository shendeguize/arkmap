#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { PATHS, CITY_NAMES, VISIBLE_VERIFICATIONS, OBSERVATION_FRESHNESS_DAYS } from './lib/constants.mjs';
import { loadData, uniqueSources, sha256, shortHash, stableStringify, daysBetween } from './lib/io.mjs';
import { validateData, validateManifest, partitionDataByCity } from './lib/validate.mjs';
import {
  rewriteObservationPublic,
  rewriteBoxPublic,
  rewriteStorePublic,
} from './lib/public-projection.mjs';

const NOW = process.env.ARKMAP_BUILD_NOW ? new Date(process.env.ARKMAP_BUILD_NOW) : new Date();
const TODAY = NOW.toISOString().slice(0, 10);

function fileContent(value) {
  return JSON.stringify(value, null, 2) + '\n';
}

function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

export function freshnessFor(observedAt, now = NOW) {
  const days = daysBetween(observedAt, now);
  if (days == null) return 'historical';
  if (days <= OBSERVATION_FRESHNESS_DAYS.recent) return 'recent';
  if (days <= OBSERVATION_FRESHNESS_DAYS.recentIntel) return 'recent-intel';
  if (days <= OBSERVATION_FRESHNESS_DAYS.confirmBeforeVisit) return 'confirm-before-visit';
  return 'historical';
}

function summarizeStore(store, observations) {
  const related = observations.filter((o) => o.store_id === store.id);
  const boxIds = [...new Set(related.flatMap((o) => o.box_ids || []))];
  return {
    id: store.id,
    name: store.name,
    city: store.city,
    city_name: store.city_name,
    mall: store.mall,
    floor: store.floor || '',
    address: store.address,
    latitude: store.latitude,
    longitude: store.longitude,
    coordinate_precision: store.coordinate_precision,
    status: store.status,
    arknights_level: store.arknights_level,
    product_types: store.product_types,
    verification: store.verification,
    last_verified_at: store.last_verified_at,
    updated_at: store.updated_at,
    source_count: uniqueSources(store.sources).length,
    observation_count: related.length,
    box_ids: boxIds,
  };
}

function summarizeObservation(obs) {
  return {
    ...obs,
    freshness: freshnessFor(obs.observed_at),
  };
}

function buildAll() {
  const data = loadData();
  const validation = validateData(data, { now: NOW });
  if (validation.errors.length > 0) {
    console.error('data validation failed:');
    for (const e of validation.errors) console.error('  - ' + e);
    process.exit(1);
  }
  const allStores = data.stores.map((s) => ({ ...s, sources: uniqueSources(s.sources) }));
  const allObservations = data.observations.map((o) => ({ ...o }));
  const allBoxes = data.boxes.map((b) => ({ ...b, sources: uniqueSources(b.sources) }));
  // Legacy JS build mirrors Go filterLegacyShanghaiData: the WeChat/map-data
  // compatibility surface contains only Shanghai stores, their observations,
  // and boxes not exclusive to other cities.
  const legacy = partitionDataByCity(
    { stores: allStores, observations: allObservations, boxes: allBoxes },
    'shanghai'
  );
  // Public projections strip internal review metadata and review workflow wording.
  const stores = legacy.stores.map(rewriteStorePublic);
  const observations = legacy.observations.map(rewriteObservationPublic);
  const boxes = legacy.boxes.map(rewriteBoxPublic);

  const visibleStores = stores.filter(
    (s) => VISIBLE_VERIFICATIONS.has(s.verification) && s.status !== 'closed'
  );
  const pendingStores = stores.filter((s) => !VISIBLE_VERIFICATIONS.has(s.verification) || s.status === 'closed');
  const visibleStoreIds = new Set(visibleStores.map((s) => s.id));
  const visibleObservations = observations.filter((o) => visibleStoreIds.has(o.store_id));
  const pendingObservations = observations.filter((o) => !visibleStoreIds.has(o.store_id));

  // The version only covers public (visible, open) records so pending/closed
  // records never leak into public version identity.
  const version = `${TODAY.replace(/-/g, '.')}-${shortHash(
    stableStringify({ stores: visibleStores, observations: visibleObservations, boxes })
  )}`;
  const generatedAt = NOW.toISOString();

  const boxCatalog = {
    version,
    generated_at: generatedAt,
    boxes,
  };
  const catalogContent = fileContent(boxCatalog);
  const catalogSha = sha256(catalogContent);

  const cityPackages = {};
  for (const city of ['shanghai']) {
    const cityName = CITY_NAMES[city];
    const cityStores = visibleStores.filter((s) => s.city === city);
    const cityObs = visibleObservations.filter((o) => stores.find((s) => s.id === o.store_id)?.city === city);
    const cityUpdatedAt =
      cityStores.map((s) => s.updated_at).sort().at(-1) || generatedAt;
    const pkg = {
      city,
      city_name: cityName,
      version,
      generated_at: generatedAt,
      updated_at: cityUpdatedAt,
      store_count: cityStores.length,
      observation_count: cityObs.length,
      stores: cityStores.map((s) => summarizeStore(s, observations)),
      observations: cityObs.map(summarizeObservation),
    };
    const content = fileContent(pkg);
    cityPackages[city] = { pkg, content, sha: sha256(content), size: Buffer.byteLength(content) };
  }

  const manifest = {
    version,
    generated_at: generatedAt,
    counts: {
      stores: visibleStores.length,
      visible_stores: visibleStores.length,
      observations: visibleObservations.length,
      boxes: boxes.length,
      cities: Object.keys(cityPackages).length,
    },
    cities: Object.fromEntries(
      Object.entries(cityPackages).map(([city, entry]) => [
        city,
        {
          name: CITY_NAMES[city],
          file: `cities/${city}.json`,
          sha256: entry.sha,
          size: entry.size,
          store_count: entry.pkg.store_count,
          updated_at: entry.pkg.updated_at,
          version,
        },
      ])
    ),
    catalog: {
      file: 'catalog/boxes.json',
      sha256: catalogSha,
      box_count: boxes.length,
    },
  };
  const manifestCheck = validateManifest(manifest);
  if (!manifestCheck.valid) {
    console.error('manifest validation failed:', manifestCheck.errors);
    process.exit(1);
  }

  // 生成发布目录 dist/
  fs.rmSync(PATHS.dist, { recursive: true, force: true });
  writeFile(path.join(PATHS.dist, 'manifest.json'), fileContent(manifest));
  writeFile(path.join(PATHS.dist, 'catalog/boxes.json'), catalogContent);
  for (const [city, entry] of Object.entries(cityPackages)) {
    writeFile(path.join(PATHS.dist, `cities/${city}.json`), entry.content);
  }
  const storeDetails = {};
  for (const store of visibleStores) {
    storeDetails[store.id] = {
      ...store,
      observations: observations
        .filter((o) => o.store_id === store.id)
        .map((o) => summarizeObservation(o)),
      boxes: boxes.filter((b) =>
        observations.some((o) => o.store_id === store.id && (o.box_ids || []).includes(b.id))
      ),
    };
    writeFile(path.join(PATHS.dist, `stores/${store.id}.json`), fileContent(storeDetails[store.id]));
  }

  // 生成小程序内置兜底数据
  fs.rmSync(PATHS.miniprogramData, { recursive: true, force: true });
  writeFile(path.join(PATHS.miniprogramData, 'manifest.json'), fileContent(manifest));
  writeFile(path.join(PATHS.miniprogramData, 'catalog/boxes.json'), catalogContent);
  for (const [city, entry] of Object.entries(cityPackages)) {
    writeFile(path.join(PATHS.miniprogramData, `cities/${city}.json`), entry.content);
  }
  for (const [id, detail] of Object.entries(storeDetails)) {
    writeFile(path.join(PATHS.miniprogramData, `stores/${id}.json`), fileContent(detail));
  }
  // 小程序无法稳定直接 require JSON，额外生成 JS 兜底包。
  const bundled = {
    manifest,
    catalog: boxCatalog,
    cities: Object.fromEntries(Object.entries(cityPackages).map(([city, entry]) => [city, entry.pkg])),
    stores: storeDetails,
  };
  writeFile(
    path.join(PATHS.miniprogramData, 'bundled.js'),
    `module.exports = ${JSON.stringify(bundled)};\n`
  );

  // 生成社区协作台数据（单来源/闭店等不进入正式地图的记录）
  fs.rmSync(PATHS.reviewData, { recursive: true, force: true });
  const pending = {
    generated_at: generatedAt,
    version,
    stores: pendingStores.map((s) => ({
      ...s,
      observations: observations.filter((o) => o.store_id === s.id).map(summarizeObservation),
    })),
    observations: pendingObservations.map(summarizeObservation),
  };
  writeFile(path.join(PATHS.reviewData, 'pending.json'), fileContent(pending));
  const overview = {
    generated_at: generatedAt,
    version,
    counts: manifest.counts,
    cities: manifest.cities,
    visible_stores: visibleStores.map((s) => summarizeStore(s, observations)),
    pending_store_count: pendingStores.length,
    freshness: {
      recent: observations.filter((o) => freshnessFor(o.observed_at) === 'recent').length,
      recent_intel: observations.filter((o) => freshnessFor(o.observed_at) === 'recent-intel').length,
      confirm_before_visit: observations.filter((o) => freshnessFor(o.observed_at) === 'confirm-before-visit').length,
      historical: observations.filter((o) => freshnessFor(o.observed_at) === 'historical').length,
    },
  };
  writeFile(path.join(PATHS.reviewData, 'overview.json'), fileContent(overview));

  // 写入 data/manifest/manifest.json（源数据目录中的构建清单）
  writeFile(PATHS.manifest, fileContent(manifest));

  console.log(
    `built version=${version} visible_stores=${visibleStores.length} pending_stores=${pendingStores.length} observations=${visibleObservations.length} boxes=${boxes.length}`
  );
  console.log(`dist: ${path.relative(PATHS.root, PATHS.dist)}/`);
  console.log(`miniprogram fallback: ${path.relative(PATHS.root, PATHS.miniprogramData)}/`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  buildAll();
}
