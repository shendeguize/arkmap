# 每周门店证据复核（只读）

目标：每周固定产出只读的“门店证据复核周报”（JSON + Markdown），供人工逐店核对；不写仓库数据、不建 Issue/评论、不改审核状态、不自动上图、不自动撤店或发布。

## 文件

- `.github/workflows/weekly-store-review.yml`：每周一北京时间 09:00（`cron: "0 1 * * 1"`，UTC）定时运行，并支持 `workflow_dispatch`（`mode=online|offline`）。只读权限 `contents: read`、`persist-credentials: false`、`timeout-minutes: 10`，并发组不取消在途任务。运行前检查唯一城市契约 `data/cities.json` 存在并执行 `node --test tests/weekly-*.test.mjs`；结果写入 Job Summary 并上传 artifact（保留 14 天）。
- `scripts/weekly-store-review.mjs`：只读 CLI；输出 JSON 报告与 Markdown 摘要，默认离线，仅显式 `--online` 访问固定白名单。
- `scripts/lib/weekly-cities.mjs`：唯一城市契约读取与校验（只读 `data/cities.json`，无第二套内置城市表）。
- `scripts/lib/weekly-review.mjs`：读取 `data/stores/*.json` 做证据缺失、过期、闭店/搬迁关键词、城市边界等分类。
- `scripts/lib/weekly-fetch.mjs`：固定白名单、robots、限速与受限抓取。
- `scripts/lib/weekly-html.mjs`：受限 HTML 文本提取（只返回链接、标题/关键词，不保存正文）。
- `scripts/lib/weekly-online.mjs`：白名单只读核对与 Markdown 在线段渲染。
- `scripts/lib/weekly-report.mjs`：报告与摘要渲染、安全写文件。
- `tests/weekly-store-review.test.mjs`、`tests/weekly-online.test.mjs`：离线与安全模拟网络测试。

## 唯一城市配置

- 唯一来源：`data/cities.json`（数组；字段 `{ id, name, prefix, bounds: [west, south, east, north], target }`）。同一份文件同时供 Issue Forms（4 张模板下拉）与周报使用，避免第二套城市配置漂移。
- 缺失、无法解析或校验不通过时：周报显式记录 `city_contract.source=missing|invalid` 与安全错误，不内置回退列表；由人工修复 `data/cities.json`。

## 在线核对白名单（固定 HTTPS host/path）

| 规则 | 固定入口 | 允许路径 | 说明 |
| --- | --- | --- | --- |
| `animate-shop` | `https://www.animate.co.jp/zh-sc/shop/` | 仅 `/zh-sc/shop/` 与固定 8 个大陆分店页 | Animate 官方简体中文门店目录与已收录中国大陆分店（上海/五角场/北京/广州/广州 Gratte/成都/杭州/厦门）；不含日本本土与香港分店，不从目录页动态扩散链接 |
| `fanfan-offline-stores` | `https://www.fanfannet.com/portal/offline_stores/index/id/11.html` | 仅该固定单页 | 翻翻动漫（三月兽）官网线下门店目录，整页核对，不抓其他站内页 |
| `sanrio-cn-stores` | `https://www.sanrio.com.cn/store.html` | 仅该固定单页 | 三丽鸥中国官网线下门店目录，整页核对，不抓其他站内页 |
| `yuewen-haowu-stores` | `https://www.yuewen.com/ip/surrounding` | 仅该固定单页（`/ip/surrounding`） | 阅文好物官网 STORE 线下门店目录，整页核对，不抓其他站内页；与已收录 4 家阅文好物门店来源 URL 精确关联 |

Animate 固定分店名单（`MAINLAND_ANIMATE_BRANCH_PATHS`）严格来源于官方简体中文目录与地区列表页（2026-12-30 核对），只取本项目城市契约内的大陆分店；`/zh-sc/shop/` 之外的日本本土路径（如 `/shop/umeda/`、`/shop/lachic_fukuokatenjin/`）、香港分店（`/zh-sc/shop/hongkong/`）、搜索/新闻路径一律拒绝。

安全边界（代码硬限）：

- 仅 `https`；拒绝凭据、非标准端口、查询串/片段、百分号编码、路径穿越、IP 字面量、私网/本地域名。
- 自动抓取平台黑名单：小红书、微信、微博、B 站等；不作为白名单候选。
- 跳转逐跳手工处理并重新校验，且不得跨规则/换主机；默认最多 2 次跳转。
- `robots.txt` 按 `arkmap-weekly-review` / `*` 解析（最长匹配、同长 Allow 优先）；robots 不可用/5xx/403/重定向/明确 Disallow 时保守不抓取、标“待查”；404/410 视为无 robots 限制（2026-12-30 实测 `www.yuewen.com/robots.txt` 返回 404）。
- 串行限速（默认最少间隔 1500ms）、单次超时 8s、单页上限 512KB、请求总数上限 16、分店页上限 5；仅文本页面，拒绝图片/二进制。
- CLI 不接受任何 URL 参数；可疑参数（控制字符、超长、未知参数、越界数字）直接拒绝；输出路径不得落在 `data/` 或 `.git/`。

