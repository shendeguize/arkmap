import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const [HTML, CSS, JS] = ['review/index.html', 'review/guide.css', 'review/guide.js'].map(read);

const mobileStart = CSS.indexOf('@media (max-width: 760px)');
const mobile = CSS.slice(mobileStart, CSS.indexOf('@media (max-width: 340px)', mobileStart));
const narrow = CSS.match(/@media \(max-width: 340px\)\s*\{[\s\S]*?\n\}/);
const baseInput = CSS.match(/\.search-field input\s*\{[^}]*\}/);
const baseToggle = CSS.match(/\.view-toggle\s*\{[^}]*\}/);
const forcedStart = CSS.indexOf('@media (forced-colors: active)');
const forced = forcedStart > -1 ? CSS.slice(forcedStart) : '';

const hexToRgb = (hex) => {
  const h = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
};
const luminance = (rgb) =>
  rgb
    .map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    })
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => {
  const la = luminance(hexToRgb(a));
  const lb = luminance(hexToRgb(b));
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

test('320 宽搜索占位：移动端占位显示时释放清空按钮右侧预留', () => {
  assert.ok(mobileStart > -1, '缺少移动端断点');
  assert.match(mobile, /\.search-field input:placeholder-shown\s*\{[^}]*padding-right:\s*10px/, '占位显示时右侧 padding 应收紧到 10px');
  assert.match(baseInput?.[0] || '', /padding:\s*0 36px 0 34px/, '输入框非占位状态保留清空按钮空间');
  assert.match(HTML, /id="q"[\s\S]*?placeholder="店名、商场或盒号"/, '搜索提示文案保持不变');
  assert.match(HTML, /<label class="sr-only" for="q">搜索店名、商场或盒号<\/label>/, '完整标签语义保留');
});

test('≤340px 紧凑规则：收缩搜索行间距与视图按钮内边距，保留桌面布局', () => {
  assert.ok(narrow, '缺少 @media (max-width: 340px)');
  const block = narrow[0];
  assert.match(block, /\.search-row\s*\{[^}]*gap:\s*6px/);
  assert.match(block, /\.view-btn\s*\{[^}]*padding:\s*0 4px/);
  assert.match(block, /\.search-field input\s*\{[^}]*padding-left:\s*32px/);
  assert.ok(!/@media \(max-width: 340px\)[\s\S]*?\.view-toggle\s*\{[^}]*display:\s*none/.test(CSS), '窄屏仍保留视图切换');
  assert.match(CSS, /grid-template-columns: 400px minmax\(0, 1fr\)/, '桌面布局不变');
});

test('占位文字对比度 >= 4.5 且不全局修改 --muted', () => {
  const placeholder = CSS.match(/\.search-field input::placeholder\s*\{[^}]*\}/);
  assert.ok(placeholder, '缺少占位色规则');
  const color = placeholder[0].match(/color:\s*(#[0-9a-fA-F]{6})/);
  assert.ok(color, '占位色应为明确色值');
  assert.match(CSS, /--muted:\s*#6b7d81/, '不得全局修改 --muted');
  assert.ok(contrast(color[1], '#ffffff') >= 4.5, `占位与白底对比度不足: ${contrast(color[1], '#ffffff')}`);
  assert.ok(contrast(color[1], '#f7f6f0') >= 4.5, `占位与输入框底色对比度不足: ${contrast(color[1], '#f7f6f0')}`);
});

test('移动端非空输入为清空按钮预留 44px，占位态保持 10px', () => {
  assert.match(mobile, /\.search-field input:not\(:placeholder-shown\)\s*\{[^}]*padding-right:\s*44px/, '非空输入应预留清空按钮空间');
  assert.match(mobile, /\.search-field input:placeholder-shown\s*\{[^}]*padding-right:\s*10px/, '占位态保持紧凑');
  assert.match(CSS, /\.clear-btn\s*\{[^}]*right:\s*4px;[^}]*width:\s*32px;/);
  assert.match(mobile, /\.clear-btn\s*\{[^}]*width:\s*36px;[^}]*height:\s*36px/);
});

test('视图切换不裁剪焦点环，选中/未选中焦点样式均可见', () => {
  assert.ok(baseToggle, '缺少基础 .view-toggle 规则');
  assert.ok(!/overflow:\s*hidden/.test(baseToggle[0]), '.view-toggle 不得再裁剪内部焦点环');
  assert.match(CSS, /\.view-btn:first-child\s*\{[^}]*border-radius:\s*var\(--radius\) 0 0 var\(--radius\)/);
  assert.match(CSS, /\.view-btn:last-child\s*\{[^}]*border-radius:\s*0 var\(--radius\) var\(--radius\) 0/);
  assert.match(CSS, /\.view-btn:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--teal\);[^}]*outline-offset:\s*-3px/, '未选中焦点环应为内嵌 teal 描边');
  assert.match(CSS, /\.view-btn\.active:focus-visible\s*\{[^}]*outline-color:\s*#fff/, '选中态焦点环应有对比色');
  assert.match(CSS, /\.search-field input:focus-visible\s*\{[^}]*box-shadow:[^;]*var\(--teal\)/, '输入框键盘焦点环保持可见');
});

