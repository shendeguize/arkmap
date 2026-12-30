import { CITY_NAMES, CITY_PREFIX, CITY_CENTERS, CITY_BOUNDS } from './constants.mjs';
import { isKnownCity } from './cities.mjs';
import { issuePayloadHash } from './issue.mjs';
import { uniqueSources, stableStringify, sha256, scanObjectForPrivacy } from './io.mjs';
import { isInBounds } from './geo.mjs';
import { exactNameKey, shanghaiDayOf, todayString } from './validate.mjs';

export function nextId(prefix, ids) {
  let max = 0;
  const re = new RegExp('^' + prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\d+)$');
  for (const id of ids) {
    const m = String(id).match(re);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return prefix + String(max + 1).padStart(3, '0');
}

function cityPrefix(city) {
  return CITY_PREFIX[city] || city.replace(/[^a-z]/g, '').slice(0, 2) || 'xx';
}

function sourceFromIssue(issue, submission, reviewer, today) {
  const login = issue.user?.login || 'unknown';
  return {
    type: submission.source_type || 'other',
    title: `Issue #${issue.number}: ${issue.title || '社区投稿'}`.slice(0, 200),
    url: issue.html_url,
    author: login,
    published_at: (issue.created_at || new Date().toISOString()).slice(0, 10),
    accessed_at: today,
    note: `GitHub Issue Form 投稿；审核人 @${reviewer}；payload ${issuePayloadHash(submission).slice(0, 12)}`,
  };
}

function reviewRecord(issue, reviewer, payloadHash, today, now) {
  return {
    source_issue: issue.number,
    reviewed_by: reviewer,
    approved_payload_hash: payloadHash,
    published_version: null,
    published_at: now,
  };
}

function appendNote(existing, addition) {
  const base = existing ? String(existing).trim() : '';
  if (!base) return addition;
  if (base.includes(addition)) return base;
  return `${base}\n${addition}`.slice(0, 1000);
}

function findStore(stores, submission) {
  if (submission.store_id) {
    const byId = stores.find((s) => s.id === submission.store_id) || null;
    if (!byId) return null;
    // 不可跨城绑定：门店所属城市必须与投稿所选城市一致。
    if (submission.city && byId.city && byId.city !== submission.city) return null;
    return byId;
  }
  const key = exactNameKey(submission.name);
  if (!key) return null;
  const matches = stores.filter(
    (s) => s.city === submission.city && exactNameKey(s.name) === key
  );
  return matches.length === 1 ? matches[0] : null;
}

/**
 * 纯函数：将一条已审核通过的投稿合并进数据副本。
 * 返回 { ok, changes: [{ path, content }], recordType, recordId }。
 */
export function applySubmissionToData(submission, data, options = {}) {
  const issue = options.issue || {
    number: 0,
    title: 'local-test',
    html_url: 'https://github.com/example/example/issues/0',
    user: { login: 'local-tester' },
    created_at: new Date().toISOString(),
  };
  const reviewer = options.reviewer || issue.user?.login || 'local-tester';
  const today = options.today || todayString(new Date());
  const now = options.now || new Date().toISOString();
  const payloadHash = issuePayloadHash(submission);
  // 发布前硬门槛：未知/空白城市、未核坐标、敏感字段均不得写入数据。
  if (!isKnownCity(submission.city)) {
    return { ok: false, error: `暂不支持的城市: ${submission.city || '（空）'}` };
  }
  if (['new-store', 'move'].includes(submission.type)) {
    if (typeof submission.latitude !== 'number' || typeof submission.longitude !== 'number') {
      return { ok: false, error: '缺少已核实坐标，不得发布' };
    }
  }
  const bounds = CITY_BOUNDS[submission.city];
  if (
    typeof submission.latitude === 'number' &&
    typeof submission.longitude === 'number' &&
    bounds &&
    !isInBounds(submission.latitude, submission.longitude, bounds)
  ) {
    return { ok: false, error: '坐标不在所选城市范围内，不得发布' };
  }
  if (submission.privacy_ack !== true) {
    return { ok: false, error: '缺少隐私确认，不得发布' };
  }
  const findings = scanObjectForPrivacy({
    name: submission.name,
    mall: submission.mall,
    floor: submission.floor,
    address: submission.address,
    notes: submission.notes,
    source_url: submission.source_url,
    box_nos: submission.box_nos || [],
  });
  if (findings.length > 0) {
    return { ok: false, error: `疑似包含隐私内容（${findings[0].type}），不得发布` };
  }
  const stores = structuredClone(data.stores || []);
  const observations = structuredClone(data.observations || []);
  const boxes = structuredClone(data.boxes || []);
  const issueSource = sourceFromIssue(issue, submission, reviewer, today);
  const review = reviewRecord(issue, reviewer, payloadHash, today, now);
  const changes = [];
  const commitStore = (store) => {
    const index = stores.findIndex((s) => s.id === store.id);
    if (index >= 0) stores[index] = store;
    else stores.push(store);
    changes.push({ path: `data/stores/${store.id}.json`, content: store });
  };
  const commitObservation = (obs) => {
    const index = observations.findIndex((o) => o.id === obs.id);
    if (index >= 0) observations[index] = obs;
    else observations.push(obs);
    changes.push({ path: `data/observations/${obs.id}.json`, content: obs });
  };

  if (submission.type === 'new-store') {
    const prefix = `store-${cityPrefix(submission.city)}-`;
    const id = nextId(prefix, stores.map((s) => s.id));
    const center = CITY_CENTERS[submission.city] || { lat: 0, lng: 0 };
    const store = {
      id,
      name: submission.name,
      city: submission.city,
      city_name: CITY_NAMES[submission.city] || submission.city,
      mall: submission.mall || '待确认',
      floor: submission.floor || '待确认',
      address: submission.address,
      latitude: submission.latitude ?? center.lat,
      longitude: submission.longitude ?? center.lng,
      coordinate_system: 'GCJ-02',
      coordinate_precision: submission.coordinate_precision || 'mall',
      status: 'open',
      arknights_level: submission.arknights_level || 'unknown',
      product_types: submission.product_types || ['official_goods'],
      verification: 'reviewed',
      last_verified_at: today,
      updated_at: now,
      sources: [issueSource],
      review,
      notes: appendNote(
        submission.notes,
        `由 Issue #${issue.number} 投稿并由 @${reviewer} 自愿确认；建议后续补充第二独立来源。`
      ),
    };
    commitStore(store);
    return { ok: true, changes, recordType: 'store', recordId: id };
  }

  if (submission.type === 'observation') {
    const store = findStore(stores, submission);
    if (!store) return { ok: false, error: '找不到关联门店' };
    const prefix = `obs-${cityPrefix(store.city)}-`;
    const id = nextId(prefix, observations.map((o) => o.id));
    const boxIds = [];
    const unknownBoxNos = [];
    for (const boxNo of submission.box_nos || []) {
      const box = boxes.find(
        (b) => b.box_no === boxNo || b.box_no === `${boxNo}.0` || b.id === boxNo
      );
      if (box) boxIds.push(box.id);
      else unknownBoxNos.push(boxNo);
    }
    const notes = [
      submission.notes,
      unknownBoxNos.length ? `盒号未收录到目录：${unknownBoxNos.join('、')}` : '',
      `由 Issue #${issue.number} 投稿并由 @${reviewer} 自愿确认。`,
    ]
      .filter(Boolean)
      .join('\n')
      .slice(0, 1000);
    const obs = {
      id,
      store_id: store.id,
      box_ids: boxIds,
      product_types: submission.product_types,
      observed_at: submission.visited_at,
      source_type: submission.source_type,
      source_title: `Issue #${issue.number}: ${issue.title || '商品目击记录'}`.slice(0, 200),
      source_url: submission.source_url,
      source_author: issue.user?.login || 'unknown',
      verification: 'reviewed',
      updated_at: now,
      notes,
    };
    commitObservation(obs);
    // 更新门店最近核对时间，并追加 Issue 来源；不改变门店本身的单来源状态。
    store.last_verified_at = today;
    store.updated_at = now;
    store.sources = uniqueSources([...(store.sources || []), issueSource]);
    commitStore(store);
    return { ok: true, changes, recordType: 'observation', recordId: id };
  }

  if (['update', 'closure', 'move'].includes(submission.type)) {
    const store = findStore(stores, submission);
    if (!store) return { ok: false, error: '找不到关联门店' };
    if (submission.type === 'update') {
      for (const key of [
        'name',
        'mall',
        'floor',
        'address',
        'latitude',
        'longitude',
        'coordinate_precision',
        'arknights_level',
        'product_types',
      ]) {
        if (submission[key] !== undefined && submission[key] !== '') store[key] = submission[key];
      }
      store.notes = appendNote(
        store.notes,
        `Issue #${issue.number} 信息修正，由 @${reviewer} 确认。`
      );
    } else if (submission.type === 'closure') {
      store.status = 'closed';
      store.notes = appendNote(
        store.notes,
        `Issue #${issue.number} 闭店反馈，由 @${reviewer} 确认。`
      );
    } else if (submission.type === 'move') {
      store.status = 'open';
      store.address = submission.address;
      store.latitude = submission.latitude;
      store.longitude = submission.longitude;
      if (submission.mall) store.mall = submission.mall;
      if (submission.floor) store.floor = submission.floor;
      if (submission.coordinate_precision) store.coordinate_precision = submission.coordinate_precision;
      store.notes = appendNote(
        store.notes,
        `Issue #${issue.number} 搬迁反馈，由 @${reviewer} 确认。`
      );
    }
    store.verification = 'reviewed';
    store.last_verified_at = today;
    store.updated_at = now;
    store.sources = uniqueSources([...(store.sources || []), issueSource]);
    store.review = review;
    commitStore(store);
    return { ok: true, changes, recordType: 'store', recordId: store.id };
  }

  if (submission.type === 'catalog') {
    return {
      ok: false,
      error: '盒号目录修正暂由维护者通过 PR 处理（v1 不自动写入目录）',
    };
  }

  return { ok: false, error: `不支持的投稿类型: ${submission.type}` };
}

// Counts records published on one Asia/Shanghai natural day. Review
// timestamps remain absolute; the day is derived in UTC+8 so UTC/Shanghai
// midnight cannot shift the quota.
export function countPublishedOnDay(data, day) {
  return [...(data.stores || []), ...(data.observations || [])].filter(
    (record) => shanghaiDayOf(record.review?.published_at) === day
  ).length;
}

export function payloadDigest(submission) {
  return sha256(stableStringify(submission));
}
