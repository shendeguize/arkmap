# 应急手册

目标：在异常情况下快速止损，不依赖日常巡查。所有者保留以下“断路器”能力。

## 1. 停止小程序投稿

1. 微信云开发控制台 → 云函数 `submitStoreIssue` → 停用/删除触发器，或把环境变量 `GITHUB_ISSUE_TOKEN` 置空/撤销；
2. 或在小程序 `miniprogram/config.js` 中把 `cloudEnv` 置空并发布新版本（前端会保留表单并提示“投稿服务暂不可用，请稍后重试”，不再引导跳转或复制 GitHub Issue Form 链接）；
3. 如怀疑 GitHub Token 泄露，立即到 GitHub 撤销该细粒度 Token，并创建新 Token 更新云函数环境变量。

### 投稿返回 pending（5xx/网络不确定结果）的人工核查与回退

云函数在创建 GitHub Issue 前先做数据库事务预占（`submission_limits` 集合）；GitHub 返回 5xx、超时或响应丢失时**无法确定 Issue 是否已创建**，因此不自动释放预占，后续同一 `requestId` 返回 `PENDING`（“投稿正在处理中，请勿重复提交，请稍后重试”），不再重复发送。**判定边界**：Issue 标题/正文不含 `requestId`，pending 记录也没有 `issue_number`；按标题/时间/标签搜索可能命中 0 条或多条，均不能作为唯一匹配证据，“没找到”不等于“未发送”。客户端 10 分钟会话保留期只影响是否复用 `requestId`，不是服务端预占到期的依据；服务端 `expireAt`（写入后 7 天）无 TTL 索引，生产 cbf V2 也不支持 `cleanupExpiredSubmissionLimits` 依赖 `TRIGGER_SRC` 的定时清理，不会自动删除。

按以下三类判定并处置：

1. **已确认创建**：仅在存在独立权威、与 `req_*` 一一对应的证据时成立（不能仅凭标题/时间/标签相似）。保留 pending，不删除 `req_*`、不回退 `daily_*` 计数、不重发；确认 Issue 字段与隐私无异常后按正常标签流程处理。已确认成功结果仅在有上述独立权威一一映射**且**有安全事务工具时才可恢复为 `done`：现有 `reservation.finish` 原语在事务内按精确 `requestKey`（`openidHash:requestId`）写入结果，已有非空 `result` 时返回原结果、不覆盖，旧结构会规范化、损坏记录拒绝；但它不是线上管理工具，当前 Issue 与 pending 间没有该一一映射、日志也不含 ID，**线上不能安全恢复**，也不得手工改库伪造结果。若日后具备前置条件，需核对 `requestKey`、记录结构与未完成状态，写入权威 `issue_number`/`issue_url`，并验证同一 `requestId` 重放返回原 `done` 且不再调用 GitHub。
2. **已确认未发送**：仅在取得独立权威的未送达证据时成立（例如两次 429 重试耗尽由函数按 `DefinitelyUnsentError` 自动释放；配置缺失在预占前失败，不产生记录）；不得以搜索无结果或普通 5xx/超时推断。且记录为规范结构、`result` 为空、`userKey`/`requestKey`/`day` 与记录一致的 pending 时，才可在具备安全事务工具时使用内部原语 `reservation.release` 释放（它和 `finish` 一样只是内部原语，不是线上/控制台工具，当前线上无调用入口，不得手工改库）：必须传入该记录自身的 `userKey`、`requestKey` 与原始 `day`（它不核对输入 `day` 与记录 `day` 是否一致，传错会回退错误日期的计数或漏回退原日期），事务内仅删除未完成记录并回退当日计数，已完成记录返回 `done` 不删除；旧结构、结构损坏或归属/键不一致的记录一律保留、停止自动处理，不得绕过事务手工删除 `req_*` 或直接改 `daily_*` 计数。
3. **无法判断**（默认）：单纯 5xx/超时、旧结构（历史 `data` 嵌套：`daily` 字段在 `data` 下，`req` 请求字段在 `data.data`、结果在 `data.result`）、损坏/不一致记录及匹配不唯一均属此类；保留 pending，不删除、不改计数、不换号重发。同一 `requestId` 且预占记录仍存在时的重查不调用 GitHub、不修改预占，但仍会先做内容安全检测并依赖有效配置，只返回 `PENDING`/原结果，不能判断 Issue 是否已创建，**不是只读核验，也不能作为核对工具**；换 `requestId`、改内容或重开页面（客户端 10 分钟后可能生成新 `requestId`）属于可能真实写入的合法新提交，同样不得用于 pending 的“重试/核查”。取得权威证据后再归入上述两类；需立即止损时按本节开头停用投稿入口。

