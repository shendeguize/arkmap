# 标签自动发布（`.github/workflows/arkmap-release.yml`）

由正式语义版本标签 `vX.Y.Z` 触发；只构建与归档 GitHub Release，可选上传微信“开发版本”，**不向微信提审、不正式发布**。**微信小程序尚未上架**。当前 `v0.3.3` 已构建 GitHub Release 包；另有本地归档的官方 CLI 开发版上传记录（上传成功、未提审；回执仅含包体积，不含版本号/审核状态），Actions 的 `upload-wechat-dev` 因 `gate` 未通过未运行，不能把本地上传记录视为 Actions 上传或已提审/已发布。微信审核与正式发布由维护者后续在微信公众平台独立操作，与本工作流边界分离。

## 前置配置

1. 根 `package.json` 的 `version` 必须与标签版本一致（例如标签 `vX.Y.Z` 对应 `version` `X.Y.Z`）；标签必须是正式 `vX.Y.Z`（无前导零、预发布或构建元数据）。
2. 标签提交必须在 `main` 历史中。
3. `docs/releases/<tag>.md` 发布说明必须存在（例如 `docs/releases/vX.Y.Z.md`）。
4. 可选上传微信开发版前：
   - 配置受保护的 `production` 环境（GitHub Settings → Environments → production，设置 Required reviewers，并限制可部署标签/分支）。
   - 仓库变量 `ARKMAP_WECHAT_UPLOAD_ENABLED=true`（默认不设置即跳过上传）。
   - 仓库 Secret `WECHAT_MINIPROGRAM_PRIVATE_KEY`（微信小程序代码上传密钥 PEM）。
   - `scripts/release/package-lock.json` 已提交，供 `npm ci --prefix scripts/release` 安装 `miniprogram-ci`。
5. 上传前需 `gate` 报告 `ready=true`，条件全部满足才放行：
   - `release-readiness` 无 blockers，且无失败检查项（`ok=true`）；
   - 真机验收证据齐全（`deviceEvidence.present=true`，`cloud`/`preview`/`denied` 三项均勾选且 `status:pass`，模拟器/预览不替代）；
   - 线上 `map-data` 只读检查已实际执行并通过（即使未显式传 `--online`，未执行也拒绝）；
   - 除 `AUTO_REVIEW_*` 外的全部 manual/unknown 项均不存在：包括上线检查清单未勾选项、`cloudEnv` 含 dev 标识时的 `CLOUD_ENV_DEV_MANUAL_REVIEW`、以及任何未检查/未知项。**dev 环境未决会保持拦截，不能由审批或手工修改报告放行**；
   - 数据版本歧义按阻塞处理：线上旧于本地（`MAP_DATA_VERSION_STALE`）、同日期但哈希不同（`MAP_DATA_VERSION_AMBIGUOUS`）、格式非法（`MAP_DATA_VERSION_INVALID`）均拒绝；线上日期更新于本地（`newer`）合法放行，一致（`equal`）通过；回退到内置/缓存（`MAP_DATA_FALLBACK`）拒绝。
   任一条件不满足只产出发布包与 `gate-report.json`，不执行上传。`production` 环境审批是 `gate ready=true` 且变量开启后的**后续独立步骤**，只确认人工放行，不能替代清单勾选、环境核实、真机证据或数据检查。
6. 新证据（真机截图、设备/环境记录、日志等）提交入库前必须人工脱敏：不得包含手机号、微信号、OpenID、真实姓名、精确位置、密钥/Token/私钥（含 PEM）或截图中的账号隐私；不得上传手机隐私或密钥到仓库、artifact、Release、Actions 日志或微信。工具仅对 `release-readiness`/`gate`/上传输出做自动脱敏，不检查手写文档或截图内容，不能替代入库前人工核对。

## 云函数运行时超时核验（生产环境，只读）

正式发布前，在已登录官方微信开发者工具的本机执行：

```bash
node scripts/check-cloud-runtime.mjs --env <生产环境ID>
```

