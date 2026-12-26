# 安全与漏洞反馈

## 报告方式

- 不要在公开 Issue 中粘贴 Token、密钥、OpenID、手机号或其他敏感信息。
- 如发现仓库密钥泄露、Actions 权限绕过、自动发布被滥用、XSS/隐私问题，请通过 GitHub 仓库的 **Security → Report a vulnerability**（私密安全通告）联系维护者；如果该入口不可用，请创建一个不含敏感细节的 Issue，说明希望私下联系。
- 门店信息错误、过期或侵权撤下请求，可以直接使用 Issue Forms 或 GitHub Issue。

## 安全边界

- 小程序前端不包含 GitHub Token、云服务密钥或地图/地理编码私钥。
- GitHub Pages 协作台是纯静态页面，不存放任何 Token，不做页内登录。
- `submitStoreIssue` 云函数使用细粒度 GitHub Token，仅对公开主仓库拥有 `Issues: write`，不拥有 `contents` 写权限或 Actions 修改权限。
- Actions 使用工作流级最小权限；普通数据 Issue 不能触发云端管理权限。
- `publish-approved.yml` 会检查操作者是否为 Triage 及以上权限，并限制每日自动发布上限（20 条）。
- 校验工作流不执行 Issue 正文或用户字段中的任何内容，不请求用户提交的任意 URL。
- 云存储发布凭证只放在 GitHub Actions Secrets；没有配置时发布步骤安全跳过。

## 应急

停止投稿、停止发布、回滚数据、撤下错误门店、轮换 Token 的步骤见 [docs/runbook.md](docs/runbook.md)。
