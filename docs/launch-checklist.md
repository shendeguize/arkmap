# 上线检查清单

最后更新：2026-12-29

> 实测状态（2026-12-29）：AppID 与 `cloudEnv` 已填（生产环境）；生产 `submission_limits` 客户端禁止读写，仅有 2 条历史记录（历史 `data` 嵌套），`expireAt` 为写入后 7 天但无 TTL 索引；例行人工核对过期日期，未决记录不能自动删除。生产两函数当前 Active（getMapData 7 秒 / submitStoreIssue 14 秒）；`submitStoreIssue` 以双 SDK v2 运行，所需变量已配置（控制面确认 `GITHUB_REPO` 匹配且其余非空）。北京时间 2026-12-29 15:51:33 仅部署 `cloud-v0.3.6` 的投稿函数代码（云包 Actions run 52474455525），回读 7/7 清单一致、timeout=14 秒、Node.js 20.19、环境配置未变；`getMapData` 未重新部署，旧 3 个必需文件也与新包一致（`getMapData` 云端附加无依赖 `package-lock.json` 不在 tag 内），SDK 版本与锁一致。2026-12-29 13:59 唯一一次真实生产投稿通过 `msgSecCheck` 并创建公开 Issue #8，15 秒后以 `NOT_PLANNED` 关闭且未入库（当时为旧版）；不得再发起真实投稿。2026-12-29 15:12 同生产环境、同子账号凭据下用隔离临时函数实际调用 `security.msgSecCheck` 返回 `attempted=true, ok=true, code=0, suggest=pass`，临时函数已回收且未再创建投稿；新版部署后无成功有效投稿，收窄后完整生产投稿链路未重跑。2026-12-29 15:59 开发者工具模拟器对新版投稿做一次严格空输入调用，按预期返回 `VALIDATION_FAILED` 7 条，未入库或新增 Issue（不替代真机）；当时（2026-12-29 15:59）生产地图清单、上海包（38 家可见门店、19 条目击、8 个盒号）与 `store-sh-056` 详情只读核验通过。其余投稿联调、完整事务/TTL、权限/内容安全回归与云函数/禁定位/后台专项仍未验收。GitHub Pages 已部署公开地图数据 `map-data/`，2026-12-28 只读核验 `release-readiness --online --github` 为 `verdict=not_ready`、`blockers=0`；模拟器冒烟与 `cli preview` 不替代真机；自动审核默认关闭（当前仓库变量 `ARKMAP_AUTO_REVIEW=false` 明确关闭，不影响已审核发布；历史 #7 仅本地 dry-run 成功，线上真实回滚未执行）；客户端 `v0.3.1`（`vX.Y.Z`）Release 仅构建包；2026-12-29 用户报告完成当前版本真机验收并通过（地图/附近、搜索切城、门店详情等预览范围），仅登记用户验收，不代签云函数、禁定位、投稿或后台专项，详见提交审核前自检。2026-12-29 复核补充：上海生产 `getMapData`、`submitStoreIssue` 调用量及资源点用量邮件告警已启用（控制面核对绑定；邮件投递未测）；84/84 v0.3.7 候选已核对，devtools `urlCheck=true` 模拟器 `getMapData` 成功，同版 `wx.request` 请求静态 manifest 被 `url_not_in_domain_list` 拦截（待后台核对与真机验证）；`cloud-v0.3.6` 隔离 handler + reservation 集成回归通过（非生产/真机联调，#8 已关闭不重复，TTL 未配）；本地独立 clone 完成自动审核发布、回滚 apply、冲突保护与推送失败恢复演练；线上 #7 `rollback-preflight` run 52482394893 只读成功 `applied=false`，未在生产实际回退，`ARKMAP_AUTO_REVIEW=false`。

## GitHub / Pages（已完成）

