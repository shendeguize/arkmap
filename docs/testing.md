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
- `internal/arkmap/e2e_test.go`：新鲜度、距离、ID 生成、稳定序列化与全流程 E2E 模拟。

Go 代码全部使用标准库，无第三方依赖，可离线构建；JSON Schema 使用内置的 draft-07 子集校验器。

### 2. JS 侧兼容与模拟测试（`npm run test:js`）

- `tests/validate.test.mjs`：首版 50 家门店 / 30 家可见 / 16 条目击 / 7 个盒号；多来源印证规则；Manifest Schema；越界坐标拦截。
- `tests/build.test.mjs`：新鲜度分级、距离计算、上海范围、稳定序列化与来源去重。
- `tests/issue.test.mjs`：Issue Form Markdown 解析、新增/目击/闭店入库、手机号隐私拒绝、来源标签保留。

#### 云函数模拟

- `tests/cloud.test.mjs` 直接加载 `cloudfunctions/submitStoreIssue/lib.js` 与 `handler.js`，用内存 DB、mock 微信上下文、mock 内容安全接口、mock GitHub HTTPS 响应模拟：
  - 合法投稿 → 创建 Issue 载荷 → 用小程序/Issue intake 的解析器反解并校验；
  - 同一 `requestId` 幂等；
  - 同一 OpenID 每日 5 次限流；
  - 隐私字段拒绝；
  - 内容安全接口风险拒绝；
  - GitHub API 首次 500 自动重试一次；
  - 搬迁 / 目击投稿正文与 intake 解析契约一致。

`index.js` 只负责注入真实的 `wx-server-sdk` 与 HTTPS 请求；核心逻辑在 `lib.js` / `handler.js`，不依赖云环境即可测试。

#### 小程序页面模拟

- `tests/helpers/miniprogram-harness.mjs`：mock `wx`、`Page`、`getApp`、`setData`、存储、定位、导航、剪贴板、云函数调用；支持模拟远端 `wx.request` 与请求计数。
- `tests/miniprogram-sim.test.mjs`：
  - 附近页：加载 30 家门店、定位排序、地图标记点击跳转、等级/距离筛选、清除筛选、未授权定位降级；
  - 城市页：读取 manifest、选择城市并写本地存储；
  - 门店详情：来源/目击/盒号渲染、GCJ-02 导航、复制地址、盒号搜索跳转、纠错/目击入口；
  - 搜索页：门店搜索、盒号/干员搜索、盒号关联门店、最近搜索记录；
  - 投稿页：本地校验与错误展示、地图选点、未配置云环境时复制投稿内容降级、配置云环境后调用 `submitStoreIssue`；
  - 来源/关于页：统计与版本；
  - 性能：远端 manifest/城市包/盒号目录/门店详情的内存缓存与并发请求去重；清除缓存后重新请求。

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

- GitHub Actions：CI、Build and deploy data、Deploy community hub 均使用 Go CLI 执行校验/构建/E2E 模拟，并运行 JS 模拟测试。
- Pages 协作台可用 headless Chrome 截图或浏览器检查；已验证首屏统计、微任务卡片、待核实来源、最近数据、移动端导航与骨架加载。
- 微信小程序真机/开发者工具预览仍需在安装微信开发者工具并配置正式 AppID 后进行；当前已通过 Node 模拟覆盖页面逻辑与数据层。

## 说明

- Go 端到端模拟使用内存云函数服务与临时 git 仓库，不访问真实 GitHub API，也不会向当前仓库写入测试数据。
- 真实线上流程另做过一次 Issue #1 的发布验证并随后 revert + 删除测试 Issue；当前数据仍为 50 家门店 / 30 家可见。
