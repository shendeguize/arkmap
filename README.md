# arkmap

**一个专注《明日方舟》的非官方玩家共建谷店地图。**

按城市查门店、看近期盒号/商品目击、跳转地图导航；公开网页另提供多城选择/全国搜索、GitHub 投稿预填与本机收藏/逛店路线（不登录、不上传）。个人主体、信息查询工具形态；不做公开社区、用户平台、交易或商家后台。

> 非官方玩家工具，与鹰角网络 / 明日方舟官方无关。不承诺实时库存、全国覆盖或所有投稿都会被处理。

## 快速访问与使用步骤

- **地图（全国查店）**：<https://shendeguize.github.io/arkmap/>
- **网页投稿**：<https://shendeguize.github.io/arkmap/contribute.html>
- **社区协作台**：<https://shendeguize.github.io/arkmap/hub.html>

1. 打开地图，选择城市或使用全国搜索，点门店查看详情、公开来源与高德地图外跳导航；列表顶部“盒号目录”可按商品名或盒号查看当前城市全部门店的盒号记录，记录不代表实时库存；
2. 需要补充或纠错时打开投稿页，选城市与类型（新增门店 / 信息修正 / 目击 / 闭店搬迁），本地校验、预览后跳转 GitHub Issue Form；
3. 协作台只读查看多城进度、待核提示与 GitHub Issues 链接，不提供站内登录或写入。

投稿最终需**登录 GitHub 账号**，提交内容公开可见、不匿名，“隐私确认”须由本人在 GitHub 表单中手动勾选；请勿填写手机号、微信号、邮箱、OpenID 或当前位置等隐私信息。目击与公告均不代表实时库存，坐标多为商场/建筑或大致区域精度。

