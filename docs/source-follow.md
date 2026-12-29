# 公开来源增量跟进（离线可运行）

目标：上一轮来源跟进任务超时后，先建立最小可用的本地增量导入与去重闭环，
再以只读工作流承载后续 dry-run；不联网抓取、不自动发布、不提交、不推送。

## 文件

- `scripts/research/source-follow.mjs`：候选校验、受信来源白名单、隐私扫描、去重与可选 `--apply` 导入。
- `scripts/research/follow-inbox/`：本地候选 JSON 收件箱（默认空，`README.md` 说明格式）。
- `.github/workflows/source-follow.yml`：按 `cron: "30 */6 * * *"` 每 6 小时一次（每日 4 次；计划时刻为北京时间 08:30/14:30/20:30/次日 02:30，对应 00:30/06:30/12:30/18:30 UTC，计划时刻不等于实际运行时刻，以 Actions 调度与运行记录为准）/ 手动触发的只读 dry-run。
- `tests/source-follow.test.mjs`：离线测试，仅在 `mktemp` 临时副本中写入。

## 工作流权限与安全边界

- `permissions: { contents: read }`（顶层与 job 均只读）；`persist-credentials: false`。
- 无 `secrets` / `GITHUB_TOKEN`，无 `git commit/push`，无 `gh` 写入、无 Issue/PR、无自动发布或 Pages 派发。
- 仅执行 `node scripts/research/source-follow.mjs --input scripts/research/follow-inbox --dry-run`，不写 `data/`。
- `timeout-minutes: 5`，并发组 `source-follow` 不取消进行中任务。
- 无 `pull_request` / `pull_request_target` 触发。

## 本地使用

```bash
# 默认 dry-run：只校验、去重并打印 JSON 报告
node scripts/research/source-follow.mjs --input scripts/research/follow-inbox --dry-run

# 显式写入（仅追加 data/observations/ 的 community-reported 记录，不触碰门店/盒号）
node scripts/research/source-follow.mjs --input scripts/research/follow-inbox --apply --report /tmp/source-follow-report.json
```

测试（必须在独立临时副本运行，避免在原目录产生写入）：

```bash
tmp=$(mktemp -d)
cp -R . "$tmp/arkmap"
(cd "$tmp/arkmap" && node --test tests/source-follow.test.mjs)
```

## 候选格式

```json
{
  "candidates": [
    {
      "store_id": "store-sh-001",
      "product_types": ["official_goods"],
      "box_ids": [],
      "observed_at": "2026-12-26",
      "source": {
        "type": "news_article",
        "title": "公开来源标题",
        "url": "https://www.thepaper.cn/newsDetail_forward_...",
        "author": "公开作者",
        "published_at": "2026-12-26",
        "note": "仅结构化事实与链接"
      },
      "notes": "可选补充"
    }
  ]
}
```

- 门店可用 `store_id`，或 `store_name`（+可选 `city`）且必须唯一匹配。
- 盒号可用 `box_ids`（目录内 ID）或 `box_nos`（如 `"52"` / `"52.0"`，必须在目录内）。
- 拒绝：非 `https`、带凭据或非标准端口、非受信域名、手机号/身份证/OpenID/邮箱等隐私内容、
  非法或未来日期、未知门店/盒号、非法类型、超长字段。
- 受信域名白名单在 `scripts/research/source-follow.mjs` 的 `TRUSTED_HOSTS` /
  `TRUSTED_HOST_SUFFIXES` 中维护，仅包含现有数据已使用的公开平台；新增需代码审查。

## 去重规则

- URL 规范化（小写主机、去 `#`、去 `utm_*`/`spm`/`wfr` 等追踪参数、排序查询参数、去尾斜杠）后：
  与现有 `data/` 中门店/盒号/目击来源链接重复则跳过；批内重复 URL 也跳过。
- 组合键 `store_id|observed_at|box_ids|product_types` 与现有目击或批内候选重复则跳过。
- 导入记录固定 `verification: "community-reported"`，按现有 Go 新鲜度阈值（≤1/7/30 天）写入 `freshness`；
  不修改门店核验日期、不提升门店可见性、不写盒号目录，仍需现有审核流程人工确认。

## 已知限制与风险

