import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const HTML = read('review/contribute.html');
const CSS = read('review/contribute.css');
const JS = read('review/contribute.js');
const CITIES = JSON.parse(read('data/cities.json'));

function loadApi() {
  const sandbox = {
    window: {},
    URL,
    URLSearchParams,
    Date,
    setTimeout,
    clearTimeout,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(JS, sandbox);
  return sandbox.window.ArkContribute;
}

const A = loadApi();
const TODAY = '2026-12-30';

function baseValues(type, patch = {}) {
  return {
    ...A.emptyValues(type),
    city: 'shanghai',
    'visited-at': '2026-12-01',
    'source-url': 'https://example.com/note?id=1&a=2',
    'source-type': '小红书笔记',
    privacy: true,
    ...patch,
  };
}

function validate(values, extra = {}) {
  return A.validateForm(values, { cities: CITIES, today: TODAY, ...extra });
}

function errorFields(result) {
  return result.errors.map((e) => e.field);
}

test('页面静态契约：原生 defer 脚本、相对路径、无外部资源、无 emoji、配色与无障碍', () => {
  assert.match(HTML, /<script src="\.\/contribute\.js" defer><\/script>/);
  assert.match(HTML, /<link rel="stylesheet" href="\.\/contribute\.css" \/>/);
  assert.doesNotMatch(HTML, /<script(?![^>]*src=)[^>]*>[\s\S]*?<\/script>/i, '不应有内联脚本');
  assert.doesNotMatch(JS, /localStorage|sessionStorage|indexedDB|document\.cookie/, '不得持久化草稿或隐私勾选');
  assert.doesNotMatch(JS, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/, 'DOM 写入必须使用安全 API');
  assert.doesNotMatch(JS, /eval\(|new Function\(/, '不应使用动态代码执行');
  // 只允许 GitHub 仓库链接与 SVG 命名空间等非资源 URL；不得加载外部 CSS/JS/图片/字体。
  const external = HTML.match(/(?:src|href)="https?:\/\/[^"]+"/g) || [];
  for (const attr of external) {
    assert.match(attr, /href="https:\/\/github\.com\/shendeguize\/arkmap/, `不允许外部资源：${attr}`);
  }
  assert.doesNotMatch(CSS, /@import|url\(\s*["']?https?:/i, 'CSS 不得引用外部资源');
  assert.doesNotMatch(JS, /fetch\(\s*['"]https?:/, '数据读取必须使用相对路径');
  assert.doesNotMatch(HTML + JS + CSS, /\p{Extended_Pictographic}/u, '页面不得使用 emoji');
  assert.match(CSS, /#f7f6f0/i);
  assert.match(CSS, /#172a30/i);
  assert.match(CSS, /#f66232/i);
  assert.match(CSS, /#106c68/i);
  assert.match(HTML, /<html lang="zh-CN">/);
  assert.match(HTML, /aria-live="polite"/);
  assert.match(HTML, /role="alert"/);
  assert.match(HTML, /class="skip-link"/);
  // 隐私复选框绝不默认勾选
  assert.match(HTML, /<input id="f-privacy" type="checkbox" name="privacy" value="1"/);
  assert.doesNotMatch(HTML, /id="f-privacy"[^>]*checked/);
  assert.doesNotMatch(HTML, /name="privacy"[^>]*checked/);
  // 20 城来自 data/cities.json 经 web-map-data/index.json 生成；脚本不得再内置城市名单
  assert.equal(CITIES.length, 20);
  assert.equal(A.DEFAULT_CITIES, undefined, '脚本不得内置城市名单');
  for (const city of CITIES) {
    assert.ok(!JS.includes(`id: '${city.id}'`), `脚本不应内置城市 ${city.id}`);
  }
  assert.match(JS, /parseIndex/, '脚本应从 index.json 解析城市');
  assert.match(JS, /index\.json/);
  assert.match(HTML, /<option value="">请选择城市<\/option>/, '城市下拉无默认值');
  assert.match(HTML, /id="retry-index"/, '索引读取失败应可重试');
});

function indexFixture() {
  return {
    version: '2026.12.30-test0001',
    cities: CITIES.map((city, i) => ({ ...city, count: i === 0 ? 38 : i < 3 ? 2 : 0 })),
  };
}

test('parseIndex：严格校验 index.json 契约，count=0 保留，非法数据整体拒绝', () => {
  const parsed = A.parseIndex(indexFixture());
  assert.equal(parsed.version, '2026.12.30-test0001');
  assert.equal(parsed.cities.length, 20);
  assert.deepEqual(
    JSON.parse(JSON.stringify(parsed.cities.map((c) => [c.id, c.name, c.prefix, c.target, c.count]))),
    CITIES.map((c, i) => [c.id, c.name, c.prefix, c.target, i === 0 ? 38 : i < 3 ? 2 : 0])
  );
  assert.ok(parsed.cities.some((c) => c.count === 0), 'count 为 0 的城市应保留');

  const bad = [
    null,
    {},
    { version: 'v', cities: [] },
    { version: '', cities: indexFixture().cities },
    { version: 'v', cities: [{ ...CITIES[0] }] },
    { version: 'v', cities: [{ ...CITIES[0], count: -1 }] },
    { version: 'v', cities: [{ ...CITIES[0], count: 1 }, { ...CITIES[0], count: 1 }] },
    { version: 'v', cities: [{ ...CITIES[0], bounds: [1, 2, 0, 4], count: 0 }] },
    { version: 'v', cities: [{ ...CITIES[0], name: '上海市', count: 0 }] },
    { version: 'v', cities: [{ ...CITIES[0], prefix: 'shanghai', count: 0 }] },
  ];
  for (const data of bad) {
    assert.throws(() => A.parseIndex(data), /不合法|缺少|重复|不是对象/, `应拒绝非法索引: ${JSON.stringify(data)}`);
  }
  // 校验后的索引可直接用于表单校验；空索引则无城市可授权
  assert.equal(A.validateForm(baseValues('new-store', {
    'store-name': '店', mall: '商场', address: '地址', 'arknights-level': '有方舟谷', 'product-types': ['其他'],
  }), { cities: parsed.cities, today: TODAY }).valid, true);
  const noCities = A.validateForm(baseValues('new-store', {
    'store-name': '店', mall: '商场', address: '地址', 'arknights-level': '有方舟谷', 'product-types': ['其他'],
  }), { cities: [], today: TODAY });
  assert.ok(noCities.errors.some((e) => e.field === 'city'), '未读取到索引时不得授权任何城市');
});

test('URL 参数解析：city/type/store、旧 ?store= 链接、非法值容错', () => {
  const a = A.parseQuery('?city=shanghai&type=update-store&store=store-sh-001', CITIES);
  assert.equal(a.type, 'update-store');
  assert.equal(a.cityId, 'shanghai');
  assert.equal(a.store, 'store-sh-001');
  assert.equal(a.storeInvalid, false);

  // 新增门店不关联已有门店：误带 store 参数应忽略，避免预填已存在同名门店
  const newWithStore = A.parseQuery('?city=shanghai&type=new-store&store=store-sh-001', CITIES);
  assert.equal(newWithStore.type, 'new-store');
  assert.equal(newWithStore.cityId, 'shanghai');
  assert.equal(newWithStore.store, '', '新增门店忽略 store 参数');
  assert.equal(newWithStore.storeIgnored, true);

  const b = A.parseQuery('?city=beijing&type=observation&store=store-bj-001', CITIES);
  assert.equal(b.type, 'observation');
  assert.equal(b.cityId, 'beijing');

  const legacy = A.parseQuery('?store=store-sh-001', CITIES);
  assert.equal(legacy.type, 'update-store');
  assert.equal(legacy.legacyStore, true);
  assert.equal(legacy.cityId, 'shanghai', '旧链接按门店ID前缀推断城市');
  assert.equal(legacy.inferredCityFromStore, true);

  const bad = A.parseQuery('?city=atlantis&type=delete-all&store=<script>', CITIES);
  assert.equal(bad.cityId, '');
  assert.equal(bad.cityInvalid, true);
  assert.equal(bad.typeWasValid, false);
  assert.equal(bad.type, 'new-store');
  assert.equal(bad.store, '');
  assert.equal(bad.storeInvalid, true);

  const empty = A.parseQuery('', CITIES);
  assert.equal(empty.type, 'new-store');
  assert.equal(empty.cityId, '');
});

test('城市必选且 20 城全部可用：无默认值', () => {
  const values = baseValues('new-store', {
    'store-name': '测试店',
    mall: '测试商场',
    address: '测试路 1 号',
    'arknights-level': '有方舟谷',
    'product-types': ['官方周边'],
  });
  values.city = '';
  const missing = validate(values);
  assert.equal(missing.valid, false);
  assert.ok(errorFields(missing).includes('city'));

  for (const city of CITIES) {
    const r = validate({ ...values, city: city.id });
    assert.equal(r.valid, true, `${city.name} 应通过：${JSON.stringify(r.errors)}`);
  }
});

test('功能一：新增门店（含必填、坐标成对与范围、方舟相关度、商品类型、盒号）', () => {
  const ok = baseValues('new-store', {
    'store-name': '三月兽（测试店）',
    mall: '测试商场',
    floor: '1F',
    address: '上海市黄浦区测试路 1 号',
    'arknights-level': '主营方舟谷',
    'product-types': ['通行证/通行认证', '盲抽/盲盒'],
    'box-nos': '52.0, 56.0，通行认证24.0',
  });
  const r = validate(ok);
  assert.equal(r.valid, true, JSON.stringify(r.errors));
  assert.deepEqual([...A.splitBoxNos(ok['box-nos'])], ['52.0', '56.0', '24.0']);

  const empty = validate(baseValues('new-store'));
  const fields = errorFields(empty);
  for (const f of ['store-name', 'mall', 'address', 'arknights-level', 'product-types']) {
    assert.ok(fields.includes(f), `缺 ${f} 应报错`);
  }

  const onlyLat = validate({ ...ok, latitude: '31.23' });
  assert.ok(errorFields(onlyLat).includes('longitude'), '坐标必须成对');
  const outOfRange = validate({ ...ok, latitude: '95', longitude: '121.48' });
  assert.ok(errorFields(outOfRange).includes('latitude'), '纬度需在 -90~90');
  const wrongCity = validate({ ...ok, city: 'beijing', latitude: '31.2370', longitude: '121.4833' });
  assert.ok(errorFields(wrongCity).includes('latitude'), '坐标需落在所选城市范围');
  const goodCoord = validate({ ...ok, latitude: '31.2370', longitude: '121.4833', precision: '商场/建筑位置' });
  assert.equal(goodCoord.valid, true, JSON.stringify(goodCoord.errors));
  const badPrecision = validate({ ...ok, precision: '精确到厘米' });
  assert.ok(errorFields(badPrecision).includes('precision'));
  const badLevel = validate({ ...ok, 'arknights-level': '随便' });
  assert.ok(errorFields(badLevel).includes('arknights-level'));
  const badBox = validate({ ...ok, 'box-nos': 'a'.repeat(21) });
  assert.ok(errorFields(badBox).includes('box-nos'));
  assert.ok(badBox.fallbacks.length > 0, '超长盒号应告知回退');
});

test('功能二：门店信息修正（需门店ID或名称、需至少一项修正）', () => {
  const ok = baseValues('update-store', {
    'store-id': 'store-sh-001',
    'store-name': '三月兽（百联ZX创趣场店）',
    floor: '2F',
  });
  assert.equal(validate(ok).valid, true);

  const noStore = validate(baseValues('update-store', { floor: '2F' }));
  assert.ok(errorFields(noStore).includes('store-id'));
  assert.ok(errorFields(noStore).includes('store-name'));

  const noChange = validate(baseValues('update-store', { 'store-id': 'store-sh-001' }));
  assert.ok(errorFields(noChange).includes('store-id'), '无修正内容应报错');

  const wrongPrefix = validate({ ...ok, 'store-id': 'store-bj-001' });
  assert.ok(errorFields(wrongPrefix).includes('store-id'), '门店ID前缀应与所选城市一致');

  const badFormat = validate({ ...ok, 'store-id': 'sh001' });
  assert.ok(errorFields(badFormat).includes('store-id'));

  const coord = validate({ ...ok, latitude: '31.237', longitude: '121.483' });
  assert.equal(coord.valid, true);
  const badCoord = validate({ ...ok, latitude: '31.237' });
  assert.ok(errorFields(badCoord).includes('longitude'));

  const unknownStore = validate(ok, { stores: [{ id: 'store-sh-002', name: '其他' }] });
  assert.equal(unknownStore.valid, true);
  assert.ok(unknownStore.warnings.length > 0, '不在公开门店包中的门店ID应提示');
});

test('功能三：商品／盒号目击记录', () => {
  const ok = baseValues('observation', {
    'store-id': 'store-sh-001',
    'store-name': '三月兽（百联ZX创趣场店）',
    'product-types': ['通行证/通行认证'],
    'box-nos': '52.0',
  });
  assert.equal(validate(ok).valid, true);

  const missing = validate(baseValues('observation', { 'store-id': 'store-sh-001' }));
  assert.ok(errorFields(missing).includes('product-types'));
  const noStore = validate(baseValues('observation', { 'product-types': ['官方周边'] }));
  assert.ok(errorFields(noStore).includes('store-id'));
  assert.ok(errorFields(noStore).includes('store-name'));
  // 目击不要求方舟相关度/地址/坐标/商场
  assert.ok(!errorFields(missing).includes('address'));
});

test('功能四：闭店反馈', () => {
  const ok = baseValues('closure-move', {
    'store-id': 'store-sh-001',
    'store-name': '三月兽（百联ZX创趣场店）',
    'feedback-type': '闭店',
  });
  assert.equal(validate(ok).valid, true);

  const noFeedback = validate({ ...ok, 'feedback-type': '' });
  assert.ok(errorFields(noFeedback).includes('feedback-type'));
  const badFeedback = validate({ ...ok, 'feedback-type': '拆除' });
  assert.ok(errorFields(badFeedback).includes('feedback-type'));
  const noStore = validate(baseValues('closure-move', { 'feedback-type': '闭店' }));
  assert.ok(errorFields(noStore).includes('store-id'));
  assert.ok(errorFields(noStore).includes('store-name'));
});

test('功能五：搬迁反馈（需新地址、新坐标成对与范围）', () => {
  const ok = baseValues('closure-move', {
    'store-id': 'store-sh-001',
    'feedback-type': '搬迁',
    'new-address': '上海市黄浦区新路 2 号',
    'new-mall': '新商场',
    'new-floor': '3F',
  });
  assert.equal(validate(ok).valid, true);

  const noAddress = validate({ ...ok, 'new-address': '' });
  assert.ok(errorFields(noAddress).includes('new-address'));
  const oneCoord = validate({ ...ok, 'new-latitude': '31.23' });
  assert.ok(errorFields(oneCoord).includes('new-longitude'));
  const range = validate({ ...ok, 'new-latitude': '31.23', 'new-longitude': '200' });
  assert.ok(errorFields(range).includes('new-longitude'));
  const bounds = validate({ ...ok, 'new-latitude': '39.9', 'new-longitude': '116.4' });
  assert.ok(errorFields(bounds).includes('new-latitude'), '新坐标应落在所选城市范围');
  const good = validate({ ...ok, 'new-latitude': '31.237', 'new-longitude': '121.483' });
  assert.equal(good.valid, true);
  // 闭店不要求新地址
  const closure = validate(baseValues('closure-move', { 'store-id': 'store-sh-001', 'feedback-type': '闭店' }));
  assert.equal(closure.valid, true);
});

test('日期、URL 与长度校验', () => {
  const ok = baseValues('new-store', {
    'store-name': '测试店',
    mall: '商场',
    address: '地址',
    'arknights-level': '有方舟谷',
    'product-types': ['其他'],
  });
  assert.ok(errorFields(validate({ ...ok, 'visited-at': '' })).includes('visited-at'));
  assert.ok(errorFields(validate({ ...ok, 'visited-at': '2026-02-30' })).includes('visited-at'), '非法日期');
  assert.ok(errorFields(validate({ ...ok, 'visited-at': '2026/12/01' })).includes('visited-at'));
  assert.ok(errorFields(validate({ ...ok, 'visited-at': '2026-12-31' })).includes('visited-at'), '不能晚于今天');
  assert.equal(validate({ ...ok, 'visited-at': TODAY }).valid, true);

  for (const bad of ['', 'ftp://example.com/a', 'javascript:alert(1)', 'example.com/a', 'https://exa mple.com']) {
    assert.ok(errorFields(validate({ ...ok, 'source-url': bad })).includes('source-url'), `应拒绝 URL: ${bad}`);
  }
  assert.ok(
    errorFields(validate({ ...ok, 'source-url': 'https://user:pass@example.com/a' })).includes('source-url'),
    '应拒绝带凭据的 URL'
  );
  assert.ok(errorFields(validate({ ...ok, 'source-type': '' })).includes('source-type'));
  assert.ok(errorFields(validate({ ...ok, 'source-type': '微博' })).includes('source-type'));
  assert.ok(errorFields(validate({ ...ok, notes: 'x'.repeat(1001) })).includes('notes'));
  assert.ok(errorFields(validate({ ...ok, 'store-name': 'x'.repeat(81) })).includes('store-name'));
});

test('隐私：必须手动勾选、不自动预填、敏感信息拦截', () => {
  const ok = baseValues('new-store', {
    'store-name': '测试店',
    mall: '商场',
    address: '地址',
    'arknights-level': '有方舟谷',
    'product-types': ['其他'],
  });
  const unchecked = validate({ ...ok, privacy: false });
  assert.ok(errorFields(unchecked).includes('privacy'));
  assert.equal(A.buildMarkdown({ ...ok, privacy: false }).includes('- [ ] ' + A.PRIVACY_LABEL), true);
  assert.equal(A.buildMarkdown({ ...ok, privacy: true }).includes('- [X] ' + A.PRIVACY_LABEL), true);

  const url = A.buildGitHubUrl({ ...ok, privacy: true }, validate(ok), { cities: CITIES });
  assert.ok(!url.url.includes('privacy'), 'GitHub 预填链接不得包含隐私字段');
  assert.ok(!url.url.includes('product-types'), 'GitHub 预填链接不得预填多选商品类型');
  assert.ok(url.omitted.some((x) => x.includes('隐私')), '应告知隐私确认需手动勾选');
  assert.ok(url.omitted.some((x) => x.includes('商品类型')), '应告知商品类型不支持预填');

  for (const [field, text] of [
    ['notes', '联系我 13812345678'],
    ['notes', '邮箱 test@example.com'],
    ['notes', '微信号：abc_12345'],
    ['notes', 'wxid_abcdef123456'],
    ['notes', 'openid=oABCDEFGHIJKLMNOPQRSTUVWXYZ12'],
    ['address', '身份证 110101199001011234'],
    ['notes', 'QQ：123456789'],
  ]) {
    const r = validate({ ...ok, [field]: text });
    assert.ok(errorFields(r).includes(field), `${field} 应拦截隐私：${text}`);
  }
  // 邮箱在来源链接中也不允许
  const mailUrl = validate({ ...ok, 'source-url': 'https://example.com/?mail=a@b.com' });
  assert.ok(errorFields(mailUrl).includes('source-url'));
  // 干净文本不误报
  assert.equal(validate({ ...ok, notes: '2026-12 到店看到 52.0 盒号，人不多。' }).valid, true);
});

test('预填与特殊字符：预填链接只含合法字段、特殊字符正确编码、Markdown 可读', () => {
  const values = baseValues('observation', {
    'store-id': 'store-sh-001',
    'store-name': 'A&B "测试" <店> \'引号\'',
    'product-types': ['官方周边', '其他'],
    'box-nos': '52.0,56.0',
    notes: '第一行\n第二行 & <b>粗体</b> "quoted"',
  });
  const r = validate(values);
  assert.equal(r.valid, true, JSON.stringify(r.errors));
  const info = A.buildGitHubUrl(values, r, { cities: CITIES });
  assert.ok(info.url.startsWith(A.REPO_ISSUES_NEW + '?'));
  const parsed = new URL(info.url);
  assert.equal(parsed.searchParams.get('template'), 'observation.yml');
  assert.equal(parsed.searchParams.get('city'), '上海');
  assert.equal(parsed.searchParams.get('store-id'), 'store-sh-001');
  assert.equal(parsed.searchParams.get('store-name'), 'A&B "测试" <店> \'引号\'');
  assert.equal(parsed.searchParams.get('notes'), '第一行\n第二行 & <b>粗体</b> "quoted"');
  assert.equal(parsed.searchParams.get('source-url'), 'https://example.com/note?id=1&a=2');
  assert.equal(parsed.searchParams.get('visited-at'), '2026-12-01');
  assert.equal(parsed.searchParams.get('product-types'), null);
  assert.equal(parsed.searchParams.get('privacy'), null);
  assert.equal(info.truncated, false);

  // 模板映射：五功能对应四张模板
  assert.equal(new URL(A.buildGitHubUrl(baseValues('update-store', { 'store-id': 'store-sh-001', floor: '2F' }), { errors: [] }, { cities: CITIES }).url).searchParams.get('template'), 'update-store.yml');
  assert.equal(new URL(A.buildGitHubUrl(baseValues('new-store'), { errors: [] }, { cities: CITIES }).url).searchParams.get('template'), 'new-store.yml');
  assert.equal(new URL(A.buildGitHubUrl(baseValues('closure-move'), { errors: [] }, { cities: CITIES }).url).searchParams.get('template'), 'closure-move.yml');

  // 有错误字段时不预填该字段
  const withError = A.buildGitHubUrl(values, { errors: [{ field: 'source-url', message: 'bad' }] }, { cities: CITIES });
  assert.equal(new URL(withError.url).searchParams.get('source-url'), null);
  assert.ok(withError.omitted.includes('公开来源链接'));

  // Markdown 字段标题与模板一致，包含多选勾选状态与隐私未勾选
  const md = A.buildMarkdown({ ...values, privacy: false }, null, { cities: CITIES });
  assert.match(md, /^### 城市\n\n上海$/m);
  assert.match(md, /^### 关联门店ID（可选）\n\nstore-sh-001$/m);
  assert.match(md, /^### 商品类型\n\n- \[ \] 通行证\/通行认证\n- \[X\] 官方周边\n- \[ \] 盲抽\/盲盒\n- \[ \] 中古\n- \[X\] 其他$/m);
  assert.match(md, /^### 补充说明（可选）\n\n第一行\n第二行 & <b>粗体<\/b> "quoted"$/m);
  assert.match(md, /^### 隐私确认\n\n- \[ \] /m);
  // 未传城市列表时城市字段仅回显值，不依赖内置名单
  const mdNoCities = A.buildMarkdown({ ...values, privacy: false });
  assert.match(mdNoCities, /^### 城市\n\nshanghai$/m);
  const rows = A.buildPreviewRows(values, null, { cities: CITIES });
  assert.ok(rows.some((row) => row.field === 'city' && row.value === '上海'));
  assert.ok(rows.some((row) => row.field === 'notes' && row.value.includes('<b>')));
});

test('长 URL 与超长内容：拒绝超限 URL，超长链接回退为最小预填并告知复制 Markdown', () => {
  const ok = baseValues('new-store', {
    'store-name': '测试店',
    mall: '商场',
    address: '地址',
    'arknights-level': '有方舟谷',
    'product-types': ['其他'],
  });
  const longUrl = 'https://example.com/' + 'a'.repeat(500);
  assert.equal(longUrl.length, 520);
  const tooLong = validate({ ...ok, 'source-url': longUrl });
  assert.ok(errorFields(tooLong).includes('source-url'));
  assert.ok(tooLong.fallbacks.some((x) => x.includes('500')), '应告知 URL 超长回退');

  const maxUrl = 'https://example.com/' + 'a'.repeat(480);
  assert.equal(maxUrl.length, 500);
  const atLimit = validate({ ...ok, 'source-url': maxUrl });
  assert.equal(atLimit.valid, true, JSON.stringify(atLimit.errors));

  // 多个字段都很长，但都在各自限制内 -> 链接超长时回退最小链接
  const longValid = baseValues('new-store', {
    'store-name': '店'.repeat(80),
    mall: '商'.repeat(80),
    floor: '1F',
    address: '址'.repeat(200),
    'arknights-level': '有方舟谷',
    'product-types': ['其他'],
    'source-url': 'https://example.com/' + 'b'.repeat(480),
    notes: '说'.repeat(1000),
  });
  const r = validate(longValid);
  assert.equal(r.valid, true, JSON.stringify(r.errors));
  const info = A.buildGitHubUrl(longValid, r, { cities: CITIES });
  assert.equal(info.truncated, true);
  assert.ok(info.url.length <= A.MAX_URL_LENGTH);
  assert.equal(info.url, info.minimalUrl);
  const parsed = new URL(info.url);
  assert.equal(parsed.searchParams.get('template'), 'new-store.yml');
  assert.equal(parsed.searchParams.get('city'), '上海');
  assert.equal(parsed.searchParams.get('notes'), null);
  assert.ok(info.omitted.some((x) => x.includes('链接未预填')));
  // 回退时 Markdown 仍完整可用
  assert.ok(A.buildMarkdown(longValid).includes('说'.repeat(1000)));
});

test('隐藏字段残留不会误报（类型切换）', () => {
  // observation 不展示 mall/address/latitude 等字段，即使残留旧值也不参与校验/输出
  const values = baseValues('observation', {
    'store-id': 'store-sh-001',
    'product-types': ['其他'],
    mall: '',
    address: '',
    latitude: 'not-a-number',
    longitude: '999',
  });
  const r = validate(values);
  assert.equal(r.valid, true, JSON.stringify(r.errors));
  assert.ok(!errorFields(r).includes('latitude'));
  assert.ok(!errorFields(r).includes('longitude'));
  // 隐藏字段也不进入 Markdown
  assert.ok(!A.buildMarkdown(values).includes('纬度'));
  // 隐私扫描仍对当前类型可见的 notes 生效
  const withPrivacy = validate({ ...values, notes: '联系 13812345678' });
  assert.ok(errorFields(withPrivacy).includes('notes'));
});