## 结果处理原则

- 目标口径复用唯一 `scripts/lib/store-coverage.mjs` 分析，不重复实现规则：**源库总数**（`stores_in_contract`，含待核/闭店等）≠ **可见数**（`visible_stores`，地图可见口径）≠ **合格数**（`eligible_stores`，计入目标）。**待核数**为 `questionable`（`pending_stores`）；**目标缺口**（`target_gap_total`）只按合格门店核算（`max(0, target - eligible)`），不能用源库数或可见数冒充达标数。
- 真实仓库（2026-12-30 离线实跑）：源库 56 家、可见 38 家、合格 38 家、待核 18 家、目标合计 540 / 缺口 502；来源为 `coverage_source=store-coverage`。
- 报告即使列出源库全部记录，也不把未核算（待核/闭店/过期/缺证等）门店计入目标；JSON 同时保留 `total`（源库）与 `visible`/`eligible`/`pending`/`target_gap`（达标口径）字段。
- 在线结果只给出“已核对/待查”、页面标题与闭店/搬迁关键词命中，不输出页面正文或上下文。
- 命中闭店/搬迁关键词的页面在 JSON 中附 `review_note`，Markdown 摘要单列“闭店/搬迁关键词命中复核说明”，仅提示人工打开官方公告核对原文与适用范围，不自动认定闭店/搬迁。
- 在线条目区分 `page_role`：`directory` 为品牌/批量目录页（不做单店关联）；`branch` 为单店分店页。单店分店页仅当已收录门店的公开来源 URL 与白名单页面完全一致时输出 `linked_store_ids` 与 `association_note`（提示人工核查）；未匹配时输出“未与已收录门店来源 URL 匹配，不自动关联”，不推断、不捏造门店关联。真实仓库现有门店均无 Animate 官方来源 URL，因此当前不会自动关联任何门店。
- Animate 目录页中的导航/功能路径（如 `/shop/search/`、`/zh-sc/shop/search/` 等，见 `NON_BRANCH_SLUGS`）不视为分店页，不抓取、不占请求预算；`extractBranchLinks` 只提取与目录页同语言范围的分店链接。
- 抓取失败、超时、无权访问（403/401）、来源消失（404/410）、robots 拒绝或不可用：一律标为“待查”，并附“不自动撤店/下架/发布，请人工核对”提示；不自动撤店、不自动改数据、不发布。
- 闭店/搬迁关键词仅提示人工确认，不自动判定闭店。
- 方舟相关度未知保持 `unknown`；不推断同品牌分店商品、楼层、坐标或营业信息。
- 单一强证据：现行官方品牌/商场分店目录可证实具体营业门店；否则至少两个独立可靠来源。该口径由人工审核使用，本工具不自动入库。

## 本地使用

```bash
# 离线（默认，不联网）
node scripts/weekly-store-review.mjs --today 2026-12-30 --json \
  --output /tmp/arkmap-weekly-report.json \
  --summary-output /tmp/arkmap-weekly-summary.md

# 在线（仅固定白名单；本地默认不会开启）
node scripts/weekly-store-review.mjs --online --json \
  --output /tmp/arkmap-weekly-report.json \
  --summary-output /tmp/arkmap-weekly-summary.md
```

测试（在独立临时副本中运行，避免在仓库工作树生成产物）：

```bash
tmp=$(mktemp -d)
git clone --no-hardlinks . "$tmp/arkmap"
# 将相关文件覆盖到副本后：
(cd "$tmp/arkmap" && node --test tests/weekly-*.test.mjs)
```

## 真实能力与限制

- 离线：已在本仓库 `data/`（56 家上海门店、20 城契约）上实跑通过；不触网。
- 在线：仅对上述 4 个官方公开目录（Animate 仅简体中文大陆分店；阅文好物仅固定单页）做只读核对；已用合成 fixture 覆盖正常、robots 拒绝/不可用、跳转越界/跨规则、超时、403/410、响应过大/二进制、请求预算、日文/中文分店链接混合入口、目录/单店区分与单店关联提示等场景。
- 不覆盖：小红书/微博/微信等禁止自动抓取平台；不推断分店商品、楼层、坐标或实地营业状态；页面结构变化时仅退化为“待查”并提示人工核对。