- 离线导入（`source-follow.mjs`）本身不联网；自动发现由 `follow.mjs` 仅访问硬编码可信端点或现有门店来源 URL，其余候选仍需人工以 JSON 放入收件箱。
- `--apply` 在本地写入后仍需运行 `npm run check` / `npm run build` 并人工审核，未接入自动发布。
- 白名单为静态域名集合，不校验页面内容真实性；来源内容真伪仍需人工核对。
- 工作流尚未在远端启用或演练（仅本地静态护栏测试）。

## 自动发现（follow.mjs）

在离线导入之上，`scripts/research/follow.mjs` 提供只读自动发现：

- **硬编码可信端点**：仅 `OFFICIAL_ENDPOINTS` 中列出的公开端点（当前为明日方舟官网情报中心
  `https://ak.hypergryph.com/news`，公开页面，实测无可用 RSS：常见 RSS 路径 404/307，
  `robots.txt` 404）；CLI 不接受任意 URL，禁止重定向（`redirect: "manual"`，3xx 直接拒绝）、
  仅接受 200、8 秒超时、1 MB 响应上限、串行请求、最小请求间隔 1500ms。
- **现有门店来源变化跟踪**：对 `data/stores` 中已收录且通过受信域名白名单校验的来源 URL
  计算内容哈希，按最近检查时间轮转，每次最多 `--max-store-urls`（默认 20）个；输出
  `new` / `unchanged` / `changed` 状态，不保存正文。
- **关键词与链接去重**：解析官网页面内嵌 `LATEST.list`，按关键词（通行认证/线下/快闪/
  联动/门店/预售/复刻）筛选；另以带上下文别名补充“通行证+盒号”（如 44.0/54.0）
  及“再贩/再版”与明日方舟/通行认证/周边/盲盒/亚克力等上下文，周边/盲盒/亚克力/谷子/谷店
  仅在带明日方舟上下文或未出现其他 IP（原神、王者荣耀等）时命中，避免交通通行证、
  其他 IP 周边或通行证、无关图书再版等泛匹配；“复刻”结合标题/brief 的抓取字段区分
  纯游戏内活动复刻（如制作组通讯、活动预告、寻访/卡池、游戏内虚拟商店补货等）与
  实体周边复刻：仅命中游戏内活动语境且缺少线下/周边/实体商品线索时不产出，
  实体商品复刻及同时含线下线索的混合公告仍命中（不按文章 ID 或标题硬编码）；
  已存在于 `data/` 的来源链接不重复产出；
  游标记录已见链接与标题哈希，标题变化标记 `title_changed`，新条目标记 `new`。
- **6h 增量与 Actions cache 游标**：工作流按 `cron: "30 */6 * * *"` 每 6 小时运行一次（每日 4 次；计划时刻为 00:30/06:30/12:30/18:30 UTC，即北京时间 08:30/14:30/20:30/次日 02:30；计划时刻不等于实际运行时刻，GitHub Actions 定时调度可能延迟，`--min-interval-hours 6` 与下方容差用于避免相邻运行误跳过），
  `--min-interval-hours 6` 跳过 6 小时内已检查的来源；游标 `.follow-cursor/state.json`
  通过 `actions/cache/restore@v4` / `actions/cache/save@v4` 持久化；公开候选写入
  `$RUNNER_TEMP/source-follow-candidates.json`，通过 `actions/upload-artifact@v4` 输出供人工审。
- **相邻运行延迟容差**：工作流保持 `cron: "30 */6 * * *"` 不增加频率；`follow.mjs` 新增
  `--min-interval-tolerance-minutes`（默认 60，工作流传 60），判定是否跳过时使用
  `间隔 - min(容差, 间隔/2)`。例如上次 12:30 完成、本次因调度延迟到 17:50（5h20m）时不再被
  `min_interval_hours` 误跳过；容差上限为间隔一半，避免频繁重复抓取。`--min-interval-hours 6`
  仍保留在命令行中。
- **首次哈希不是新消息**：门店来源 `changes[]` 增加 `baseline: true/false`；首次记录内容哈希
  （`status: "new"`）仅作基线建档，不算来源出现新消息；只有已有基线且哈希变化
  （`status: "changed"`）才计入真正变化。
- **GitHub Step Summary**：工作流新增只读步骤 `Write run summary (safe counts only)`，运行
  `scripts/research/follow-summary.mjs --input "$CANDIDATE_FILE" >> "$GITHUB_STEP_SUMMARY"`，
  输出运行时间、有效候选（首次发现/标题变化）、首次建档与真正变化区别、跳过/受限/失败、
  覆盖表（门店/官方端点/清单）及人工渠道范围（小红书、公众号、仅人工门店 URL 数）。摘要
  只包含计数、白名单来源 ID、原因代码与状态，不输出外部页面标题/正文/URL、令牌或原始错误
  文本；报告缺失时输出安全占位说明，不执行任何远端文本。
