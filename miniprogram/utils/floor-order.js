'use strict';

// 商场楼层文本排序：地下层（B/负层）在前、地上层递增、未知楼层置后。
// 仅用于自动排序/分组展示，保留调用方传入的原始楼层文本。

const UNKNOWN_RANK = 900;

const CN_DIGITS = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

function parseNumberToken(text) {
  const token = String(text || '').trim();
  if (!token) return NaN;
  if (/^\d+$/.test(token)) return Number(token);
  let total = 0;
  let current = 0;
  let seen = false;
  for (let i = 0; i < token.length; i++) {
    const ch = token.charAt(i);
    if (Object.prototype.hasOwnProperty.call(CN_DIGITS, ch)) {
      current = CN_DIGITS[ch];
      seen = true;
    } else if (ch === '十') {
      if (!current) current = 1;
      total += current * 10;
      current = 0;
      seen = true;
    } else if (ch === '百') {
      if (!current) current = 1;
      total += current * 100;
      current = 0;
      seen = true;
    } else {
      return NaN;
    }
  }
  return seen ? total + current : NaN;
}

// 屏蔽括号内的铺号/说明，避免把铺位编号中的字母数字误认成楼层。
function maskBrackets(text) {
  const out = [];
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (ch === '（' || ch === '(' || ch === '【' || ch === '[' || ch === '「' || ch === '『') {
      depth += 1;
      out.push(' ');
    } else if (ch === '）' || ch === ')' || ch === '】' || ch === ']' || ch === '」' || ch === '』') {
      if (depth > 0) depth -= 1;
      out.push(' ');
    } else {
      out.push(depth > 0 ? ' ' : ch);
    }
  }
  return out.join('');
}

function isAsciiAlnum(ch) {
  return /^[A-Za-z0-9]$/.test(ch);
}

function boundaryOk(text, start, end) {
  if (start > 0 && isAsciiAlnum(text.charAt(start - 1))) return false;
  if (end < text.length && isAsciiAlnum(text.charAt(end))) return false;
  return true;
}

function findFloorToken(text) {
  let best = null;

  function consider(re, toRank) {
    let match;
    while ((match = re.exec(text))) {
      if (!match[0]) {
        re.lastIndex += 1;
        continue;
      }
      const start = match.index;
      const end = start + match[0].length;
      if (!boundaryOk(text, start, end)) continue;
      const rank = toRank(match);
      if (!isFinite(rank)) continue;
      if (
        !best ||
        start < best.index ||
        (start === best.index && match[0].length > best.length)
      ) {
        best = { index: start, length: match[0].length, rank: rank };
      }
      break;
    }
  }

  consider(/B\s*(\d+)\s*(?:F|层|楼)?/g, function (match) {
    return -Number(match[1]);
  });
  consider(/L\s*(\d+)\s*(?:F|层|楼)?/g, function (match) {
    return Number(match[1]);
  });
  consider(/(?:负|地下)\s*([0-9零〇一二两三四五六七八九十百]+)\s*(?:层|楼|F)?/g, function (match) {
    const value = parseNumberToken(match[1]);
    return isFinite(value) ? -value : NaN;
  });
  consider(/(\d+)\s*F/g, function (match) {
    return Number(match[1]);
  });
  consider(/(\d+)\s*(?:层|楼)/g, function (match) {
    return Number(match[1]);
  });
  consider(/第?([零〇一二两三四五六七八九十百]+)\s*(?:层|楼)/g, function (match) {
    return parseNumberToken(match[1]);
  });

  return best;
}

function parseFloor(floor) {
  const raw = String(floor === null || floor === undefined ? '' : floor).trim();
  if (!raw || /^待确认/.test(raw)) {
    return { raw: raw, rank: UNKNOWN_RANK, known: false };
  }
  const masked = maskBrackets(raw).toUpperCase();
  const best = findFloorToken(masked);
  if (!best) return { raw: raw, rank: UNKNOWN_RANK, known: false };
  return { raw: raw, rank: best.rank, known: true };
}

function floorRank(floor) {
  return parseFloor(floor).rank;
}

function compareText(a, b) {
  const left = String(a === null || a === undefined ? '' : a).trim();
  const right = String(b === null || b === undefined ? '' : b).trim();
  try {
    return left.localeCompare(right, 'zh-Hans-CN');
  } catch (err) {
    return left < right ? -1 : left > right ? 1 : 0;
  }
}

function compareFloor(a, b) {
  const ra = floorRank(a);
  const rb = floorRank(b);
  if (ra !== rb) return ra - rb;
  return compareText(a, b);
}

function floorText(store) {
  const raw = String((store && store.floor) || '').trim();
  if (!raw || raw === '待确认') return '楼层待确认';
  return raw;
}

function parseSingleFloorPart(part) {
  const text = String(part || '').toUpperCase();
  if (!text) return NaN;
  let match;
  if ((match = /^F(\d+)$/.exec(text))) {
    const value = Number(match[1]);
    return value > 0 ? value : NaN;
  }
  if ((match = /^L(\d+)(?:F|层|楼)?$/.exec(text))) {
    const value = Number(match[1]);
    return value > 0 ? value : NaN;
  }
  if ((match = /^第?(\d+)(?:F|层|楼)$/.exec(text))) {
    const value = Number(match[1]);
    return value > 0 ? value : NaN;
  }
  if ((match = /^第?([零〇一二两三四五六七八九十百]+)(?:F|层|楼)$/.exec(text))) {
    const value = parseNumberToken(match[1]);
    return isFinite(value) && value > 0 ? value : NaN;
  }
  if ((match = /^(?:B|负|地下)(\d+|[零〇一二两三四五六七八九十百]+)(?:F|层|楼)?$/.exec(text))) {
    const value = parseNumberToken(match[1]);
    return isFinite(value) && value > 0 ? -value : NaN;
  }
  return NaN;
}

// 纯单层归并信息：只识别不带区域/分区/括号附注/铺位/多层/未知/GF/LG/UG/夹层的
// 明确单一楼层写法（如 1F/F1/1层/一楼/L1、B1F/B1/地下1层/负一楼），
// 其余一律返回 mergeable=false 并由调用方逐字保留原文分组。
function floorGroupInfo(floor) {
  const raw = String(floor === null || floor === undefined ? '' : floor).trim();
  if (!raw || raw === '待确认') {
    return { raw: raw, key: 'raw:楼层待确认', label: '楼层待确认', mergeable: false };
  }
  if (/^待确认/.test(raw) || /[（()\[\]【】；;、，,\/]/.test(raw)) {
    return { raw: raw, key: 'raw:' + raw, label: raw, mergeable: false };
  }
  const compact = raw.replace(/\s+/g, '').toUpperCase();
  if (/^(?:GF|G|G层|BF|B层|A层|UG.*|LG.*|夹层|夹楼|地下商业街)$/.test(compact)) {
    return { raw: raw, key: 'raw:' + raw, label: raw, mergeable: false };
  }
  const rank = parseSingleFloorPart(compact);
  if (!isFinite(rank) || rank === 0) {
    return { raw: raw, key: 'raw:' + raw, label: raw, mergeable: false };
  }
  const canonical = rank < 0 ? 'B' + -rank : rank + 'F';
  return {
    raw: raw,
    key: canonical,
    label: canonical,
    mergeable: true,
  };
}

module.exports = {
  UNKNOWN_RANK: UNKNOWN_RANK,
  parseFloor: parseFloor,
  floorRank: floorRank,
  floorText: floorText,
  floorGroupInfo: floorGroupInfo,
  compareText: compareText,
  compareFloor: compareFloor,
};
