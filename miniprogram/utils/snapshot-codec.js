/**
 * 全国公开数据快照压缩编解码（纯 JS、同步、无网络、无 wx 与 Node 专有依赖）。
 *
 * 快照文件仍为单份紧凑 CommonJS（`module.exports = {...};`），外层保留
 * 与旧格式兼容的头部字段（schema/version/generated_at/cities/manifest/catalog，
 * 以及仅含门店 ID 键的 stores 占位），体积最大的 packages 与 stores 详情经
 * 确定性编码后放在 `payload` 字段：
 *
 *   1. 所有字符串（值、对象键、数字文本）收集为去重原子表，按 UTF-16 码元
 *      字典序排序，再做前缀压缩（front-coding）并按 UTF-8 写入字节流；
 *   2. 树结构编码为类型标记 + varint 索引/长度的令牌字节流；
 *   3. 令牌与原子表字节流经确定性 LZ77 字节压缩；
 *   4. 压缩结果用标准 Base64 表示（可安全放入 JSON 字符串且单行）。
 *
 * 解码逐字段还原为与旧快照完全相同的对象；编码只依赖输入内容，重复构建
 * 字节一致。解码对非法输入（非法 Base64、截断、越界引用、超限展开）抛出
 * Error。本模块不使用动态代码执行、浏览器 API 或平台专有 API。
 */
var FORMAT = 'lz-tree-v1';

var MAX_STREAM_BYTES = 16 * 1024 * 1024;
var MAX_DECODED_BYTES = 16 * 1024 * 1024;
var MAX_DEPTH = 64;
var MAX_MATCH_LEN = 258;
var MIN_MATCH_LEN = 4;
var MAX_MATCH_OFFSET = 65535;
var HASH_BITS = 15;
var HASH_SIZE = 1 << HASH_BITS;
var MAX_CHAIN = 64;

var B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
var B64_LOOKUP = (function () {
  var table = new Int16Array(128);
  for (var i = 0; i < 128; i += 1) table[i] = -1;
  for (var j = 0; j < B64_ALPHABET.length; j += 1) table[B64_ALPHABET.charCodeAt(j)] = j;
  return table;
})();

function fail(message) {
  throw new Error(message);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sortedKeys(obj) {
  return Object.keys(obj).sort();
}

// 拒绝孤立 UTF-16 代理项；合法代理对（emoji 等）保持原样。
function assertValidUnicode(str) {
  for (var i = 0; i < str.length; i += 1) {
    var code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      var low = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (low < 0xdc00 || low > 0xdfff) fail('快照编码非法（孤立 UTF-16 代理项）');
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      fail('快照编码非法（孤立 UTF-16 代理项）');
    }
  }
}

function assertValidUnicodeDeep(value, depth) {
  if (depth > MAX_DEPTH) fail('快照编码非法（嵌套过深）');
  if (typeof value === 'string') {
    assertValidUnicode(value);
    return;
  }
  if (Array.isArray(value)) {
    for (var i = 0; i < value.length; i += 1) assertValidUnicodeDeep(value[i], depth + 1);
    return;
  }
  if (isPlainObject(value)) {
    var keys = Object.keys(value);
    for (var k = 0; k < keys.length; k += 1) {
      assertValidUnicode(keys[k]);
      assertValidUnicodeDeep(value[keys[k]], depth + 1);
    }
  }
}

function utf8Encode(str) {
  assertValidUnicode(str);
  var out = [];
  var i = 0;
  var len = str.length;
  while (i < len) {
    var code = str.charCodeAt(i);
    i += 1;
    if (code >= 0xd800 && code <= 0xdbff) {
      var low = str.charCodeAt(i);
      code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
      i += 1;
    }
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 63));
    } else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 63),
        0x80 | ((code >> 6) & 63),
        0x80 | (code & 63)
      );
    }
  }
  return out;
}

