# 公开网页与全国数据说明

本文说明当前工作区中公开网页（GitHub Pages 纯静态 + GitHub Issues + GitHub Actions）的真实能力、数据契约与发布流程，对应 README、`review/privacy.html`、`review/terms.html` 与 `CONTRIBUTING.md` 的公开口径。**纯静态，不使用微信平台、云函数或生产凭据；不涉及微信工程改动。** 所有网页读取均使用同站相对路径，不加载外部资源、不在前端存放 Token。

## 0. 访问入口与使用步骤

- **地图（全国查店）**：<https://shendeguize.github.io/arkmap/>（选择城市或全国搜索，查看门店与公开来源，高德地图外跳导航）
- **网页投稿**：<https://shendeguize.github.io/arkmap/contribute.html>（选城市与类型，本地校验预览后跳转 GitHub Issue Form）
- **社区协作台**：<https://shendeguize.github.io/arkmap/hub.html>（只读查看多城进度、待核提示与 GitHub Issues 链接）

实时数据：<https://shendeguize.github.io/arkmap/web-map-data/index.json>、<https://shendeguize.github.io/arkmap/data/coverage.json>、<https://shendeguize.github.io/arkmap/web-map-data/manifest.json>。以下数字仅为**截至 2026年12月30日版本 `2026.12.30-549ab8f5` 的示例快照**，不代表当前数据：当时全国网页公开 75 店（上海 51、北京 14、深圳 10），`totalEligible=75`，20 城目标合计 540（规划，不代表已收录）；`map-data/` 为旧/微信上海兼容路径（同日旧渠道示例快照上海 51 店，版本以线上 `map-data/manifest.json` 为准）。当前数量与覆盖城市请以以上实时链接为准。

## 1. 两条数据通道（微信上海兼容 vs 网页全国）

| 通道 | 构建命令 | 产物与发布路径 | 说明 |
| --- | --- | --- | --- |
| 旧/微信兼容 | `go run ./cmd/arkmap build` | `dist/`、`miniprogram/data/`、`review/data/`、`data/manifest/`；Pages 白名单打包到 `map-data/` | 保持上海兼容：默认构建只保留上海门店，供微信小程序与现有 `map-data/` 读取；`getMapData` 云函数仅接受上海白名单路径。 |
| 网页全国 | `go run ./cmd/arkmap build --web` | 仅写 `dist-web/`，发布到站点同根 `web-map-data/` | 不触碰 `dist/`、`miniprogram/data/`、`review/data/` 或 `data/manifest/`。与 `dist/` 同构：`manifest.json`、`cities/<id>.json`、`catalog/boxes.json`、`stores/<id>.json`，另加 `index.json`。 |

