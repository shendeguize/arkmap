import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const privacyHtml = read('review/privacy.html');
const termsHtml = read('review/terms.html');
const docsPrivacy = read('docs/privacy.md');
const wechat = read('docs/wechat-registration.md');

test('对外隐私页：统一“谷店页”标签，保留无定位/无距离排序的否定式说明', () => {
  assert.match(privacyHtml, /谷店页按手动选择的城市展示门店与地图标记/);
  assert.doesNotMatch(privacyHtml, /附近页/, '公开隐私页不应再使用旧“附近页”称呼');
  assert.match(privacyHtml, /不读取你的当前位置/);
  assert.match(privacyHtml, /不申请定位权限/);
  assert.match(privacyHtml, /也不提供自动定位、距离排序或地图选点/);
  assert.match(privacyHtml, /交由微信提供的地图能力打开/);
  assert.match(privacyHtml, /不读取你的当前位置/);
  for (const forbidden of [
    /最多保留 7 天/,
    /自动清理/,
    /wx\.getLocation|wx\.chooseLocation/,
    /Token|密钥|环境变量|云函数/,
  ]) {
    assert.doesNotMatch(privacyHtml, forbidden, `公开隐私页不应出现：${forbidden}`);
  }
});

test('对外用户协议：移除距离排序，导航仅描述为微信地图能力且不读取当前位置', () => {
  assert.doesNotMatch(termsHtml, /距离排序/, '用户协议不应再声明已移除的距离排序功能');
  assert.match(termsHtml, /查询、搜索和地图导航跳转/);
  assert.doesNotMatch(termsHtml, /微信地图\/定位能力/);
  assert.match(termsHtml, /使用微信地图能力提供导航（不读取用户当前位置）/);
  assert.match(termsHtml, /与鹰角网络 \/ 明日方舟官方无关/);
  assert.match(termsHtml, /公开的 GitHub Issue/);
});

test('微信注册指引：标签与页面路径、无定位说明、投稿公开范围与保留期限一致', () => {
  assert.match(wechat, /底部“谷店”标签（`\/pages\/nearby\/nearby`）/);
  assert.match(wechat, /谷店页：底部“谷店”标签/);
  assert.match(wechat, /谷店页点击门店进入详情/);
  assert.match(wechat, /谷店\/地图、搜索、门店详情、投稿、来源、关于/);
  assert.doesNotMatch(wechat, /附近页/);
  assert.doesNotMatch(wechat, /底部“附近”标签/);
  assert.match(wechat, /不提供距离排序，谷店页按手动选择的城市展示门店/);
  assert.match(wechat, /不读取当前位置，不提供自动定位、距离排序或地图选点/);
  assert.match(wechat, /直接进入公开的 GitHub Issue/);
  assert.match(wechat, /不保存原始账号标识/);
  assert.match(wechat, /索引与实际过期清理尚未验证/);
  assert.match(wechat, /不得承诺.*自动清理/);
});

test('内部隐私文档：谷店页命名统一，保留否定式定位/距离说明与隐私流程', () => {
  assert.match(docsPrivacy, /谷店页不读取当前位置/);
  assert.match(docsPrivacy, /谷店页按手动选择的城市展示门店列表与地图标记/);
  assert.doesNotMatch(docsPrivacy, /附近页/);
  assert.match(docsPrivacy, /不提供“使用我的位置\/重新定位\/取消定位”、距离计算或距离排序/);
  assert.match(docsPrivacy, /不读取、不保存用户当前位置，不提供自动定位、距离排序或地图选点/);
  assert.match(docsPrivacy, /不开放图片上传/);
  assert.match(docsPrivacy, /直接进入公开的 GitHub Issue/);
  assert.match(docsPrivacy, /加盐哈希/);
  assert.match(docsPrivacy, /每日上限 5 次/);
  assert.match(docsPrivacy, /不得承诺“最多保留 7 天”/);
  assert.match(docsPrivacy, /导航交由微信地图能力/);
  assert.match(docsPrivacy, /不申请 `getLocation` \/ `chooseLocation` 接口权限/);
});
