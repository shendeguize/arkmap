import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const [GUIDE_JS, HTML, CSS] = ['review/guide.js', 'review/index.html', 'review/guide.css'].map(read);

test('全国移动端紧凑排布：隐藏禁用本城选择器、保留有目击入口与盒号目录', () => {
  assert.match(CSS, /\.app\.national-mode \.filters:not\(\.more-filters\) \.select-wrap\s*\{[^}]*display:\s*none/);
  assert.ok(!/\.app\.national-mode \.filters\s*\{[^}]*display:\s*none/.test(CSS), '不得整行隐藏筛选，有目击入口必须保留');
  assert.match(HTML, /id="f-obs"/);
  assert.match(HTML, /id="f-sort"/);
  assert.ok(!/\.app\.national-mode \.more-filters[^{]*\{[^}]*display:\s*none/.test(CSS), '更多筛选/排序不得隐藏');
  assert.match(HTML, /id="box-catalog-toggle"[\s\S]*?aria-controls="box-catalog-panel"/);
  assert.match(HTML, /id="national-panel"[\s\S]*?class="national-panel-head"[\s\S]*?id="national-city-row"[\s\S]*?id="national-status"/);
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(GUIDE_JS));
});

test('全国模式只显示一条合并提示，包含切回恢复与非实时库存说明', () => {
  assert.match(GUIDE_JS, /appEl\.classList\.toggle\('national-mode', nat\)/);
  assert.match(GUIDE_JS, /本城专用，切回恢复；非实时库存。/);
  assert.match(GUIDE_JS, /nationalNote\.hidden = true;[\s\S]*?return;/, '全国模式不再重复显示 national-note 告警');
  assert.match(HTML, /id="national-scope-note"[^>]*role="status"[^>]*hidden/);
  const mobile = CSS.slice(CSS.indexOf('@media (max-width: 760px)', CSS.indexOf('@media (max-width: 760px)') + 1));
  assert.match(mobile, /\.app\.national-mode \.national-scope-note/);
  assert.match(CSS, /@media \(max-width: 760px\)/);
});
