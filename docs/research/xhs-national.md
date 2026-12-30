# 全国 20 城小红书人工取证工具（离线、人工检索与线索校验）

本工具只做**人工检索计划**、**已有线索的离线分流/覆盖摘要**与**人工线索字段校验**；不联网、不抓取小红书、不写 `data/`、不生成 Issue、不自动入库。输出仅含命中词、门店/商场名、盒号、规范化 `source_key` 与理由代码，不回显原文、URL 参数或用户标识；所有候选仍需人工核查，**不代表有库存**。

## 文件

- `scripts/research/xhs-keywords.mjs`：CLI（`plan` / `analyze` / `queue` / `coverage`）与导出函数（`analyzeLead`、`analyzeBatch`、`buildPlan`、`buildRecheckQueue`、`buildCityCoverage` 等）。
- `scripts/research/xhs-keywords.json`：上海词库、语境词、商圈/门店/商场映射、盒号、复查队列与合成样例。
- `scripts/research/xhs-cities.mjs`：读取 `data/cities.json` 20 城契约（缺失时回退内置同构默认表）、门店前缀/边界校验与跨城提及检测（上海路名不误判）。
- `scripts/research/xhs-city-lexicon.json`：北京/深圳精细商圈，其余 17 城基础词表。
- `scripts/research/xhs-intake.mjs`：人工线索校验（`validateManualLead`）、URL 净化（`sanitizeSourceUrl`）、内容指纹、转载/权威分类、候选新词提取。
- `tests/xhs-keywords.test.mjs`：原上海兼容与分流回归；`tests/xhs-national.test.mjs`：20 城契约、多维查询、人工线索校验与脱敏。
- 与 `follow.mjs` / `source-follow.mjs` 完全隔离，不导入、不修改官网自动发现流程。

## 使用

```bash
node scripts/research/xhs-keywords.mjs plan --city beijing --brand 三月兽 --max 12
node scripts/research/xhs-keywords.mjs plan --city shenzhen --box 54.0
node scripts/research/xhs-keywords.mjs plan --city beijing --district 王府井 --max 5
node scripts/research/xhs-keywords.mjs analyze --samples --city shanghai
node scripts/research/xhs-keywords.mjs analyze --input /tmp/leads.json --city beijing
node scripts/research/xhs-keywords.mjs queue --city shenzhen --now 2026-12-29
node scripts/research/xhs-keywords.mjs coverage --input /tmp/leads.json --city hangzhou
```

不传 `--city` 等价 `--city shanghai`，保持旧命令兼容。显式 `--brand`/`--mall` 只输出对应维度查询，不混入默认商圈/盒号回退。

## 多维查询与分流

- 查询维度：`district`、`mall`、`store`、`brand`、`box`、`city_base`、`city_overview`；按城市契约过滤门店，查询不含 URL/平台参数，数量受 `--max` 限制并去重排序。
- 北京/深圳为精细商圈（`bj-wangfujing`、`sz-dongmen` 等）；其余 17 城基础词表均带城市名，不包含其他契约城市名。
- 跨城：提及非目标契约城市（如上海目标下的昆明/天津）排除 `cross_city`；同时提目标城与他城转 `cross_city_mention`。`南京东路/南京西路/苏州河` 等上海路名不误判为南京/苏州。
- 候选需方舟语境 + 明确门店/地点 + 目录内盒号 + 库存信号；其余转待核或排除，`inventory_claim: "none"`。

## 人工线索校验与脱敏

- 仅在显式 `manual`/`manual_entry`、携带 `source_url`/`note_url`/`url` 或 `store_evidence` 时启用，旧调用保持兼容。
- 字段白名单：禁止 `phone`/`email`/`raw_text`/`token`/`cookie` 等原始或私密字段（`manual_forbidden_field`），未知字段标 `manual_unknown_field`。
- `source_url` 仅接受公开无参 HTTPS 链接：小红书仅 `https://www.xiaohongshu.com/explore/<24位hex>`（`source_key: xhs:<24位小写>`），公众号仅 `/s/<ID>`，短链/带追踪参数/凭据/非标准端口拒绝；微博等人工平台去除追踪参数后以 `url:<hash>` 输出。
- 日期需合法 `YYYY-MM-DD` 且不晚于 `today`；`store_evidence` 仅允许 `store_id/store_name/mall/branch/city/address/note`，跨城/与文本冲突/无文本锚点分别标 `store_evidence_store_not_in_city`、`store_evidence_mismatch`、`store_evidence_only_manual_confirm`（仍待核）。
- 脱敏：输出不回显原文、完整 URL、`xsec_token`、`@用户`、手机号；仅保留规范化 `source_key` 与公开门店/盒号编号。转载/转发官方措辞降级为社区来源并转人工（`repost_wording_needs_manual`）。

## 测试

```bash
node --test tests/xhs-keywords.test.mjs tests/xhs-national.test.mjs
```

（在独立临时副本中运行；如需可复用已有 `node_modules`，不在工作树生成产物。）
