/**
 * 同名不同分店复核表（仅用于覆盖率统计区分已查明与未解重复）。
 * 实现位于 store-coverage.mjs，本模块仅做独立接入点与再导出，
 * 以保证仅拷贝 store-coverage.mjs 的既有隔离测试仍可运行。
 */
export {
  DISTINCT_REVIEWS_RELATIVE_PATH,
  REVIEW_KEYS,
  STORE_REF_KEYS,
  EVIDENCE_KEYS,
  FINGERPRINT_KEYS,
  storeFingerprint,
  pairKey,
  canonicalReviewUrl,
  loadDistinctReviewTable,
  evaluateDistinctReviews,
} from './store-coverage.mjs';
