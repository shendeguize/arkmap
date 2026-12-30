import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML = fs.readFileSync(path.join(ROOT, 'review/index.html'), 'utf8');
const JS = fs.readFileSync(path.join(ROOT, 'review/guide.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'review/guide.css'), 'utf8');

test('首页静态约束：原生 defer 脚本顺序、样式与投稿契约链接', () => {
  const scripts = [...HTML.matchAll(/<script src="([^"]+)" defer><\/script>/g)].map((m) => m[1]);
  assert.deepEqual(scripts, ['./guide-data.js', './guide-map.js', './guide-trips.js', './guide.js']);
  assert.match(HTML, /<link rel="stylesheet" href="\.\/guide\.css" \/>/);
  assert.match(HTML, /<link rel="stylesheet" href="\.\/guide-map\.css" \/>/);
  assert.match(HTML, /<link rel="stylesheet" href="\.\/guide-trips\.css" \/>/);
  assert.match(HTML, /id="trips-root"/);
  assert.match(HTML, /href="\.\/contribute\.html\?type=new-store"/);
  const externalUrls = (HTML.match(/https?:\/\/[^"'\s]+/g) || []).filter(
    (u) => !u.startsWith('http://www.w3.org/2000/svg') && !u.startsWith('https://github.com/shendeguize/arkmap')
  );
  assert.deepEqual(externalUrls, [], '不得引入外部资源');
  assert.ok(!/innerHTML|insertAdjacentHTML|document\.write/.test(JS), '不得拼接 HTML');
  const jsUrls = (JS.match(/https?:\/\/[^'"\s]+/g) || []).filter(
    (u) => !u.startsWith('http://www.w3.org/2000/svg') && !u.startsWith('https://uri.amap.com/marker?position=')
  );
  assert.deepEqual(jsUrls, [], 'guide.js 不得内置外部地址');
  assert.ok(!/https?:\/\/|@import|url\(/.test(CSS), 'guide.css 不得引用外部资源');
});

test('首页契约：显式城市 load({city})、ArkMap 三参 update、trips 挂载与贡献链接', () => {
  assert.match(JS, /ArkData\.load\(\{ city: /, '必须使用 load({city})');
  assert.ok(!/ArkData\.load\(\)/.test(JS), '页面不得使用无参 load()');
  assert.match(JS, /ArkMap\.mount\(mapCanvas/);
  assert.match(JS, /\.update\(state\.filtered, state\.activeId, state\.cityMeta\)/);
  assert.match(JS, /ArkTrips\.mount\(/);
  assert.match(JS, /toggleFavorite\(/);
  assert.match(JS, /toggleStop\(/);
  assert.match(JS, /contributeUrl\('new-store'/);
  for (const type of ['update-store', 'observation', 'closure-move']) {
    assert.ok(JS.includes(`type: '${type}'`), `详情应提供 ${type} 投稿入口`);
  }
  assert.match(JS, /URLSearchParams/, '分享与 URL 状态使用 URLSearchParams');
  assert.match(JS, /history\.pushState|history\.replaceState/);
  assert.match(JS, /popstate/);
});

test('首页多城市/搜索/筛选/导览/空城市契约：关键控件存在且默认不常驻展开', () => {
  for (const id of [
    'f-city',
    'national-toggle',
    'national-panel',
    'filters-toggle',
    'more-filters',
    'f-level',
    'f-product',
    'f-fresh',
    'f-sort',
    'f-verified',
    'guide-toggle',
    'empty-contribute',
    'detail-fav',
    'detail-stop',
  ]) {
    assert.match(HTML, new RegExp(`id="${id}"`), `缺少控件 ${id}`);
  }
  assert.match(HTML, /id="more-filters"[^>]*hidden/);
  assert.match(HTML, /id="national-panel"[^>]*hidden/);
  assert.match(CSS, /grid-template-columns: 400px minmax\(0, 1fr\)/, '桌面保持左 400 搜索结果栏');
  assert.match(CSS, /@media \(max-width: 760px\)/, '手机列表/地图切换断点');
});

test('收藏/路线遮罩面板不被 header 裁剪：header 不建立 fixed 包含块', () => {
  // #trips-root 位于 .header-right 内；header 上的 backdrop-filter/filter/transform/perspective/contain
  // 会让 position: fixed 的 .trips-panel/.trips-backdrop 相对 header 定位并被裁剪。
  assert.match(HTML, /<div class="header-right">[\s\S]*?<div id="trips-root"/, 'trips 挂载点保持在紧凑导航内');
  const header = CSS.match(/\.g-header\s*\{[^}]*\}/);
  assert.ok(header, '缺少 .g-header 规则');
  assert.ok(!/backdrop-filter|filter\s*:|transform\s*:|perspective\s*:|contain\s*:/.test(header[0]), 'header 不得使用会建立 fixed 包含块的属性');
  const mount = CSS.match(/\.trips-mount\s*\{[^}]*\}/);
  assert.ok(mount, '缺少 .trips-mount 规则');
  assert.ok(!/backdrop-filter|filter\s*:|transform\s*:|perspective\s*:|contain\s*:/.test(mount[0]), 'trips 挂载容器不得建立 fixed 包含块');
});