4. 数据库事务持续不可用时云函数直接拒绝提交、不发送 GitHub（提示“服务暂不可用，请稍后重试”），检查 `submission_limits` 集合是否存在、云函数数据库权限与事务配额；
5. 2026-12-27 官方 CLI 增量部署已验证 dev 环境：回下载 `reservation.js`、`lib.js`、`handler.js` SHA 与本地一致，入口配置与依赖未变，函数 Active；微信模拟器非法输入返回 `VALIDATION_FAILED`，未建 Issue。以上仅验证开发环境输入校验；2026-12-29 13:59 唯一一次真实生产投稿经 `msgSecCheck` 通过并创建公开 Issue #8，15 秒后以 `NOT_PLANNED` 关闭且未入库（当时为旧版）；不得再发起真实投稿。2026-12-29 15:12 同生产环境、同子账号凭据下隔离临时函数实际调用 `security.msgSecCheck` 返回 `attempted=true, ok=true, code=0, suggest=pass`，临时函数已回收且未再创建投稿；北京时间 2026-12-29 15:51:33 仅部署 `cloud-v0.3.6` 的投稿函数代码（云包 Actions run 52474455525），回读 7/7 清单一致、timeout=14 秒、Node.js 20.19、环境配置未变，新版部署后无成功有效投稿；2026-12-29 15:59 开发者工具模拟器对新版投稿做一次严格空输入调用，按预期返回 `VALIDATION_FAILED` 7 条，未入库或新增 Issue（不替代真机）；收窄后完整生产投稿链路未重跑。其余限流/幂等/隐私拒绝/5xx pending 与人工核查联调、完整数据库事务与 TTL 策略尚未验收。生产 PG Document 核实仅 2 条历史记录（历史 `data` 嵌套），`expireAt` 按 7 天设置但无 TTL 索引，例行人工核对过期日期、未决记录不能自动删除；上线前仍须在非生产环境按成功/限流/幂等/5xx pending 联调。事务预占与 `reservation.js` 已由 Node mock 测试覆盖（见 [testing.md](testing.md)）。

### 修改 `OPENID_HASH_SALT` 与缺凭据期间重试

- `openidHash = sha256(OPENID_HASH_SALT:openid)`，同时用于 `submission_limits` 的 `daily_*` / `req_*` 文档 ID、每日限流与 `requestId` 幂等键。**修改盐值前必须先核查历史 pending/幂等记录与已生成的公开 Issue**：在云开发控制台核对 `submission_limits` 中对应 `req_*` / `daily_*` 记录，并在公开仓库按 `[小程序投稿]` 与 `source/miniprogram` 核查是否已生成对应 Issue；确认无未处理 pending 或已生成 Issue 后再改盐，避免旧哈希键不可达导致重复发送/重复创建公开 Issue。
- `OPENID_HASH_SALT` 缺失、纯空格或旧公开默认值、`GITHUB_ISSUE_TOKEN` 缺失/纯空格、`GITHUB_REPO` 非法/纯空格时，云函数在内容安全上送、数据库预占与 GitHub 请求之前返回通用失败（不内容检测、不预占、不建 Issue；缺凭据期间重放同样仅提示失败，不产生 pending）。管理员恢复正确配置后，应使用原表单保留的 `requestId` 重试（无需新 `requestId`），幂等与限流保持原行为。

