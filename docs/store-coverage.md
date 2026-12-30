# 门店覆盖统计（离线、只读、仅汇总数）

`scripts/store-coverage.mjs` 读取 `data/cities.json`（唯一 20 城契约）与 `data/stores/*.json`，离线计算每城可见/合格门店与目标缺口，供协作台汇总 `data/coverage.json`。不联网、不写 `data/`、不自动去重或改审核状态。

## 文件

- `scripts/store-coverage.mjs`：CLI，参数 `--out <file>`（必需）、`--details <file>`（本地审核详情，不公开）、`--batches a.json,b.json`（跨批去重提示，只读）、`--root`、`--now`、`--pretty`。
- `scripts/lib/store-coverage.mjs`：城市契约校验、门店分析、重复告警、隐私投影与聚合。
- `tests/store-coverage.test.mjs`：20 城顺序、80m 近名冲突、可见/合格分离、隐私、过期与单官方强证据等。

## 使用

```bash
node scripts/store-coverage.mjs --out /tmp/coverage.json
node scripts/store-coverage.mjs --out /tmp/coverage.json --details /tmp/coverage-details.json --now 2026-12-30
```

公开输出固定形状（仅聚合数，无门店明细）：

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
- **重复**：同城 80m 内近名相似（`near_80m_similar_name`）或同商场同名（`same_mall_same_name`）报警，不自动合并；命中重复的门店不计合格。
- **隐私**：公开汇总仅聚合数；`--details` 投影去除 `reviewed_by` 等审核元数据，并对名称/地址/备注/来源/告警与 flags 文本做脱敏（标准小红书笔记链接受保护，不误判为手机号）。
- `pending` 为 `questionable` 类计数，可能与可见记录重叠，不直接相加。

## 上海当前 38 与旧 25 的差异（口径更正）

2026-12-30 实跑（新口径）：上海 `visible=38`、`eligible=38`、`arknights=25`、`pending=18`、`stale=0`、`duplicates=0`、`closed=0`，`visible_not_eligible.count=0`。

旧口径（38 可见、25 合格）的 13 家差额全部来自 13 家 `corroborated/open/unknown` 门店：它们本身营业证据、日期、来源均合格，仅因 `arknights_level=unknown` 被错误排除。按批准口径，目标为已核实营业的常设动漫游戏周边实体店总数，方舟未知不应排除，因此 13 家计入 eligible；`arknights` 仍只统计 25 家有分店正向依据的门店（18 some + 2 many + 5 reviewed some = 25），仅作独立信息，不等同当前库存。

其余 19 城暂无门店记录，保留 0 行；总目标 540，总合格 38。`pending=18` 全部为 18 家 `community-reported` 未核记录（旧口径的 31 已不再混入 13 家方舟未知）。

## 测试

```bash
node --test tests/store-coverage.test.mjs
```

（在独立临时副本中运行，避免在工作树生成产物。）
