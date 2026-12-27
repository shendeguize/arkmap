import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PATHS } from './constants.mjs';

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

export function listJsonFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => path.join(dir, name))
    .sort();
}

export function loadData(root = PATHS.root) {
  const storesDir = path.join(root, 'data/stores');
  const observationsDir = path.join(root, 'data/observations');
  const boxesDir = path.join(root, 'data/catalog/boxes');
  const stores = listJsonFiles(storesDir).map(readJson).sort((a, b) => a.id.localeCompare(b.id));
  const observations = listJsonFiles(observationsDir)
    .map(readJson)
    .sort((a, b) => a.id.localeCompare(b.id));
  const boxes = listJsonFiles(boxesDir).map(readJson).sort((a, b) => a.id.localeCompare(b.id));
  return { stores, observations, boxes };
}

export function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}

export function shortHash(value, length = 8) {
  return sha256(value).slice(0, length);
}

export function parseDateOnly(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isNaN(date.getTime()) ? null : date;
}

export function daysBetween(from, to) {
  const a = from instanceof Date ? from : parseDateOnly(from);
  const b = to instanceof Date ? to : parseDateOnly(to);
  if (!a || !b) return null;
  return Math.floor((b.getTime() - a.getTime()) / 86400000);
}

export function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[\s\-_—–·•,，.。()（）【】\[\]「」『』/\\|:：;；'"“”‘’]/g, '')
    .replace(/（.*?）/g, '')
    .replace(/\(.*?\)/g, '');
}

export function isNameSimilar(a, b) {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.includes(nb) || nb.includes(na)) return true;
  return false;
}

export function privacyFindings(text) {
  const findings = [];
  if (typeof text !== 'string' || !text) return findings;
  const patterns = [
    { name: '手机号', regex: /(?<!\d)1[3-9][0-9](?:[ -]?[0-9]{4}){2}(?!\d)/g },
    { name: '身份证号', regex: /(?<!\d)[0-9]{17}[0-9Xx](?!\d)/g },
    {
      name: 'OpenID/wxid',
      regex: /(wxid[_-]|(?<![A-Za-z0-9])openid(?:[\s:=：_-]+[A-Za-z0-9_-]{6,}|(?![A-Za-z0-9_-]))|(?<![A-Za-z0-9])o[A-Za-z0-9_-]{27,})/gi,
    },
    { name: 'URL凭据', regex: /https?:\/\/[^/\s@]+@[^/\s]+/gi },
    { name: '邮箱', regex: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi },
  ];
  for (const { name, regex } of patterns) {
    const matches = text.match(regex);
    if (matches) findings.push({ type: name, sample: matches[0].slice(0, 6) + '…' });
  }
  return findings;
}

export function scanObjectForPrivacy(obj, keys = null) {
  const findings = [];
  const walk = (value, pathParts) => {
    if (typeof value === 'string') {
      if (!keys || keys.includes(pathParts[0])) {
        for (const f of privacyFindings(value)) findings.push({ ...f, path: pathParts.join('.') });
      }
    } else if (Array.isArray(value)) {
      value.forEach((v, i) => walk(v, [...pathParts, String(i)]));
    } else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) walk(v, [...pathParts, k]);
    }
  };
  walk(obj, []);
  return findings;
}

export function uniqueSources(sources) {
  const seen = new Set();
  const out = [];
  for (const source of sources || []) {
    if (!source || !source.url || seen.has(source.url)) continue;
    seen.add(source.url);
    out.push(source);
  }
  return out;
}

export function sortByKey(items, key = 'id') {
  return [...items].sort((a, b) => String(a[key]).localeCompare(String(b[key])));
}
