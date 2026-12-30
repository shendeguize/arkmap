import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseIssueFormBody, issueToSubmission } from '../scripts/lib/issue.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const TEMPLATE_FILES = {
  newStore: '.github/ISSUE_TEMPLATE/new-store.yml',
  updateStore: '.github/ISSUE_TEMPLATE/update-store.yml',
  observation: '.github/ISSUE_TEMPLATE/observation.yml',
  closureMove: '.github/ISSUE_TEMPLATE/closure-move.yml',
};

// 与契约一致的商品/门店字段预期（旧版字段 ID 必须全部保留，仅新增 city）。
const BASE_IDS = {
  newStore: [
    'store-name',
    'mall',
    'floor',
    'address',
    'latitude',
    'longitude',
    'precision',
    'arknights-level',
    'product-types',
    'visited-at',
    'source-url',
    'source-type',
    'box-nos',
    'notes',
    'privacy',
  ],
  updateStore: [
    'store-id',
    'store-name',
    'mall',
    'floor',
    'address',
    'latitude',
    'longitude',
    'precision',
    'arknights-level',
    'product-types',
    'visited-at',
    'source-url',
    'source-type',
    'notes',
    'privacy',
  ],
  observation: [
    'store-id',
    'store-name',
    'product-types',
    'box-nos',
    'visited-at',
    'source-url',
    'source-type',
    'notes',
    'privacy',
  ],
  closureMove: [
    'store-id',
    'store-name',
    'feedback-type',
    'new-address',
    'new-latitude',
    'new-longitude',
    'new-mall',
    'new-floor',
    'visited-at',
    'source-url',
    'source-type',
    'notes',
    'privacy',
  ],
};

const BASE_LABELS = {
  newStore: {
    'store-name': '门店名称',
    mall: '商场或建筑',
    floor: '楼层',
    address: '地址',
    latitude: '纬度（管理员可选公开店址坐标）',
    longitude: '经度（管理员可选公开店址坐标）',
    precision: '坐标精度（可选）',
    'arknights-level': '方舟相关度',
    'product-types': '商品类型',
    'visited-at': '探访日期',
    'source-url': '公开来源链接',
    'source-type': '来源类型',
    'box-nos': '盒号（可选）',
    notes: '补充说明（可选）',
    privacy: '隐私确认',
  },
  updateStore: {
    'store-id': '关联门店ID（可选）',
    'store-name': '门店名称',
    mall: '商场或建筑',
    floor: '楼层',
    address: '地址',
    latitude: '纬度',
    longitude: '经度',
    precision: '坐标精度',
    'arknights-level': '方舟相关度',
    'product-types': '商品类型',
    'visited-at': '探访日期',
    'source-url': '公开来源链接',
    'source-type': '来源类型',
    notes: '补充说明（可选）',
    privacy: '隐私确认',
  },
  observation: {
    'store-id': '关联门店ID（可选）',
    'store-name': '门店名称',
    'product-types': '商品类型',
    'box-nos': '盒号（可选）',
    'visited-at': '探访日期',
    'source-url': '公开来源链接',
    'source-type': '来源类型',
    notes: '补充说明（可选）',
    privacy: '隐私确认',
  },
  closureMove: {
    'store-id': '关联门店ID（可选）',
    'store-name': '门店名称',
    'feedback-type': '反馈类型',
    'new-address': '新地址',
    'new-latitude': '新纬度（管理员可选公开新店址坐标）',
    'new-longitude': '新经度（管理员可选公开新店址坐标）',
    'new-mall': '新商场或建筑',
    'new-floor': '新楼层',
    'visited-at': '探访日期',
    'source-url': '公开来源链接',
    'source-type': '来源类型',
    notes: '补充说明（可选）',
    privacy: '隐私确认',
  },
};