function utf8Decode(bytes, start, end) {
  if (typeof start !== 'number') start = 0;
  if (typeof end !== 'number') end = bytes.length;
  var units = [];
  var i = start;
  while (i < end) {
    var b = bytes[i];
    i += 1;
    var code;
    if (b < 0x80) {
      code = b;
    } else if (b >= 0xc2 && b < 0xe0) {
      if (i >= end) fail('快照编码截断（UTF-8）');
      var b1 = bytes[i];
      if ((b1 & 0xc0) !== 0x80) fail('快照编码非法（UTF-8）');
      i += 1;
      code = ((b & 0x1f) << 6) | (b1 & 63);
    } else if (b >= 0xe0 && b < 0xf0) {
      if (i + 1 >= end) fail('快照编码截断（UTF-8）');
      var b2 = bytes[i];
      var b3 = bytes[i + 1];
      if ((b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) fail('快照编码非法（UTF-8）');
      i += 2;
      code = ((b & 0x0f) << 12) | ((b2 & 63) << 6) | (b3 & 63);
      if (code >= 0xd800 && code <= 0xdfff) fail('快照编码非法（UTF-8 代理项）');
    } else if (b >= 0xf0 && b < 0xf5) {
      if (i + 2 >= end) fail('快照编码截断（UTF-8）');
      var b4 = bytes[i];
      var b5 = bytes[i + 1];
      var b6 = bytes[i + 2];
      if ((b4 & 0xc0) !== 0x80 || (b5 & 0xc0) !== 0x80 || (b6 & 0xc0) !== 0x80) {
        fail('快照编码非法（UTF-8）');
      }
      i += 3;
      code = ((b & 0x07) << 18) | ((b4 & 63) << 12) | ((b5 & 63) << 6) | (b6 & 63);
      if (code < 0x10000 || code > 0x10ffff) fail('快照编码非法（UTF-8 码点）');
      units.push(0xd800 + ((code - 0x10000) >> 10), 0xdc00 + ((code - 0x10000) & 1023));
      continue;
    } else {
      fail('快照编码非法（UTF-8 起始字节）');
    }
    units.push(code);
  }
  var text = '';
  var CHUNK = 8192;
  for (var k = 0; k < units.length; k += CHUNK) {
    text += String.fromCharCode.apply(null, units.slice(k, k + CHUNK));
  }
  return text;
}

function pushVarint(value, out) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    fail('快照编码非法 varint');
  }
  var n = value;
  while (n >= 128) {
    out.push((n % 128) | 128);
    n = Math.floor(n / 128);
  }
  out.push(n);
}

function readVarint(bytes, state, end) {
  var result = 0;
  var factor = 1;
  var digits = 0;
  while (true) {
    if (state.pos >= end) fail('快照编码截断（varint）');
    var b = bytes[state.pos];
    state.pos += 1;
    result += (b & 127) * factor;
    digits += 1;
    if ((b & 128) === 0) break;
    factor *= 128;
    if (digits > 8 || result > 0x7fffffff) fail('快照编码非法（varint 溢出）');
  }
  return result;
}

function base64Encode(bytes) {
  var out = '';
  var len = bytes.length;
  var i = 0;
  while (i < len) {
    var a = bytes[i];
    var b = i + 1 < len ? bytes[i + 1] : 0;
    var c = i + 2 < len ? bytes[i + 2] : 0;
    var triple = (a << 16) | (b << 8) | c;
    out += B64_ALPHABET[(triple >> 18) & 63];
    out += B64_ALPHABET[(triple >> 12) & 63];
    out += i + 1 < len ? B64_ALPHABET[(triple >> 6) & 63] : '=';
    out += i + 2 < len ? B64_ALPHABET[triple & 63] : '=';
    i += 3;
  }
  return out;
}

function base64Decode(text) {
  if (typeof text !== 'string') fail('快照编码非法（payload 不是字符串）');
  if (text.length % 4 !== 0) fail('快照编码非法（Base64 长度）');
  if (text.length === 0) return [];
  var out = [];
  for (var i = 0; i < text.length; i += 4) {
    var pad = 0;
    var vals = [0, 0, 0, 0];
    for (var j = 0; j < 4; j += 1) {
      var ch = text.charCodeAt(i + j);
      if (ch === 61) {
        if (i + j < text.length - 2 || (i + j === text.length - 2 && text.charCodeAt(text.length - 1) !== 61)) {
          fail('快照编码非法（Base64 填充）');
        }
        if (j === 0 || j === 1) fail('快照编码非法（Base64 填充）');
        pad += 1;
        vals[j] = 0;
        continue;
      }
      if (pad > 0) fail('快照编码非法（Base64 填充）');
      if (ch >= 128) fail('快照编码非法（Base64 字符）');
      var v = B64_LOOKUP[ch];
      if (v < 0) fail('快照编码非法（Base64 字符）');
      vals[j] = v;
    }
    var triple = (vals[0] << 18) | (vals[1] << 12) | (vals[2] << 6) | vals[3];
    out.push((triple >> 16) & 255);
    if (pad < 2) out.push((triple >> 8) & 255);
    if (pad < 1) out.push(triple & 255);
  }
  return out;
}

