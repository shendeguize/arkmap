# 门店覆盖统计（离线、只读、仅汇总数）

`scripts/store-coverage.mjs` 读取 `data/cities.json`（唯一 20 城契约）与 `data/stores/*.json`，离线计算每城可见/合格门店与目标缺口，供协作台汇总 `data/coverage.json`。不联网、不写 `data/`、不自动去重或改审核状态。

## 文件

- `scripts/store-coverage.mjs`：CLI，参数 `--out <file>`（必需）、`--details <file>`（本地审核详情，不公开）、`--batches a.json,b.json`（跨批去重提示，只读）、`--root`、`--now`、`--pretty`。
- `scripts/lib/store-coverage.mjs`：城市契约校验、门店分析、重复告警、隐私投影与聚合；含同名不同分店复核评估与门店内容指纹计算。
- `scripts/lib/store-distinct-reviews.mjs`：同名不同分店复核的独立模块入口（再导出 `storeFingerprint`、`loadDistinctReviewTable`、`evaluateDistinctReviews` 等，便于单独引用/测试）。
- `data/reviews/distinct-stores.json`：受版本控制的同名不同分店复核表，空表可为 `{ "reviews": [] }`，当前仓库包含广州 animate 两分店（`store-gz-014` / `store-gz-024`）的真实复核记录；只用于覆盖率统计区分“已查明/未解重复”，不改原始告警、不改门店数据。
- `tests/store-coverage.test.mjs`：20 城顺序、80m 近名冲突、可见/合格分离、隐私、过期与单官方强证据等。
- `tests/store-distinct-reviews.test.mjs`：空表无差异、已核实同名不同分店生效、指纹过期失效、第三店/同店/同层同铺、缺证据/非官方链接、只读与 CLI 指纹工具等正反测试。

## 使用

```bash
node scripts/store-coverage.mjs --out /tmp/coverage.json
node scripts/store-coverage.mjs --out /tmp/coverage.json --details /tmp/coverage-details.json --now 2026-12-30
```

公开输出固定形状（仅聚合数，无门店明细；同名不同分店复核不改变该 JSON 结构与公开 9 字段，已查明/未解重复对数见 `report.metrics` 与摘要文本；摘要中的城市行从内部指标取 `resolved_duplicate_pairs`/`unresolved_duplicate_pairs`，与总表一致）：

```json
{ "cities": [{ "id", "name", "target", "visible", "eligible", "pending", "stale", "duplicates", "arknights" }],
  "totalEligible": 0, "totalTarget": 540 }
```

`cities` 按 `data/cities.json` 全部 20 城顺序输出，可见数为 0 也保留；版本与全国 manifest 一致（由发布流程另行生成）。

## 口径

- **visible（可见）**：`verification` ∈ `corroborated/reviewed/published/dormant` 且 `status != closed`（与 Go 构建 `VisibleVerifications` 一致；`moved` 仍可见，`dormant` 仍可见）。
- **eligible（合格）**：同时满足 `city`/`id` 前缀/`bounds` 合规、`verification` ∈ `corroborated/reviewed/published`（不含 dormant）、`status=open`、`last_verified_at` 有效且 ≤90 天、来源证据充分、无隐私风险、无重复告警。目标口径为**已核实营业的常设动漫游戏周边实体店总数**，`arknights_level` 的 `unknown/none/formerly` 仅作信息标记，**不导致 `eligible=false` 或 `pending=true`**。
- **证据**：`corroborated` 需 ≥2 个规范化有效 URL，或 1 个官方强证据（`official_account`/`official_site` 且非 GitHub Issue 链接）；`reviewed` 单条现行官方/品牌目录（`official_site` 等有效来源）即可；`published` 至少 1 个有效 URL。
- **未核/闭店/休眠不计**：`community-reported` 不可见也不合格；`closed/moved/unknown` 不合格；`dormant`、超 90 天、未来日期不误计。方舟相关度不参与剔除。
- **非周边专门零售（业态范围待核）**：主题餐厅等不属于常设动漫/游戏 IP 周边专门零售的记录，以 `verification=disputed` 保留真实 ID、营业事实（`status=open`）与全部来源，不进入正式地图、不计达标，计入 `pending`（`questionable`）；不标闭店/迁址、不伪造缺来源、不删除历史目击（目击仍按原 `store_id` 留存社区待核数据）。
- **arknights 独立统计**：只统计达标门店中有分店正向依据（`main/many/some`）的数量，不等同当前库存，不参与目标口径。
- **同址不同店不判重**：仅同城 80m 内且名称相似（或同商场同名）才报警；不同店名即使坐标相同也不合并。
- **重复**：同城 80m 内近名相似（`near_80m_similar_name`）或同商场同名（`same_mall_same_name`）报警，不自动合并；命中重复的门店不计合格。同名不同分店复核按告警对逐条判断：同一门店只要仍关联任一未解告警，就继续保留 `duplicate_alert` 且不达标，其他不合格原因也原样保留。
- **同名不同分店复核（严格失效，绝不自动豁免）**：仅当 `data/reviews/distinct-stores.json` 中存在受版本控制的复核记录时，覆盖率统计才会把对应的两个真实 `reviewed`（`corroborated`/`reviewed`/`published`）且 `open` 门店从 `duplicate_alert` 这一项阻碍中解除；**原始近名告警在 `duplicate_alerts` / `--details` 中一律保留**（仅附加 `distinct_review` 审计说明），公开汇总 JSON 结构不变，摘要文本与 `report.metrics`/`report.totals` 给出 `resolved_duplicate_pairs`（已查明对数）与 `unresolved_duplicate_pairs`（未解重复对数）。复核记录必须同时满足：
  - 精确绑定两个不同的门店 ID，并与同城、同商场一致；两条记录不得复用同一门店 ID（跨记录冲突一律拒绝）；
  - 两门店各自的 `stores[].fingerprint` 等于当前门店内容指纹（SHA-256，对全部原始门店字段做稳定序列化后计算：包括 `notes`、`coordinate_system` 以及未来未知新增字段，对象键名递归排序、与字段书写顺序无关），且记录的 `floor`/`address` 与当前一致；**任一字段变动（含更新时间、来源、状态、楼层、备注、坐标系统或未知新增字段）都会使复核失效并回退原重复逻辑**；指纹须人工核对后提交，不能由投稿自带；
  - 双方均为 `corroborated`/`reviewed`/`published` 且 `status=open`；同商场但楼层不同且地址（铺位）不同；同层/同铺/地址相同拒绝；
  - 双方不同的官方详情链接 `a_detail_url`/`b_detail_url`，且分别出现在对应门店的 `official_site`/`official_account` 来源中（GitHub Issue 表单链接不算）；
  - 至少一条双方共有的独立官方分店目录链接 `branch_directory_urls`（同时出现在两店官方来源中，且不能只是任一详情链接）；
  - 必须有复核说明 `note`、复核日期 `reviewed_at` 与证据核验日期 `evidence.verified_at`（不得晚于统计日）；
  - 同商场同层同铺存在第三家门店、出现未知 ID、未产生重复告警、资料变化、非 reviewed/open、证据不全等任一情况，该条复核被拒绝（审计原因写入 `report.distinct_reviews.entries[].reasons`），相关门店仍按原逻辑报警且不合格。普通同名风险不会因此消失。
