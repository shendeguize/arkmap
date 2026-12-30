#!/usr/bin/env node
import { loadData } from './lib/io.mjs';
import { validateData, partitionDataByCity } from './lib/validate.mjs';

// 全国库按真实城市规则全量校验；上海快照按上海分区单独校验，不跳过任何规则。
const data = loadData();
const result = validateData(data);
const shanghai = partitionDataByCity(data, 'shanghai');
const snapshot = validateData(shanghai);
const errors = [
  ...result.errors,
  ...snapshot.errors.map((e) => `[上海快照] ${e}`),
];
const warnings = [
  ...result.warnings,
  ...snapshot.warnings.map((w) => `[上海快照] ${w}`),
];

console.log(
  `stores=${result.stats.stores} visible=${result.stats.visible_stores} community-reported=${result.stats.community_reported} observations=${result.stats.observations} boxes=${result.stats.boxes}`
);
console.log(
  `shanghai snapshot: stores=${snapshot.stats.stores} visible=${snapshot.stats.visible_stores} observations=${snapshot.stats.observations} boxes=${snapshot.stats.boxes}`
);
if (warnings.length > 0) {
  console.log(`\n⚠️ warnings (${warnings.length}):`);
  for (const w of warnings) console.log('  - ' + w);
}
if (errors.length > 0) {
  console.error(`\n❌ errors (${errors.length}):`);
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}
console.log('\n✅ data validation passed');
