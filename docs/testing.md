# 测试与模拟验证

## 命令

```bash
go test ./...                 # Go：数据/构建/Issue/云函数/HTTP 服务/端到端测试
npm run test:js               # JS：小程序页面模拟 + 云函数 Node 模拟
npm run validate              # Go：数据 Schema / 坐标 / 日期 / 隐私 / 重复候选
npm run build                 # Go：生成 dist/、miniprogram/data/、review/data/、data/manifest/
npm run e2e                   # Go：全流程端到端模拟（临时仓库，不联网、不改当前仓库）
npm run check                 # validate + build + Go/JS tests + e2e
go run ./cmd/arkmap serve     # Go 本地服务：协作台 + /dist/ + /api/submit 模拟
```

## 覆盖层次

### 1. Go 工具链测试（`go test ./...`）

- `internal/arkmap/validate_test.go`：首版数据 50/30/16/7、Manifest Schema、越界坐标拦截；
- `internal/arkmap/issue_test.go`：Issue Form 解析、标签计划、新增门店/目击/闭店入库、隐私拒绝；
- `internal/arkmap/cloud_test.go`：Go 云函数模拟（校验、正文反解、幂等、每日限流、隐私、内容安全）；
- `internal/arkmap/server_test.go`：HTTP `/healthz`、静态协作台、`/dist/`、`/api/submit` 成功/幂等/非法 JSON；
- `internal/arkmap/e2e_test.go`：新鲜度、距离、ID 生成、稳定序列化与全流程 E2E 模拟；
- `internal/arkmap/auto_review_test.go`、`internal/arkmap/auto_channel_test.go`：自动审核白名单（楼层纠错、名称/商场格式规范、纯目击不改门店核验日期）、转人工回退（地址/坐标/实质改名/搬迁闭店/未知门店或盒号/缺来源/有告警/重复目击）、`ApplySubmissionToData` 的自动写入护栏（`Auto` 选项）、默认关闭与独立限额、幂等发布及 `rollback-auto` 数据恢复；CLI `auto-review` / `rollback-auto` 与工作流 `auto-review.yml` 已本地落盘（默认关闭，需仓库变量 `ARKMAP_AUTO_REVIEW=1`，当前未启用、未在远端验证）。

Go 代码全部使用标准库，无第三方依赖，可离线构建；JSON Schema 使用内置的 draft-07 子集校验器。

### 2. JS 侧兼容与模拟测试（`npm run test:js`）

- `tests/validate.test.mjs`：数据量与 Manifest 同步、多来源印证规则、越界坐标拦截（数量断言随数据增长自动适配）。
- `tests/build.test.mjs`：新鲜度分级、距离计算、上海范围、稳定序列化与来源去重。
- `tests/issue.test.mjs`：Issue Form Markdown 解析、新增/目击/闭店入库、手机号隐私拒绝、来源标签保留。

#### 云函数模拟