const EXPECTED_CITIES = [
  { id: 'shanghai', name: '上海', prefix: 'sh', target: 100 },
  { id: 'beijing', name: '北京', prefix: 'bj', target: 50 },
  { id: 'shenzhen', name: '深圳', prefix: 'sz', target: 50 },
  { id: 'guangzhou', name: '广州', prefix: 'gz', target: 20 },
  { id: 'chengdu', name: '成都', prefix: 'cd', target: 20 },
  { id: 'hangzhou', name: '杭州', prefix: 'hz', target: 20 },
  { id: 'nanjing', name: '南京', prefix: 'nj', target: 20 },
  { id: 'wuhan', name: '武汉', prefix: 'wh', target: 20 },
  { id: 'chongqing', name: '重庆', prefix: 'cq', target: 20 },
  { id: 'xian', name: '西安', prefix: 'xa', target: 20 },
  { id: 'suzhou', name: '苏州', prefix: 'su', target: 20 },
  { id: 'tianjin', name: '天津', prefix: 'tj', target: 20 },
  { id: 'changsha', name: '长沙', prefix: 'cs', target: 20 },
  { id: 'zhengzhou', name: '郑州', prefix: 'zz', target: 20 },
  { id: 'qingdao', name: '青岛', prefix: 'qd', target: 20 },
  { id: 'jinan', name: '济南', prefix: 'jn', target: 20 },
  { id: 'shenyang', name: '沈阳', prefix: 'sy', target: 20 },
  { id: 'xiamen', name: '厦门', prefix: 'xm', target: 20 },
  { id: 'fuzhou', name: '福州', prefix: 'fz', target: 20 },
  { id: 'kunming', name: '昆明', prefix: 'km', target: 20 },
];

const ALLOWED_FIELD_TYPES = new Set(['markdown', 'input', 'textarea', 'dropdown', 'checkboxes']);

function parseScalar(value) {
  const raw = value.trim();
  if (raw.startsWith('"') && raw.endsWith('"')) {
    try {
      return JSON.parse(raw);
    } catch {
      return raw.slice(1, -1);
    }
  }
  if (raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1);
  return raw;
}

function parseBodyItem(block) {
  const item = {
    type: block[0].match(/^  - type:\s*([A-Za-z]+)\s*$/)[1],
    id: '',
    label: '',
    description: '',
    placeholder: '',
    markdown: '',
    options: [],
    required: false,
    keys: [],
  };
  let section = '';
  let inOptions = false;
  for (let i = 1; i < block.length; i++) {
    const line = block[i];
    const indent = line.length - line.trimStart().length;
    const trimmed = line.trim();
    if (indent === 4) {
      inOptions = false;
      section = trimmed.replace(/:.*$/, '');
      const id = trimmed.match(/^id:\s*(.+)$/);
      if (id) item.id = parseScalar(id[1]);
      continue;
    }
    if (indent <= 2 || !trimmed) continue;
    if (section === 'validations') {
      if (indent === 6 && /^required:\s*true\s*$/.test(trimmed)) item.required = true;
      if (/^default:/.test(trimmed)) item.keys.push(trimmed);
      continue;
    }
    if (section !== 'attributes') continue;
    if (indent === 6) {
      inOptions = false;
      const m = trimmed.match(/^([A-Za-z-]+):\s*(.*)$/);
      if (!m) continue;
      item.keys.push(trimmed);
      if (m[1] === 'label') item.label = parseScalar(m[2]);
      else if (m[1] === 'description') item.description = parseScalar(m[2]);
      else if (m[1] === 'placeholder') item.placeholder = parseScalar(m[2]);
      else if (m[1] === 'options' && m[2] === '') inOptions = true;
      else if (m[1] === 'value' && m[2] === '|') {
        const collected = [];
        while (i + 1 < block.length) {
          const next = block[i + 1];
          const nextIndent = next.length - next.trimStart().length;
          if (next.trim() !== '' && nextIndent < 8) break;
          i++;
          collected.push(next.startsWith('        ') ? next.slice(8) : next.trimStart());
        }
        while (collected.length && collected[collected.length - 1] === '') collected.pop();
        item.markdown = collected.join('\n');
      }
      continue;
    }
    if (inOptions && indent >= 8) {
      if (/^-\s*/.test(trimmed)) {
        const raw = trimmed.replace(/^-\s*/, '');
        const label = raw.match(/^label:\s*(.+)$/);
        item.options.push({ label: label ? parseScalar(label[1]) : parseScalar(raw), required: false });
        if (!label) item.keys.push(trimmed);
      } else if (/^required:\s*true\s*$/.test(trimmed) && item.options.length > 0) {
        item.options[item.options.length - 1].required = true;
      } else if (/^default:/.test(trimmed) || /^\w+:\s*true\s*$/.test(trimmed)) {
        item.keys.push(trimmed);
      }
    }
  }
  return item;
}

function parseIssueTemplate(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const template = { name: '', description: '', title: '', labels: [], body: [] };
  let i = 0;
  while (i < lines.length && !/^body:\s*$/.test(lines[i])) {
    const m = lines[i].match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (m) {
      if (m[1] === 'labels') template.labels = JSON.parse(m[2]);
      else template[m[1]] = parseScalar(m[2]);
    }
    i++;
  }
  let block = null;
  const flush = () => {
    if (!block) return;
    template.body.push(parseBodyItem(block));
    block = null;
  };
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (/^  - type:\s*[A-Za-z]+\s*$/.test(line)) {
      flush();
      block = [line];
    } else if (block) {
      block.push(line);
    }
  }
  flush();
  return template;
}

