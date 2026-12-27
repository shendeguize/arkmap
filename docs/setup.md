# 配置与上线准备

公开页面：协作台 https://shendeguize.github.io/arkmap/ · 隐私政策 https://shendeguize.github.io/arkmap/privacy.html · 用户协议 https://shendeguize.github.io/arkmap/terms.html

完整上线步骤见 [launch-checklist.md](launch-checklist.md) 与 [wechat-registration.md](wechat-registration.md)。

首版缺少凭证时只做本地构建与测试，不实际部署。下面按优先级列出需要准备/配置的内容。

## P0 账号与平台

- 个人微信小程序账号（实名注册，按后台要求认证）
- 小程序备案（独立于微信认证，上线前完成）
- 微信云开发环境（云函数、云存储、极简限流集合）
- GitHub 个人账号与一个公开仓库 `shendeguize/arkmap`
- GitHub Actions / GitHub Pages

## P1 社区协作

- GitHub 免费组织（可选）：给自愿协作者 Triage 权限，不开放代码写权限
- GitHub Pages 社区协作台（纯静态，无 Token）
- 自定义标签同步：`go run ./cmd/arkmap sync-labels --repo shendeguize/arkmap`

## 小程序配置

1. 用微信开发者工具打开仓库根目录（CLI 已登录，可用 `cli open --project .`）。
2. `project.config.json` 的 `appid` 已填入 AppID（非 `touristappid`）；仅在更换小程序账号时需要修改。
3. 受控 `project.config.json` 的 `setting.urlCheck` 默认为 `true`，避免开发时掩盖直连请求失败。注意：本机私有配置 `project.private.config.json`（已 gitignore、不随仓库分发）会覆盖受控配置；若其中 `urlCheck` 为 `false`，实际仍会关闭校验（当前本机私有配置即为 `false`），需在本机改为 `true` 或移除该项后才生效。不要改动或提交他人的私有配置。
4. 实测 `miniprogram/config.js` 的 `cloudEnv` 已填入当前 dev 环境 ID，`dataBaseUrl` 默认指向 `https://shendeguize.github.io/arkmap/map-data`（末尾不带 `/`），不再为空；远程拉取失败时依次回退本地缓存与 `miniprogram/data/bundled.js` 内置兜底数据（运行 `npm run build` 生成）。云端环境是否符合正式上线要求、是否已完成备案/权限申请需另行核对。
5. 远程数据有两条通道，需分别核对：
   - 云函数通道：`dataCloudFunction: 'getMapData'`（dev 环境已部署，官方模拟器隔离副本 `urlCheck=true` 下 `callFunction` 与页面冷启动均已实测远程命中 `source=remote`），走 `cloudEnv` 对应的云开发环境，不依赖 request 合法域名，但仍需核对云端函数版本、费用/调用量告警，并完成正式环境部署与真机验收。
   - 直接 HTTPS 通道：需在微信后台把 `https://shendeguize.github.io` 加入 request 合法域名；当前尚未配置，仅影响直接 HTTPS 回退路径，配置后需在 `urlCheck=true` 下重新核对。
6. 正式环境把 `dataBaseUrl` 设为静态数据根地址（云存储/CDN 域名，需在小程序后台配置合法域名）。
7. 当前为无定位版：`miniprogram/app.json` 未声明 `permission`（`scope.userLocation`）或 `requiredPrivateInfos`，页面不调用 `wx.getLocation`、`wx.chooseLocation` 等定位/选点接口；不要申请或声明定位接口权限，隐私保护指引按“不读取当前位置、不提供自动定位、距离排序或地图选点”填写，后台如仍保留历史定位接口申请应撤回或按无定位说明更新。以后如业务确需定位/选点，须先完成合规前置条件：更新隐私政策、用户协议与小程序隐私保护指引，确认主体/类目/备案等平台要求并写明用户授权用途，向微信后台申请并通过对应接口权限（`getLocation`/`chooseLocation`、`requiredPrivateInfos` 与 `scope.userLocation` 说明）审核后，再同步修改代码、`app.json`、测试与文档；未获批准前不得提前声明或调用（`scripts/release-readiness.mjs` 会将定位调用或权限声明判为阻塞）。
8. 首版不开放图片上传、登录、评论、交易；不要额外添加这些入口。

