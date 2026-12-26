# 上线检查清单

最后更新：2026-12-26

## GitHub / Pages（已完成）

- [x] 公开仓库 `shendeguize/arkmap`
- [x] 首版上海数据：50 家门店 / 30 家可见 / 20 家待核实 / 16 条目击 / 7 个盒号
- [x] Go 主工具链：`validate` / `build` / `issue-intake` / `apply-issue` / `maintain` / `check-links` / `sync-labels` / `deploy-cloud` / `serve` / `e2e`
- [x] GitHub Actions：CI、Issue intake、Publish approved、Build and deploy data、Scheduled maintenance、Deploy community hub
- [x] 32 个自定义标签（另含 GitHub 默认标签）
- [x] GitHub Pages 协作台：https://shendeguize.github.io/arkmap/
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

- [ ] 正式 AppID → `project.config.json` 的 `appid`
- [ ] 小程序名称、头像/图标、简介、截图等审核素材
- [ ] 用户隐私保护指引（定位、云函数、公开 Issue、内容安全等与实际一致）
- [ ] `getLocation` / `chooseLocation` 接口权限

### 云开发（完整上线需要）

- [ ] 云开发环境 ID → `miniprogram/config.js` 的 `cloudEnv`
- [ ] 部署 `cloudfunctions/submitStoreIssue`
- [ ] 云函数环境变量：`GITHUB_ISSUE_TOKEN`、`OPENID_HASH_SALT`、可选 `GITHUB_REPO`
- [ ] 数据库集合 `submission_limits`，配置 `expireAt` TTL 索引
- [ ] 开通 `security.msgSecCheck` openapi 权限

### 远程数据（可选）

- [ ] 若配置 `dataBaseUrl`：提供 HTTPS 静态数据域名，并加入 request 合法域名
- [ ] 在 GitHub Secrets 配置 `ARKMAP_CLOUD_STORAGE_BASE_URL` / `ARKMAP_CLOUD_STORAGE_TOKEN`（或手动上传 `dist/`）
- [ ] 确认 `dataBaseUrl` 末尾不带 `/`，且根目录包含 `manifest.json`

## 提交审核前自检

- [ ] 微信开发者工具编译无报错、无 `touristappid`
- [ ] 真机预览：附近、搜索、门店详情、投稿、来源、关于、隐私政策/用户协议链接
- [ ] 拒绝定位后仍可手动选城市和搜索
- [ ] 投稿云函数联调：成功、隐私拒绝、限流、幂等、内容安全
- [ ] 审核材料中说明：非官方玩家工具、无交易/无公开社区、数据来源与时效、纠错撤下入口
- [ ] 不使用官方 Logo、角色立绘、官方商品图作为图标或宣传素材
- [ ] 隐私政策、用户协议、隐私保护指引与实际行为一致

## 上线后

- [ ] 定期查看 Issue 与 Actions 运行情况
- [ ] 轮换 `GITHUB_ISSUE_TOKEN`、`OPENID_HASH_SALT`
- [ ] 关注来源链接检查、90 天自动降级报告
- [ ] 如有投诉/撤下请求，按 `docs/runbook.md` 处理