- **权限与边界**：工作流仍为 `permissions: { contents: read }`，无 secrets、无 token、无 git
  提交/推送、无 Issue/PR、无自动发布、无 Pages 派发；输出仅为公开候选 artifact 与 Step Summary。
- **私人收件箱**：`scripts/research/follow-inbox/*.private.json` 被 `.gitignore` 忽略，且
  `source-follow.mjs` 读取目录时显式跳过 `*.private.json`；自动发现不读取收件箱，也不把
  正文或收件箱内容写入日志/输出（报告仅包含公开 URL、标题、关键词与哈希前 12 位）。
- **受限来源**：需要登录、验证码或反爬的站点（如小红书站内、微博详情页等）不做自动抓取，
  仍由人工整理为公开候选放入收件箱（`*.json`）后离线 dry-run。

### 本地运行（只读，可写临时游标/输出）

```bash
tmp=$(mktemp -d)
node scripts/research/follow.mjs \
  --cursor "$tmp/state.json" \
  --output "$tmp/candidates.json" \
  --min-interval-hours 6 --min-interval-ms 1500 --max-store-urls 5
```

### 实测（2026-12-27，只读联网一次）

- 官方端点 `https://ak.hypergryph.com/news`：HTTP 200（无重定向），页面标题“情报中心 - 明日方舟”，
  内嵌 `LATEST.list` 可解析；`follow.mjs` 实测 `requests=1 candidates=2 changes=0 errors=0`。
  其中制作组通讯类公告（如 `https://ak.hypergryph.com/news/2804`《明日方舟》制作组通讯#72期）
  与 SideStory 活动复刻预告因仅含游戏内活动/虚拟商店补货语境，已不再因“复刻”进入候选。
- 常见 RSS 路径核验：`/rss.xml`、`/feed`、`/feed.xml` 均 404；`/news/rss` 为 307 重定向（已按策略拒绝）；
  `https://ak.hypergryph.com/robots.txt` 404。
- 现有门店来源变化跟踪：`--no-official --max-store-urls 1` 实测 `requests=1 changes=1 errors=0`，
  检查 `https://baijiahao.baidu.com/s?for=pc&id=1858093782128482649` 得到内容哈希 `76f6e2c2ecdb`（`status=new`）。

## 人工核验笔记离线导入（小红书/微信公众号）

- 允许且仅允许以下两种公开链接（不得带 `?` 参数、`#` 片段、凭据、非标准端口、跳转或短链）：
  - 小红书：`https://www.xiaohongshu.com/explore/<24位十六进制>`（ID 统一小写后落库）；
  - 微信公众号：`https://mp.weixin.qq.com/s/<公开文章ID>`（8-128 位 `[A-Za-z0-9_-]`）。
- 拒绝 `xiaohongshu.com` 其他子域/路径、`xhslink.com` 等短链、`mp.weixin.qq.com` 其他路径、
  带 `utm_*`/`spm`/`share_*` 等任何参数或跟踪参数的链接，防止凭据/跟踪参数落库。
- 禁止自动抓取：`follow.mjs` 在硬编码端点、清单来源与现有门店来源中显式跳过人工核验平台
  （`manual_only_platform`）；`fetchPublicPage` 亦拒绝请求这些域名。
- 拒绝原文与私人身份：候选仅允许白名单字段（`store_id`/`store_name`/`city`/`box_ids`/
  `box_nos`/`product_types`/`observed_at`/`source`/`notes`；`source` 仅 `type`/`title`/`url`/
  `author`/`published_at`/`note`），出现 `content`/`text`/`html`/`images`/`uid`/`openid`/`wxid`/
  `red_id`/`token`/`cookie`/`email`/`phone` 等字段或未知字段一律拒绝；文本仍经隐私扫描。
- 保留现有 URL 规范化去重与门店/日期/商品组合去重；导入固定 `community-reported`，仅写入
  `data/observations/`，不修改门店、不自动写门店。

## 轮转、受限与覆盖统计（2026-12-27 更新）

