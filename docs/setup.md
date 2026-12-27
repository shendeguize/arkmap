# 配置与上线准备

公开页面：协作台 https://shendeguize.github.io/arkmap/ · 隐私政策 https://shendeguize.github.io/arkmap/privacy.html · 用户协议 https://shendeguize.github.io/arkmap/terms.html

完整上线步骤见 [launch-checklist.md](launch-checklist.md) 与 [wechat-registration.md](wechat-registration.md)。

首版缺少凭证时只做本地构建与测试，不实际部署。下面按优先级列出需要准备/配置的内容。

## P0 账号与平台

- 个人微信小程序账号（实名注册，按后台要求认证）
- 小程序备案（独立于微信认证，上线前完成）
- 微信云开发环境（云函数、云存储、极简限流集合；如需 PG Document，先由管理员在控制台确认开通与接管范围）
- GitHub 个人账号与一个公开仓库 `shendeguize/arkmap`
- GitHub Actions / GitHub Pages

## P1 社区协作

- GitHub 免费组织（可选）：给自愿协作者 Triage 权限，不开放代码写权限
- GitHub Pages 社区协作台（纯静态，无 Token）
- 自定义标签同步：`go run ./cmd/arkmap sync-labels --repo shendeguize/arkmap`

## 小程序配置

1. 用微信开发者工具打开仓库根目录（CLI 已登录，可用 `cli open --project .`）。
2. `project.config.json` 的 `appid` 需由管理员按正式 AppID 填写（非 `touristappid`）；仅在更换小程序账号时需要修改，不在文档记录具体值或账户状态。
3. 受控 `project.config.json` 的 `setting.urlCheck` 默认为 `true`，避免开发时掩盖直连请求失败。注意：本机私有配置 `project.private.config.json`（已 gitignore、不随仓库分发）会覆盖受控配置；若其中 `urlCheck` 为 `false`，实际仍会关闭校验，请在本机改为 `true` 或移除该项。不要改动或提交私有配置。
4. `miniprogram/config.js` 的 `cloudEnv` 需由管理员填入目标云环境 ID；`dataBaseUrl` 默认指向 `https://shendeguize.github.io/arkmap/map-data`（末尾不带 `/`）。远程拉取失败时依次回退本地缓存与 `miniprogram/data/bundled.js` 内置兜底数据（运行 `npm run build` 生成）。目标环境是否可用于正式上线、PG Document 是否开通或切换、备案与权限申请，以管理员在控制台核对为准；不在文档记录账户具体状态。
5. 远程数据有两条通道，需分别核对：
   - 云函数通道：`dataCloudFunction: 'getMapData'`，走 `cloudEnv` 对应的云开发环境，不依赖 request 合法域名；部署后需核对云端函数版本、超时与调用量告警，并完成目标环境部署与真机验收，未验收前不得视为已通过。
   - 直接 HTTPS 通道：需在微信后台把 `https://shendeguize.github.io` 加入 request 合法域名；未配置时仅影响直接 HTTPS 回退路径，配置后需在 `urlCheck=true` 下重新核对。
6. 正式环境把 `dataBaseUrl` 设为静态数据根地址（云存储/CDN 域名，需在小程序后台配置合法域名）。
7. 当前为无定位版：`miniprogram/app.json` 未声明 `permission`（`scope.userLocation`）或 `requiredPrivateInfos`，页面不调用 `wx.getLocation`、`wx.chooseLocation` 等定位/选点接口；不要申请或声明定位接口权限，隐私保护指引按“不读取当前位置、不提供自动定位、距离排序或地图选点”填写，后台如仍保留历史定位接口申请应撤回或按无定位说明更新。以后如业务确需定位/选点，须先完成合规前置条件：更新隐私政策、用户协议与小程序隐私保护指引，确认主体/类目/备案等平台要求并写明用户授权用途，向微信后台申请并通过对应接口权限（`getLocation`/`chooseLocation`、`requiredPrivateInfos` 与 `scope.userLocation` 说明）审核后，再同步修改代码、`app.json`、测试与文档；未获批准前不得提前声明或调用（`scripts/release-readiness.mjs` 会将定位调用或权限声明判为阻塞）。
8. 首版不开放图片上传、登录、评论、交易；不要额外添加这些入口。

## 云开发配置（投稿链路）

> 以下为准备步骤，具体配置仅由管理员在微信云开发控制台/开发者工具操作；**未实际部署和真机验收前不得勾选完成**，不预设审核或验收结果。预检/只读就绪检查（如 `release-readiness`、`check-map-endpoint`）、测试或模拟器通过均**不等于实际部署或上线**，不声称 PG Document、云开发环境或内容安全权限已开通或已验收。

