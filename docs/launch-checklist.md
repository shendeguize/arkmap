# 上线检查清单

最后更新：2026-12-28

> 实测状态（2026-12-28）：AppID 与 `cloudEnv` 已填（`cloudEnv` 当前为生产环境，已由 dev 环境切换；控制台权限仅回读 `submission_limits` 集合为 `ADMINONLY`，其余权限未验收）；dev 环境已通过官方 CLI 增量部署 `submitStoreIssue` 与 `getMapData` 并确认 Active（2026-12-27 回下载文件与当时本地一致，入口配置与依赖未变；2026-12-28 官方 CLI 只读核验两个函数均 Active、实际超时分别为 getMapData 7 秒 / submitStoreIssue 14 秒（超时检查仅因环境名含 dev 输出 `NON_PRODUCTION_ENV` 警报）；同日通过官方 CLI 增量更新并重新下载比对，dev 环境 `submitStoreIssue` 的已知源码文件（含 `handler.js`、`index.js`）与 `cloud-v0.3.1` 一致；正式环境两函数已于 2026-12-28 由官方 CLI 部署 `cloud-v0.3.1` 产物并回读 Active、实际超时为 getMapData 7 秒 / submitStoreIssue 14 秒、下载源码与包一致，`check-cloud-runtime` 通过；生产控制台回读 `submission_limits` 集合权限 `ADMINONLY`，索引表单未显示 TTL 索引；生产官方模拟器隔离副本冒烟 16/16 项通过、加载 33 家可见门店、空投稿返回 `VALIDATION_FAILED`；权限/事务/TTL/真机未验收）；dev 与生产模拟器输入校验已验证（含非法与空投稿），真实数据库事务、TTL、环境变量、内容安全权限、有效投稿联调与真机未验收；GitHub Pages 已按设计路径由 `.github/workflows/pages.yml` 对 `dist/` 白名单打包并部署公开地图数据 `map-data/`，`dataBaseUrl` 默认指向 `https://shendeguize.github.io/arkmap/map-data`，2026-12-28 只读线上核验 `release-readiness --online --github` 为 `verdict=not_ready`、`blockers=0`，线上 manifest 与本地交付版本一致、全部可见门店详情核对通过且 `source=remote` 非回退，剩余人工/未知项及三项真机 `pending` 标记；2026-12-27 微信官方模拟器隔离副本 `urlCheck=true` 冷启动页面实测远程命中（`source=remote`、`stale=false`、未捕获异常 0），直连域名仍未配置为 request 合法域名（仅影响直接 HTTPS 回退路径）；自动审核工作流 `auto-review.yml` 与 CLI 已本地接入、默认关闭未启用；模拟器冒烟与 `cli preview` 均不替代真机验收；发布标签区分：客户端 `v0.3.1`（`vX.Y.Z`）已创建 GitHub Release（仅构建包，未上传微信、未提审、未上架），云函数 `cloud-v0.3.1`（`cloud-vX.Y.Z`）仅由 `.github/workflows/cloud-package.yml` 生成只读 Actions artifact（不创建 Release、不上传微信、不部署）；真机仍未验收。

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
- [x] 部署 `cloudfunctions/submitStoreIssue`（dev 环境 2026-12-27 官方 CLI 增量部署后回下载 `reservation.js`、`lib.js`、`handler.js` SHA 与当时本地一致，入口配置与依赖未变，函数 Active；2026-12-28 官方 CLI 只读核验仍为 Active；2026-12-28 官方 CLI 增量更新 `handler.js`/`index.js` 至 `cloud-v0.3.1` 后重新下载，已知源码文件与该标签包逐字一致，入口配置与依赖未变，函数 Active、timeout=14 秒；正式环境 2026-12-28 由官方 CLI 部署 `cloud-v0.3.1` 包，回读 Active、timeout=14 秒，下载已知源码与包一致；生产控制台回读 `submission_limits` 集合权限 `ADMINONLY`；生产模拟器空投稿返回 `VALIDATION_FAILED`；环境变量、数据库事务/TTL、内容安全权限与有效投稿联调仍未验收）
- [ ] 云函数环境变量：`GITHUB_ISSUE_TOKEN`、`OPENID_HASH_SALT`、可选 `GITHUB_REPO`（云端是否已配置未核对）
- [ ] 数据库集合 `submission_limits`，配置 `expireAt` TTL 索引（事务预占使用 `daily_*` / `req_*` 文档；2026-12-28 生产控制台回读集合权限为 `ADMINONLY`，索引表单未显示 TTL 索引；集合、TTL 策略与真实数据库事务均未验证）
- [ ] 开通 `security.msgSecCheck` openapi 权限（未核对）
- [x] 只读数据云函数 `getMapData`（dev 与生产环境）：已部署并确认 Active（2026-12-28 官方 CLI 只读核验；生产环境回读 timeout=7 秒、下载源码与包一致），云端 `index.js`、`lib.js`、`package.json` 与本地一致；独立副本开启 `urlCheck=true` 模拟器真实 `callFunction` 成功（非法路径返回 `INVALID_PATH`，数据细节以线上 manifest 为准）；`miniprogram/config.js` 已配置 `dataCloudFunction: 'getMapData'`
- [ ] getMapData 正式环境部署、真机 `callFunction` 验收与费用/调用量告警核对（2026-12-28 正式环境已由官方 CLI 部署 `cloud-v0.3.1` 包并回读 Active、timeout=7 秒、下载源码与包一致；生产官方模拟器隔离副本冒烟 16/16 项通过、加载 33 家可见门店，模拟器结果不替代真机；真机 `callFunction` 与告警仍未验收，不据此判定页面已通过） <!-- device:cloud status:pending -->

### 远程数据（可选）