function hashAt(bytes, pos) {
  return ((bytes[pos] << 10) ^ (bytes[pos + 1] << 5) ^ bytes[pos + 2]) & (HASH_SIZE - 1);
}

function lzCompress(bytes) {
  var n = bytes.length;
  var out = [];
  var head = new Int32Array(HASH_SIZE);
  var prev = new Int32Array(n);
  for (var i = 0; i < HASH_SIZE; i += 1) head[i] = -1;
  for (var p = 0; p < n; p += 1) prev[p] = -1;
  var pos = 0;
  var flagBit = 0;
  var flagPos = -1;
  var flagMask = 0;
  while (pos < n) {
    if (flagBit === 0) {
      flagPos = out.length;
      out.push(0);
      flagMask = 1;
    }
    var bestLen = 0;
    var bestOff = 0;
    if (pos + 2 < n) {
      var h = hashAt(bytes, pos);
      var candidate = head[h];
      var links = 0;
      while (candidate >= 0 && links < MAX_CHAIN) {
        var off = pos - candidate;
        if (off > MAX_MATCH_OFFSET) break;
        var max = Math.min(MAX_MATCH_LEN, n - pos);
        var len = 0;
        while (len < max && bytes[candidate + len] === bytes[pos + len]) len += 1;
        if (len > bestLen) {
          bestLen = len;
          bestOff = off;
          if (len >= MAX_MATCH_LEN) break;
        }
        candidate = prev[candidate];
        links += 1;
      }
      prev[pos] = head[h];
      head[h] = pos;
    }
    if (bestLen >= MIN_MATCH_LEN) {
      out[flagPos] |= flagMask;
      pushVarint(bestOff, out);
      pushVarint(bestLen - 3, out);
      var stop = pos + bestLen;
      for (var j = pos + 1; j < stop && j + 2 < n; j += 1) {
        var hj = hashAt(bytes, j);
        prev[j] = head[hj];
        head[hj] = j;
      }
      pos = stop;
    } else {
      out.push(bytes[pos]);
      pos += 1;
    }
    flagMask = (flagMask << 1) & 255;
    flagBit += 1;
    if (flagBit === 8) flagBit = 0;
  }
  return out;
}

function lzDecompress(bytes) {
  var out = [];
  var state = { pos: 0 };
  var end = bytes.length;
  var flag = 0;
  var bits = 0;
  while (state.pos < end) {
    if (bits === 0) {
      flag = bytes[state.pos];
      state.pos += 1;
      bits = 8;
    }
    if (flag & 1) {
      var offset = readVarint(bytes, state, end);
      var len = readVarint(bytes, state, end) + 3;
      if (offset <= 0 || offset > out.length) fail('快照编码非法（LZ 回溯越界）');
      if (out.length + len > MAX_DECODED_BYTES) fail('快照编码非法（展开超限）');
      var start = out.length - offset;
      for (var k = 0; k < len; k += 1) out.push(out[start + k]);
    } else {
      if (state.pos >= end) fail('快照编码截断（LZ 字面量）');
      out.push(bytes[state.pos]);
      state.pos += 1;
      if (out.length > MAX_DECODED_BYTES) fail('快照编码非法（展开超限）');
    }
    flag >>= 1;
    bits -= 1;
  }
  return out;
}

function collectPayload(payload) {
  var atomSet = new Set();
  function collectString(str) {
    atomSet.add(str);
  }
  function walk(value, depth) {
    if (depth > MAX_DEPTH) fail('快照编码非法（嵌套过深）');
    if (typeof value === 'string') {
      collectString(value);
      return;
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) fail('快照编码非法（非有限数字）');
      collectString(String(value));
      return;
    }
    if (Array.isArray(value)) {
      for (var i = 0; i < value.length; i += 1) walk(value[i], depth + 1);
      return;
    }
    if (isPlainObject(value)) {
      var keys = sortedKeys(value);
      for (var k = 0; k < keys.length; k += 1) {
        collectString(keys[k]);
        walk(value[keys[k]], depth + 1);
      }
    }
  }
  walk(payload, 0);
  return atomSet;
}