- `manifest.json` 只包含**有公开可见门店**的城市及对应城市包/详情，不包含待核实或闭店记录；旧/微信兼容与网页全国两条通道的 `counts` 均只统计公开记录（`stores == visible_stores`，`observations` 仅计关联公开门店的目击），`version` 哈希也只覆盖公开记录（隐藏/闭店记录变动不改变版本）；待核实记录仅出现在审核侧的 `review/data/pending.json` 与 `overview.json` 的 `pending_store_count` 等字段。
- 协作台目击时效口径：`review/data/overview.json` 的 `freshness`（协作台吊牌“近 7 天 / 8～30 天 / 历史信息”）统计当前兼容范围内的**全部**目击，包含待核/未公开门店关联的目击；而 `manifest.json`、公开城市包与 `overview.json` 的 `counts.observations` 只统计关联公开可见门店的目击。协作台页面会在时效吊牌下方提示这一差异，不能把时效吊牌的总数当作公开目击数。
- `web-map-data/index.json` 固定形状：`{"version": "...", "cities": [{"id","name","prefix","bounds","target","count"}]}`，按 `data/cities.json` 全部 20 城顺序输出；`count` 为公开可见门店数，`0` 也保留；`version` 与全国 `manifest.json` 版本一致。`bounds` 为 `[west, south, east, north]` 宽行政范围。
- 工作区数据已有上海、北京、深圳三城门店记录（以 `data/` 与构建产物为准）；线上各城可见数以实时 [index.json](https://shendeguize.github.io/arkmap/web-map-data/index.json) 为准（截至 2026年12月30日版本 `2026.12.30-549ab8f5` 的示例快照：上海 51、北京 14、深圳 10，其余 17 城 `count=0` 保留在索引中，不代表当前覆盖）；目标值来自 `data/cities.json`（上海 100、北京 50、深圳 50、其余 17 城每城 20，合计 540），`target` 是规划目标，不代表已收录或已覆盖。
- 目击与公告口径：公开城市包中的 `observations` 混含不同性质条目——品牌级公告仅说明品牌行动，未证实分店到货，**不计作分店目击或门店盒号/在售依据**；旧址历史目击仅限迁址前旧址，不代表现址。截至 2026年12月30日版本 `2026.12.30-549ab8f5` 的示例快照中上海有 19 条公开记录，含 4 条品牌公告（obs-sh-013～016）与 1 条旧址历史目击（obs-sh-010），盒号目录 8 条，仅部分盒号关联到分店级目击，**并非每个盒号都有目击**；实时数量以线上 `web-map-data/` 文件为准。
- **发布状态说明**：`.github/workflows/pages.yml` 依次执行默认上海构建与 `build --web`，再用 `node scripts/pages-data.mjs --source dist --web-source dist-web --hub review --out .pages-site` 打包（白名单含 `map-data/`、`web-map-data/`、`data/coverage.json`、`contribute.*`、`guide-trips.*` 等），并通过 `--verify .pages-site` 后才上传 `.pages-site`。发布仍受人工审核（`status/reviewed`）与 `workflow_dispatch` 门禁控制；**不得把规划/本地构建描述为已上线**，线上版本以 Actions 运行与线上产物为准。

## 2. 协作台聚合统计 `data/coverage.json`

由离线只读脚本生成，仅聚合数、无门店明细；不联网、不写 `data/`、不自动去重或改审核状态：

```bash
node scripts/store-coverage.mjs --out /tmp/coverage.json --pretty
```

说明：`--out` 为必需参数（输出路径自定；Pages 打包流程会在 `.pages-site` 临时生成站点内的 `data/coverage.json`，仓库不提交该文件）；`--details` 仅供本地审核，不得公开；`--batches` 仅提供跨批重复提示，不导入。固定形状：

```json
{
  "cities": [{ "id": "shanghai", "name": "上海", "target": 100, "visible": 0, "eligible": 0, "pending": 0, "stale": 0, "duplicates": 0, "arknights": 0 }],
  "totalEligible": 0,
  "totalTarget": 540
}
```

按 `data/cities.json` 20 城顺序输出，可见数为 0 也保留；线上实时汇总见 <https://shendeguize.github.io/arkmap/data/coverage.json>（截至 2026年12月30日版本 `2026.12.30-549ab8f5` 的示例快照：`totalEligible=75`、`totalTarget=540`，不代表当前数据）。`--details` 仅供本地审核，不得公开。协作台在 `data/coverage.json`、`web-map-data/index.json` 等文件缺失时自动降级展示。详见 [store-coverage.md](store-coverage.md)。

## 3. 网页功能与边界

### 3.1 查店、全国搜索与本机缓存

- 公开查店页 `review/index.html`（发布为站点根 `index.html`）读取 `./web-map-data/`，上海旧数据保留 `./map-data/` 兼容回退；协作台 `review/hub.html` 同为只读，读取同站 `data/overview.json`、`data/pending.json`、`data/coverage.json`、`web-map-data/index.json`、`web-map-data/cities/<id>.json`、周报候选文件与 GitHub Issues API（未认证，失败降级）。协作台全局视图的目击时效吊牌读取 `overview.json` 的 `freshness`，统计包含待核目击；地图公开数量与公开城市包只计公开可见门店的目击。
- **门店分享与公开深链**：门店详情“分享链接”复制形如 `<站点根>/?city=<城市 id>&<筛选参数>#store=<公开门店 id>` 的链接（如 `./index.html?city=hangzhou#store=store-hz-005`），刷新、前进后退与直接打开均按该 hash 打开对应门店并保留其余查询/筛选/路线参数。直接访问 `?store=<公开门店 id>`（可选带 `city` 与筛选参数）或旧格式 `#store=<公开门店 id>` 时，页面仅接受 `store-<2-4 位字母>-<3 位数字>` 受控格式，完全依据同站公开 `web-map-data/index.json` 与城市包解析所在城市并校验门店公开存在；未带 `city` 或 `city` 与门店实际城市冲突时以公开数据中的城市为准，索引不可用时仅上海可按旧 `map-data/` 兼容回退。非法/未知/未公开/已迁址 ID 不会拼入任何请求路径，也不打开详情（回退最近城市或默认城市并提示）。分享链接不含定位/账号/投稿内容。
- 盒号目录：从列表顶部“盒号目录”打开，可按商品名或盒号查看当前城市全部门店的盒号记录（记录不代表实时库存）。本城或全国搜索无门店结果时，页面按同源盒号目录的真实检索结果列出命中的已收录盒号（如 52.0、干员/别名命中的 44.0），盒号行仅显示盒号、名称与状态，并保留“查看盒号目录”入口；命中整个目录的泛词（如“明日方舟”）不批量展示。范围说明只在空态正文出现一处，明确“本城（城市）暂无分店记录（不代表无货）”或“本次全国搜索（已查城市）暂无分店记录（不代表无货）”，并说明查看目录时分店记录按当前城市展示；不将“暂无分店记录”表述为“无货”。因筛选条件隐藏全部门店时不提示“暂无分店记录”。
- 搜索词：有搜索词时，结果区显示范围提示（“本城搜索（城市）”或“全国搜索”），说明“方舟相关度/分店记录不代表实时库存”。品牌别名仅针对明确店名做互通：Sanrio / ＳＡＮＲＩＯ / 三丽鸥、Pokémon / Pokemon / ＰＯＫＥＭＯＮ / 宝可梦、animate / 安利美特、AKIBA GO / ＡＫＩＢＡ　ＧＯ / akibago，可与城市词组合（如 Sanrio 北京 与 北京 三丽鸥，或连写 北京Sanrio / Sanrio北京 / 安利美特广州 / 上海AKIBA GO）且不改变原输入与排序；别名与全半角盒号不匹配地址、商场或目击正文，也不派生其他品牌或盒号。“有目击”筛选与计数仅统计真实分店记录（不含品牌公告与旧址历史目击）。
- **全国结果按命中城市缩小**：全国搜索命中结果跨多个城市（或当前已选中某城市）时，全国结果面板顶部显示紧凑原生城市选择器“全部城市（总数）”与“上海（n）”等城市项；数字按其它有效筛选/排序条件过滤后的全量门店去重计数，未选城市时不改变排序与结果。选择某城市只筛选当前全国结果，不改变全局当前城市、收藏、历史、定位或请求新权限；可随时切回“全部城市（n）”恢复。切换关键词、退出全国或重置筛选时清除该选择；从门店详情返回会保留原有选择。仅命中单城且未选择城市时不显示选择器，全选城市始终可见。同城卡片按钮文案为“查看详情”，异城卡片保持“切换到<城市>并查看详情”。
- 浏览器本地存储（仅存于用户设备、不上传）：
  - `localStorage`：最近选择的城市、按城市与版本缓存的公开快照/门店详情（旧版与全国分键）、`arkmap.trips.v1` 收藏与逛店路线（按城市分隔，只保存门店 ID，最多 200 项）。
  - `sessionStorage`（协作台）：短时缓存公开 Issue 列表（约 5 分钟）。
- **跨城收藏/路线入口**：收藏与路线面板按城市严格隔离，底部“其他城市”仅列出本机已保存且有数据、且在城市索引可信 ID 清单（`web-data index.cities`）中的城市及收藏/路线数量；打开面板不自动切城，点击“切换到<城市>查看”会复用页面城市切换并同步改变地图当前城市（明确提示），切换前丢弃原城导入/分享状态且不带原城 `route` 参数，不把原城列表或导入/分享状态写入他城，也不自动加载所有城市。旧版无城市清单或回调时不显示入口。
- **清除与分享风险**：收藏/路线面板可逐条移除、路线页提供“清除路线”（需二次确认）；查店页可重新加载/切换城市；浏览器清除站点数据可清除全部本机记录。清除只影响本机，不撤回已公开 Issue 或地图数据。路线可“导出 JSON”“导入 JSON”（按 `city` 与 `route` 门店 ID 校验、预览确认后才覆盖当前路线）与“复制分享链接”（链接含 `city`、筛选参数或 `route=store-...`）；分享链接不含定位/账号，但可能暴露行程偏好，请勿附加个人信息；导入不会跨城市写入。
- **离线/缓存降级**：网络失败时按同版本回退已校验的本地快照，并显示“离线缓存”提示；版本不一致或数据不合法时拒绝混用；盒号目录缺失时只显示盒号编号并提示。

### 3.2 地图精度、导航与库存

- 公开网页地图为基于公开 GCJ-02 坐标绘制的**门店分布示意图**，不接入在线底图/瓦片，不读取当前位置，无自动定位、距离排序或地图选点。
- 门店坐标存在不同精度（`store` / `mall` / `area`）：多数为商场/建筑或大致区域坐标，并非铺位级精确位置；详情页会显示“导航到商场后请按楼层查找，到店以现场为准”等提示。公开网页仅上海视图绘制黄浦江/苏州河近似参照线，其他城市不复用。
- 公开网页“高德地图导航”为跳转 `https://uri.amap.com/marker?...&coordinate=gaode` 的外部链接（`target=_blank`）；微信小程序仍使用微信地图能力。跳转后的位置处理由对应平台负责。
- 目击记录只代表记录日期/当时情况，**不保证实时库存**；营业状态、商品与盒号以现场为准；所有信息来自公开来源与社区投稿，可能过期、遗漏或错误；页面标注“非官方玩家工具，与鹰角网络 / 明日方舟官方无关”。

### 3.3 独立投稿页与 GitHub 预填

- 入口：<https://shendeguize.github.io/arkmap/contribute.html>（本地文件 `review/contribute.html`，同目录相对路径 `./`，保留旧 `?store=` 链接与可选 `?city=<id>&type=<type>` 参数；`type` 为 `new-store` / `update-store` / `observation` / `closure-move`，无效 `type`/非法 `store` 会忽略或切换为默认并提示）。`store` 仅用于关联已有门店的 `update-store` / `observation` / `closure-move`；新增门店不关联已有门店，误带 `store` 会被忽略并提示。页面使用 `contribute.js` 与 `contribute.css`，无内联脚本、无外部资源；城市列表只来自 `./web-map-data/index.json`，不内置第二套城市名单；下拉无默认值。
- 行为：只在浏览器内存中校验、预览并生成 Markdown 与 GitHub Issue Form 链接；不保存草稿（无 localStorage/sessionStorage/cookie），不自动勾选隐私确认，不自动提交。公开提交后内容出现在公开 GitHub Issue：需登录 GitHub 账号、不匿名，请勿填写手机号、微信号、邮箱、OpenID、精确当前位置等隐私信息，也不要粘贴私人聊天记录或带 EXIF 定位的图片。
- GitHub 预填链接：`https://github.com/shendeguize/arkmap/issues/new?template=<type>.yml&city=<中文城市名>&<字段ID>=...`。字段 ID 与四张模板一致：
  - `new-store.yml`：`city`、`store-name`、`mall`、`floor`、`address`、`latitude`、`longitude`、`precision`、`arknights-level`、`product-types`、`visited-at`、`source-url`、`source-type`、`box-nos`、`notes`、`privacy`。
  - `update-store.yml`：`city`、`store-id`、`store-name`、`mall`、`floor`、`address`、`latitude`、`longitude`、`precision`、`arknights-level`、`product-types`、`visited-at`、`source-url`、`source-type`、`notes`、`privacy`。
  - `observation.yml`：`city`、`store-id`、`store-name`、`product-types`、`box-nos`、`visited-at`、`source-url`、`source-type`、`notes`、`privacy`。
  - `closure-move.yml`：`city`、`store-id`、`store-name`、`feedback-type`、`new-address`、`new-latitude`、`new-longitude`、`new-mall`、`new-floor`、`visited-at`、`source-url`、`source-type`、`notes`、`privacy`。
- `product-types`（多选）与 `privacy`（隐私确认）**永不预填/自动勾选**；链接过长（超过 6000 字符）时降级为仅预填 `template` 与 `city`，提示复制 Markdown 手动粘贴。预览/复制前必须本地校验通过（含隐私格式扫描）；最终提交仍需**登录 GitHub 账号**，内容公开可见、不匿名，并由本人在 GitHub 页面手动勾选隐私确认。
- 示例：`https://github.com/shendeguize/arkmap/issues/new?template=update-store.yml&city=上海&store-id=store-sh-001`。
- 隐私确认字段在表单中默认不勾选，网页与协作台均不会自动勾选。

### 3.4 无自动发布

网页投稿只生成 GitHub Issue Form 外链，最终由用户在 GitHub 提交公开 Issue；Issue 进入标签/校验/人工审核流程，由有权限协作者确认后才可能入库，**不自动发布、不自动上图**。协作台只读展示，不写入 GitHub，不存放凭据。

## 4. 本地运行（双路构建、整站打包、周检）

建议在独立临时副本中执行会生成产物的命令，避免污染工作树：

```bash
# 0) 已提交小程序快照预检（直接读取 Git HEAD 的 miniprogram/data/，不依赖构建产物）
node scripts/check-bundled-data.mjs
# 1) 默认（上海兼容）构建：dist/、miniprogram/data/、review/data/、data/manifest/
go run ./cmd/arkmap build
# 2) 网页全国构建：仅 dist-web/
go run ./cmd/arkmap build --web
# 3) 覆盖汇总（可选，仅聚合数）
node scripts/store-coverage.mjs --out /tmp/coverage.json --pretty
# 4) 整站打包与校验（Pages 工作流执行同一流程）
node scripts/pages-data.mjs --source dist --web-source dist-web --hub review --out .pages-site
node scripts/pages-data.mjs --verify .pages-site
```

说明：`scripts/check-bundled-data.mjs` 直接读取 Git HEAD 的 `miniprogram/data/`，确认 manifest 声明的城市包及所引用门店详情均已提交（不依赖构建产物），CI 与 Pages 均在构建前执行该预检；`npm run check` 也会首先运行 `npm run check:bundled`。`scripts/pages-data.mjs` 已支持 `--source`、`--web-source`、`--hub`、`--out`、`--verify`、`--hub-only`，并将 `web-map-data/`、`data/coverage.json`、`contribute.*`、`guide-trips.*` 纳入站点白名单；不传 `--web-source` 时保持旧版仅 `map-data/` 的兼容输出。完整部署由 GitHub Actions（`.github/workflows/pages.yml`）完成，本地不部署、不推送；线上是否已更新以 Actions 运行结果为准。

网页预览：可使用 `go run ./cmd/arkmap serve --addr 127.0.0.1:8787`（提供 `review/` 与 `/dist/` 模拟；不自动生成 `web-map-data/`，注意 `review/web-map-data/` 仅作本地临时预览，不应提交）。

### 每周门店证据复核（只读）

```bash
node scripts/weekly-store-review.mjs --today 2026-12-30 --json \
  --output /tmp/arkmap-weekly-report.json --summary-output /tmp/arkmap-weekly-summary.md
# 在线白名单只读（本地默认不联网）：
node scripts/weekly-store-review.mjs --online --json \
  --output /tmp/arkmap-weekly-report.json --summary-output /tmp/arkmap-weekly-summary.md
```

- 工作流 `.github/workflows/weekly-store-review.yml`：每周一北京时间 09:00（UTC `0 1 * * 1`）及 `workflow_dispatch` 运行，只读权限，结果写 Job Summary 并上传 14 天 artifact；不写仓库数据、不建 Issue/评论、不自动上图、不自动撤店或发布。
- 在线仅访问固定白名单（Animate 简体中文门店目录/大陆分店页、翻翻动漫/三月兽官网线下门店单页、三丽鸥中国线下门店单页、阅文好物官网线下门店目录单页），受 robots、限速、跳转同规则、大小与请求预算限制；失败/拒绝/无权/404 统一标“待查”，闭店/搬迁关键词仅供人工复核，不自动认定；不覆盖小红书/微信/微博/B 站等平台，不推断分店商品、楼层、坐标或实地营业状态。详见 [weekly-store-review.md](weekly-store-review.md)。
- 小红书全国 20 城工具为离线人工检索与线索校验（`scripts/research/xhs-*.mjs`），不联网、不抓取、不写 `data/`、不生成 Issue；候选仍需人工核查，不代表有库存。详见 [research/xhs-national.md](research/xhs-national.md)。

## 5. 测试（独立 /tmp 副本）

避免在工作树生成产物，先 `git clone --no-hardlinks . /tmp/arkmap-web-xxxx`，把本次相关文件覆盖进副本，复用 `node_modules` 或 `npm ci --ignore-scripts`，再运行：

```bash
node --test tests/privacy-copy.test.mjs tests/feedback-entry.test.mjs tests/about-ui.test.mjs
node --test tests/contribute.test.mjs tests/guide-cities.test.mjs tests/guide-map.test.mjs \
  tests/guide-trips.test.mjs tests/hub-coverage.test.mjs tests/pages-data.test.mjs
node --test tests/store-coverage.test.mjs tests/weekly-store-review.test.mjs tests/weekly-online.test.mjs
node --test tests/xhs-national.test.mjs tests/js-city-contract.test.mjs tests/pages-hash-privacy.test.mjs
node --test tests/pages-workflow.test.mjs
```

Go 侧可运行 `go test ./...`；隐私/协议页面为静态文本，由上述 Node 测试断言关键措辞、禁用词与链接。

## 6. 限制与未决项

- 20 城契约中有公开门店记录的城市以线上 [web-map-data/index.json](https://shendeguize.github.io/arkmap/web-map-data/index.json) 为准（截至 2026年12月30日版本 `2026.12.30-549ab8f5` 的示例快照：上海、北京、深圳三城，其余 17 城 `count=0`，该快照中无公开门店记录；不代表当前覆盖），目标数仅为规划；网页全国索引、`data/coverage.json` 与整站打包已接入 Pages 工作流与 CI，线上版本以 Actions 运行与线上产物为准。
- 在线周检仅覆盖固定官方公开目录（Animate、翻翻动漫/三月兽、三丽鸥中国、阅文好物），不覆盖小红书/微信等禁止自动抓取平台，不推断分店商品、楼层、坐标或实地营业状态；页面结构变化会退化为“待查”。
- 网页地图不接在线底图；坐标精度与导航结果受公开来源限制；分享链接与本地收藏数据由用户自行管理，清除本机记录不等于撤回公开内容。