1. `miniprogram/config.js` 的 `cloudEnv` 由管理员填入目标云环境 ID，不在文档记录账户具体状态。
2. 数据库与 PG Document 准备：PG Document 控制台未开通时，先由管理员在控制台确认开通条件与是否需要切换；未开通期间不得把 PG Document 相关能力视为已具备或已验收。PG Document 属于**环境级接管**，切换会影响该环境内现有集合/数据、权限、索引与访问方式，切换前应确认备份、迁移兼容性与回退方案。**已有个人版无需预设再购**，是否符合条件或需要调整套餐以控制台提示与官方计费说明为准。云函数使用 `wx-server-sdk` 数据库 API（含 `runTransaction`）；官方文档说明 PG Document 支持 `runTransaction`，但本项目目标环境的实际可用性、事务冲突行为与性能需部署后实测确认，不笼统断言其不可用，也不预设一定兼容。
3. 在微信开发者工具中右键 `cloudfunctions/submitStoreIssue` → 上传并部署云函数（云端安装依赖）；部署后核对代码版本、入口配置和运行日志，不在文档记录具体账户部署状态。
4. 云函数环境变量（真实敏感值仅由管理员在云开发控制台设置；不要发送到聊天、Issue、PR、日志或提交到代码库）：
   - `GITHUB_ISSUE_TOKEN`：GitHub fine-grained PAT，仅对 `shendeguize/arkmap` 拥有 **Issues: write**，仅用于云函数创建投稿 Issue，不要给 contents/Actions 写权限；
   - `GITHUB_REPO`：`shendeguize/arkmap`；
   - `OPENID_HASH_SALT`：独立随机长字符串，必须配置且不得使用旧默认值，不要提交到仓库；配置或修改盐值前须核查 `submission_limits` 历史 pending/幂等记录与公开仓库已生成 Issue，确认无未处理记录后再变更，避免旧哈希键不可达导致重复发送；
   - 内容安全检测始终启用且失败时拒绝提交，不提供环境变量跳过开关，任何环境变量都不得用于绕过内容安全检测；
   - 缺少/空白/旧默认 `OPENID_HASH_SALT`、缺少/空白 `GITHUB_ISSUE_TOKEN`、非法/空白 `GITHUB_REPO` 时，云函数在内容安全上送、数据库预占与 GitHub 请求之前返回通用失败（不预占、不建 Issue；缺凭据期间重放同样仅提示失败）；管理员恢复配置后，应保留原表单并使用原 `requestId` 重试成功，无需生成新 `requestId`。
5. 数据库集合 `submission_limits`（仅云函数服务端访问）：
   - 客户端不可读写：在小程序云开发数据库权限中设置为仅云函数/服务端可访问，前端小程序不能直接读取或写入；如切换 PG Document，需在接管后重新核对权限规则，确认客户端不可读写。
   - 云函数为限流/幂等记录写入 `expireAt`，当前代码按当前时间 + 7 天写入 `Date` 日期。PG Document 接管后 `expireAt` 的实际字段/日期类型与索引能力需管理员在控制台实际确认；公开索引列举不含 TTL，不能据此断言 TTL 绝对不可用，也不能视为已配置。
   - TTL 索引与实际过期清理尚未验证；未验证前不得对外承诺“7 天自动清理”或固定天数删除，实际清理以运行环境配置为准，必要时由管理员在控制台人工清理。
6. `cloudfunctions/submitStoreIssue/config.json` 已声明 `security.msgSecCheck` openapi 权限；由管理员在控制台确认该接口权限是否已开通，未确认前不得视为已开通或已验收。内容安全检测始终启用，接口异常或未通过时拒绝提交（fail-closed）。
7. 真实投稿会创建公开 GitHub Issue：投稿校验与内容安全通过后，云函数直接调用 GitHub API 在公开仓库创建 Issue，对公众可见，不是私密暂存；是否采纳或进入地图数据由维护者确认，不保证采纳或展示。联调或真机测试不得使用真实个人信息，也不要向公开 Issue 写入敏感信息。

## GitHub Actions 密钥与凭证（分离）

`go run ./cmd/arkmap deploy-cloud` 提供通用 HTTP PUT 上传适配器：

- `ARKMAP_CLOUD_STORAGE_BASE_URL`：静态数据上传根地址（如你的云存储上传网关）；
- `ARKMAP_CLOUD_STORAGE_TOKEN`：对应 Bearer Token。

各类密钥/凭证必须分开保存、按最小权限独立轮换，不得混用或复用：

- **微信开发版上传密钥**：GitHub 仓库 Secret `WECHAT_MINIPROGRAM_PRIVATE_KEY`（小程序代码上传密钥 PEM），仅由受保护的 `production` 环境审批后的可选 `upload-wechat-dev` job 使用（仅上传开发版，不提审、不发布），详见 [tag-release.md](tag-release.md)；不放入小程序前端、云函数环境变量或仓库文件。
- **投稿云函数 Token**：`GITHUB_ISSUE_TOKEN` 仅在微信云开发控制台设置为云函数环境变量，仅由 `submitStoreIssue` 使用，不放入 GitHub Actions、小程序前端或仓库。
- **可选云存储 Token**：`ARKMAP_CLOUD_STORAGE_TOKEN` 仅用于静态数据上传，不用于微信上传或 GitHub 投稿。

真实敏感值只由管理员在对应控制台或 GitHub Secrets 设置，不要上传到聊天、Issue/PR、日志或代码库。未配置时工作流会输出 skip，不影响构建与测试。拿到微信云开发/云存储凭证后，也可以把 Go 部署命令替换为官方 CLI/API 上传方式，保持权限仅允许上传静态数据、不管理其他云资源。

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