function encodePayload(payload) {
  if (!isPlainObject(payload)) fail('快照编码非法（payload 不是对象）');
  assertValidUnicodeDeep(payload, 0);
  var atomSet = collectPayload(payload);
  var atoms = [];
  atomSet.forEach(function (atom) {
    atoms.push(atom);
  });
  atoms.sort();
  var atomIndex = new Map();
  for (var a = 0; a < atoms.length; a += 1) atomIndex.set(atoms[a], a);

  var stream = [];
  pushVarint(atoms.length, stream);
  // front-coding 以 UTF-16 码元长度为前缀单位（解码侧按字符串前缀切片）。
  var prevAtom = '';
  for (var ai = 0; ai < atoms.length; ai += 1) {
    var atom = atoms[ai];
    var prefix = 0;
    var limit = Math.min(prevAtom.length, atom.length);
    while (prefix < limit && prevAtom.charCodeAt(prefix) === atom.charCodeAt(prefix)) prefix += 1;
    // 不在 UTF-16 代理对中间切分，避免产生孤立代理项。
    if (prefix > 0) {
      var lastUnit = prevAtom.charCodeAt(prefix - 1);
      if (lastUnit >= 0xd800 && lastUnit <= 0xdbff) prefix -= 1;
    }
    var suffixBytes = utf8Encode(atom.slice(prefix));
    pushVarint(prefix, stream);
    pushVarint(suffixBytes.length, stream);
    for (var bi = 0; bi < suffixBytes.length; bi += 1) stream.push(suffixBytes[bi]);
    prevAtom = atom;
  }

  function writeToken(value, depth) {
    if (depth > MAX_DEPTH) fail('快照编码非法（嵌套过深）');
    if (value === null) {
      stream.push(0);
      return;
    }
    if (value === true) {
      stream.push(1);
      return;
    }
    if (value === false) {
      stream.push(2);
      return;
    }
    if (typeof value === 'string') {
      stream.push(3);
      pushVarint(atomIndex.get(value), stream);
      return;
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) fail('快照编码非法（非有限数字）');
      stream.push(4);
      pushVarint(atomIndex.get(String(value)), stream);
      return;
    }
    if (Array.isArray(value)) {
      stream.push(5);
      pushVarint(value.length, stream);
      for (var i = 0; i < value.length; i += 1) writeToken(value[i], depth + 1);
      return;
    }
    if (isPlainObject(value)) {
      var keys = sortedKeys(value);
      stream.push(6);
      pushVarint(keys.length, stream);
      for (var k = 0; k < keys.length; k += 1) {
        pushVarint(atomIndex.get(keys[k]), stream);
        writeToken(value[keys[k]], depth + 1);
      }
      return;
    }
    fail('快照编码非法（不支持的字段类型）');
  }
  writeToken(payload, 0);

  if (stream.length > MAX_STREAM_BYTES) fail('快照编码非法（流超限）');
  var compressed = lzCompress(stream);
  return base64Encode(compressed);
}

function decodePayload(payloadText) {
  var bytes = base64Decode(payloadText);
  var stream = lzDecompress(bytes);
  var end = stream.length;
  var state = { pos: 0 };
  var atomCount = readVarint(stream, state, end);
  if (atomCount > 2000000) fail('快照编码非法（原子表过长）');
  var atoms = [];
  var prev = '';
  for (var i = 0; i < atomCount; i += 1) {
    var prefix = readVarint(stream, state, end);
    var suffixLen = readVarint(stream, state, end);
    if (prefix > prev.length) fail('快照编码非法（前缀越界）');
    if (state.pos + suffixLen > end) fail('快照编码截断（原子表）');
    var suffix = utf8Decode(stream, state.pos, state.pos + suffixLen);
    state.pos += suffixLen;
    var atom = prev.slice(0, prefix) + suffix;
    assertValidUnicode(atom);
    atoms.push(atom);
    prev = atom;
  }
  function readAtomIndex() {
    var idx = readVarint(stream, state, end);
    if (idx >= atoms.length) fail('快照编码非法（原子索引越界）');
    return idx;
  }
  var nodeCount = 0;
  function readValue(depth) {
    if (depth > MAX_DEPTH) fail('快照编码非法（嵌套过深）');
    if (state.pos >= end) fail('快照编码截断（令牌）');
    nodeCount += 1;
    if (nodeCount > 5000000) fail('快照编码非法（节点超限）');
    var tag = stream[state.pos];
    state.pos += 1;
    if (tag === 0) return null;
    if (tag === 1) return true;
    if (tag === 2) return false;
    if (tag === 3) return atoms[readAtomIndex()];
    if (tag === 4) {
      var numberText = atoms[readAtomIndex()];
      var num = Number(numberText);
      if (!Number.isFinite(num)) fail('快照编码非法（数字原子）');
      return num;
    }
    if (tag === 5) {
      var len = readVarint(stream, state, end);
      if (len > MAX_DECODED_BYTES) fail('快照编码非法（数组超限）');
      var arr = new Array(len);
      for (var ai = 0; ai < len; ai += 1) arr[ai] = readValue(depth + 1);
      return arr;
    }
    if (tag === 6) {
      var count = readVarint(stream, state, end);
      if (count > MAX_DECODED_BYTES) fail('快照编码非法（对象超限）');
      var obj = {};
      for (var ki = 0; ki < count; ki += 1) {
        var key = atoms[readAtomIndex()];
        if (key === '__proto__') fail('快照编码非法（禁用键）');
        obj[key] = readValue(depth + 1);
      }
      return obj;
    }
    fail('快照编码非法（未知令牌）');
    return null;
  }
  var value = readValue(0);
  if (state.pos !== end) fail('快照编码非法（尾部多余字节）');
  if (!isPlainObject(value)) fail('快照编码非法（payload 顶层不是对象）');
  return value;
}