- [x] 静态数据地址 `dataBaseUrl` 已配置为 `https://shendeguize.github.io/arkmap/map-data`（服务器端数据 URL，末尾无 `/`，`map-data/manifest.json` 可访问；2026-12-28 只读线上核验 manifest 与全部可见门店详情通过，`source=remote`、`stale=false`；模拟器冷启动未捕获异常 0）
- [ ] 微信后台 request 合法域名：`https://shendeguize.github.io` 尚未配置（仅影响绕过云函数的直接 HTTPS 回退路径，不影响经 `getMapData` 云函数的远程更新；数据 URL 已就绪不代表微信后台域名已添加，需在微信公众平台后台核对/添加）
- [x] 静态数据分发渠道已核实：当前使用 GitHub Pages `map-data/`（`.github/workflows/pages.yml` 按白名单打包 `dist/` 并部署，无需另购云存储）；GitHub Secrets `ARKMAP_CLOUD_STORAGE_BASE_URL` / `ARKMAP_CLOUD_STORAGE_TOKEN` 及手动上传仅为可选替代渠道，当前未配置且非上线必需
- [x] 确认 `dataBaseUrl` 末尾不带 `/`，且根目录包含 `manifest.json`（2026-12-28 实测 `dataBaseUrl=https://shendeguize.github.io/arkmap/map-data`，末尾无 `/`，`map-data/manifest.json` HTTP 200 且与本地发布版本一致；此项仅核对现有数据 URL，微信后台 request 合法域名见上方单独条目）
- [x] 只读云函数通道核对（`dataCloudFunction: 'getMapData'`；独立副本 `urlCheck=true` 模拟器 `callFunction` 与页面冷启动实测 `source=remote`、`stale=false`、未捕获异常 0；2026-12-28 生产环境官方模拟器隔离副本冒烟 16/16 项通过、加载 33 家可见门店；云函数使用 `cloudEnv` 对应的独立云开发环境，不依赖 request 合法域名；直接 HTTPS 回退仍受 request 域名白名单限制，当前直连域名未配置；真机未验收）

## 提交审核前自检

> 真机验收项使用结构化标记 `<!-- device:<id> status:<pending|pass> -->`，仅识别 `device:cloud`、`device:preview`、`device:denied` 三项且每项必须唯一；仅当该项已勾选且 `status:pass` 才视为通过。实际真机验收通过后更新对应状态为 `pass`，并同步移除过时的“未验收/模拟器”备注；无标记的历史记录不参与判定。

- [x] 微信开发者工具编译无报错、无 `touristappid`（模拟器冒烟通过，console/exception=0；2026-12-27 官方模拟器隔离副本 `urlCheck=true` 冷启动页面实测 `source=remote`、`stale=false`、未捕获异常 0；2026-12-28 生产环境官方模拟器隔离副本冒烟 16/16 项通过、加载 33 家可见门店，见 [testing.md](testing.md)）
- [ ] 真机预览：附近、搜索、门店详情、投稿、来源、关于、隐私政策/用户协议链接（未验收；`cli preview` 开发预览包已生成但未真机走查，模拟器仅覆盖只读浏览与表单本地交互） <!-- device:preview status:pending -->
- [ ] 禁用位置后仍可浏览谷店列表、搜索、手动选城市和门店详情（Node 模拟通过，真机未验收） <!-- device:denied status:pending -->
- [ ] 投稿云函数联调：成功、隐私拒绝、限流、幂等、内容安全、5xx/超时 pending 与人工核查（Node 模拟测试通过，见 [testing.md](testing.md)；dev 云函数仅验证 3 次非法输入均返回 `VALIDATION_FAILED`（含不存在日期且未建 Issue），2026-12-28 生产模拟器空投稿返回 `VALIDATION_FAILED`；成功/隐私拒绝/限流/幂等/内容安全/5xx pending 真实联调未执行，真实数据库事务与 TTL 未验证）
- [ ] 自动审核工作流（`auto-review.yml`）与 `rollback-auto` 回退演练（已本地接入、单元测试通过；默认关闭未启用，未在远端演练）
- [x] 审核材料中说明：非官方玩家工具、无交易/无公开社区、数据来源与时效、纠错撤下入口（2026-12-28 核对实际审核包 `../arkmap-wechat-review-v0.3.2/审核素材.zip` 内 `审核备注.txt`：与本地同名文件 SHA-256 一致，载明非官方且与鹰角网络/明日方舟官方无关、不提供登录/账号体系/交易/支付/评论/私信/图片上传/用户主页、公开网页只读、数据来自公开来源与社区投稿且可能过期、目击不代表实时库存；纠错反馈与撤下入口在小程序“关于”页及 GitHub Issues，`miniprogram/pages/about/about.wxml`、`miniprogram/pages/sources/sources.wxml`、`review/index.html` 均有入口，线上 `https://github.com/shendeguize/arkmap/issues`、`/issues/new/choose` 及 Pages 页面只读核验 HTTP 200；仅确认审核材料文字准备，不代表微信已上传/提审/上架）
- [x] 不使用官方 Logo、角色立绘、官方商品图作为图标或宣传素材（已核对：仓库唯一图片 `miniprogram/assets/marker.png` 与审核头像均由 `scripts/generate-map-icon.mjs` 纯几何生成；6 张实际审核截图及头像无官方素材，头像/截图尚未上传微信后台）
- [ ] 隐私政策、用户协议、隐私保护指引与实际行为一致

## 上线后

- [ ] 定期查看 Issue 与 Actions 运行情况
- [ ] 轮换 `GITHUB_ISSUE_TOKEN`、`OPENID_HASH_SALT`
- [ ] 关注来源链接检查、90 天自动降级报告
- [ ] 如有投诉/撤下请求，按 `docs/runbook.md` 处理
