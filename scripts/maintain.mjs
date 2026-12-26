#!/usr/bin/env node
import path from 'node:path';
import { PATHS, CITY_NAMES, VISIBLE_VERIFICATIONS, STALE_STORE_DAYS } from './lib/constants.mjs';
import { loadData, writeJson, daysBetween } from './lib/io.mjs';
import { freshnessFor } from './build-datasets.mjs';

function parseArgs(argv) {
  const args = { apply: false, now: new Date() };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--apply') args.apply = true;
    else if (argv[i] === '--now') args.now = new Date(argv[++i]);
  }
  return args;
}

function appendNote(existing, addition) {
  const base = existing ? String(existing).trim() : '';
  if (!base) return addition;
  if (base.includes(addition)) return base;
  return `${base}\n${addition}`.slice(0, 1000);
}

function main() {
  const args = parseArgs(process.argv);
  const now = args.now;
  const today = now.toISOString().slice(0, 10);
  const nowIso = now.toISOString();
  const data = loadData();
  const changedStores = [];
  const changedObservations = [];

  const observations = data.observations.map((obs) => {
    const nextFreshness = freshnessFor(obs.observed_at, now);
    if (obs.freshness !== nextFreshness) {
      changedObservations.push({ ...obs, freshness: nextFreshness, updated_at: nowIso });
      return { ...obs, freshness: nextFreshness, updated_at: nowIso };
    }
    return obs;
  });

  const stores = data.stores.map((store) => {
    const days = daysBetween(store.last_verified_at, today);
    const stale =
      days != null &&
      days > STALE_STORE_DAYS &&
      VISIBLE_VERIFICATIONS.has(store.verification) &&
      store.status !== 'closed';
    if (stale) {
      const next = {
        ...store,
        verification: 'dormant',
        updated_at: nowIso,
        notes: appendNote(
          store.notes,
          `自动降级：超过 ${STALE_STORE_DAYS} 天未核对来源，仅代表无人更新，不代表门店已关闭（维护脚本）。`
        ),
      };
      changedStores.push(next);
      return next;
    }
    return store;
  });

  const freshnessCounts = {
    recent: observations.filter((o) => o.freshness === 'recent').length,
    recent_intel: observations.filter((o) => o.freshness === 'recent-intel').length,
    confirm_before_visit: observations.filter((o) => o.freshness === 'confirm-before-visit').length,
    historical: observations.filter((o) => o.freshness === 'historical').length,
  };
  const cities = {};
  for (const city of Object.keys(CITY_NAMES)) {
    const cityStores = stores.filter((s) => s.city === city);
    const cityStoreIds = new Set(cityStores.map((s) => s.id));
    const cityObs = observations.filter((o) => cityStoreIds.has(o.store_id));
    cities[city] = {
      name: CITY_NAMES[city],
      stores: cityStores.length,
      visible_stores: cityStores.filter((s) => VISIBLE_VERIFICATIONS.has(s.verification)).length,
      community_reported: cityStores.filter((s) => s.verification === 'community-reported').length,
      dormant: cityStores.filter((s) => s.verification === 'dormant').length,
      observations: cityObs.length,
      observations_historical: cityObs.filter((o) => o.freshness === 'historical').length,
    };
  }
  const report = {
    generated_at: nowIso,
    stale_days: STALE_STORE_DAYS,
    counts: {
      stores: stores.length,
      observations: observations.length,
      boxes: data.boxes.length,
      dormant_stores: stores.filter((s) => s.verification === 'dormant').length,
      stale_downgraded_this_run: changedStores.length,
    },
    freshness: freshnessCounts,
    cities,
    observations_historical: observations
      .filter((o) => o.freshness === 'historical')
      .map((o) => ({ id: o.id, store_id: o.store_id, observed_at: o.observed_at })),
    stores_dormant: stores
      .filter((s) => s.verification === 'dormant')
      .map((s) => ({ id: s.id, name: s.name, last_verified_at: s.last_verified_at })),
  };

  if (args.apply) {
    for (const obs of changedObservations) {
      writeJson(path.join(PATHS.observations, `${obs.id}.json`), obs);
    }
    for (const store of changedStores) {
      writeJson(path.join(PATHS.stores, `${store.id}.json`), store);
    }
    writeJson(path.join(PATHS.data, 'manifest/freshness.json'), report);
  }
  console.log(JSON.stringify(report, null, 2));
  console.log(
    `maintain ${args.apply ? 'applied' : 'dry-run'}: changed_stores=${changedStores.length} changed_observations=${changedObservations.length}`
  );
}

main();