- [x] 公开仓库 `shendeguize/arkmap`
- [x] 上海数据已构建（首版历史快照：50 家门店 / 30 家可见 / 20 家待核实 / 16 条目击 / 7 个盒号；当前统计以构建产物与 manifest 为准）
- [x] Go 主工具链：`validate` / `build` / `issue-intake` / `apply-issue` / `maintain` / `check-links` / `sync-labels` / `deploy-cloud` / `serve` / `e2e`
- [x] GitHub Actions：CI、Issue intake、Publish approved、Build and deploy data、Scheduled maintenance、Deploy community hub
- [x] 32 个自定义标签（另含 GitHub 默认标签）
- [x] GitHub Pages 协作台：https://shendeguize.github.io/arkmap/
- [x] Pages 公开地图数据 `map-data/`（由 `.github/workflows/pages.yml` 在 main 构建后按白名单打包 `dist/` 并部署；2026-12-28 只读检查 `ready=true`，线上 manifest 与本地交付版本一致，全部可见门店详情与城市包核对通过，`source=remote` 非回退；当前版本以线上 manifest 为准）
- [x] 公开隐私政策：https://shendeguize.github.io/arkmap/privacy.html
- [x] 公开用户协议：https://shendeguize.github.io/arkmap/terms.html
- [x] 小程序内“关于/来源”页的隐私政策、用户协议链接指向 Pages 公开页面
- [x] Go/JS 测试、E2E 模拟、服务端 HTTP 模拟
- [x] 真实 Issue 工作流演练并清理测试数据

## 微信侧（待你提供/操作）

### 账号与主体

- [ ] 微信小程序账号（个人/企业主体按最终审核要求）
- [ ] 管理员/开发者绑定
- [ ] 微信认证（按后台要求）
- [ ] 小程序备案
- [ ] 服务类目（建议“工具—信息查询”，以审核为准）

### 小程序配置

- [x] AppID → `project.config.json` 的 `appid`（实测已填，非 `touristappid`）
- [ ] 小程序名称、头像/图标、简介、截图等审核素材
- [ ] 用户隐私保护指引（不读取当前位置、无定位/地图选点权限、云函数、公开 Issue、内容安全等与实际一致）
- [ ] 小程序接口权限与隐私保护指引核对：无定位版不申请 `getLocation` / `chooseLocation`，`app.json` 不声明位置权限与 `requiredPrivateInfos`（待后台核对）

### 云开发（完整上线需要）