- **先最久未查**：`follow.mjs` 按游标 `last_checked_at` 升序轮转现有门店来源 URL（未查过排最前），默认每轮上限 `--max-store-urls 20`，足以覆盖当前 15 个唯一 URL；仍保持 1500ms 串行限速、8 秒超时、1 MB 上限、禁止重定向与仅 200。
- **403 人工受限**：门店来源返回 `HTTP 403` 时写入 `report.restricted`，游标标记 `restricted: true` 与 `last_status: "restricted"`；后续运行跳过该来源、不再自动重试，需人工整理证据走收件箱或审核后解除。其他非 200 状态（如 `HTTP 202`）不计为受限，而写入 `report.errors`（`last_status: "error"`），后续轮转仍会重试。白名单与 `--max-store-urls` 仅界定自动采集/人工离线导入的允许范围，不代表页面当前可访问或内容已核实。
- **覆盖统计**：输出 `coverage`（门店 URL 总数/本轮抓取/受限/剩余/未查、官方端点 ok/error/skipped、清单已核实/未核实/受限数），命令行日志同步打印。
- **官方候选导入**：`ak.hypergryph.com` 加入受信白名单但仅允许 `/news` 或 `/news/<数字>`；`source-follow.mjs` 对官网候选要求人工补充 `published_at` 与证据说明（`notes` 或 `source.note`）才接受，且仍只做 dry-run/显式 `--apply`，不自动发布。
- **上海官方/玩家账号跟进清单**：`scripts/research/follow-sources.json` 记录来源状态（`verified`/`pending`/`restricted`）、`auto_fetch`、`reviewed_at`、`reviewer`、`evidence_url`。未核实、`auto_fetch != true`、受限或非受信域名一律跳过；不得虚构账号。自动发现只产出候选 artifact，导入前必须人工复核，禁止未经审核发布。

## 上海当前口径与手工复核（2026-12-29 更新）

- 当前数据以 `data/` 与 `miniprogram/data/` 实际数据为准（2026-12-29 更新：`miniprogram/data/manifest.json` 版本 `2026.12.29-42724663`）：上海 56 家门店（38 家可见、18 家待核）、20 条目击（`data/observations/` 原始 20 条；上海城市包公开可见 19 条，`obs-sh-016` 因关联待核门店 `store-sh-042` 未入城市包；`store-sh-050` 的 `obs-sh-011`/`obs-sh-012`/`obs-sh-017` 为 `confirm-before-visit`）、8 个盒号；52.0 可见门店 3 家（`store-sh-001`、`store-sh-028`、`store-sh-048`，另 1 条关联待核门店 `store-sh-042`），54.0 可见门店 2 家（`store-sh-051`、`store-sh-054`）。2026-12-28 快照（`miniprogram/data/manifest.json` 版本 `2026.12.28-32979e0c`，上海 51 家门店/33 家可见、19 条目击/城市包可见 18 条、54.0 可见门店 1 家 `store-sh-051`）仅作历史事实。`docs/testing.md`、`docs/launch-checklist.md` 中 2026-12-27 的 50 / 30 / 16 / 7 等为历史测试与历史快照，不代表本次构建。
- 上海数据中 8 个小红书公开证据 URL（2026-12-28 的 7 个均经 `check-links` 标记 `manual_review`；另 1 个为 `obs-sh-020`/`store-sh-054` 的来源，2026-12-29 新增，尚未重跑 `check-links`；均不含查询参数与片段，`follow.mjs` 不自动抓取）：
  - https://www.xiaohongshu.com/explore/69ee08750000000036019671
  - https://www.xiaohongshu.com/explore/6ab8970c000000000b004fef
  - https://www.xiaohongshu.com/explore/6ae5beb9000000001802bc64
  - https://www.xiaohongshu.com/explore/6af02e19000000001a02599b
  - https://www.xiaohongshu.com/explore/6b056d64000000002501167e
  - https://www.xiaohongshu.com/explore/6b0abf3c000000002b027b76
  - https://www.xiaohongshu.com/explore/6b0ead9d000000002803c575
  - https://www.xiaohongshu.com/explore/6b1f6bbf000000000e000890
- 商场公告（如百联ZX公告 54.0、漫魂开业公告）仅记录发布当日信息，不是实时库存，也不代表当前仍有货，非实地核实。
- 微信公众号链接与微信小程序内容需手动复核，不自动抓取；`check-links` 对 `mp.weixin.qq.com` 等同样标记 `manual_review`，`follow-sources.json` 仅记录人工复核过的公开来源状态。