- 必须显式传入 `--env`；脚本只读取 `project.config.json` 的 `appid` 并传给官方 CLI 的只读命令 `cloud env list` / `cloud functions info`，不接受外部覆盖 appid。
- 目标环境不得含 `dev` 标识；`getMapData`、`submitStoreIssue` 必须存在且为 `Active`，缺失、非 `Active`、超时无法解析或低于建议下限均输出 `ALARM` 并以非 0 退出。
- 超时建议下限（**项目建议，非微信官方规则**）：`getMapData >= 7` 秒、`submitStoreIssue >= 14` 秒。2026-12-28 只读实测 dev 环境两个函数均为 `Active`，实际超时分别为 `getMapData=7` 秒、`submitStoreIssue=14` 秒；因环境名含 `dev` 仍会触发 `NON_PRODUCTION_ENV` 警报。生产环境两函数已于 2026-12-28 由官方 CLI 部署 `cloud-v0.3.1` 产物并回读 Active、超时分别为 7 秒 / 14 秒、下载已知源码与包一致，`check-cloud-runtime` 通过；该部署不等同验收通过，真机 `callFunction`、调用量/费用告警、真实数据库事务/TTL、环境变量与内容安全权限仍未验收。
- 小程序客户端请求超时分别为 `getMapData` 8 秒、投稿页 `submitStoreIssue` 15 秒；极端慢请求（冷启动、上游数据源、内容安全检测或 GitHub 响应缓慢）即使云函数达到建议阈值仍可能在客户端超时。
- `submitStoreIssue` 超时或网络中断可能留下 `pending` 预占；客户端会保留表单与 `requestId`，同一 `requestId` 再次提交返回 `PENDING`（“请勿重复提交”）。不要自动重发或重复投稿，按 `docs/runbook.md` 人工核查 GitHub Issue 后再处理。
- 脚本不修改已部署云函数或微信云端设置，仅本地只读核验。

## 工作流结构

1. `verify`（`contents: read`）：`scripts/release/verify-tag.mjs` 校验标签版本、`package.json` 版本、HEAD 与标签提交一致且位于 `origin/main` 历史。
2. `build`（`contents: read`）：`npm ci`、安装 `cloudfunctions/submitStoreIssue` 依赖，执行 `validate`、`npm test`、`e2e`、`build`；`scripts/release/package-artifact.mjs` 生成 `arkmap-miniprogram-<tag>.zip`、`SHA256SUMS.txt`、`release-manifest.json`；`scripts/release/gate.mjs --online` 生成 `gate-report.json`。即使 `gate` 未通过（如真机证据缺失 `gate_ready=false`），打包步骤仍成功并上传 artifact；`gate` 未产出报告才使构建失败。
3. `release`（独立最小 `contents: write`）：下载打包 artifact，校验文件与 `docs/releases/<tag>.md` 存在，检查 `gh release view` 不存在同名 Release（禁止覆盖，不使用 `--clobber`），再 `gh release create --verify-tag` 附上 zip、校验和、manifest 与发布说明（含“尚未在微信上架”提示）。不读取 `gate` 报告，因此 `gate` 未通过也可能创建 Release；Release 仅归档构建产物，不代表可上传或已通过微信审核。
4. `upload-wechat-dev`（可选，`contents: read`，`environment: production`）：仅当 `gate_ready == 'true'` 且 `vars.ARKMAP_WECHAT_UPLOAD_ENABLED == 'true'` 且 `production` environment 审批通过时运行；将 `secrets.WECHAT_MINIPROGRAM_PRIVATE_KEY` 仅写入该 step 的 `$RUNNER_TEMP` 临时文件（`trap EXIT` 清理），调用 `scripts/release/upload.mjs`（仅 `miniprogram-ci` 的 `upload` 开发版接口，不提审、不发布）。`upload.mjs` 再次校验 gate 报告（含提交绑定、`online=true`、真机证据、关键 manual/unknown 代码），篡改报告仍拒绝上传。本 job 不会触发微信审核或正式发布；提交微信审核、发布上线须由维护者在微信公众平台另行操作。

## 防注入与密钥保护

- 所有 `${{ github.ref_name }}` 与输入均经 `env:` 传入 shell 并加引号，不直接拼入 `run:`；标签格式由 `verify-tag` 与发布 job 正则二次校验。
- `WECHAT_MINIPROGRAM_PRIVATE_KEY` 只出现在上传 step 的 `env`，不写入 artifact、日志或仓库；上传脚本对输出脱敏（私钥/PEM、常见 Token 形态与敏感键名）。`gate`/`release-readiness` 输出另对密钥形态与手机号做占位替换，但手写发布说明、清单文档与截图不在自动扫描范围内，提交前仍须人工脱敏。
- 各 job 权限最小化；`contents: write` 仅在 `release` job。

## 旧标签与重跑限制