- [x] 云开发环境 ID → `miniprogram/config.js` 的 `cloudEnv`（实测已填，2026-12-28 当前为生产环境，已由 dev 环境切换）
- [x] 部署 `cloudfunctions/submitStoreIssue`（dev 环境已部署并验证 Active；生产当前 Active、timeout=14 秒，以双 SDK v2 运行、所需变量已配置；北京时间 2026-12-29 15:51:33 仅部署 `cloud-v0.3.6` 投稿函数代码（云包 Actions run 52474455525），回读 7/7 清单一致、timeout=14 秒、Node.js 20.19、环境配置未变；生产 `submission_limits` 客户端禁止读写，2 条历史记录（历史 `data` 嵌套）、7 天 `expireAt` 但无 TTL 索引，例行人工核对过期日期、未决记录不能自动删除；2026-12-29 13:59 唯一一次真实生产投稿通过 `msgSecCheck` 并创建 Issue #8，15 秒后以 `NOT_PLANNED` 关闭且未入库（当时为旧版），不得再发起真实投稿；15:12 隔离临时函数实际调用 `security.msgSecCheck` 通过（`attempted=true, ok=true, code=0, suggest=pass`），临时函数已回收且未再创建投稿；新版部署后无成功有效投稿，收窄后完整生产投稿链路未重跑；15:59 开发者工具模拟器对新版做一次严格空输入调用返回 `VALIDATION_FAILED` 7 条，未入库或新增 Issue（不替代真机）；其余投稿联调、完整事务/TTL、权限/内容安全回归仍未验收；2026-12-29 `cloud-v0.3.6` 隔离集成回归通过（真实 handler + reservation、假外部服务与内存事务，非生产/真机联调；#8 已关闭不重复，TTL 未配）；2026-12-29 开发环境 PG Document 用真实 6 个独立客户端复测跨实例修复两轮：同一 requestId 并发仅 1 次模拟外呼且 daily=1，6 个不同 requestId 为 5 成功 + 1 限流，5xx 未决跨日、429 释放与旧结构均通过，事务提交/回滚后无 guard 残留；外部投稿与内容安全均为桩、无真实外呼，生产未实测，旧生产包 `cloud-v0.3.6` 尚未更新待验证，不得发起真实投稿）
- [x] 云函数环境变量：`GITHUB_ISSUE_TOKEN`、`OPENID_HASH_SALT`、可选 `GITHUB_REPO` 及双 SDK v2 所需密钥变量已配置（控制面确认 `GITHUB_REPO` 匹配且其余非空；一次生产成功调用覆盖必要变量读取；权限/内容安全回归见 15:12 隔离临时函数；不记录具体值）
- [ ] 数据库集合 `submission_limits`，配置 `expireAt` TTL 索引（生产 PG Document 核实仅有 2 条历史记录；历史结构存在 `data` 嵌套：`daily` 计数在 `data` 下，`req` 请求字段在 `data.data`、结果在 `data.result`；`expireAt` 写入后 7 天但明确无 TTL 索引；客户端禁止读写；事务验证仅一次成功调用，完整验证待回归；例行人工核对过期日期，未决记录不能自动删除。2026-12-29 开发环境 PG Document 已实际启用，`expireAt` 的 Date 类型已确认；开发库建 TTL 索引被明确拒绝，生产未配置，TTL 未验证，不宣告自动清理成功）
- [x] 开通 `security.msgSecCheck` openapi 权限（2026-12-29 13:59 唯一一次真实生产投稿链路经 `msgSecCheck` 通过；15:12 同生产环境、同子账号凭据下隔离临时函数实际调用返回 `attempted=true, ok=true, code=0, suggest=pass`，临时函数已回收且未再创建投稿；收窄后完整生产投稿链路未重跑）
- [x] 只读数据云函数 `getMapData`（dev 与生产环境）：已部署并确认 Active（dev 环境 2026-12-28 官方 CLI 只读核验、timeout=7 秒，云端 `index.js`、`lib.js`、`package.json` 与本地一致；生产环境当前 Active、timeout=7 秒；`getMapData` 未随 `cloud-v0.3.6` 重新部署，旧 3 个必需文件也与新包一致（云端附加无依赖 `package-lock.json` 不在 tag 内））；独立副本开启 `urlCheck=true` 模拟器真实 `callFunction` 成功（非法路径返回 `INVALID_PATH`，数据细节以线上 manifest 为准）；`miniprogram/config.js` 已配置 `dataCloudFunction: 'getMapData'`
- [ ] getMapData 正式环境部署、真机 `callFunction` 验收与费用/调用量告警核对（生产环境当前 Active、timeout=7 秒；`getMapData` 未随 `cloud-v0.3.6` 重新部署，旧 3 个必需文件也与新包一致（云端附加无依赖 `package-lock.json` 不在 tag 内）；生产官方模拟器隔离副本冒烟 16/16 项通过、加载 33 家可见门店，模拟器结果不替代真机；2026-12-29 15:59 生产地图清单、上海包（38 家可见门店、19 条目击、8 个盒号）与 `store-sh-056` 详情只读核验通过（时点记录，后续数据投影会更新），仍不替代真机；真机 `callFunction` 仍未验收；2026-12-29 上海生产两条函数（`getMapData`、`submitStoreIssue`）调用量及资源点用量邮件告警已核实绑定本人邮件，邮件投递未验证；84/84 v0.3.7 候选已核对，devtools `urlCheck=true` 模拟器 `getMapData` 成功；同版 `wx.request` 请求静态 manifest 被 `url_not_in_domain_list` 拦截，仍待后台核对与真机验证；不据此判定页面已通过。2026-12-29 用户真机验收通过不代签本专项：待补真机经 `getMapData` 云函数加载远程数据（`source=remote`、版本一致）的证据，以及告警投递/后台核对记录；最少需说明真机数据路径与告警核对结果） <!-- device:cloud status:pending -->