- **如何填写复核表**：先用 `node scripts/store-coverage.mjs --fingerprint data/stores/<id>.json --pretty` 生成两店指纹（只读），再把记录加入 `data/reviews/distinct-stores.json`，字段为 `id/city/mall/stores[{id,floor,address,fingerprint}]/evidence{a_detail_url,b_detail_url,branch_directory_urls[],verified_at}/note/reviewed_at`。空表与缺文件均按空表处理（fail-closed）。
- **隐私**：公开汇总仅聚合数；`--details` 投影去除 `reviewed_by` 等审核元数据，并对名称/地址/备注/来源/告警与 flags 文本做脱敏（标准小红书笔记链接受保护，不误判为手机号）。
- `pending` 为 `questionable` 类计数，可能与可见记录重叠，不直接相加。

## 上海当前 38 与旧 25 的差异（口径更正，2026-12-30 历史记录）

2026-12-30 实跑（新口径）：上海 `visible=38`、`eligible=38`、`arknights=25`、`pending=18`、`stale=0`、`duplicates=0`、`closed=0`，`visible_not_eligible.count=0`。

旧口径（38 可见、25 合格）的 13 家差额全部来自 13 家 `corroborated/open/unknown` 门店：它们本身营业证据、日期、来源均合格，仅因 `arknights_level=unknown` 被错误排除。按批准口径，目标为已核实营业的常设动漫游戏周边实体店总数，方舟未知不应排除，因此 13 家计入 eligible；`arknights` 仍只统计 25 家有分店正向依据的门店（18 some + 2 many + 5 reviewed some = 25），仅作独立信息，不等同当前库存。

其余 19 城暂无门店记录，保留 0 行；总目标 540，总合格 38。`pending=18` 全部为 18 家 `community-reported` 未核记录（旧口径的 31 已不再混入 13 家方舟未知）。

## 当前快照实跑（时点数据）

当前快照实跑：20 城均有公开门店记录，总目标 540，总合格 186；上海 `visible=56`、`eligible=56`、`arknights=22`、`pending=16`、`stale=0`、`duplicates=0`，北京 `visible=18`、`eligible=18`、`arknights=0`、`pending=0`、`stale=0`、`duplicates=0`，深圳 `visible=12`、`eligible=12`、`arknights=0`、`pending=0`、`stale=0`、`duplicates=0`，广州 `visible=15`、`eligible=15`、`arknights=0`、`pending=0`、`stale=0`、`duplicates=1`（已查明同名不同分店 `resolved_duplicate_pairs=1`、`unresolved_duplicate_pairs=0`），成都 `visible=6`、`eligible=6`、`arknights=0`、`pending=0`、`stale=0`、`duplicates=0`，杭州 `visible=14`、`eligible=14`、`arknights=0`、`pending=0`、`stale=0`、`duplicates=0`，重庆 `visible=8`、`eligible=8`、`arknights=0`、`pending=0`、`stale=0`、`duplicates=0`，西安 `visible=7`、`eligible=7`、`arknights=0`、`pending=0`、`stale=0`、`duplicates=0`（含阅文好物西安IDS创世岛店，全国阅文好物 14 家），天津 `visible=3`、`eligible=3`、`arknights=0`、`pending=0`、`stale=0`、`duplicates=0`，郑州 `visible=3`、`eligible=3`、`arknights=0`、`pending=0`、`stale=0`、`duplicates=0`，苏州 `visible=5`、`eligible=5`、`arknights=0`、`pending=0`、`stale=0`、`duplicates=0`，厦门 `visible=5`、`eligible=5`、`arknights=0`、`pending=0`、`stale=0`、`duplicates=0`，`visible_not_eligible.count=0`。以上为时点数据，当前数量以 `node scripts/store-coverage.mjs --out ...` 实时输出为准。

## 测试

```bash
node --test tests/*coverage*.test.mjs tests/store-distinct-reviews.test.mjs
node scripts/store-coverage.mjs --out /tmp/coverage.json
node scripts/store-coverage.mjs --fingerprint data/stores/store-gz-014.json --pretty
```

（在独立临时副本中运行，避免在工作树生成产物。）