function fieldById(template, id) {
  const field = template.body.find((item) => item.id === id);
  assert.ok(field, `模板缺少字段 ${id}`);
  return field;
}

function privacyOption(template) {
  const field = fieldById(template, 'privacy');
  assert.equal(field.type, 'checkboxes');
  assert.equal(field.options.length, 1, '隐私确认应保持单复选框');
  assert.equal(field.options[0].required, true, '隐私确认选项必须 required: true（由用户手动勾选）');
  return field.options[0].label;
}

function loadCities() {
  const file = path.join(ROOT, 'data/cities.json');
  assert.ok(fs.existsSync(file), '缺少 data/cities.json（城市契约基准）；测试需在含该文件的隔离副本中运行');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const templates = Object.fromEntries(
  Object.entries(TEMPLATE_FILES).map(([key, rel]) => [key, parseIssueTemplate(read(rel))])
);

test('data/cities.json 契约：数组格式、唯一 id/prefix、目标数量与顺序、宽行政范围', () => {
  const cities = loadCities();
  assert.ok(Array.isArray(cities), 'data/cities.json 必须为数组');
  assert.equal(cities.length, EXPECTED_CITIES.length);

  for (const [index, expected] of EXPECTED_CITIES.entries()) {
    const city = cities[index];
    assert.deepEqual(
      Object.keys(city).sort(),
      ['bounds', 'id', 'name', 'prefix', 'target'],
      `第 ${index + 1} 项字段应仅为 id/name/prefix/bounds/target`
    );
    assert.equal(city.id, expected.id);
    assert.equal(city.name, expected.name);
    assert.equal(city.prefix, expected.prefix);
    assert.equal(city.target, expected.target);
  }

  const ids = new Set();
  const prefixes = new Set();
  const names = new Set();
  for (const city of cities) {
    assert.match(city.id, /^[a-z]+$/, `${city.id} 应为小写拼音 id`);
    assert.match(city.name, /^[\u4e00-\u9fff]+$/, `${city.name} 应为中文城市名`);
    assert.ok(!city.name.endsWith('市'), `城市名不应带“市”：${city.name}`);
    assert.match(city.prefix, /^[a-z]{2}$/, `${city.prefix} 应为全局唯一双字母前缀`);
    assert.ok(Number.isInteger(city.target) && city.target > 0, `${city.id} target 应为正整数`);
    assert.ok(!ids.has(city.id), `重复 id：${city.id}`);
    assert.ok(!prefixes.has(city.prefix), `重复 prefix：${city.prefix}`);
    assert.ok(!names.has(city.name), `重复 name：${city.name}`);
    ids.add(city.id);
    prefixes.add(city.prefix);
    names.add(city.name);

    assert.ok(Array.isArray(city.bounds) && city.bounds.length === 4, `${city.id} bounds 应为 [west,south,east,north]`);
    const [west, south, east, north] = city.bounds;
    for (const value of city.bounds) {
      assert.equal(typeof value, 'number');
      assert.ok(Number.isFinite(value));
    }
    assert.ok(west < east && south < north, `${city.id} bounds 必须 west<east 且 south<north`);
    assert.ok(west >= 73 && east <= 136 && south >= 3 && north <= 54, `${city.id} bounds 须在中国宽行政范围内`);
    assert.ok(east - west >= 0.3 && north - south >= 0.3, `${city.id} bounds 应为宽行政范围而非单点坐标`);
  }

  assert.equal(ids.has('shenzhen') && ids.has('suzhou'), true);
  assert.equal(
    cities.find((c) => c.id === 'shenzhen').prefix,
    'sz',
    '深圳前缀为 sz'
  );
  assert.equal(
    cities.find((c) => c.id === 'suzhou').prefix,
    'su',
    '苏州前缀为 su，需与深圳 sz 区分'
  );
  assert.equal(
    new Set(cities.map((c) => c.prefix)).size,
    cities.length,
    'prefix 必须全局唯一'
  );
});

test('四份 Issue Form YAML 结构：字段类型合法、id 唯一、label 非空、保留旧字段与标签', () => {
  const cities = loadCities();
  const cityNames = cities.map((c) => c.name);

  for (const [key, template] of Object.entries(templates)) {
    assert.ok(template.name.length > 0, `${key} 缺 name`);
    assert.ok(template.description.length > 0, `${key} 缺 description`);
    assert.ok(template.title.length > 0, `${key} 缺 title`);
    assert.ok(Array.isArray(template.labels) && template.labels.length === 3, `${key} labels 应保持 3 个`);
    assert.ok(template.labels.includes('source/github'));
    assert.ok(template.labels.includes('status/community-reported'));

    const ids = [];
    for (const item of template.body) {
      assert.ok(ALLOWED_FIELD_TYPES.has(item.type), `${key} 出现非法字段类型：${item.type}`);
      if (item.type === 'markdown') {
        assert.ok(item.markdown.length > 0, `${key} markdown 块不能为空`);
        continue;
      }
      assert.ok(item.id.length > 0, `${key} 存在缺 id 的字段`);
      assert.ok(item.label.length > 0, `${key} 字段 ${item.id} 缺 label`);
      assert.ok(!ids.includes(item.id), `${key} 字段 id 重复：${item.id}`);
      ids.push(item.id);
      if (item.type === 'dropdown' || item.type === 'checkboxes') {
        assert.ok(item.options.length > 0, `${key} 字段 ${item.id} 缺 options`);
        const labels = item.options.map((o) => o.label);
        assert.equal(new Set(labels).size, labels.length, `${key} 字段 ${item.id} options 重复`);
      }
    }

    assert.deepEqual(
      ids.slice().sort(),
      [...BASE_IDS[key], 'city'].sort(),
      `${key} 应仅新增 city 字段并保留全部旧字段 ID`
    );
    for (const [id, label] of Object.entries(BASE_LABELS[key])) {
      assert.equal(fieldById(template, id).label, label, `${key} 字段 ${id} 不得更名`);
    }

    // 城市字段契约：必填下拉、label 为“城市”、选项为中文不带“市”、与 data/cities.json 名称顺序一致、无默认值。
    const cityField = fieldById(template, 'city');
    assert.equal(cityField.type, 'dropdown', `${key} city 应为下拉`);
    assert.equal(cityField.label, '城市');
    assert.equal(cityField.required, true, `${key} city 必填`);
    assert.deepEqual(cityField.options.map((o) => o.label), cityNames, `${key} 城市选项须与 data/cities.json 一致且防漂移`);
    for (const option of cityField.options) {
      assert.ok(!option.label.endsWith('市'), `${key} 城市选项不应带“市”：${option.label}`);
    }

    // 全模板不得出现任何默认值（尤其隐私勾选与城市下拉）。
    for (const item of template.body) {
      for (const line of item.keys) {
        assert.doesNotMatch(
          line,
          /^(default|preselect|selected|checked):/,
          `${key} 字段 ${item.id} 不得设置默认值：${line}`
        );
      }
    }
    for (const rel of Object.values(TEMPLATE_FILES)) {
      assert.doesNotMatch(read(rel), /^\s*default\s*:/m, `${rel} 不应出现 default 键`);
    }
  }
});

test('隐私确认：始终由用户手动勾选，模板无预选机制且旧文案承诺保留', () => {
  for (const [key, template] of Object.entries(templates)) {
    const option = privacyOption(template);
    assert.match(option, /登录 GitHub 账号/, `${key} 隐私确认需说明登录 GitHub`);
    assert.match(option, /不匿名/, `${key} 隐私确认需说明不匿名`);
    assert.match(option, /不包含手机号、微信号、OpenID、邮箱、精确当前位置等隐私信息/, `${key} 隐私确认需保留隐私承诺`);
    assert.match(option, /公开链接/);
  }
});

test('探访日期说明与坐标可后补提示：保留原 label，允许查证日期并明确并非亲访', () => {
  for (const [key, template] of Object.entries(templates)) {
    const field = fieldById(template, 'visited-at');
    assert.equal(field.label, '探访日期', `${key} 保留原 label`);
    assert.match(field.description, /YYYY-MM-DD/);
    assert.match(field.description, /查证日期/, `${key} 应允许填写查证日期`);
    assert.match(field.description, /并非亲访/, `${key} 应说明并非亲访`);
    assert.doesNotMatch(field.description, /请填写你亲自到店|必须本人到店/, `${key} 不得诱导声称亲访`);
  }

  for (const key of ['newStore', 'closureMove', 'updateStore', 'observation']) {
    const markdown = templates[key].body.find((item) => item.type === 'markdown').markdown;
    assert.match(markdown, /城市/, `${key} 提示应说明选择城市`);
    assert.match(markdown, /data\/cities\.json/, `${key} 提示应指向 data\/cities\.json`);
  }

  // 新增门店与闭店搬迁：坐标可后补但未核不发布。
  for (const key of ['newStore', 'closureMove']) {
    const markdown = templates[key].body.find((item) => item.type === 'markdown').markdown;
    assert.match(markdown, /坐标可后补/);
    assert.match(markdown, /未核实.*不会发布/);
  }

  // 坐标字段不得新增必填约束。
  for (const key of ['newStore', 'updateStore', 'closureMove']) {
    const template = templates[key];
    for (const id of ['latitude', 'longitude', 'new-latitude', 'new-longitude']) {
      const field = template.body.find((item) => item.id === id);
      if (field) assert.equal(field.required, false, `${key} 坐标字段 ${id} 不得必填`);
    }
  }
});

test('模板字段与旧版兼容：旧版无 city 的 Issue 正文仍可解析，选择城市后进入 submission.city', () => {
  const legacyBody = `### 门店名称
示例测试谷店

### 商场或建筑
示例商场

### 楼层
2F

### 地址
上海市黄浦区示例路 1 号

### 纬度
31.2385

### 经度
121.4840

### 坐标精度
商场/建筑位置

### 方舟相关度
有方舟谷

### 商品类型
- [x] 通行证/通行认证
- [x] 官方周边

### 探访日期
2026-12-20

### 公开来源链接
https://example.com/a-public-note

### 来源类型
小红书笔记

### 隐私确认
- [x] 我确认不包含手机号、微信号、OpenID、精确当前位置等隐私信息，且来源为公开链接`;
  const legacyIssue = {
    number: 901,
    title: '[新增门店] ',
    body: legacyBody,
    labels: [{ name: 'type/new-store' }, { name: 'source/github' }],
    html_url: 'https://github.com/shendeguize/arkmap/issues/901',
    user: { login: 'tester' },
    created_at: '2026-12-20T10:00:00Z',
  };
  const legacy = issueToSubmission(legacyIssue);
  assert.equal(legacy.resolvedType, 'new-store');
  assert.equal(legacy.submission.city, 'shanghai', '旧版无 city 字段时保持上海默认兼容');
  assert.equal(legacy.submission.name, '示例测试谷店');
  assert.equal(legacy.submission.privacy_ack, true);

  const withCityBody = legacyBody.replace(
    '### 门店名称\n示例测试谷店',
    '### 城市\n北京\n\n### 门店名称\n示例测试谷店'
  );
  const parsedFields = parseIssueFormBody(withCityBody);
  assert.equal(parsedFields['城市'], '北京');
  const withCity = issueToSubmission({ ...legacyIssue, body: withCityBody, number: 902 });
  assert.equal(withCity.submission.city, 'beijing');
  assert.equal(withCity.submission.name, '示例测试谷店');

  // 四份新模板按当前解析器渲染时，城市标题与选项完整出现在正文中。
  for (const [key, template] of Object.entries(templates)) {
    const cityField = fieldById(template, 'city');
    for (const option of cityField.options) {
      const body = `### ${cityField.label}\n${option.label}\n\n### 隐私确认\n- [x] ${privacyOption(template)}`;
      assert.equal(parseIssueFormBody(body)['城市'], option.label, `${key} 城市 ${option.label} 可被现有解析器读取`);
    }
  }
});

test('GitHub Issue Form URL 查询参数：template 文件名与城市契约字段可对应', () => {
  const cities = loadCities();
  const expectedTemplates = {
    'new-store': 'new-store.yml',
    'update-store': 'update-store.yml',
    observation: 'observation.yml',
    'closure-move': 'closure-move.yml',
  };
  for (const [type, file] of Object.entries(expectedTemplates)) {
    assert.ok(fs.existsSync(path.join(ROOT, '.github/ISSUE_TEMPLATE', file)), `缺少模板 ${file}（type=${type}）`);
  }
  const ids = new Set(cities.map((c) => c.id));
  const names = new Set(cities.map((c) => c.name));
  for (const slug of ['shanghai', 'beijing', 'shenzhen', 'suzhou']) {
    assert.ok(ids.has(slug));
  }
  assert.ok(names.has('上海') && names.has('深圳') && names.has('苏州'));
  // store-id 查询参数按页面约定使用模板字段 ID。
  for (const key of ['updateStore', 'observation', 'closureMove']) {
    assert.equal(fieldById(templates[key], 'store-id').id, 'store-id');
  }
});