- 旧标签（已创建的 Release 或旧 Actions run）**不可补证**：不得通过修改历史 Release、重跑旧 run 并把新证据/新环境结果写成旧标签的既成事实，也不得为旧标签补填真机/环境证据；已归档产物与其校验和保持原样。
- 同一标签已存在 Release 时工作流拒绝覆盖（`release` job 再次 `gh release view` 并报错退出）；需要修复版本或补充证据时，**创建新标签**（如 `vX.Y.(Z+1)`）并重新走 `verify → build → gate → release`，在对应新标签的提交中携带脱敏后的证据。
- 若仅为排查重跑同一标签的 `build`/`upload-wechat-dev`，只能基于该标签当时提交重新核验；仍受上述门槛约束，不能绕过 `gate` 或把旧标签证据更新为事后补录。`gate` 未通过但 Release 已创建时，后续补齐证据也应通过新标签发布，而不是覆盖旧 Release 或补写旧标签证据。
- 重跑不会自动触发微信提审或发布；上传成功仅代表开发版本进入微信后台，是否提交审核与上线由维护者独立决定并留痕。

## 云函数源码包标签（`.github/workflows/cloud-package.yml`）

- 仅由 `push` 标签 `cloud-vX.Y.Z` 触发（例如 `cloud-v0.3.1`），不响应分支、PR 或客户端 `vX.Y.Z` 标签；严格校验正式语义版本、根 `package.json` 版本一致、当前标签提交等于 HEAD 且位于 `origin/main` 历史。标签版本只读取提交中的 `package.json`，工作区未提交改动不能绕过。
- 只读工作流：`permissions: contents: read`，`fetch-depth: 0` 且 `persist-credentials: false`；不使用仓库 Secret，不创建 GitHub Release、不调用 `miniprogram-ci`、不上传微信、不部署云函数。
- 运行完整现有检查：`go-version-file: go.mod`、`npm ci`、`npm ci --prefix cloudfunctions/submitStoreIssue`、`npm run validate`、`npm test`、`npm run e2e`、`npm run build`。
- `scripts/release/package-cloud.mjs` 按固定白名单分别打包 `getMapData` 与 `submitStoreIssue` 源码 zip（zip 内文件位于包根目录，入口为根目录 `index.js`；`package-lock.json` 仅存在时打包；不包含 `node_modules`，由官方 CLI 部署时云端安装依赖）。打包前扫描禁止文件/敏感内容并拒绝软链、`.env*`、私钥/证书、日志、非白名单文件、路径穿越及与标签提交不一致的工作区改动。`cloudfunctions/` 打包白名单仍严格仅含 `getMapData`、`submitStoreIssue` 两项；维护函数 `cleanupExpiredSubmissionLimits` 位于独立 `maintenance/cleanupExpiredSubmissionLimits` 目录，不在 `cloudfunctions/` 内、不纳入 `cloud-v*` 打包，`cloudfunctions/` 出现未配置目录会直接失败；如需纳入须另行审批更新白名单并补充测试。生产 cbf V2 目前不支持该函数现有依赖 `TRIGGER_SRC` 的定时清理，不能据此宣称已自动清理，管理员人工处理见 [runbook.md](runbook.md)。
- 产物上传为 Actions artifact `arkmap-cloudfunctions-<tag>`，包含两个 zip、`cloud-package-manifest.json`（标签/提交/逐文件 SHA256）和 `SHA256SUMS.txt`；下载后可在空目录核对 `SHA256SUMS.txt` 并解压到独立目录再校验逐文件哈希。
- 失败与重跑：标签格式/版本/main 历史校验失败时修正后重新打标签；源码或测试失败、禁止文件/软链扫描失败时无产物上传；输出目录已存在拒绝覆盖。本工作流不会自动部署或发布，需由维护者下载 artifact 后按官方微信开发者工具/CLI 流程人工处理。

## 失败与重跑路径

- `verify` 失败（版本不一致/标签不在 main）：修正 `package.json` 或删除并重建正确标签后重新触发。
- `build` 失败：查看对应步骤日志修复后重新打标签（或删除失败标签后重建）；发布包未生成。
- `gate` 未通过但打包成功：Release 仍会创建，但不会上传微信；补齐真机证据/线上数据后应**创建新标签**重新发布（旧标签不可补证；若仅为排查而重跑旧标签的 `build` 与 `upload-wechat-dev`，仍须满足变量、审批与全部门槛，且不得把新证据写成旧标签既有证据）。
- `release` 失败：若 Release 已存在会明确拒绝覆盖；确认是否已有同名 Release，不得强制覆盖；修复后使用新标签重新发布，或仅重跑未创建 Release 的失败 job（不得改写已有 Release）。
- `upload-wechat-dev` 失败：检查 `production` 审批、变量、Secret、`scripts/release` lock 与上传脚本输出的脱敏错误码；临时密钥文件在 step 退出时清理。上传仅产生微信开发版本，提交审核与正式发布需另行操作，且新证据入库前必须脱敏。