### 远程数据（可选）

- [x] 静态数据地址 `dataBaseUrl` 已配置为 `https://shendeguize.github.io/arkmap/map-data`（服务器端数据 URL，末尾无 `/`，`map-data/manifest.json` 可访问；2026-12-28 只读线上核验 manifest 与全部可见门店详情通过，`source=remote`、`stale=false`；模拟器冷启动未捕获异常 0）
- [ ] 微信后台 request 合法域名：`https://shendeguize.github.io` 尚未配置（仅影响绕过云函数的直接 HTTPS 回退路径，不影响经 `getMapData` 云函数的远程更新；2026-12-29 devtools `urlCheck=true` 模拟器同版 `wx.request` 请求静态 manifest 被 `url_not_in_domain_list` 拦截，与未配置一致；数据 URL 已就绪不代表微信后台域名已添加，需在微信公众平台后台核对/添加并真机验证）
- [x] 静态数据分发渠道已核实：当前使用 GitHub Pages `map-data/`（`.github/workflows/pages.yml` 按白名单打包 `dist/` 并部署，无需另购云存储）；GitHub Secrets `ARKMAP_CLOUD_STORAGE_BASE_URL` / `ARKMAP_CLOUD_STORAGE_TOKEN` 及手动上传仅为可选替代渠道，当前未配置且非上线必需
- [x] 确认 `dataBaseUrl` 末尾不带 `/`，且根目录包含 `manifest.json`（2026-12-28 实测 `dataBaseUrl=https://shendeguize.github.io/arkmap/map-data`，末尾无 `/`，`map-data/manifest.json` HTTP 200 且与本地发布版本一致；此项仅核对现有数据 URL，微信后台 request 合法域名见上方单独条目）
- [x] 只读云函数通道核对（`dataCloudFunction: 'getMapData'`；独立副本 `urlCheck=true` 模拟器 `callFunction` 与页面冷启动实测 `source=remote`、`stale=false`、未捕获异常 0；2026-12-28 生产环境官方模拟器隔离副本冒烟 16/16 项通过、加载 33 家可见门店；云函数使用 `cloudEnv` 对应的独立云开发环境，不依赖 request 合法域名；直接 HTTPS 回退仍受 request 域名白名单限制，当前直连域名未配置；真机未验收）

## 提交审核前自检

> 真机验收项使用结构化标记 `<!-- device:<id> status:<pending|pass> -->`，仅识别 `device:cloud`、`device:preview`、`device:denied` 三项且每项必须唯一；仅当该项已勾选且 `status:pass` 才视为通过。实际真机验收通过后更新对应状态为 `pass`，并同步移除过时的“未验收/模拟器”备注；无标记的历史记录不参与判定。