/**
 * 将完整快照对象编码为与旧格式头部兼容的紧凑快照对象：
 * 顶层保留 schema/version/generated_at/cities/manifest/catalog 与仅含门店 ID
 * 键的 stores 占位，packages 与门店详情写入 payload。
 */
function encodeSnapshot(snapshot) {
  if (!isPlainObject(snapshot)) fail('快照格式无效');
  if (!isPlainObject(snapshot.stores) || !isPlainObject(snapshot.packages)) {
    fail('快照缺少 stores/packages');
  }
  assertValidUnicodeDeep(
    {
      schema: snapshot.schema,
      version: snapshot.version,
      generated_at: snapshot.generated_at,
      cities: snapshot.cities,
      manifest: snapshot.manifest,
      catalog: snapshot.catalog,
    },
    0
  );
  var storeIds = sortedKeys(snapshot.stores);
  var storeMap = {};
  for (var i = 0; i < storeIds.length; i += 1) storeMap[storeIds[i]] = 1;
  var payload = encodePayload({
    packages: snapshot.packages,
    stores: snapshot.stores,
  });
  return {
    schema: snapshot.schema,
    format: FORMAT,
    version: snapshot.version,
    generated_at: snapshot.generated_at,
    cities: snapshot.cities,
    manifest: snapshot.manifest,
    catalog: snapshot.catalog,
    stores: storeMap,
    payload: payload,
  };
}

/**
 * 解码快照模块导出的对象；兼容旧未压缩完整快照（不含 format/payload 但含
 * packages 与 stores 详情）。返回与旧格式一致的对象。
 */
function decodeSnapshot(raw) {
  if (!isPlainObject(raw)) fail('全国数据快照格式无效');
  if (raw.format === FORMAT || typeof raw.payload === 'string') {
    if (raw.format !== FORMAT) fail('全国数据快照压缩格式不匹配');
    if (!isPlainObject(raw.stores)) fail('全国数据快照缺少 stores');
    if (!isPlainObject(raw.manifest) || !Array.isArray(raw.cities)) fail('全国数据快照头部不完整');
    assertValidUnicodeDeep(
      {
        schema: raw.schema,
        version: raw.version,
        generated_at: raw.generated_at,
        cities: raw.cities,
        manifest: raw.manifest,
        catalog: raw.catalog,
      },
      0
    );
    var decoded = decodePayload(raw.payload);
    if (!isPlainObject(decoded.stores) || !isPlainObject(decoded.packages)) {
      fail('全国数据快照 payload 结构无效');
    }
    var headerIds = sortedKeys(raw.stores);
    var decodedIds = sortedKeys(decoded.stores);
    if (headerIds.length !== decodedIds.length) fail('全国数据快照门店索引与 payload 不一致');
    for (var i = 0; i < headerIds.length; i += 1) {
      if (headerIds[i] !== decodedIds[i]) fail('全国数据快照门店索引与 payload 不一致');
    }
    return {
      schema: raw.schema,
      version: raw.version,
      generated_at: raw.generated_at,
      cities: raw.cities,
      manifest: raw.manifest,
      catalog: raw.catalog,
      stores: decoded.stores,
      packages: decoded.packages,
    };
  }
  if (isPlainObject(raw.stores) && isPlainObject(raw.packages)) {
    assertValidUnicodeDeep(raw, 0);
    return raw;
  }
  fail('全国数据快照缺少 manifest/packages');
  return null;
}

module.exports = {
  FORMAT: FORMAT,
  encodePayload: encodePayload,
  decodePayload: decodePayload,
  encodeSnapshot: encodeSnapshot,
  decodeSnapshot: decodeSnapshot,
  utf8Encode: utf8Encode,
  utf8Decode: utf8Decode,
  base64Encode: base64Encode,
  base64Decode: base64Decode,
};
