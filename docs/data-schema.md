# 数据模型与规则

## 文件结构

```text
data/
├─ stores/store-sh-001.json       # 一家店一个文件
├─ observations/obs-sh-001.json   # 一条目击一个文件
├─ catalog/boxes/box-pass-52.json # 一个盒号一个文件
└─ manifest/                      # 构建清单、新鲜度报告、链接报告
```

Schema 位于 `schemas/`：

- `store.schema.json`
- `observation.schema.json`
- `box.schema.json`
- `submission.schema.json`
- `manifest.schema.json`
- `defs.schema.json`（共享来源/枚举/审核记录定义）

## ID 规则

- 门店：`store-<城市前缀>-<三位序号>`，如 `store-sh-001`（上海 `sh`）
- 目击：`obs-<城市前缀>-<三位序号>`，如 `obs-sh-013`
- 盒号：`box-pass-<盒号>`，如 `box-pass-52`
- 新 ID 由 Go `apply-issue` 自动取当前最大值 +1，避免手工起 ID 冲突。

## 门店（store）

关键字段：

| 字段 | 说明 |
|---|---|
| `id` / `name` | 稳定 ID 与门店名称 |
| `city` / `city_name` | 城市 slug 与中文名（首版 `shanghai` / 上海） |
| `mall` / `floor` / `address` | 商场/建筑、楼层、地址；楼层未知写“待确认” |
| `latitude` / `longitude` | 数字坐标 |
| `coordinate_system` | 固定 `GCJ-02` |
| `coordinate_precision` | `store`（门店位置）/ `mall`（商场或建筑）/ `area`（大致区域） |
| `status` | `open` / `closed` / `moved` / `unknown` |
| `arknights_level` | `main` / `many` / `some` / `formerly` / `none` / `unknown` |
| `product_types` | `pass` / `official_goods` / `blind_box` / `second_hand` / `other` |
| `verification` | `community-reported` / `corroborated` / `reviewed` / `published` / `dormant` / `disputed` |
| `last_verified_at` | 最近一次核对来源/记录的日期（不一定是实地核实） |
| `updated_at` | 记录更新时间（ISO date-time） |
| `sources` | 公开来源数组，至少 1 条；同一记录内 URL 去重 |
| `review` | Issue 发布时记录 `source_issue`、`reviewed_by`、`approved_payload_hash`、`published_version` |
| `notes` | 客观备注（楼层冲突、名称写法、整理说明等） |

### 信息状态与可见性

| 状态 | 含义 | 是否进入正式地图 |
|---|---|---|
| `community-reported` | 单来源/社区已提交 | 否，只进入社区协作台 |
| `corroborated` | 两个及以上独立来源相互印证 | 是，显示“社区反馈（多来源）” |
| `reviewed` | 有协作者自愿核实 | 是，正常排序 |
| `published` | 已通过 Issue 流程发布 | 是 |
| `dormant` | 超过 90 天未核对来源，自动降级 | 是，但标记历史信息/降低排序 |
| `disputed` | 存在争议或业态范围待核（如仅主题餐厅、非周边专门零售） | 否，暂停争议字段展示 |

> 两个人点赞不等于事实成立。相互印证最好来自不同链接、不同时间或不同贡献者，而不是同一篇笔记被重复提交。

### 坐标规则

- 统一使用 **GCJ-02**（微信地图/高德坐标系）。
- 首版门店先定位到商场/建筑或区域，并在 `coordinate_precision` 显式标注；不伪造铺位级精确坐标。
- `arkmap validate` 会检查坐标是否落在对应城市大致范围内，拦截明显的城市/坐标系写错。
- 地址解析/地理编码只在数据构建阶段使用，不放到小程序前端，不把地图密钥放进前端。

### 重复门店判断

- 名称标准化后相同或互相包含，且直线距离 ≤ 80 米，标记为疑似重复候选；
- 自动流程只加 `risk/duplicate` 与 `help/duplicate-check`，不自动判定合并；
- 人工确认后可通过 Issue/PR 合并，保留 `review` 记录。

## 目击记录（observation）

- 把“门店事实”和“商品目击”分开，避免把历史抽盒记录误写成当前库存。
- `observed_at` 是探访/来源日期；`box_ids` 引用盒号目录，允许为空（只记录商品类型）。
- 新鲜度由 `observed_at` 计算：≤1 天 `recent`、≤7 天 `recent-intel`、≤30 天 `confirm-before-visit`、>30 天 `historical`。
- 页面展示为“某日有玩家反馈见过某盒”，而不是“该店目前有某盒现货”。

## 盒号目录（box）

- `series` + `box_no` 唯一；`product_type` 目前为 `pass`（通行认证）。
- 记录 `status`（在售/预售/再贩/已公布/停售/未知）、`operators`（已知干员，可空）、`operators_note`、`designs_per_box`、`operators_per_series`、`probability`、`box_spec` 与来源。
- 首版只覆盖 7 个有公开来源的系列/盒号，不是完整图鉴；不复制带非商业限制的现有数据库。

## 新鲜度与自动降级

- 目击记录超过 30 天标记为历史信息；维护脚本把计算出的 `freshness` 写回数据并生成 `data/manifest/freshness.json`。
- 门店超过 90 天未核对来源，自动从可见状态降级为 `dormant`；只降低排序/标记历史信息，**不自动判定闭店**。
- 无人更新只代表无人更新，不代表现实中的门店已经关闭。

## 来源规则

- 每条来源包含 `type`、`title`、`url`、`accessed_at`，可选 `author`、`published_at`、`note`。
- 只保存结构化事实、日期和公开链接，不复制原文与图片。
- 不收集手机号、微信号、OpenID、邮箱、身份证号、精确当前位置；校验脚本会做隐私格式检查。
- 构建时对同一记录内的重复来源 URL 自动去重。