- [x] 微信开发者工具编译无报错、无 `touristappid`（模拟器冒烟通过，console/exception=0；2026-12-27 官方模拟器隔离副本 `urlCheck=true` 冷启动页面实测 `source=remote`、`stale=false`、未捕获异常 0；2026-12-28 生产环境官方模拟器隔离副本冒烟 16/16 项通过、加载 33 家可见门店，见 [testing.md](testing.md)）
- [x] 真机预览：附近、搜索、门店详情、投稿、来源、关于、隐私政策/用户协议链接（2026-12-29 用户报告完成当前版本真机验收并通过，范围：地图/附近、搜索切城、门店详情等；用户未提供机型、微信版本、测试时间与截图，不作推断；此项仅登记用户验收，不代表云函数、禁定位或后台专项已通过） <!-- device:preview status:pass -->
- [ ] 禁用位置后仍可浏览谷店列表、搜索、手动选城市和门店详情（Node 模拟通过；真机专项待补：需确认微信定位权限处于关闭/拒绝状态后仍可浏览列表、搜索、手切城市与详情，并说明权限状态；不推断禁用权限状态，不因用户真机验收通过而代签） <!-- device:denied status:pending -->
- [ ] 投稿云函数联调：成功、隐私拒绝、限流、幂等、内容安全、5xx/超时 pending 与人工核查（Node 模拟测试通过，见 [testing.md](testing.md)；dev 云函数仅验证非法输入返回 `VALIDATION_FAILED`；2026-12-29 13:59 唯一一次真实生产投稿通过 `msgSecCheck` 并创建 Issue #8，15 秒后以 `NOT_PLANNED` 关闭且未入库（当时为旧版）；不得再发起真实投稿；15:12 隔离临时函数实际调用 `security.msgSecCheck` 通过，临时函数已回收且未再创建投稿；新版部署后无成功有效投稿；15:59 开发者工具模拟器对新版做一次严格空输入调用返回 `VALIDATION_FAILED` 7 条，未入库或新增 Issue（不替代真机）；收窄后完整生产投稿链路未重跑，隐私拒绝/限流/幂等/5xx pending 与人工核查真实联调、完整数据库事务与 TTL 未验证；`submission_limits` 仅 2 条历史记录（历史 `data` 嵌套）、7 天 `expireAt` 无 TTL 索引，例行人工核对过期日期、未决记录不能自动删除；2026-12-29 `cloud-v0.3.6` 隔离集成回归通过成功、拒绝、限流、幂等、5xx/超时 pending 与人工处理（真实 handler + reservation、假外部服务与内存事务；非生产/真机联调，#8 已关闭不重复，TTL 未配））
- [ ] 自动审核工作流（`auto-review.yml`）与 `rollback-auto` 回退演练（已本地接入、单元测试通过；当前仓库变量 `ARKMAP_AUTO_REVIEW=false` 明确关闭，不影响已审核发布；历史 #7 线上 `rollback-preflight` run 52482394893 只读成功 `applied=false`，从未在生产实际回退；本地独立 clone 已用真实 CLI + 模拟 GitHub/本地 bare 完成自动审核发布、回滚 apply、冲突保护和推送失败恢复演练，不代表真实线上回滚）
- [x] 审核材料中说明：非官方玩家工具、无交易/无公开社区、数据来源与时效、纠错撤下入口（2026-12-28 核对实际审核包 `../arkmap-wechat-review-v0.3.2/审核素材.zip` 内 `审核备注.txt`：与本地同名文件 SHA-256 一致，载明非官方且与鹰角网络/明日方舟官方无关、不提供登录/账号体系/交易/支付/评论/私信/图片上传/用户主页、公开网页只读、数据来自公开来源与社区投稿且可能过期、目击不代表实时库存；纠错反馈与撤下入口在小程序“关于”页及 GitHub Issues，`miniprogram/pages/about/about.wxml`、`miniprogram/pages/sources/sources.wxml`、`review/index.html` 均有入口，线上 `https://github.com/shendeguize/arkmap/issues`、`/issues/new/choose` 及 Pages 页面只读核验 HTTP 200；仅确认审核材料文字准备，不代表微信已上传/提审/上架）
- [x] 不使用官方 Logo、角色立绘、官方商品图作为图标或宣传素材（已核对：仓库唯一图片 `miniprogram/assets/marker.png` 与审核头像均由 `scripts/generate-map-icon.mjs` 纯几何生成；6 张实际审核截图及头像无官方素材，头像/截图尚未上传微信后台）
- [ ] 隐私政策、用户协议、隐私保护指引与实际行为一致（后台专项待核：需公众平台后台核对记录/截图；用户真机验收不代签本项）

## 上线后

- [ ] 定期查看 Issue 与 Actions 运行情况
- [ ] 轮换 `GITHUB_ISSUE_TOKEN`、`OPENID_HASH_SALT`
- [ ] 关注来源链接检查、90 天自动降级报告
- [ ] 如有投诉/撤下请求，按 `docs/runbook.md` 处理
