#!/usr/bin/env node
import { loadData } from './lib/io.mjs';
import { validateData } from './lib/validate.mjs';

const data = loadData();
const result = validateData(data);

console.log(
  `stores=${result.stats.stores} visible=${result.stats.visible_stores} community-reported=${result.stats.community_reported} observations=${result.stats.observations} boxes=${result.stats.boxes}`
);
if (result.warnings.length > 0) {
  console.log(`\n⚠️ warnings (${result.warnings.length}):`);
  for (const w of result.warnings) console.log('  - ' + w);
}
if (result.errors.length > 0) {
  console.error(`\n❌ errors (${result.errors.length}):`);
  for (const e of result.errors) console.error('  - ' + e);
  process.exit(1);
}
console.log('\n✅ data validation passed');