- `tests/cloud.test.mjs`、`tests/reservation.test.mjs` 直接加载 `cloudfunctions/submitStoreIssue/lib.js`、`handler.js` 与 `reservation.js`，用共享内存 DB（mock 事务，乐观冲突检测）、mock 微信上下文、mock 内容安全接口、mock GitHub HTTPS 响应模拟：
  - 合法投稿 → 创建 Issue 载荷 → 用小程序/Issue intake 的解析器反解并校验；
  - 同一 `requestId` 幂等；同一 OpenID 每日 5 次限流；隐私字段拒绝；内容安全接口风险拒绝；
  - GitHub API 首次 500 不重试（避免重复创建 Issue），429 时重试一次；
  - 事务预占（`reservation.js`：`reserve` / `finish` / `release`）：双实例并发同一 `requestId` 只创建一次 Issue，另一实例返回 `PENDING`（“投稿正在处理中，请勿重复提交，请稍后重试”）；并发不同 `requestId` 不超过每日上限；幂等记录按 OpenID 隔离；
  - 配置安全校验：`OPENID_HASH_SALT` 缺失/纯空格/旧公开默认 `arkmap-local-salt`、`GITHUB_ISSUE_TOKEN` 缺失/空白、`GITHUB_REPO` 非法/空白时，在内容安全上送、数据库预占与 GitHub 请求之前返回通用失败（不泄露配置名或令牌），不产生预占/不建 Issue；`ARKMAP_SKIP_SECURITY=1` 不会跳过真实内容安全检测；异常日志仅输出固定类别；
  - 明确未发送的失败（429 重试耗尽）释放预占并回退计数，可用同一 `requestId` 重试成功；缺失/空白/旧默认盐、缺失/空白 Token 等在预占前安全失败，不产生待释放预占，管理员恢复配置后用原 `requestId` 重试即可成功；
  - 已配置盐与 Token 时，内容失败不预占，正常与重复请求保持原行为；缺省 `GITHUB_REPO` 沿用默认合法仓库；
  - 5xx 或网络异常属于**不确定结果**：不释放预占，后续同一 `requestId` 返回 `PENDING` 且不再调用 GitHub（人工核查与清理见 [runbook.md](runbook.md)）；
  - 限流/预约数据库异常或事务不可用时拒绝提交且不发送、缺少调用身份时拒绝、GitHub 失败不泄露内部错误或令牌；`-502004`（集合数量超限）、集合不存在等服务异常不按“文档不存在”误判，拒绝且不发送 GitHub；
  - 真实 SDK 经 `get` 返回的文档带只读 `_id` 字段；`finish` / `release` 写回前剔除 `_id` / `_openid`，不将只读字段写回数据库（文档不存在仍按未找到处理）；
  - 内容安全接口异常 fail-closed、返回 review 拒绝、携带 OpenID 且截断过长文本；
  - 换行注入/非法日期/非有限坐标/异常来源链接拦截、Issue 标题层级不可伪造；
  - 限流提示不再引导跳转 GitHub；搬迁 / 目击投稿正文与 intake 解析契约一致。

实测（2026-12-28）：`node --test tests/cloud.test.mjs tests/reservation.test.mjs` 共 **54 项通过**（`cloud.test.mjs` 40 项 + `reservation.test.mjs` 14 项，fail=0）。

> 以上均为 Node 内存 mock，**不等于真实云开发环境已验证**：`handler.js` / `index.js` 已接入数据库事务预占（`reservation.js` 写入 `submission_limits` 的 `daily_*` / `req_*` 文档，`expireAt` 为当前时间 + 7 天 `Date`），但真实云数据库事务与并发冲突重试、集合与 `expireAt` TTL 索引策略均尚未验证；代码写入的 `expireAt` 不能视为自动清理承诺，必要时人工清理。`openidHash`（含盐）同时用于 `daily_*`/`req_*` 键与幂等，修改 `OPENID_HASH_SALT` 前须核查历史 pending 与已生成公开 Issue，避免重复发送。

#### 开发环境云函数部署与输入校验（2026-12-27）

使用官方 CLI 增量部署 `submitStoreIssue` 至 dev 环境，实测：
- 函数状态 Active；回下载 `reservation.js`、`lib.js`、`handler.js` 的 SHA 与本地一致，入口配置与依赖未变；
- 微信模拟器发起 3 次非法输入调用，均返回 `VALIDATION_FAILED`（含不存在日期），未创建 Issue。

> 仅标明**开发环境输入校验已验证**：真实事务、TTL 索引、环境变量、有效投稿（成功/隐私拒绝/限流/幂等/内容安全/5xx pending）、模拟器/预览以外的真机未验收，不得据此将云函数联调项标为通过。

`index.js` 只负责注入真实的 `wx-server-sdk` 与 HTTPS 请求；核心逻辑在 `lib.js` / `handler.js` / `reservation.js`，不依赖云环境即可测试。

#### 只读数据云函数 `getMapData`（2026-12-27）

`cloudfunctions/getMapData`（`index.js` / `lib.js` / `package.json`，无第三方依赖）只读转发已发布公开数据：仅接受 `manifest.json`、`catalog/boxes.json`、`cities/shanghai.json`、`stores/store-sh-NNN.json` 白名单路径，固定向 `https://shendeguize.github.io/arkmap/map-data/` 发起 HTTPS 请求，拒绝重定向/非 200/超 2 MB/超时（5 秒）/结构非法响应，不读取或记录用户数据；进程内缓存 60 秒、最多 64 条，失败不缓存。小程序 `miniprogram/config.js` 配置 `dataCloudFunction: 'getMapData'` 后优先调用，失败依次回退 `dataBaseUrl` HTTPS、本地缓存与内置数据（`dataBaseUrl` 为空时仍只用内置数据）。云函数调用使用 `cloudEnv` 对应的独立云开发环境，不依赖 request 合法域名；直接 HTTPS 回退路径仍受 request 合法域名限制（当前直连域名未配置，不影响经云函数的远程更新）。