### 投稿 V2（双实例）凭据分离与未验收状态

- **V1 兼容**：未配置任何 V2 变量（`CLOUDBASE_APIKEY`、`ARKMAP_WX_SECRET_ID`、`ARKMAP_WX_SECRET_KEY` 均缺失或纯空白；平台默认注入的 `TCB_ENV` 不触发 V2）时保持 V1，数据库与内容安全检测均使用 `wx-server-sdk` 现有实例，行为不变。
- **V2 凭据分离**：启用 V2 须同时配置非空 `CLOUDBASE_APIKEY`、`TCB_ENV`、`ARKMAP_WX_SECRET_ID`、`ARKMAP_WX_SECRET_KEY`。其中事务/限流数据库使用 `@cloudbase/node-sdk` V4 的 `init({ env: TCB_ENV, accessKey: CLOUDBASE_APIKEY }).database()`；V4 实际读取 `accessKey`，不得改回 `apiKey`。`CLOUDBASE_APIKEY` 应为独立的云开发（CloudBase）Server API Key，不复用 `GITHUB_ISSUE_TOKEN`、微信密钥或其他环境凭证。内容安全检测使用 `wx-server-sdk` 独立实例 `createNewInstance({ env, secretId: ARKMAP_WX_SECRET_ID, secretKey: ARKMAP_WX_SECRET_KEY }).openapi`，不与数据库实例混用；微信身份仍由 `wx-server-sdk` 的 `getWXContext()` 获取。`ARKMAP_WX_SECRET_ID` / `ARKMAP_WX_SECRET_KEY` 仅用于该微信独立实例，不与 CloudBase API Key 混用。真实值仅由管理员在云开发控制台设置，不写入仓库、日志或 Issue。
- **缺项拒绝**：任一 V2 变量缺失或纯空白时 fail-closed，不创建 node-sdk 数据库实例或微信独立实例，不访问数据库、内容安全或 GitHub，返回通用失败且不记录任何配置值；node-sdk 或 `createNewInstance` 初始化异常同样 fail-closed，不记录错误细节。
- **未验收状态**：截至 2026-12-29，`submitStoreIssue` 生产已以双 SDK v2 运行，所需变量已配置（控制面确认 `GITHUB_REPO` 匹配且其余非空）；北京时间 2026-12-29 15:51:33 仅部署 `cloud-v0.3.6` 的投稿函数代码（云包 Actions run 52474455525），回读 7/7 清单一致、timeout=14 秒、Node.js 20.19、环境配置未变；`getMapData` 未重新部署，旧 3 个必需文件也与新包一致（`getMapData` 云端附加无依赖 `package-lock.json` 不在 tag 内），SDK 版本与锁一致。2026-12-29 13:59 唯一一次真实生产投稿经 `msgSecCheck` 通过并创建公开 Issue #8，15 秒后以 `NOT_PLANNED` 关闭且未入库（当时为旧版）；不得再发起真实投稿。2026-12-29 15:12 同生产环境、同子账号凭据下用隔离临时函数实际调用 `security.msgSecCheck` 返回 `attempted=true, ok=true, code=0, suggest=pass`，临时函数已回收且未再创建投稿；新版部署后无成功有效投稿，收窄后完整生产投稿链路未重跑。2026-12-29 15:59 开发者工具模拟器对新版投稿做一次严格空输入调用，按预期返回 `VALIDATION_FAILED` 7 条，未入库或新增 Issue（不替代真机）。生产 PG Document 核实仅 2 条历史记录，存在历史 `data` 嵌套，`expireAt` 按写入后 7 天设置但没有 TTL 索引，客户端禁止读写该集合；例行人工核对过期日期，未决记录不能自动删除。其余限流/幂等/隐私拒绝/5xx pending 联调、完整 node-sdk 事务与 `createNewInstance` 内容安全回归、权限回归与真机仍未验收，不得视为正式上线或已完整验收。