test('强制色模式沿用系统颜色且两按钮焦点可区分', () => {
  assert.ok(forced, '缺少 forced-colors 规则');
  assert.match(forced, /\.view-toggle\s*\{[^}]*border-color:\s*ButtonText;[^}]*background:\s*ButtonFace;[^}]*box-shadow:\s*inset 0 0 0 1px ButtonText;[^}]*forced-color-adjust:\s*none/);
  assert.match(forced, /\.view-btn\s*\{[^}]*color:\s*ButtonText/);
  assert.match(forced, /\.view-btn\.active\s*\{[^}]*background:\s*Highlight;[^}]*color:\s*HighlightText/);
  assert.match(forced, /\.view-btn:focus-visible\s*\{[^}]*outline:\s*2px solid Highlight;[^}]*outline-offset:\s*-3px/);
  assert.match(forced, /\.view-btn\.active:focus-visible\s*\{[^}]*outline:\s*2px solid HighlightText;[^}]*box-shadow:\s*inset 0 0 0 2px HighlightText/);
  assert.match(forced, /\.search-field input:focus-visible,\s*\.clear-btn:focus-visible\s*\{[^}]*outline:\s*2px solid Highlight/);
});

test('移动端视图切换：44px 触控高度与内部分隔线由内阴影保留', () => {
  assert.match(baseToggle?.[0] || '', /border:\s*1px solid var\(--line-strong\)/, '桌面/基础外边框保留');
  assert.match(mobile, /\.view-toggle\s*\{[^}]*border:\s*0;[^}]*box-shadow:\s*inset 0 0 0 1px var\(--line-strong\)/);
  assert.match(mobile, /\.view-btn\s*\{[^}]*padding:\s*0 8px/);
  assert.match(CSS, /\.view-btn \+ \.view-btn\s*\{[^}]*border-left:\s*1px solid var\(--line-strong\)/, '按钮间分隔线保留');
  assert.match(mobile, /\.search-field input\s*\{[^}]*height:\s*44px;[^}]*font-size:\s*16px/);
});

test('搜索/全国/清空/视图交互逻辑未改且无内联 HTML 注入', () => {
  assert.match(HTML, /id="national-toggle"[\s\S]*?aria-pressed="false"/);
  assert.match(HTML, /id="clear-q"[^>]*aria-label="清除搜索"/);
  assert.match(HTML, /id="view-list"[^>]*aria-pressed="true"[\s\S]*?id="view-map"[^>]*aria-pressed="false"/);
  assert.match(JS, /clearBtn\.addEventListener\('click'/);
  assert.match(JS, /qInput\.focus\(\)/);
  assert.match(JS, /setNationalActive|nationalToggle\.addEventListener\('click'/);
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(JS), '不得拼接 HTML');
});