- 单元/集成：`node --test tests/get-map-data.test.mjs` 共 13 项，其中 1 项默认跳过（真实读取已发布源的联网项需 `ARKMAP_RUN_ONLINE_TESTS=1` 单独运行；其余覆盖正常四类数据、非法路径拒绝且不触网、超时、重定向/超限、无效 JSON、结构校验、缓存命中/过期/失败不缓存、缓存上限、投稿函数文件未改动）；应在干净提交的隔离副本上验证为 12 项通过、1 项默认跳过，工作树未提交改动时不得将该一致性检查记为通过。
- 部署与模拟器实测（2026-12-27）：已部署到当前 dev 云环境并确认 Active，云端 `index.js`、`lib.js`、`package.json` 与本地一致；在独立副本开启 `urlCheck=true` 的微信官方模拟器中真实 `callFunction` 成功——公网版本 `2026.12.27-0e6393a3`、30 门店、7 盒号、`store-sh-050` 详情两条目击（`obs-sh-011`、`obs-sh-012`），非法路径返回 `INVALID_PATH` 被拒。
- 页面实测（2026-12-27）：微信官方模拟器、隔离副本、`urlCheck=true` 冷启动，远程数据命中（`source=remote`、`stale=false`），版本 `2026.12.27-0e6393a3`、30 家门店；门店 `store-sh-050` 两条目击、搜索“三月兽”命中 2 家、盒号 `52.0` 命中 1 条，未捕获异常 0。直连 `https://shendeguize.github.io` 域名仍未配置（不影响云函数通道远程更新）；真机未验收。
- 限制：仅 dev 环境模拟器验证，正式环境部署、真机 `callFunction`、调用量/费用告警与页面整体验收未执行；模拟器结果不替代真机或页面验收。部署、缓存、限额/费用与手工检查步骤见 [runbook.md](runbook.md) 第 7 节。

#### 小程序页面模拟

- `tests/helpers/miniprogram-harness.mjs`：mock `wx`、`Page`、`getApp`、`setData`、存储、导航、剪贴板、云函数调用；保留位置接口桩位用于断言无定位版页面不会调用；支持模拟远端 `wx.request` 与请求计数。
- `tests/miniprogram-sim.test.mjs`：
  - 附近页：加载 30 家门店、按相关度/核实/最近核对排序、地图标记点击跳转、商圈手选与等级/已核实组合筛选、清除筛选与空态、同城回页/下拉刷新保留筛选与切城重置、无定位入口与接口调用；
  - 城市页：读取 manifest、选择城市并写本地存储；
  - 门店详情：来源/目击/盒号渲染、GCJ-02 导航、复制地址、盒号搜索跳转、纠错/目击入口；
  - 搜索页：门店搜索、盒号/干员搜索、盒号关联门店、最近搜索记录；
  - 投稿页：无选点/坐标输入、仅填地址的本地校验与错误展示、未配置云环境时保留表单并提示稍后重试（不跳转/不复制 GitHub）、配置云环境后调用 `submitStoreIssue` 且不伪造坐标；
  - 来源/关于页：统计与版本；
  - 性能：远端 manifest/城市包/盒号目录/门店详情的内存缓存与并发请求去重；清除缓存后重新请求。
- `tests/remote-data.test.mjs`：远程版本命中与重启后切换新版本、断网先用缓存/无缓存回退内置并标记 `stale`、损坏或版本不一致响应不写缓存、断网恢复后重新拉取、`dataBaseUrl` 为空时只读内置数据。
- `tests/submit-ux.test.mjs`：公开字段清单与坐标公开文案、成功仅返回投稿编号、隐私未确认阻止提交、未配置云环境/云函数异常/`ok:false` 时保留表单并提示稍后重试、页面已移除 GitHub 降级入口与复制按钮。
- `tests/freshness-ui.test.mjs`：附近/搜索/门店详情展示核验日期、缺失日期标未知、降级时标记可能过期、历史目击不宣称实时库存。

#### 真实开发者工具模拟器与真机验收