实时数量以线上文件为准（不在此写死）：[全国索引 index.json](https://shendeguize.github.io/arkmap/web-map-data/index.json)、[覆盖汇总 coverage.json](https://shendeguize.github.io/arkmap/data/coverage.json)、[全国 manifest](https://shendeguize.github.io/arkmap/web-map-data/manifest.json)、[上海兼容 map-data manifest](https://shendeguize.github.io/arkmap/map-data/manifest.json)。以下数字仅为**截至 2026年12月30日版本 `2026.12.30-549ab8f5` 的示例快照**，不代表当前数据：当时全国网页 `web-map-data/` 公开 75 店（上海 51、北京 14、深圳 10），覆盖汇总 `totalEligible=75`，20 城目标合计 540（仅规划，不代表已收录）；其余 17 城在该快照索引中 `count=0`。`map-data/` 为微信/旧渠道的上海兼容数据（同日旧渠道示例快照上海 51 店，版本以线上 `map-data/manifest.json` 为准），与网页全国数据路径独立；当前数量与覆盖城市请以以上实时链接为准。

## 首版数据（历史记录，2026-12-26）

- 上海 **50** 家门店记录：
  - **30** 家多来源印证（进入正式地图，标记为“社区反馈（多来源）”或“已核实”）；
  - **20** 家单来源记录（只进入社区协作台，等待补充第二独立来源）；
- **16** 条商品/盒号目击记录；
- **7** 个通行认证盒号目录条目（24.0 / 26.0 / 43.0 / 44.0 / 52.0 / 55.0 / 56.0）。

数据整理方法、来源与局限见 [docs/research/shanghai-2026-12.md](docs/research/shanghai-2026-12.md)。

## 当前数据（本次构建快照）

以 `data/` 与构建产物为准：微信/上海兼容数据看 `miniprogram/data/manifest.json` 与 `dist/manifest.json`，网页全国数据看线上 [web-map-data/manifest.json](https://shendeguize.github.io/arkmap/web-map-data/manifest.json) 与 [index.json](https://shendeguize.github.io/arkmap/web-map-data/index.json)（当前版本、生成时间与门店/目击/盒号统计均以这些实时文件为准，不在文档中硬编码，避免过期）。生成时间是数据构建时间，不是门店到货或信息更新时间；各门店最近核对日期以数据内 `last_verified_at` 为准。当前客户端版本说明见 [docs/releases/v0.3.3.md](docs/releases/v0.3.3.md)（生产配置候选，待验证）；[docs/releases/v0.3.4.md](docs/releases/v0.3.4.md) 仅记录云函数打包修复；[docs/releases/v0.3.5.md](docs/releases/v0.3.5.md) 记录 `submitStoreIssue` V2 双实例运行时与依赖更新；2026-12-29 云函数包 `cloud-v0.3.6`（Actions run 52474455525）已生成，北京时间 15:51:33 仅部署 `submitStoreIssue` 代码，回读 7/7 清单一致、timeout=14 秒、Node.js 20.19、环境配置未变；`getMapData` 未重新部署，旧 3 个必需文件也与新包一致（`getMapData` 云端附加的无依赖 `package-lock.json` 不在 tag 内），SDK 版本与锁一致；生产双 SDK v2 尚未完整验收。

- 门店记录：多来源印证门店进入正式地图（标记为“社区反馈（多来源）”或“已核实”）；单来源待核只进入社区协作台，等待补充第二独立来源；上海保留原有 `map-data/` 兼容通道，其他城市仅进入网页全国通道；
- 商品/盒号目击、品牌公告与通行认证盒号目录以 `data/`、`dist/`、`dist-web/`、`miniprogram/data/` 及线上城市包实际内容为准；城市包只包含可见门店及其目击；
- 目击数据含不同性质条目：**品牌级公告**不证实具体分店到货，不计作分店目击或门店在售依据；**旧址历史目击**仅指迁址前旧址，不代表现址；并非每个盒号都有目击（截至 2026年12月30日版本 `2026.12.30-549ab8f5` 的示例快照：19 条公开记录含 4 条品牌公告与 1 条旧址历史目击，盒号目录 8 条，仅部分盒号关联到分店级目击；实时数据见 [docs/web-guide.md](docs/web-guide.md) 所列线上链接）；
- 上海手工核实的公开证据 URL（不含查询参数；`check-links` 全部标记 `manual_review`，不自动抓取）清单见 [docs/research/shanghai-2026-12.md](docs/research/shanghai-2026-12.md)；
- 商场/品牌公告仅记录发布当日或品牌层面信息，不是实时库存，也不代表分店当前仍有货；微信公众号链接与微信小程序内容需手动复核；
- **发布标签**：客户端 `v0.3.3` 已构建并创建 GitHub Release（仅构建包，未上传微信、未提审、未上架）；`v0.3.2` 等旧版本发布说明仅作历史记录。云函数 `cloud-vX.Y.Z` 仅由只读工作流生成 Actions artifact，不创建 Release、不上传微信、不自动部署；`cloud-v0.3.6` 有 Actions 包（run 52474455525）及部署记录：北京时间 2026-12-29 15:51:33 仅部署 `submitStoreIssue` 代码，回读 7/7 清单一致、timeout=14 秒、Node.js 20.19、环境配置未变；`getMapData` 未重新部署，旧 3 个必需文件也与新包一致（`getMapData` 云端附加的无依赖 `package-lock.json` 不在 tag 内），SDK 版本与锁一致。微信小程序尚未提审、尚未上架。生产 `getMapData`、`submitStoreIssue` 当前 Active（7 秒 / 14 秒），`submitStoreIssue` 以双 SDK v2 运行、所需变量已配置（控制面确认 `GITHUB_REPO` 匹配且其余非空）。2026-12-29 13:59 唯一一次真实生产投稿经内容安全检测通过并创建公开 Issue #8，15 秒后以 `NOT_PLANNED` 关闭且未入库（当时为旧版）；不得再发起真实投稿。2026-12-29 15:12 同生产环境、同子账号凭据下用隔离临时函数实际调用 `security.msgSecCheck` 返回 `attempted=true, ok=true, code=0, suggest=pass`，临时函数已回收且未再创建投稿；新版部署后无成功有效投稿，收窄后完整生产投稿链路未重跑。2026-12-29 15:59 开发者工具模拟器对新版 `submitStoreIssue` 做一次严格空输入调用，按预期返回 `VALIDATION_FAILED` 7 条，未入库或新增 Issue（模拟器结果不替代真机）；2026-12-29 15:59 生产地图清单、上海包（38 家可见门店、19 条目击、8 个盒号）与 `store-sh-056` 详情只读核验通过（时点记录，后续数据投影会更新）。生产 PG Document 核实 `submission_limits` 客户端禁止读写，仅有 2 条历史记录（历史 `data` 嵌套），`expireAt` 为写入后 7 天但无 TTL 索引；例行人工核对过期日期，未决记录不能自动删除。限流/幂等/隐私拒绝/5xx pending 联调、完整事务/TTL、权限与内容安全回归、真机仍未验收，不等同可上线。`cloudfunctions/` 打包白名单严格仅含 `getMapData`、`submitStoreIssue` 两项；`cleanupExpiredSubmissionLimits` 位于独立 `maintenance/` 目录不纳入打包，生产 cbf V2 不支持其 `TRIGGER_SRC` 定时清理，不能视为已自动清理（见 [docs/runbook.md](docs/runbook.md)）。

> 区分历史测试与当前构建：`docs/testing.md` 及本仓库历史记录中标注为 2026-12-27 等日期的门店/目击/盒号与详情检查数量（包括首版快照）均为当时的历史测试记录，不代表当前构建；当前口径以上述 `manifest.json` 与构建产物为准。本段不改动任何发布门禁或上线检查标记。

## 网页全国功能与微信兼容边界（当前口径）

完整说明见 [docs/web-guide.md](docs/web-guide.md)。核心边界：

- **微信小程序与 `dist/`、`map-data/` 保持上海兼容**：默认 `go run ./cmd/arkmap build` 仍只生成上海公开数据（`dist/`、`miniprogram/data/`、`review/data/`、`data/manifest/`），供小程序与既有 `map-data/` 链路使用；不改变微信工程、云函数与生产配置。
- **网页全国通道独立构建**：`go run ./cmd/arkmap build --web` 只写 `dist-web/`（不触碰 `dist/`、小程序数据与 `review/data/`），包含 `index.json`、`manifest.json`、`cities/<id>.json`、`catalog/boxes.json`、`stores/<id>.json`，同根发布到 `web-map-data/`；结构与 `dist/` 同构，`manifest` 只包含有公开店的城市。`index.json` 按 `data/cities.json` 全部 20 城顺序列出 `{version, cities:[{id,name,prefix,bounds,target,count}]}`（`count` 为公开可见数，0 也保留，版本与全国 manifest 一致）。目标值仅为 20 城规划，**不代表已收录或已覆盖**；实际各城 `count` 以线上 [index.json](https://shendeguize.github.io/arkmap/web-map-data/index.json) 与 [coverage.json](https://shendeguize.github.io/arkmap/data/coverage.json) 为准（截至 2026年12月30日版本 `2026.12.30-549ab8f5` 的示例快照仅上海、北京、深圳有公开门店，其余 17 城为 0；不代表当前覆盖情况）。
- **协作台聚合统计**：`data/coverage.json`（由 `node scripts/store-coverage.mjs --out ...` 离线生成）固定为 `{cities:[{id,name,target,visible,eligible,pending,stale,duplicates,arknights}], totalEligible, totalTarget}`，仅汇总数，不公开门店明细；缺失时协作台自动降级。相关说明见 [docs/store-coverage.md](docs/store-coverage.md)。
- **公开网页读取统一使用相对路径**：查店页与投稿页只读同站 `./web-map-data/`（上海旧渠道保留 `./map-data/` 兼容回退）；不引入外部 CDN、不在前端存放任何凭据。
- **网页投稿与本机收藏**：<https://shendeguize.github.io/arkmap/contribute.html>（`type` 为 `new-store` / `update-store` / `observation` / `closure-move`，城市列表来自线上 `web-map-data/index.json`，使用 `contribute.js`/`contribute.css`；`store` 仅用于关联已有门店的 `update-store` / `observation` / `closure-move`，新增门店不关联已有门店，误带 `store` 会被忽略并提示）只在浏览器内存中整理字段、校验与预览，最终跳转 GitHub Issue Form（如 `https://github.com/shendeguize/arkmap/issues/new?template=new-store.yml&city=上海`，字段按其模板 ID 预填）。**需登录 GitHub 账号，内容公开可见、不匿名，并由本人手动确认/勾选隐私确认**；不会自动勾选或自动提交，也不保存草稿。公开查店页的收藏与逛店路线仅保存在浏览器 localStorage（按城市分隔、仅门店 ID），可清理/导出/分享；分享链接会带 `city`、筛选或 `route` 门店 ID，可能暴露行程偏好，请注意隐私。
- **展示与导航边界**：公开网页地图是基于公开坐标的门店分布示意图（不接在线底图）；门店坐标多为商场/建筑或大致区域精度，到店按楼层/现场核对；导航为高德地图外跳（小程序仍走微信地图能力）；目击记录不代表实时库存；任何投稿均需人工审核，不会自动发布或自动上图。
- **整站发布流程**：`.github/workflows/pages.yml` 依次执行 `go run ./cmd/arkmap build`（上海兼容 `dist/` → `map-data/`）与 `go run ./cmd/arkmap build --web`（全国 `dist-web/` → `web-map-data/`），再运行 `node scripts/pages-data.mjs --source dist --web-source dist-web --hub review --out .pages-site` 与 `node scripts/pages-data.mjs --verify .pages-site`，仅在 `--verify` 通过后上传 `.pages-site`。发布仍由人工审核（`status/reviewed`）与 `workflow_dispatch` 门禁控制；本地构建/测试通过不等于线上已部署，实际版本以 Actions 运行与线上产物为准。
- **每周门店复核（只读）**：`.github/workflows/weekly-store-review.yml` 每周一北京时间 09:00 运行并支持手动 `workflow_dispatch`，只产出只读 JSON + Markdown 报告（Job Summary 与 14 天 artifact），不写数据、不建 Issue、不自动撤店/上图/发布。在线模式仅访问固定官方白名单（Animate、翻翻动漫/三月兽、三丽鸥中国、阅文好物官网目录），不覆盖小红书/微信等平台，失败或页面变化标“待查”，闭店/搬迁关键词仅提示人工复核，不自动认定；详见 [docs/weekly-store-review.md](docs/weekly-store-review.md)。`scripts/store-coverage.mjs` 为离线只读覆盖汇总（仅聚合数，不联网、不写 `data/`、不改审核状态，`--details` 仅供本地审核）；小红书 20 城人工取证工具为离线只读，不联网不抓取，见 [docs/research/xhs-national.md](docs/research/xhs-national.md)。

## 架构

```text
小红书/新闻/公开攻略/官方账号/玩家投稿
                ↓
GitHub Issue Forms（结构化字段） 或 小程序 submitStoreIssue 云函数
                ↓
GitHub Actions 自动校验、查重、打标签
                ↓
GitHub Pages 社区协作台（纯静态，无 Token）
                ↓
有权限的协作者自愿添加 status/reviewed
                ↓
Actions 再次校验 → 写入 data/ → 构建城市包/目录 → 提交并推送
                ↓
GitHub Pages `map-data/`（当前实际分发路径，由 `.github/workflows/pages.yml` 白名单打包 `dist/`；云存储 / 静态 CDN 为可选替代）→ 微信小程序按版本下载并缓存
                ↓
手机端按城市浏览、搜索、排序、地图导航
```

- **读链路**：GitHub 公开数据 → Actions 构建 `manifest.json`、城市包、门店详情、盒号目录 → GitHub Pages `map-data/`（当前实际分发路径；云存储/CDN 为可选替代）或只读云函数 `getMapData` 转发 → 小程序按版本缓存；不读取定位，浏览、搜索、排序全部在手机端完成。
- **写链路**：小程序结构化表单 → `submitStoreIssue` 云函数（限流、幂等、内容安全、转公开 Issue）→ 标签状态机 → Actions 自动入库。
- **协作**：开放协作、自愿参与、无人负责、自动降级。没有城市负责人、排班、审核时限、KPI 或排行榜；审核权限只是能力，不是职责。

## 仓库结构

```text
arkmap/
├─ data/                    # 结构化公开数据
│  ├─ stores/               # 一家店一个 JSON
│  ├─ observations/         # 一条目击一个 JSON
│  ├─ catalog/boxes/        # 一个盒号一个 JSON
│  └─ manifest/             # 构建清单与新鲜度报告
├─ schemas/                 # JSON Schema
├─ cmd/arkmap/              # Go CLI 入口（validate/build/issue/apply/maintain/serve/e2e）
├─ internal/arkmap/         # Go 核心：Schema 校验、构建、Issue 状态机、云函数模拟、HTTP 服务
├─ scripts/                 # 历史 Node 脚本（仅兼容/JS 测试保留；生产自动化已迁移 Go）
├─ review/                  # GitHub Pages 社区协作台（纯静态）
├─ miniprogram/             # 微信小程序（原生 JS + WXML + WXSS）
├─ cloudfunctions/          # submitStoreIssue、getMapData 云函数（cloud-v* 打包白名单仅此两项）
├─ maintenance/             # 独立维护函数 cleanupExpiredSubmissionLimits（生产兼容性待确认，不纳入 cloud-v* 打包）
├─ .github/                 # Issue Forms 与 Actions 工作流
├─ docs/                    # 配置、Schema、隐私、应急、研究记录
├─ tests/                   # node:test：小程序页面模拟 + 云函数 JS 模拟
└─ go.mod
```

## 本地开发

**主工具链为 Go 1.23+**（数据校验、构建、Issue 入库、维护、链接检查、部署与 E2E 模拟全部由 Go CLI 完成）。
Node.js 24+ 仅用于微信小程序/云函数的 JS 模拟测试与历史脚本兼容。

```bash
npm install        # 仅 JS 测试需要
npm run validate   # Go：Schema + 坐标/日期/隐私/重复候选校验
npm run build      # Go：生成 dist/、miniprogram/data/、review/data/、data/manifest/
npm test           # go test ./... + node --test tests/*.test.mjs
npm run e2e        # Go：全流程端到端模拟（临时仓库，不联网）
npm run check      # validate + build + test + e2e
npm run serve      # Go：本地 HTTP 服务（协作台 + /dist/ 数据 + /api/submit 模拟）
```

也可以直接使用 Go CLI：

```bash
go test ./...
go run ./cmd/arkmap validate
go run ./cmd/arkmap build
go run ./cmd/arkmap build --web
go run ./cmd/arkmap e2e
go run ./cmd/arkmap serve --addr 127.0.0.1:8787
```

网页全国数据与整站打包、覆盖统计、每周复核的本地命令及临时副本测试建议见 [docs/web-guide.md](docs/web-guide.md)（双路构建互不覆盖；避免在工作树生成非预期产物）。

测试覆盖说明见 [docs/testing.md](docs/testing.md)：包含 Go 数据/构建/Issue/云函数/HTTP 服务测试、JS 小程序页面模拟、全流程 E2E 模拟与性能缓存验证。

### 小程序

> 以下第 3–6 条包含 2026-12-27 模拟器与 dev 环境实测历史记录；其中的版本、门店/盒号数量等以当时为准，不代表当前构建。2026-12-28 当前 `cloudEnv` 已切换为生产环境，当前状态与脱敏证据见各条及 [docs/launch-checklist.md](docs/launch-checklist.md)。当前构建口径见上节“当前数据”，真机验收仍未完成，模拟器/预览不替代真机。

1. 用微信开发者工具打开仓库根目录（`project.config.json` 已配置 `miniprogramRoot` 与 `cloudfunctionRoot`）。
2. `project.config.json` 的 `appid` 已填入 AppID（非 `touristappid`）；仅在更换小程序账号时需要修改。
3. `miniprogram/config.js` 的 `cloudEnv` 已填入云开发环境 ID（2026-12-28 当前为生产环境，已由 dev 环境切换）；`dataBaseUrl` 默认指向 GitHub Pages 静态数据 `https://shendeguize.github.io/arkmap/map-data`，由 `.github/workflows/pages.yml` 在 main 自动构建 `dist/` 后按白名单打包 `map-data/` 并部署（当前实际分发路径，无需另购云存储；云存储/CDN Secrets 仅为可选替代），按 `manifest` 版本增量下载；拉取失败先用本地缓存、无缓存再回退 `miniprogram/data/bundled.js` 内置兜底数据。2026-12-28 `release-readiness --online --github` 只读核验：线上 manifest 与全部可见门店详情、城市包核对通过且版本与本地交付一致（非回退），但仍存在未完成人工/未知项和三项真机 `pending`，`verdict=not_ready`。2026-12-27 微信官方模拟器隔离副本开启 `urlCheck=true` 冷启动页面实测命中远程数据（`source=remote`、`stale=false`、未捕获异常 0）；2026-12-28 生产环境官方模拟器隔离副本冒烟 16/16 项通过，加载 33 家可见门店（模拟器结果不替代真机）；直连 `https://shendeguize.github.io` 仍未配置为 request 合法域名（仅影响直接 HTTPS 回退路径）；真机未验收。
4. `submitStoreIssue`：dev 环境已部署并验证 Active；生产当前 Active、timeout=14 秒，以双 SDK v2 运行、所需变量已配置（控制面确认 `GITHUB_REPO` 匹配且其余非空）。2026-12-29 15:51:33（北京时间）仅部署 `cloud-v0.3.6` 的投稿函数代码，回读 7/7 清单一致、timeout=14 秒、Node.js 20.19、环境配置未变；`getMapData` 未重新部署，旧 3 个必需文件也与新包一致（`getMapData` 云端附加无依赖 `package-lock.json` 不在 tag 内），SDK 版本与锁一致。2026-12-29 13:59 唯一一次真实生产投稿经 `msgSecCheck` 通过并创建公开 Issue #8，15 秒后以 `NOT_PLANNED` 关闭且未入库（当时为旧版）；不得再发起真实投稿。2026-12-29 15:12 同生产环境、同子账号凭据下隔离临时函数实际调用 `security.msgSecCheck` 通过（`attempted=true, ok=true, code=0, suggest=pass`），临时函数已回收且未再创建投稿；新版部署后无成功有效投稿，收窄后完整生产投稿链路未重跑。2026-12-29 15:59 开发者工具模拟器对新版投稿做一次严格空输入调用，按预期返回 `VALIDATION_FAILED` 7 条，未入库或新增 Issue（不替代真机）。PG Document 核实 `submission_limits` 客户端禁止读写（2 条历史记录、历史 `data` 嵌套、7 天 `expireAt`、无 TTL 索引），例行人工核对过期日期、未决记录不能自动删除。其余投稿联调、完整事务/TTL、权限与内容安全回归、真机均未验收。`cleanupExpiredSubmissionLimits` 未部署且生产 cbf V2 不支持其 `TRIGGER_SRC` 定时清理，人工处理见 [docs/runbook.md](docs/runbook.md)。
5. `cloudfunctions/getMapData` 只读数据云函数：无第三方依赖，仅接受 `manifest.json`、`catalog/boxes.json`、`cities/shanghai.json`、`stores/store-sh-NNN.json` 白名单路径，固定向 `https://shendeguize.github.io/arkmap/map-data/` 发起 HTTPS（拒绝重定向、非 200、超 2 MB、超时与结构非法响应），不读取/记录用户数据；进程内缓存 60 秒、最多 64 条，失败不缓存。配置 `dataCloudFunction: 'getMapData'` 后优先走云函数，失败依次回退 HTTPS、本地缓存与内置数据（`dataBaseUrl` 为空时仅用内置数据）。dev 与生产当前均 Active（生产 timeout=7 秒）；`getMapData` 未重新部署，旧 3 个必需文件也与 `cloud-v0.3.6` 新包一致（云端附加无依赖 `package-lock.json` 不在 tag 内）；独立副本开启 `urlCheck=true` 模拟器真实 `callFunction` 成功（非法路径返回 `INVALID_PATH`）。云函数调用走 `cloudEnv` 独立环境，不依赖 request 合法域名；直接 HTTPS 回退仍需在微信后台添加 `https://shendeguize.github.io`（当前未配置）。真机未验收，模拟器不替代真机。部署方式与缓存/限额见 [docs/runbook.md](docs/runbook.md) 与 [docs/testing.md](docs/testing.md)。
6. 开发者工具模拟器冒烟通过、`cli preview` 已生成预览包（均不替代真机验收）；2026-12-27 官方模拟器隔离副本 `urlCheck=true` 冷启动页面实测 `source=remote`、`stale=false`（详见第 5 条）；2026-12-28 生产环境官方模拟器隔离副本冒烟 16/16 项通过、加载 33 家可见门店，空投稿返回 `VALIDATION_FAILED`；2026-12-29 15:59 开发者工具模拟器对新版投稿做一次严格空输入调用返回 `VALIDATION_FAILED` 7 条（未入库或新增 Issue），2026-12-29 15:59 生产地图清单、上海包（38 家可见门店、19 条目击、8 个盒号）与 `store-sh-056` 详情只读核验通过（时点记录，后续数据投影会更新；模拟器结果不替代真机）；真机验收状态见 [docs/testing.md](docs/testing.md) 与 [docs/launch-checklist.md](docs/launch-checklist.md)。
7. 低风险自动审核工作流（`.github/workflows/auto-review.yml`）与 CLI `auto-review` / `rollback-auto` 已本地接入，默认关闭；当前仓库变量 `ARKMAP_AUTO_REVIEW=false` 明确关闭，不影响已审核发布；历史 #7 仅本地 dry-run 成功，线上真实回滚未执行。

### 数据修改

手工或脚本修改 `data/` 后，运行 `npm run check`，再运行 `npm run build` 并提交 `data/`、`miniprogram/data/`、`review/data/` 与 `data/manifest/` 的变更。`npm run build:web` 只生成网页全国通道的 `dist-web/`，不触碰上述上海兼容产物；`data/coverage.json` 由 Pages 打包流程在临时站点中生成，不提交到仓库。

## 社区协作

- 社区投稿入口：GitHub Issue Forms（新增门店 / 信息修正 / 商品盒号目击 / 闭店搬迁）。小程序投稿经 `submitStoreIssue` 进入公开 Issue；投稿失败或服务不可用时停留在页内、保留表单并提示稍后重试，不再降级到 GitHub。提交/评论需登录 GitHub 账号，内容公开可见、不匿名，“隐私确认”须本人手动勾选。
- 网页投稿引导（公开入口）：<https://shendeguize.github.io/arkmap/contribute.html>（`type` 为 `new-store` / `update-store` / `observation` / `closure-move`，城市选项来自线上 `web-map-data/index.json`；`store` 仅用于关联已有门店的修正/目击/闭店搬迁，新增门店误带 `store` 会被忽略并提示）。仅在浏览器内存中整理字段、校验与预览并跳转 GitHub Issue Form，不保存草稿、不自动提交/自动发布；最终需登录 GitHub 并由本人手动勾选隐私确认；详见 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [docs/web-guide.md](docs/web-guide.md)。
- 协作台：<https://shendeguize.github.io/arkmap/hub.html>（只读；GitHub Pages 纯静态，不放任何 Token，不提供站内登录或写入）
- 公开地图数据（微信/旧渠道上海兼容）：<https://shendeguize.github.io/arkmap/map-data>（由 `.github/workflows/pages.yml` 在 main 按白名单打包 `dist/` 并部署，仅上海；当前版本以线上 `manifest.json` 为准）。网页全国数据由同一工作流按白名单发布到同根 `web-map-data/`（仅含公开可见门店；含全国索引 `index.json` 及有公开门店城市的城市包，其余城市按 `count=0` 保留在索引中），`data/coverage.json` 仅汇总数；说明见 [docs/web-guide.md](docs/web-guide.md)，线上是否已更新以 Actions 运行结果为准。
- 隐私政策：https://shendeguize.github.io/arkmap/privacy.html
- 用户协议：https://shendeguize.github.io/arkmap/terms.html
- 标签与状态机：[docs/labels.md](docs/labels.md)、[docs/automation.md](docs/automation.md)。
- 贡献规则：[CONTRIBUTING.md](CONTRIBUTING.md)。
- 隐私说明：[docs/privacy.md](docs/privacy.md)；公开页面：[privacy.html](https://shendeguize.github.io/arkmap/privacy.html)、[terms.html](https://shendeguize.github.io/arkmap/terms.html)。
- 应急与回滚：[docs/runbook.md](docs/runbook.md)。

## 许可

- 代码：[MIT](LICENSE)
- 项目自行整理的结构化数据：[CC BY 4.0](DATA-LICENSE.md)
- 第三方内容（官方美术、笔记原文、图片、带非商业限制的数据库）不随本项目许可授权。

## 相关文档

- [docs/setup.md](docs/setup.md) — 账号、云开发、GitHub Pages、Secrets 配置
- [docs/releases/v0.3.5.md](docs/releases/v0.3.5.md) — v0.3.5 发布说明（submitStoreIssue V2 双实例运行时与依赖更新；仅 GitHub 云函数只读源码包；生产当前已部署 `cloud-v0.3.6`，尚未完整验收、未上架）
- [docs/releases/v0.3.4.md](docs/releases/v0.3.4.md) — v0.3.4 发布说明（维护函数移出 cloudfunctions/ 后的云函数打包修复；仅 GitHub 云函数只读源码包，未部署、未上架）
- [docs/releases/v0.3.3.md](docs/releases/v0.3.3.md) — v0.3.3 发布说明（生产配置候选，待验证；已构建 GitHub Release 包，开发版有本地上传记录，未提审、未上架/未正式发布）
- [docs/releases/v0.3.2.md](docs/releases/v0.3.2.md) — v0.3.2 历史版本说明（仅 GitHub 发布包；微信小程序尚未上架）
- [docs/releases/v0.3.1.md](docs/releases/v0.3.1.md) — v0.3.1 补丁发布说明（GitHub Release 已发布，仅构建包；微信小程序尚未上架）
- [docs/releases/v0.3.0.md](docs/releases/v0.3.0.md) — v0.3.0 发布说明（历史记录，微信小程序尚未上架）
- [docs/data-schema.md](docs/data-schema.md) — 数据模型、状态、新鲜度与坐标规则
- [docs/automation.md](docs/automation.md) — Issue Forms、标签、Actions 状态机与安全
- [docs/privacy.md](docs/privacy.md) — 个人主体边界、定位与隐私
- [docs/web-guide.md](docs/web-guide.md) — 网页全国数据契约、投稿预填、本机收藏/行程、双路构建与发布流程
- [docs/runbook.md](docs/runbook.md) — 停止投稿、停止发布、回滚、撤店、轮换 Token
- [docs/research/shanghai-2026-12.md](docs/research/shanghai-2026-12.md) — 第一版数据研究记录
- [docs/testing.md](docs/testing.md) — 测试、云函数/小程序模拟与 E2E 验证
- [docs/store-coverage.md](docs/store-coverage.md) — 门店覆盖统计（仅汇总数）
- [docs/weekly-store-review.md](docs/weekly-store-review.md) — 每周只读门店证据复核
- [docs/research/xhs-national.md](docs/research/xhs-national.md) — 全国 20 城小红书人工取证工具（离线人工检索）
- [docs/tag-release.md](docs/tag-release.md) — 客户端标签 `vX.Y.Z` 自动发布与云函数标签 `cloud-vX.Y.Z` 只读源码包流程（两类标签独立）
- [docs/launch-checklist.md](docs/launch-checklist.md) — 上线检查清单
- [docs/wechat-registration.md](docs/wechat-registration.md) — 微信小程序注册、备案、云开发与审核指引
