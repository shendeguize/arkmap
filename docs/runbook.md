# 应急手册

目标：在异常情况下快速止损，不依赖日常巡查。所有者保留以下“断路器”能力。

## 1. 停止小程序投稿

1. 微信云开发控制台 → 云函数 `submitStoreIssue` → 停用/删除触发器，或把环境变量 `GITHUB_ISSUE_TOKEN` 置空/撤销；
2. 或在小程序 `miniprogram/config.js` 中把 `cloudEnv` 置空并发布新版本（前端会引导复制 GitHub Issue Form 链接）；
3. 如怀疑 GitHub Token 泄露，立即到 GitHub 撤销该细粒度 Token，并创建新 Token 更新云函数环境变量。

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
- 协作台不存放 Token；若发现 XSS/异常内容，先回滚 `review/` 到上一提交并重新部署。