模拟器冒烟脚本 `tests/wechat-smoke.mjs` 连接微信开发者工具自动化端口，覆盖附近页（无定位/距离入口、商圈手选筛选、时效提示）、附近页卡片时效、门店详情时效、门店搜索、门店详情、盒号搜索、来源页、关于页、投稿页渲染与公开字段（无需填写坐标）、表单交互（6 个 input，无选点/手填坐标入口）、未填地址/未勾选隐私的本地校验拦截、收尾回到附近页；不触发真实云函数调用或投稿发布。

```bash
CLI=/Applications/wechatwebdevtools.app/Contents/MacOS/cli
"$CLI" islogin                         # 确认 CLI 已登录（实测 login=true）
"$CLI" open --project .                # 打开 IDE / 项目
"$CLI" auto --project . --auto-port 9420 --trust-project   # 开启自动化端口
ARKMAP_AUTOMATOR_DIR=/tmp/arkmap-automator node tests/wechat-smoke.mjs
```

实测记录（2026-12-27）：
- CLI 已登录；模拟器冒烟 `PASS 10 checks`（2026-12-27 历史记录，当时脚本版本；当前 `tests/wechat-smoke.mjs` 含 16 个 `check(` 调用，2026-12-28 未重新运行模拟器，实际结果以当时运行输出为准；当时 `console=0 exception=0`，数据 `source=bundled`，版本 `2026.12.26-0e6393a3`；`cloudConfigured=true`）。
- 远程数据联调（2026-12-27，`dataBaseUrl=https://shendeguize.github.io/arkmap/map-data`）：微信官方模拟器隔离副本 `urlCheck=true` 冷启动页面实测命中远程（`source=remote`、`stale=false`，版本 `2026.12.27-0e6393a3`、30 家门店；`store-sh-050` 两条目击、搜索“三月兽”2 家、盒号 `52.0` 命中 1 条、未捕获异常 0）。直连 `https://shendeguize.github.io` 仍未配置为 request 合法域名（仅影响直接 HTTPS 回退路径，不阻断经 `getMapData` 的远程更新）；真机仍未验收。
- `cli preview` 已生成开发预览包/预览图（日志显示 `preview` 成功，包体约 176.7 KB），但尚未用真机扫码走查；**开发预览与模拟器均不算真机验收**。

真机验收流程（尚未执行，不勾选 `launch-checklist.md` 真机项）：

1. `"$CLI" preview --project .` 生成真机预览二维码（或开发者工具“预览”），用本人微信扫码打开；
2. 真机逐项检查：附近（禁用位置后仍可浏览列表、手选商圈与城市）、搜索（门店/盒号）、门店详情、投稿、来源、关于、隐私政策/用户协议链接；
3. 投稿联调：成功（仅回执+投稿编号）、隐私拒绝、限流、幂等、内容安全各一次，并确认公开 Issue 无身份信息；
4. 联网/断网切换：远程数据、缓存、内置兜底与表单保留行为；
5. 记录设备、机型、微信版本、结果与截图，再勾选上线清单对应项。

模拟器通过不等于真机通过，也不等于云端云函数已联调通过；云端配置与版本需在微信开发者工具/云开发控制台核对。

### 3. Go 全流程端到端模拟

`go run ./cmd/arkmap e2e`（`internal/arkmap/e2e.go`）会：

1. 复制当前仓库到临时目录并初始化临时 git 仓库；
2. 用 mock 云函数创建“小程序投稿 → 公开 Issue”载荷；
3. 运行 Go `IssueIntake`（dry-run 语义），确认校验通过、标签计划正确；
4. 模拟协作者添加 `status/reviewed`，运行 Go `ApplyIssue --apply --no-push`，确认：
   - 新门店写入 `data/stores/` 且 `verification=reviewed`、记录 Issue 编号/审核人；
   - `data/manifest/`、`miniprogram/data/bundled.js`、`review/data/overview.json` 同步更新；
   - 产生发布提交；
5. 再走一遍目击记录投稿 → 入库 → 盒号 `52.0` 映射；
6. 运行全量校验；
7. 模拟门店超过 90 天未核对，运行维护脚本降级为 `dormant` 并重建；
8. 清理临时目录。

### 4. 线上/界面验证