### 过期投稿限流记录定时清理（`cleanupExpiredSubmissionLimits`）

- **用途与范围**：独立维护云函数 `maintenance/cleanupExpiredSubmissionLimits` 仅清理 `submission_limits` 中 `expireAt` 为有效 `Date` 且严格早于当前时间的记录；未到期、缺失或非法 `expireAt` 的记录保留。每批最多 50 条、单次最多 4 批且最多删除 200 条；删除前在事务内重新读取并校验 `expireAt`，并发刷新后的记录与冲突记录不删除。不修改客户端、不修改 `submitStoreIssue`、不依赖 `GITHUB_ISSUE_TOKEN` / `OPENID_HASH_SALT`，不调用外部接口，除聚合计数外不打印文档 ID、哈希身份、OpenID 或请求 ID。
- **固定触发与来源限制**：`maintenance/cleanupExpiredSubmissionLimits/config.json` 声明唯一的定时触发器 `cleanupExpiredSubmissionLimits`（`type: "timer"`，`config: "0 0 3 * * * *"`，每日 03:00 执行），`permissions.openapi` 为空；不配置 HTTP 访问服务/网关或公网入口，不从小程序调用。函数仅接受平台定时事件（`Type=Timer`、固定 `TriggerName`、`TRIGGER_SRC=timer` 且无 `OPENID`/`UNIONID` 身份），客户端伪造、开发者工具/控制台手动调用和普通云函数调用均返回 `INVOCATION_NOT_ALLOWED` 且不查询数据库。依赖 `submission_limits` 集合已有的 `ADMINONLY` 权限。
- **部署与生产兼容性**：维护函数位于独立 `maintenance/cleanupExpiredSubmissionLimits` 目录（不在 `project.config.json` 的 `cloudfunctionRoot` 即 `cloudfunctions/` 下，也不纳入 `cloud-v*` 只读打包白名单）。若未来平台支持且经另行审阅需要部署，由管理员将该目录复制到独立临时工程的云函数目录后，通过微信开发者工具右键上传并部署（云端安装依赖，无需额外环境变量）；部署后确认函数为 Active、固定定时触发器 `cleanupExpiredSubmissionLimits` 已创建且无其他触发器/HTTP 入口。**生产 cbf V2 目前不支持现有依赖 `TRIGGER_SRC=timer` 的定时清理**（平台定时事件不会注入该环境变量，函数会拒绝调用，不能视为已自动清理）；在平台支持/方案经核验前，不要以本函数宣称自动清理，`submission_limits` 过期记录仍由管理员按上文在云开发控制台人工核查/清理；生产 PG Document 核实无 TTL 索引，记录不会自动过期，人工核对 pending，按日期后清理，不承诺自动清理。部署前先审阅代码并在本地临时干净副本执行 `node --test tests/cleanup-expired-limits.test.mjs`。本仓库 `scripts/release/package-cloud.mjs` 当前仅打包 `cloudfunctions/` 下的 `getMapData` / `submitStoreIssue`，`cloudfunctions/` 中出现未配置目录会直接失败；维护函数位于独立 `maintenance/` 目录，不纳入 `cloud-v*` 打包、不进入 `cloudfunctions/`，若需纳入需另行审批并补充测试，不因此改动原有两函数。仓库当前无本函数生产部署/验收记录，未部署、未在真实线上执行前不得视为已清理或已验收；勿在线上实际删除数据做验证。
- **触发来源核验**：云开发控制台 → 云函数 `cleanupExpiredSubmissionLimits` → 触发器，确认仅有 `cleanupExpiredSubmissionLimits` 的 timer 触发器且周期为 `0 0 3 * * * *`；调用日志应为定时触发且输出 `cleanupExpiredSubmissionLimits: scanned=... deleted=... skipped=... failed=... capped=...`，不含用户/记录标识；如出现客户端调用记录应返回 `INVOCATION_NOT_ALLOWED` 并排查调用方。
- **停用与回滚**：先在云开发控制台停用或删除定时触发器 `cleanupExpiredSubmissionLimits`（避免继续执行），再删除/停用该云函数；不会影响 `submitStoreIssue`、`getMapData` 或小程序客户端。已删除的过期记录不可恢复；如怀疑误删，立即停用触发器，通过数据库备份或控制台恢复 `submission_limits` 中受影响记录，并按 `submitStoreIssue` 的 pending/`requestId` 核查流程处理（不要改动 `OPENID_HASH_SALT`）。

