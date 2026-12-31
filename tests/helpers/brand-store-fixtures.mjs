import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const VISIBLE_VERIFICATIONS = new Set(['corroborated', 'reviewed', 'published', 'dormant']);

// 仅按独立真实数据的明确店名推导期望门店集合，不调用被测搜索函数。
const BRAND_NAME_PATTERNS = {
  sanrio: /sanrio|三丽鸥/i,
  pokemon: /pok[eé]mon|宝可梦/i,
  animate: /animate|安利美特/i,
  akiba: /akiba\s*go/i,
};

// 既有门店基准：允许新增合法分店进入期望集合，但原有基准门店不得从结果中消失。
const BASELINE_BRAND_IDS = {
  sanrio: [
    'store-bj-004', 'store-bj-005', 'store-bj-006', 'store-bj-007', 'store-bj-008',
    'store-cq-005', 'store-cs-004', 'store-cs-005', 'store-fz-201',
    'store-gz-018', 'store-gz-019', 'store-gz-020', 'store-gz-021',
    'store-hz-008', 'store-hz-009', 'store-hz-010', 'store-jn-001', 'store-km-002',
    'store-nj-003', 'store-nj-004', 'store-nj-005', 'store-qd-003',
    'store-sh-057', 'store-sh-058', 'store-sh-059', 'store-sh-060', 'store-sh-061', 'store-sh-062', 'store-sh-073',
    'store-sy-003', 'store-sz-004', 'store-sz-005', 'store-sz-006', 'store-tj-002',
    'store-wh-005', 'store-wh-008', 'store-wh-009',
    'store-xa-003', 'store-xa-004', 'store-xa-005', 'store-xm-001', 'store-zz-002',
  ],
  pokemon: [
    'store-bj-011', 'store-bj-012', 'store-bj-013',
    'store-cd-011', 'store-cd-013', 'store-cq-001', 'store-cq-002', 'store-cs-001', 'store-cs-006',
    'store-gz-012', 'store-gz-022', 'store-gz-023',
    'store-hz-004', 'store-hz-005', 'store-hz-016', 'store-nj-001', 'store-qd-001',
    'store-sh-066', 'store-sh-067', 'store-sh-072',
    'store-sy-001', 'store-sz-008', 'store-sz-009', 'store-sz-010', 'store-tj-001',
    'store-wh-001', 'store-wh-002', 'store-wh-003', 'store-xa-001',
  ],
  animate: [
    'store-bj-003', 'store-cd-014', 'store-gz-014', 'store-hz-011',
    'store-sh-003', 'store-sh-049', 'store-xm-005',
  ],
  akiba: ['store-sh-051', 'store-sh-056'],
};

let cachedStores = null;
let cachedPrefixByCity = null;

function visibleStores() {
  if (!cachedStores) {
    const dir = path.join(ROOT, 'data/stores');
    cachedStores = fs
      .readdirSync(dir)
      .filter((name) => name.endsWith('.json'))
      .map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')))
      .filter((store) => VISIBLE_VERIFICATIONS.has(store.verification) && store.status !== 'closed');
  }
  return cachedStores;
}

function prefixByCity() {
  if (!cachedPrefixByCity) {
    const cities = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/cities.json'), 'utf8'));
    cachedPrefixByCity = new Map(cities.map((city) => [city.id, city.prefix]));
  }
  return cachedPrefixByCity;
}

export function expectedBrandStoreIds(brand, options = {}) {
  const pattern = BRAND_NAME_PATTERNS[brand];
  if (!pattern) throw new Error('未知品牌: ' + brand);
  const city = options.city || '';
  return visibleStores()
    .filter((store) => pattern.test(store.name) && (!city || store.city === city))
    .map((store) => store.id)
    .sort();
}

export function baselineBrandStoreIds(brand, options = {}) {
  const ids = BASELINE_BRAND_IDS[brand];
  if (!ids) throw new Error('未知品牌: ' + brand);
  const city = options.city || '';
  if (!city) return ids.slice();
  const prefix = prefixByCity().get(city);
  if (!prefix) throw new Error('未知城市: ' + city);
  const marker = 'store-' + prefix + '-';
  return ids.filter((id) => id.startsWith(marker));
}
