const { PRODUCT_LABELS } = require('./constants.js');

function normalize(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[（）()【】\[\]「」『』·•,，.。_\-/\\|:：;；'"“”‘’]/g, '');
}

function searchStores(stores, query) {
  const q = normalize(query);
  if (!q) return stores;
  return stores.filter((store) => {
    const haystack = normalize(
      [
        store.name,
        store.mall,
        store.floor,
        store.address,
        PRODUCT_LABELS[store.product_types?.[0]] || '',
        ...(store.product_types || []).map((p) => PRODUCT_LABELS[p] || p),
        ...(store.box_ids || []),
      ].join(' ')
    );
    return haystack.includes(q);
  });
}

function searchBoxes(boxes, query) {
  const q = normalize(query);
  if (!q) return boxes;
  return boxes.filter((box) => {
    const haystack = normalize(
      [box.box_no, box.name, box.series, ...(box.operators || [])].join(' ')
    );
    return haystack.includes(q);
  });
}

function storesForBox(cityPkg, boxId) {
  const ids = new Set();
  for (const store of cityPkg.stores || []) {
    if ((store.box_ids || []).includes(boxId)) ids.add(store.id);
  }
  for (const obs of cityPkg.observations || []) {
    if ((obs.box_ids || []).includes(boxId)) ids.add(obs.store_id);
  }
  return (cityPkg.stores || []).filter((s) => ids.has(s.id));
}

module.exports = { normalize, searchStores, searchBoxes, storesForBox };