## 2. 停止自动发布

```bash
gh workflow disable publish-approved.yml --repo shendeguize/arkmap
```

或在 GitHub Actions 页面手动禁用 `Publish approved issue` 工作流。恢复：

```bash
gh workflow enable publish-approved.yml --repo shendeguize/arkmap
```

停止云存储发布：

```bash
gh workflow disable build-deploy-data.yml --repo shendeguize/arkmap
```

低风险自动通道（位于 `issue-intake.yml` 的 `auto-publish` job，已本地接入但默认关闭，当前未启用）：

- 开关：仓库变量 `ARKMAP_AUTO_REVIEW == '1'` 只在 `issue-intake.yml` 的 `auto-publish` job 上生效（`needs: intake`，仅原始 `opened`/`edited` 非 PR）；`auto-review.yml` 仅保留手动回退，不受该开关限制。`scripts/release-readiness.mjs` 会检查开关位于 `issue-intake.yml`；
- 原始事件：工作流直接把原始 `GITHUB_EVENT_PATH` 传给 `go run ./cmd/arkmap auto-review --event "$GITHUB_EVENT_PATH" --apply`，不生成派生事件；Go CLI 自行 GET 最新 Issue 与原始事件核对，写入前再次严格 GET 核验，不一致则跳过且不写入/不评论；
- 下游：仅当 CLI 输出 `published=true` 时才派发 `build-deploy-data.yml` 与 `pages.yml`；
- 关闭：把仓库变量 `ARKMAP_AUTO_REVIEW` 设为 `0`/删除，或把 `ARKMAP_AUTO_DAILY_LIMIT` 设为 `0`；关闭后 `auto-publish` 被跳过，新投稿留在人工路径，`auto-review.yml` 回退仍可用；已发布数据按回退步骤处理；当前仓库变量 `ARKMAP_AUTO_REVIEW=false` 明确关闭，不影响已审核发布（Issue 人工确认 + `publish-approved` 流程）；历史 #7 仅本地 dry-run 成功，线上真实回滚未执行；
- 回退某次自动发布（仅接受该 Issue 的 `data: auto-publish issue #N (...)` 提交）：在 Actions 手动运行 `auto-review.yml`（`workflow_dispatch`，输入 Issue 号与自动发布提交哈希），或本地执行 `go run ./cmd/arkmap rollback-auto --issue <N> --commit <HASH> --apply`（先不加 `--apply` 预览）；仅逆转该提交对原始事实文件（`data/stores/`、`data/observations/`、`data/catalog/boxes/` 下 `.json`）的改动并重建产物，不整提交 `git revert`；相关路径（`data`、`miniprogram/data`、`review/data`）有未提交改动或原始事实已被后续修改/删除（冲突）时拒绝且不写入；自动开关停用后仍可手动回退。回退后重新触发 `build-deploy-data.yml` 与 `pages.yml`。该回退尚未在真实线上演练（仅本地/测试验证）。
- 回退操作补充（保留全部保护，不清理或重置原工作区）：
  1. `rollback-auto` 会重建并提交产物；若同一工作区此前运行过 `npm run build`，`generated_at` 与派生哈希会使工作树变脏并触发“工作区存在未提交修改”拒绝。不要用 `reset --hard`、`checkout -- .`、`clean` 或强推绕过；改用全新克隆（确认自动发布提交在 `origin/main` 历史中）先 dry-run 再 `--apply`，原工作区、未提交改动与原本地未推提交全部保留。
  2. 推送失败时先判定远端是否已接收：对比本地 `HEAD` 与 `git ls-remote origin refs/heads/main`（或全新克隆的 `git log`）。远端尚无 `revert: rollback auto-publish issue #N (<short>)` 才可在全新克隆重试一次；远端已有该 revert 时禁止重复执行（事实文件已恢复会报冲突）；此时 Actions 后续步骤未运行，核对 `data/` 已恢复后需人工把 Issue 从 `status/published` 改回 `status/ready`、重新打开，并手动运行 `build-deploy-data.yml` 与 `pages.yml`。
  3. 恢复后用 `npm run validate` 核对，勿在回退前额外运行 `build`；`rollback-auto` 已自行重建并提交派生文件，不要推送本地时间戳改动。

