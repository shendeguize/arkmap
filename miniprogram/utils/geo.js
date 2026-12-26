const EARTH_RADIUS_KM = 6371.0088;

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(a));
}

function formatDistance(km) {
  if (km === null || km === undefined || Number.isNaN(km)) return '';
  if (km < 1) return Math.round(km * 1000) + ' 米';
  return km.toFixed(1) + ' 公里';
}

function dayDiff(dateStr, now) {
  if (!dateStr) return null;
  const d = new Date(String(dateStr).slice(0, 10) + 'T00:00:00Z');
  if (Number.isNaN(d.getTime())) return null;
  const base = now ? new Date(now) : new Date();
  return Math.floor((base.getTime() - d.getTime()) / 86400000);
}

function freshness(observedAt) {
  const days = dayDiff(observedAt);
  if (days === null) return { key: 'historical', label: '历史信息', tone: 'warn', days: null };
  if (days <= 1) return { key: 'recent', label: '24 小时内', tone: 'good', days };
  if (days <= 7) return { key: 'recent-intel', label: '7 天内', tone: 'good', days };
  if (days <= 30) return { key: 'confirm-before-visit', label: '8～30 天，建议先确认', tone: 'warn', days };
  return { key: 'historical', label: '超过 30 天，历史信息', tone: 'warn', days };
}

function todayString() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return d.getFullYear() + '-' + m + '-' + day;
}

module.exports = {
  haversineKm,
  formatDistance,
  dayDiff,
  freshness,
  todayString,
};