## 云开发配置（投稿链路）

1. `miniprogram/config.js` 的 `cloudEnv` 已填入当前 dev 环境 ID（实测）。
2. 在微信开发者工具中右键 `cloudfunctions/submitStoreIssue` → 上传并部署云函数（云端安装依赖）。实测 dev 环境已有 Active 函数，但云端代码版本、环境变量、数据库集合与内容安全权限尚未核对，需在云开发控制台确认或重新部署。
3. 云函数环境变量：
   - `GITHUB_ISSUE_TOKEN`：GitHub fine-grained PAT，仅对 `shendeguize/arkmap` 拥有 **Issues: write**，不要给 contents/Actions 写权限；
   - `GITHUB_REPO`：`shendeguize/arkmap`；
   - `OPENID_HASH_SALT`：随机字符串，不要提交到仓库；
   - 可选 `ARKMAP_SKIP_SECURITY=1` 仅本地/联调跳过内容安全接口（生产不要设置）。
4. 在云开发数据库创建集合 `submission_limits`；建议为 `expireAt` 配置 TTL 索引（7 天自动清理），并限制客户端直接读写（仅云函数访问）。
5. `cloudfunctions/submitStoreIssue/config.json` 已声明 `security.msgSecCheck` openapi 权限；按后台要求开通内容安全接口。
6. 如提示内容安全接口不可用，请检查云函数权限与 openapi 配置；生产环境保持 fail-closed。

## GitHub Actions Secrets（云存储发布，可选）

`go run ./cmd/arkmap deploy-cloud` 提供通用 HTTP PUT 上传适配器：

- `ARKMAP_CLOUD_STORAGE_BASE_URL`：静态数据上传根地址（如你的云存储上传网关）；
- `ARKMAP_CLOUD_STORAGE_TOKEN`：对应 Bearer Token。

未配置时工作流会输出 skip，不影响构建与测试。拿到微信云开发/云存储凭证后，也可以把 Go 部署命令替换为官方 CLI/API 上传方式，保持权限仅允许上传静态数据、不管理其他云资源。

## GitHub Pages

1. 推送仓库后，在仓库 Settings → Pages 把 Source 设为 **GitHub Actions**（或运行 `gh api -X POST repos/shendeguize/arkmap/pages -f build_type=workflow`）；
2. 运行/等待 `Deploy community hub` 工作流；
3. 访问 `https://shendeguize.github.io/arkmap/`；
4. 协作台是纯静态页面，不存放任何 Token，不做页内登录；写操作全部跳转 GitHub Issue。

## 标签与权限

```bash
go run ./cmd/arkmap sync-labels --repo shendeguize/arkmap
```

- 普通玩家：只能创建 Issue / 评论；
- 自愿协作者：Triage 权限，可添加/移除标签，但不能改代码、Actions、Secrets 或直接写数据文件；
- 所有者：保留 Actions、Schema、仓库设置、云端密钥与断路器权限；
- 不设置城市负责人、认领、排班、审核时限、KPI、排行榜。

## 合规与隐私清单

- 用户隐私保护指引；
- 用户服务协议；
- 无定位版隐私说明（不读取当前位置，不提供自动定位、距离排序或地图选点；不申请定位/选点接口权限）；如未来业务申请定位/选点接口，须先完成上述合规与微信后台审批前置条件；
- 信息来源与时效说明；
- 非官方玩家工具声明；
- 门店纠错与内容撤下方式；
- 广告展示说明（P2 接入时补充）。

详见 [privacy.md](privacy.md)。

## 本地验证

```bash
npm install
npm run check
go run ./cmd/arkmap maintain         # 干跑新鲜度报告
go run ./cmd/arkmap check-links      # 可选：来源链接检查
go run ./cmd/arkmap sync-labels --dry-run --repo shendeguize/arkmap
go run ./cmd/arkmap serve            # 可选：本地 Go HTTP 服务/模拟投稿
```