## 3. 恢复上一版数据

推荐用 `git revert` 保留历史：

```bash
git fetch origin main
git checkout main
git pull --ff-only
git log --oneline -10
git revert <bad-commit-sha>
npm run check
git push origin main
```

或者只回滚数据目录到上一个稳定提交：

```bash
git checkout <good-commit-sha> -- data miniprogram/data review/data
npm run build
git add data miniprogram/data review/data
git commit -m "chore: rollback data to <good-commit-sha>"
git push origin main
```

推送后 `build-deploy-data.yml` 会重新构建并（如配置）上传静态数据；小程序下次读取 `manifest.json` 时按版本更新，旧缓存保留到最后一次成功版本。

## 4. 紧急撤下一家门店

优先保留历史但隐藏展示：

1. 把 `data/stores/<id>.json` 的 `verification` 改为 `disputed`（不进入正式地图）或 `status` 改为 `closed`（不进入正式地图）；
2. 在 `notes` 写明撤下原因（不要写隐私信息）；
3. 运行 `npm run check && npm run build`，提交并推送；
4. 如需彻底删除，删除对应 `data/stores/<id>.json`，检查引用它的 observations 并处理，再构建推送；
5. 在相关 Issue 中说明已撤下并关闭。

## 5. 轮换泄露的 Token/密钥

| 凭证 | 轮换步骤 |
|---|---|
| `GITHUB_ISSUE_TOKEN`（云函数） | GitHub Settings → Developer settings → Fine-grained tokens → 撤销旧 Token → 新建仅对 `shendeguize/arkmap` 拥有 Issues: write 的 Token → 更新云函数环境变量 |
| `OPENID_HASH_SALT`（云函数） | 仅在核查 `submission_limits` 历史 pending/幂等记录与已生成公开 Issue 后于云开发控制台更新，避免改盐后旧键不可达导致重复发送；恢复配置后使用原 `requestId` 重试 |
| `ARKMAP_CLOUD_STORAGE_TOKEN`（Actions Secrets） | 在存储/上传服务端轮换 → 更新 GitHub 仓库 Secrets → 重新运行 `build-deploy-data.yml` |
| 微信云开发密钥 | 微信云开发控制台重新生成/调整权限 → 更新相关环境变量 |
| GitHub 账号/组织权限 | 撤销异常协作者 Triage 权限；检查 Actions、Deploy keys、Webhooks、第三方 OAuth 授权 |

## 6. 恶意协作者/异常投稿

- 撤销其 Triage 权限（组织/仓库 Settings → Collaborators）；
- 给相关 Issue 加 `status/disputed`/`risk/spam`，移除 `status/reviewed`；
- 必要时 `git revert` 其发布提交；
- 限流集合可清理异常 OpenID 哈希记录。

## 7. 费用异常

