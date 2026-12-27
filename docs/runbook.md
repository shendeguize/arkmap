# 应急手册

目标：在异常情况下快速止损，不依赖日常巡查。所有者保留以下“断路器”能力。

## 1. 停止小程序投稿

1. 微信云开发控制台 → 云函数 `submitStoreIssue` → 停用/删除触发器，或把环境变量 `GITHUB_ISSUE_TOKEN` 置空/撤销；
2. 或在小程序 `miniprogram/config.js` 中把 `cloudEnv` 置空并发布新版本（前端会保留表单并提示“投稿服务暂不可用，请稍后重试”，不再引导跳转或复制 GitHub Issue Form 链接）；
3. 如怀疑 GitHub Token 泄露，立即到 GitHub 撤销该细粒度 Token，并创建新 Token 更新云函数环境变量。

### 投稿返回 pending（5xx/网络不确定结果）的人工核查与回退

云函数在创建 GitHub Issue 前先做数据库事务预占（`submission_limits` 集合）；GitHub 返回 5xx、超时或响应丢失时**无法确定 Issue 是否已创建**，因此不自动释放预占，后续同一 `requestId` 返回 `PENDING`（“投稿正在处理中，请勿重复提交，请稍后重试”），不再重复发送。处理步骤：

1. 在仓库 Issues 按投稿标题/时间与 `type/*`、`city/*` 筛选，确认是否已生成对应公开 Issue（避免重复创建）；
2. 已生成：确认 Issue 字段与隐私无异常后按正常标签流程处理，无需重发；预占记录会随 `expireAt`（7 天）TTL 清理；
3. 未生成：请投稿人稍后重试（前端失败会恢复表单快照并保留原 `requestId`，同一内容再次提交仍会命中 pending；需换内容或重新打开投稿页才会生成新 `requestId`）；如需立即解除，可在云开发控制台 `submission_limits` 中删除对应的 `req_<十六进制>` 文档，并把对应 `daily_<十六进制>` 文档的 `count` 减 1（无该文档则删除），**仅确认 Issue 未创建后操作**；
4. 数据库事务持续不可用时云函数直接拒绝提交、不发送 GitHub（提示“服务暂不可用，请稍后重试”），检查 `submission_limits` 集合是否存在、云函数数据库权限与事务配额；
5. 2026-12-27 官方 CLI 增量部署已验证 dev 环境：回下载 `reservation.js`、`lib.js`、`handler.js` SHA 与本地一致，入口配置与依赖未变，函数 Active；微信模拟器 3 次非法输入均返回 `VALIDATION_FAILED`（含不存在日期），未建 Issue。以上仅验证开发环境输入校验；真实云数据库事务行为与 TTL 策略、环境变量、有效投稿及人工核查流程尚未验收，上线前须在 dev 环境按成功/限流/幂等/5xx pending 各联调一次；事务预占 + `reservation.js` 目前仅 Node mock 验证（45 项通过）。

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

低风险自动通道（`auto-review.yml`，已本地接入但默认关闭，当前未启用）：

- 关闭：把仓库变量 `ARKMAP_AUTO_REVIEW` 设为 `0`/删除，或把 `ARKMAP_AUTO_DAILY_LIMIT` 设为 `0`；已发布数据按回退步骤处理；
- 回退某次自动发布（仅接受该 Issue 的 `data: auto-publish issue #N (...)` 提交）：在 Actions 手动运行 `auto-review.yml`（`workflow_dispatch`，输入 Issue 号与自动发布提交哈希），或本地执行 `go run ./cmd/arkmap rollback-auto --issue <N> --commit <HASH> --apply`（先不加 `--apply` 预览）；随后重新触发 `build-deploy-data.yml` 与 `pages.yml`。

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
| `ARKMAP_CLOUD_STORAGE_TOKEN`（Actions Secrets） | 在存储/上传服务端轮换 → 更新 GitHub 仓库 Secrets → 重新运行 `build-deploy-data.yml` |
| 微信云开发密钥 | 微信云开发控制台重新生成/调整权限 → 更新相关环境变量 |
| GitHub 账号/组织权限 | 撤销异常协作者 Triage 权限；检查 Actions、Deploy keys、Webhooks、第三方 OAuth 授权 |

## 6. 恶意协作者/异常投稿

- 撤销其 Triage 权限（组织/仓库 Settings → Collaborators）；
- 给相关 Issue 加 `status/disputed`/`risk/spam`，移除 `status/reviewed`；
- 必要时 `git revert` 其发布提交；
- 限流集合可清理异常 OpenID 哈希记录。

## 7. 费用异常

- 微信云开发控制台设置/检查调用量、流量与消费告警；
- 临时停用 `submitStoreIssue` 云函数或清空 `cloudEnv`；
- 停止 `build-deploy-data.yml` 的云存储上传（禁用工作流或移除 Secrets）；
- 静态数据保留上一稳定版本，不覆盖旧版本。

## 8. 站点/协作台异常

- GitHub Pages 部署失败：在 Actions 中重跑 `Deploy community hub`，或禁用 `pages.yml` 保留 GitHub Issue 入口；
- Pages 数据就绪检查（`map-data/` 未上线或回退到内置数据都判未就绪）：`node scripts/check-map-endpoint.mjs --base-url https://shendeguize.github.io/arkmap`（2026-12-27 随 `02d8b71` 上线后实测 `ready=true`，`version=2026.12.27-0e6393a3`，`details=30/30`、`requests=33`、`source=remote` 非回退；上线前历史记录：`ready=false`、`map-data/manifest.json` 404；本地可用 `node scripts/pages-data.mjs --source dist --hub review --out .pages-site` 后 `--verify .pages-site` 核对打包）；
- 本地发布就绪检查（只读，输出脱敏 JSON）：`node scripts/release-readiness.mjs`（2026-12-27 实测 `verdict=not_ready`、`ok=true`、`blockers=0`，`manual=23`、`unknown=2`、`passed=10`、`failed=0`；`CLOUD_ENV_DEV_MANUAL_REVIEW` 为人工确认项：dev 环境名称需管理员人工确认是否可用于正式发布；`dataBaseUrl` 为空的早期记录：`blockers=3`，含 `DATA_BASE_URL_EMPTY`、`BUILTIN_FALLBACK_USED`）；核对线上 map-data 用 `node scripts/release-readiness.mjs --online --base-url https://shendeguize.github.io/arkmap`（当前 `ok=true`、`blockers=0`，`manual=23`、`unknown=1`、`passed=11`、`failed=0`；线上版本 `2026.12.27-0e6393a3` 新于本地内置 `2026.12.26-0e6393a3`，按新版本合法放行 `remoteNewer=true`、`stale=false`、30/30 详情；早期记录 `MAP_DATA_FALLBACK`、`MAP_DATA_VERSION_MISMATCH` 已消失）；
- 协作台不存放 Token；若发现 XSS/异常内容，先回滚 `review/` 到上一提交并重新部署。
