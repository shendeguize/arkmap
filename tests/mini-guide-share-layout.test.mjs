import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function mediaBlocks(css, query) {
  const blocks = [];
  const needle = '@media ' + query;
  let from = 0;
  for (;;) {
    const start = css.indexOf(needle, from);
    if (start < 0) break;
    const open = css.indexOf('{', start);
    let depth = 0;
    let close = -1;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          close = i;
          break;
        }
      }
    }
    assert.ok(close > open, '断点未闭合: ' + query);
    blocks.push(css.slice(open + 1, close));
    from = close + 1;
  }
  assert.ok(blocks.length > 0, '未找到断点 ' + query);
  return blocks.join('\n');
}

test('网页导览分享区：移动端范围与隐私合并为一条提示带，不重复范围', () => {
  const html = read('review/index.html');
  const css = read('review/guide.css');
  const js = read('review/guide.js');

  const barAt = html.indexOf('id="guide-share-bar"');
  const noteAt = html.indexOf('id="national-note"');
  assert.ok(barAt >= 0 && noteAt > barAt, 'national-note 应紧跟分享栏之后');
  const between = html.slice(barAt, noteAt);
  assert.doesNotMatch(between, /<section|<div[^>]*class="[^"]*list/, '分享栏与隐私提示之间不应插入其他区块');

  const mobile = mediaBlocks(css, '(max-width: 760px)');
  assert.match(mobile, /\.guide-share-bar\s*\{[^}]*padding:\s*6px\s+var\(--sp-3\)\s+4px/);
  assert.match(mobile, /\.guide-share-bar\s*\{[^}]*border-bottom:\s*0/);
  assert.match(
    mobile,
    /\.guide-share-bar:not\(\[hidden\]\)\s*\+\s*\.data-note\s*\{[^}]*margin:\s*0[^}]*padding:\s*0\s+var\(--sp-3\)\s+6px[^}]*border-bottom:\s*1px\s+solid\s+var\(--line\)/s,
    '可见分享栏后的隐私提示应去掉独立外边距/边框并与分享栏同宽',
  );

  assert.match(
    js,
    /nationalNote\.textContent\s*=\s*'楼层导览范围：分享不包含个人路线、收藏或定位'/,
    '隐私提示应保留范围前缀与隐私边界，但不再重复商场/城市名',
  );
  const noticeLine = js.split('\n').find((line) => line.includes('nationalNote.textContent ='));
  assert.ok(noticeLine);
  assert.doesNotMatch(noticeLine, /shareMall|cityName|此商场|本城/, '隐私提示不再重复范围主体');
  assert.match(js, /guideShareScope\.textContent = shareMall\s*\? '分享范围：此商场楼层导览（'/, '分享范围文案保持唯一来源');
  assert.match(js, /'分享范围：本城楼层导览（'/, '本城分享范围文案保持不变');
});

test('小程序导览分享卡片：标题/按钮同行、说明独占整行且按钮不占半屏', () => {
  const wxml = read('miniprogram/pages/nearby/nearby.wxml');
  const wxss = read('miniprogram/pages/nearby/nearby.wxss');

  const cardAt = wxml.indexOf('guide-share-card');
  assert.ok(cardAt >= 0, '应保留导览分享卡片');
  const headAt = wxml.indexOf('guide-share-head', cardAt);
  const copyAt = wxml.indexOf('guide-share-copy', cardAt);
  const endAt = wxml.indexOf('</view>\n    </view>', cardAt);
  assert.ok(headAt > cardAt, '分享卡片应包含 guide-share-head');
  assert.ok(copyAt > headAt, '说明区应位于标题/按钮行之后');
  if (endAt > 0) assert.ok(copyAt < endAt);

  const head = wxml.slice(headAt, copyAt);
  assert.match(head, /guide-share-title[^>]*>导览分享</);
  assert.match(head, /open-type="share"/);
  assert.match(head, /\{\{guideShareLabel\}\}/);

  const copy = wxml.slice(copyAt, copyAt + 320);
  assert.match(copy, /\{\{guideShareTitle\s*\?\s*guideShareTitle\s*:\s*'分享本城商场楼层导览'\}\}/);
  assert.match(copy, /分享范围仅含当前商场导览或本城导览/);

  const buttonRule = wxss.match(/\.guide-share-card button\.guide-share-btn\s*\{([^}]*)\}/);
  assert.ok(buttonRule, '应对分享按钮显式定宽');
  const decl = buttonRule[1];
  assert.match(decl, /width:\s*auto/, '必须覆盖微信 button 默认固定宽度');
  assert.match(decl, /max-width:\s*100%/);
  assert.match(decl, /min-width:\s*0/);
  assert.match(decl, /white-space:\s*nowrap/);
  assert.doesNotMatch(decl, /(?:^|;|\s)flex:\s*1\b|(?:^|;|\s)width:\s*100%|(?:^|;|\s)width:\s*\d+rpx/, '按钮不应撑满或固定占半屏');

  const headRule = wxss.match(/\.guide-share-head\s*\{([^}]*)\}/);
  assert.ok(headRule);
  assert.match(headRule[1], /display:\s*flex/);
  assert.match(headRule[1], /justify-content:\s*space-between/);

  const copyRule = wxss.match(/\.guide-share-copy\s*\{([^}]*)\}/);
  assert.ok(copyRule);
  assert.match(copyRule[1], /min-width:\s*0/);
  assert.doesNotMatch(copyRule[1], /flex:\s*1/, '说明区不再与按钮争抢同一行宽度');
});