- Pages 协作台可用 headless Chrome 截图或浏览器检查；已验证首屏统计、微任务卡片、待核实来源、最近数据、移动端导航与骨架加载。
- 微信开发者工具：CLI 登录、项目 AppID（非 `touristappid`）与 `cloudEnv`（当前为 dev 环境）状态以管理员本机实际检查为准；模拟器冒烟脚本当前含 16 个检查项，2026-12-27 历史记录为 `PASS 10 checks`（当时脚本版本），2026-12-28 未重新运行模拟器，当前是否通过以管理员实际运行输出为准。
- dev 环境云函数：2026-12-27 官方 CLI 增量部署后 Active，回下载 `reservation.js`、`lib.js`、`handler.js` SHA 与本地一致，入口配置与依赖未变；微信模拟器 3 次非法输入均返回 `VALIDATION_FAILED`（含不存在日期），未建 Issue；详见上文“开发环境云函数部署与输入校验”。
- 真机、云函数实际联调（成功/隐私拒绝/限流/幂等/内容安全/5xx pending）与后台审核发布链路仍待完成，见上文“真实开发者工具模拟器与真机验收”。
- 自动审核工作流（.github/workflows/auto-review.yml）与 CLI `auto-review` / `rollback-auto` 已本地接入，默认关闭（需仓库变量 `ARKMAP_AUTO_REVIEW=1`），尚未在远端启用或演练。

#### Pages 地图数据打包与就绪检查

`pages.yml` 已改为白名单打包（`scripts/pages-data.mjs` 生成 `.pages-site`，含协作台与 `map-data/`，并运行 `tests/pages-data.test.mjs`），随 `7c97276` 提交、`02d8b71` 上线。`check-map-endpoint.mjs` 只读检查远程 `map-data/`，要求 manifest、盒号目录、城市包与可见门店详情全部走远程（`source=remote`、`stale=false`），回退到缓存或内置均算未就绪；脚本不内置默认域名，需显式传 `--base-url` / `--data-url` 或环境变量。

```bash
go run ./cmd/arkmap build
node scripts/pages-data.mjs --source dist --hub review --out .pages-site
node scripts/pages-data.mjs --verify .pages-site
node --test tests/pages-data.test.mjs tests/map-endpoint.test.mjs
node scripts/check-map-endpoint.mjs --base-url https://shendeguize.github.io/arkmap
```

实测（2026-12-28）：`tests/pages-data.test.mjs` 与 `tests/map-endpoint.test.mjs` 共 17 项通过（`pages-data.test.mjs` 10 项 + `map-endpoint.test.mjs` 7 项，本地临时 HTTP 验证 `source=remote`、`stale=false`）。
- 上线前历史记录（2026-12-27）：线上就绪检查输出 `ready=false dataBaseUrl=https://shendeguize.github.io/arkmap/map-data ... FAIL manifest 未就绪：source=bundled stale=true HTTP 404`，当时线上 Pages 尚未部署 `map-data/`，小程序 `dataBaseUrl` 为空并走内置兜底。
- 上线后（2026-12-27，`02d8b71`）：`node scripts/check-map-endpoint.mjs --base-url https://shendeguize.github.io/arkmap` 输出 `ready=true dataBaseUrl=https://shendeguize.github.io/arkmap/map-data version=2026.12.27-0e6393a3 cities=shanghai(source=remote,stores=30,observations=14,version=2026.12.27-0e6393a3) catalog=remote/7 details=30/30 requests=33`，公网数据走远程非回退（`source=remote`、`stale=false`）。`miniprogram/config.js` 的 `dataBaseUrl` 默认指向该地址；2026-12-27 官方模拟器隔离副本 `urlCheck=true` 冷启动页面实测 `source=remote`、`stale=false`（版本 `2026.12.27-0e6393a3`、30 家门店）；直连域名仍未配置为 request 合法域名（不影响云函数通道远程更新）；真机未验收。

#### 本地发布就绪检查（release-readiness）

```bash
node scripts/release-readiness.mjs                  # 本地只读：配置、getMapData 配置/文件/依赖、定位调用/权限、云函数依赖包、工作流护栏、上线清单
node scripts/release-readiness.mjs --online --base-url https://shendeguize.github.io/arkmap  # 额外只读检查线上 map-data
node scripts/release-readiness.mjs --github         # 额外只读分页查询仓库级 ARKMAP_AUTO_REVIEW 与列表完整性（组织级/环境级仍未知）
node --test tests/release-readiness.test.mjs
```