- 微信云开发控制台设置/检查调用量、流量与消费告警（`getMapData` 每次缓存未命中会触发一次云函数调用与一次公网 HTTPS 出站请求，按云函数调用次数/资源使用与外网流量计费，具体以云开发控制台套餐与账单为准；小程序端云端失败会回退 HTTPS/缓存/内置数据，不会无限重试）；
- 临时停用 `submitStoreIssue` 云函数或清空 `cloudEnv`；`getMapData` 仅提供公开数据，必要时可在云开发控制台停用/删除该函数或从小程序配置移除 `dataCloudFunction` 并发布新版本（移除后回到 HTTPS → 缓存 → 内置回退；`dataBaseUrl` 为空时仍只用内置数据）；
- 停止 `build-deploy-data.yml` 的云存储上传（禁用工作流或移除 Secrets）；
- 静态数据保留上一稳定版本，不覆盖旧版本。

### 只读数据云函数 `getMapData`（部署、缓存与限额/费用）

- **用途**：只读转发已发布公开地图数据（`manifest.json`、`catalog/boxes.json`、`cities/shanghai.json`、`stores/store-sh-NNN.json` 白名单路径），固定源 `https://shendeguize.github.io/arkmap/map-data/`，拒绝重定向/非 200/超 2 MB/超时/结构非法响应，不读取、不记录、不返回任何用户数据；无第三方依赖（不依赖 `wx-server-sdk`）。
- **部署**：微信开发者工具右键 `cloudfunctions/getMapData` → 上传并部署（云端安装依赖，实际无依赖）；小程序端在 `miniprogram/config.js` 配置 `dataCloudFunction: 'getMapData'` 后优先调用，失败回退 `dataBaseUrl` HTTPS、本地缓存与内置数据。2026-12-27 已部署到 dev 云环境并确认 Active，云端 `index.js`、`lib.js`、`package.json` 与本地一致；生产环境当前 Active、timeout=7 秒；`getMapData` 未随 `cloud-v0.3.6` 重新部署，旧 3 个必需文件也与新包一致（云端附加无依赖 `package-lock.json` 不在 tag 内）；2026-12-29 15:59 生产地图清单、上海包（38 家可见门店、19 条目击、8 个盒号）与 `store-sh-056` 详情只读核验通过（时点记录，后续数据投影会更新），不替代真机；真机 `callFunction`、调用量/费用告警与页面整体验收尚未完成，部署不等同验收通过。云函数调用走 `cloudEnv` 对应的独立云开发环境，不依赖 request 合法域名，`urlCheck=true` 冷启动即可远程更新；直接 HTTPS 回退路径仍需在微信后台把 `https://shendeguize.github.io` 加入 request 合法域名（当前直连域名未配置，不阻断经云函数的远程更新）。
- **缓存**：函数实例进程内缓存，TTL 60 秒、最多 64 条（超出按插入顺序淘汰），返回副本防止调用方污染，失败不缓存；实例回收/冷启动后缓存清空。小程序端另有内存缓存与本地版本缓存，`manifest` 版本不变时不重复下载详情。
- **限额/费用注意**：云开发按调用次数、资源使用与外网出站流量计费/限流（以控制台套餐、配额与账单为准）；单实例并发与超时受云开发限制，函数内上游超时 5 秒、响应上限 2 MB；调用量异常时先在云开发控制台查看调用/流量/错误统计，再按上文停用函数或移除 `dataCloudFunction`。若触发云开发调用量上限，小程序端会回退直接 HTTPS（若已加 request 合法域名）或本地缓存/内置数据。
- **手工检查**（云开发控制台 → 云函数 `getMapData` → 云端测试，或开发者工具模拟器）：
  1. `{"path":"manifest.json"}` → `ok:true`，`data.version` 与公网版本一致（当前以线上 manifest 为准；2026-12-28 为 `2026.12.28-51546ab9`），`counts.visible_stores=33`、`boxes=8`；
  2. `{"path":"catalog/boxes.json"}` → `ok:true`，8 个盒号，版本与 manifest 一致；
  3. `{"path":"cities/shanghai.json"}` → `ok:true`，33 门店；
  4. `{"path":"stores/store-sh-050.json"}` → `ok:true`，`observations` 三条（`obs-sh-011`、`obs-sh-012`、`obs-sh-017`）；
  5. `{"path":"../manifest.json"}`、`{"path":"https://example.com/"}`、`{"path":"cities/beijing.json"}` → `ok:false`、`code:"INVALID_PATH"`，不触网；
  6. 连续两次同一路径在 60 秒内应命中进程缓存（控制台调用日志/上游请求数不增加），过期后恢复拉取；上游失败不写入缓存。
  - 2026-12-27 已在独立副本开启 `urlCheck=true` 的微信官方模拟器中完成上述真实 `callFunction` 验证（上述 1–5 结果均符合，非法路径被拒）；页面冷启动实测远程命中（`source=remote`、`stale=false`，版本 `2026.12.27-0e6393a3`、30 家门店，`store-sh-050` 两条目击、搜索“三月兽”2 家、盒号 `52.0` 命中 1 条、未捕获异常 0）；真机未验收，模拟器结果不代表真机已通过。