实测（2026-12-27）：
- 上线前历史记录（`dataBaseUrl` 为空时）：本地 `blocked`，`blockers` 含 `DATA_BASE_URL_EMPTY`、`BUILTIN_FALLBACK_USED`、`CLOUD_ENV_DEV`；加 `--online --base-url https://shendeguize.github.io/arkmap` 另加 `MAP_DATA_FALLBACK`（`manifest 未就绪：source=bundled stale=true HTTP 404`）。
- 当前（2026-12-27，含 getMapData 配置/文件/无依赖校验与无定位调用/权限校验）：本地 `ok=true`、`readyForRelease=false`、`verdict=not_ready`、`blockers=0`、`manual=24`、`unknown=2`、`passed=16`、`failed=0`（`CLOUD_ENV_DEV_MANUAL_REVIEW` 为人工确认项；真机三项待办）；`--online --github --base-url https://shendeguize.github.io/arkmap`：`ok=true`、`verdict=not_ready`、`blockers=0`、`manual=25`、`unknown=1`、`passed=17`、`failed=0`，线上版本 `2026.12.27-0e6393a3` 新于本地内置 `2026.12.26-0e6393a3`，按新版本合法放行（`mapData.remoteNewer=true`、`stale=false`、30/30 详情、`errors=[]`）；`deviceEvidence.present=false`（3 项 `status:pending`）。
- 检查项说明：`map-cloud-function-config` 要求 `miniprogram/config.js` 的 `dataCloudFunction` 为 `getMapData`；`map-cloud-function-package` 要求 `cloudfunctions/getMapData/package.json` 存在且无第三方依赖；`map-cloud-function-files` 要求 `index.js`、`lib.js`、`package.json` 齐全；`miniprogram-location` 扫描 `miniprogram/` 下的定位 API 调用（`wx.getLocation`、`wx.chooseLocation`、`wx.getFuzzyLocation`、`wx.startLocationUpdate*`、`wx.onLocationChange`、`wx.choosePoi`）、`requiredPrivateInfos` / `scope.userLocation` 声明及 `app.json` 的 `permission` / `requiredPrivateInfos`；`miniprogram-app-json` 校验 `app.json` 可解析且 `pages` 含入口 `pages/nearby/nearby`。任一发现即阻塞。
- `--github` 语义：只读分页拉取仓库级 Actions 变量列表并校验 `total_count` 与条目数一致。列表完整且不存在 `ARKMAP_AUTO_REVIEW` → 人工项 `AUTO_REVIEW_REPO_VAR_UNSET`（仅说明仓库级未设置）+ 未知项 `AUTO_REVIEW_ORG_SCOPE_UNKNOWN`（组织级/环境级变量可能覆盖，未核对，不伪造通过、不宣称自动审核已关闭）；查询失败、404、分页/结构不完整 → 仅 `AUTO_REVIEW_REMOTE_UNKNOWN`（`enabled=null`），不宣称未设置。实测（2026-12-27）：仓库变量列表完整取回且 `ARKMAP_AUTO_REVIEW` 未设置，输出仓库级 unset 与组织级未知，`unknown=1`。
- 说明：在未安装云函数 `node_modules` 的干净副本中，`release-readiness` 会另报 `CLOUD_DEPS_MISSING`（需在副本内安装云函数依赖）；原工作区实测为上述 `blockers=0`。输出为脱敏 JSON（不输出完整 `cloudEnv` / AppID / 密钥）；`tests/release-readiness.test.mjs` 23 项通过（2026-12-28 复跑 23 项通过；含少真机证据不得报告可上线、线上新版本合法放行、旧数据/回退/依赖包缺失均阻塞、dev 环境仅人工确认项、getMapData 配置/文件/依赖缺失负例、定位调用/权限声明负例、远端变量作用域与查询异常不伪造结论）。
- 预检/只读就绪检查（`ok=true`、`blockers=0`）、测试通过或模拟器通过均**不等于实际部署或上线**：当前 `verdict=not_ready`，真机与人工项保持待办；不声称 PG Document、云开发环境、`security.msgSecCheck` 权限已开通或已验收，不弱化上线门槛。

## 说明

- Go 端到端模拟使用内存云函数服务与临时 git 仓库，不访问真实 GitHub API，也不会向当前仓库写入测试数据。
- 真实线上流程另做过一次 Issue #1 的发布验证并随后 revert + 删除测试 Issue；当前数据仍为 50 家门店 / 30 家可见。