## 8. 站点/协作台异常

- GitHub Pages 部署失败：在 Actions 中重跑 `Deploy community hub`，或禁用 `pages.yml` 保留 GitHub Issue 入口；
- Pages 数据就绪检查（`map-data/` 未上线或回退到内置数据都判未就绪）：`node scripts/check-map-endpoint.mjs --base-url https://shendeguize.github.io/arkmap`（2026-12-27 随 `02d8b71` 上线后实测 `ready=true`，`version=2026.12.27-0e6393a3`，`details=30/30`、`requests=33`、`source=remote` 非回退；上线前历史记录：`ready=false`、`map-data/manifest.json` 404；本地可用 `node scripts/pages-data.mjs --source dist --hub review --out .pages-site` 后 `--verify .pages-site` 核对打包）；
- 本地发布就绪检查（只读，输出脱敏 JSON）：`node scripts/release-readiness.mjs`（2026-12-27 实测 `verdict=not_ready`、`ok=true`、`blockers=0`，`manual=24`、`unknown=2`、`passed=16`、`failed=0`；`CLOUD_ENV_DEV_MANUAL_REVIEW` 为人工确认项：dev 环境名称需管理员人工确认是否可用于正式发布；`dataBaseUrl` 为空的早期记录会报 `DATA_BASE_URL_EMPTY`、`BUILTIN_FALLBACK_USED`；已增加 `getMapData` 配置/文件/无依赖校验与无定位调用/权限校验，缺失或发现定位调用/声明即阻塞）；核对线上 map-data 用 `node scripts/release-readiness.mjs --online --base-url https://shendeguize.github.io/arkmap`（2026-12-28 只读核验 `verdict=not_ready`、`ok=true`、`blockers=0`、`manual=20`、`unknown=1`、`passed=18`、`failed=0`；线上 manifest 与本地交付版本一致，33/33 详情通过且 `source=remote` 非回退）；加 `--github` 时只读分页核对仓库级变量列表，列表完整且 `ARKMAP_AUTO_REVIEW` 未设置时报告仓库级未设置（人工项 `AUTO_REVIEW_REPO_VAR_UNSET`）并保留组织级/环境级未知（`AUTO_REVIEW_ORG_SCOPE_UNKNOWN`），当前仓库变量 `ARKMAP_AUTO_REVIEW=false` 明确关闭（人工项 `AUTO_REVIEW_REMOTE_DISABLED`，不影响已审核发布）；查询失败或列表不完整仅记 `AUTO_REVIEW_REMOTE_UNKNOWN`，不伪造结论；真机三项标记保持 pending，`deviceEvidence.present=false`；以上输出为当时只读记录，当前结果以实际运行输出为准；预检/就绪检查 `ok=true`、`blockers=0` 不等于实际部署或上线，`verdict=not_ready` 与人工/真机项保持待办，预检与就绪检查只读输出，不等于完整验收或上线；当前已核实状态见本手册及 `docs/launch-checklist.md`，完整权限回归、事务/TTL 与真机项仍待验收，不弱化门槛；
- 协作台不存放 Token；若发现 XSS/异常内容，先回滚 `review/` 到上一提交并重新部署。
