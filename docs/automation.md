# 自动化与标签状态机

## 总览

一个公开主仓库、公开 Issue 队列、标签驱动审核、GitHub Pages 社区协作台、Actions 自动入库与发布。没有私有收件库，不逐条生成 PR。

```text
小程序/Issue Form 投稿
        ↓
公开 Issue（status/community-reported）
        ↓ issue-intake.yml
校验、隐私检查、重复候选、自动标签
        ↓
status/ready（校验通过，可顺手确认）
        ↓ 独立开关 ARKMAP_AUTO_REVIEW=1
auto-review.yml（低风险自动通道）
  ├─ 纯函数判定：实际差异白名单 + 无风险告警 + 来源/隐私/门店关联
  ├─ 独立每日限额（默认 10 条，不占用人工 20 条）
  ├─ 幂等：status/published / 数据记录 / git 历史去重
  ├─ 写入 data/、重建数据包、auto-publish 提交
  └─ 标记 status/published 并关闭 Issue；不通过则留在人工队列
        ↓ 有权限协作者自愿添加 status/reviewed
publish-approved.yml（人工路径，保持可用）
  ├─ 检查 Triage 及以上权限
  ├─ 防重复发布 / 每日上限 20 条
  ├─ 再次校验 + 记录 payload 哈希
  ├─ 写入 data/、重建数据包
  ├─ 提交并推送
  └─ 标记 status/published 并关闭 Issue
        ↓
build-deploy-data.yml 构建、测试、上传 dist/（可选云存储）
        ↓
pages.yml 部署 review/ 社区协作台
```

## 工作流

| 文件 | 触发 | 作用 | 权限 |
|---|---|---|---|
| `ci.yml` | PR / push 代码路径 | validate + test + e2e + build | `contents: read` |
| `issue-intake.yml` | Issue opened/edited | 解析字段、校验、查重、打标签、评论；编辑已确认 Issue 时撤销确认 | `issues: write`, `contents: read` |
| `auto-review.yml` | Issue opened/edited/labeled（`status/ready`，需开启 `vars.ARKMAP_AUTO_REVIEW=1`）；手动回退 | 低风险自动审核与发布、按提交回退；关闭或失败时完全不影响人工路径 | `contents: write`, `issues: write`, `actions: write` |
| `publish-approved.yml` | Issue labeled `status/reviewed` | 权限检查、幂等、每日上限、校验、写入数据、构建、提交推送、发布标签/关闭 | `contents: write`, `issues: write` |
| `build-deploy-data.yml` | push 到 main（数据/脚本等）或手动 | 校验、测试、E2E 模拟、构建 `dist/`、上传 artifact；配置了 Secrets 时上传静态数据 | `contents: read` |
| `scheduled-maintenance.yml` | 每周一 03:00 UTC / 手动 | 过期降级、新鲜度报告、可选链接检查、归档长期未处理 Issue、提交维护变更 | `contents: write`, `issues: write` |
| `pages.yml` | push 到 main（review/data/scripts）或手动 | 构建并部署 `review/` 到 GitHub Pages | `pages: write`, `id-token: write` |

> 注意：用 `GITHUB_TOKEN` 推送的提交不会自动触发新的工作流（GitHub 的限制）。
> 因此 `publish-approved.yml` 与 `scheduled-maintenance.yml` 在提交后会显式
> `workflow_dispatch` 触发 `build-deploy-data.yml` 与 `pages.yml`（两者都声明了
> `actions: write`），确保云端数据与协作台同步更新。

## 标签状态机

详细标签见 [labels.md](labels.md)。

- 新建 Issue：模板自带 `type/*`、`source/github`、`status/community-reported`。
- 自动检查通过：移除 `status/community-reported`，添加 `status/ready`、`help/need-confirmation`、`effort/one-minute`。
- 自动检查失败：保留 `status/community-reported`，添加 `risk/source-missing` / `help/need-source` 等。
- 有权限协作者添加 `status/reviewed`：触发自动入库；成功后移除 `status/reviewed`/`status/ready`/`status/community-reported`/`status/corroborated`，添加 `status/published`，关闭 Issue。
- 已确认/已发布 Issue 正文被编辑：`issue-intake.yml` 自动撤销 `status/reviewed`/`status/published`，回到 `status/community-reported`，要求重新核对。
- 长期未处理 Issue：超过 180 天自动评论并关闭为 `not_planned`；归档不等于拒绝，以后有新来源可重新打开。

## 安全设计

- **权限检查**：Go `apply-issue` 通过 GitHub API 检查操作者权限，仅允许 `triage` / `write` / `maintain` / `admin`；不依赖前端隐藏按钮。
- **防重复发布**：检查 Issue 是否已有 `status/published`，并检查 `data/` 中是否已有 `review.source_issue === issue.number`；重复触发直接评论并关闭。
- **批准后正文修改**：发布时把解析后的 payload 哈希写入 `review.approved_payload_hash`；Issue 编辑事件会撤销确认状态。
- **每日上限**：Go `apply-issue` 统计当日 `review.published_at` 记录数，达到 20 条后暂停自动发布并评论说明。
- **并发**：`publish-approved` 使用全局 concurrency group 串行处理；`issue-intake` 按 Issue 号并发。
- **不可信输入**：Issue 标题/正文只作为 JSON 解析，不拼接进 Shell 命令；Actions 不请求用户提交的任意 URL。
- **最小权限**：校验任务只读；发布任务仅在有权限标签事件时运行；云存储凭证只在构建/发布任务中使用；Pages 不放 Token。
- **幂等**：云函数按 `requestId` 记录短期幂等结果；Actions 按 Issue 号幂等。
- **自动降级**：定时维护脚本只降级/标记历史信息，不自动判定闭店；数据始终保留 Git 历史可回滚。

## 低风险自动通道

仅当仓库变量 `ARKMAP_AUTO_REVIEW=1`（或本地环境变量 `ARKMAP_AUTO_REVIEW=1`）时启用；默认关闭，关闭后所有投稿仍留在 `status/ready` 由协作者添加 `status/reviewed` 人工发布。人工路径（`publish-approved.yml`）不受影响，且两者共用 `publish-approved` 并发组串行执行。

- **准入**：`AutoReviewSubmission` 对比投稿与现有门店的实际差异，仅允许：关联现有门店 ID、带公开 http/https 来源、隐私确认、无 `risk/*`、`status/disputed`、重复候选或校验告警时：楼层纠错（不改 `lastVerifiedAt`/`verification`/来源）；名称或商场仅格式规范（空白、全半角、大小写、门店后缀）；纯目击（已知门店与目录内盒号、无门店字段改动，不改门店核验日期）。地址、坐标、精度、方舟相关度、商品类型、实质改名、搬迁/闭店、未知门店或盒号、缺来源、有告警、重复目击、无实际差异一律转人工。
- **幂等**：已有 `status/published`、数据中已有该 Issue 发布记录、或 git 历史中已有该 Issue 的发布提交时跳过；`edited` 事件遇到已发布 Issue 也跳过并留给人工复核。
- **独立限额**：`ARKMAP_AUTO_DAILY_LIMIT`（默认 10，范围 0–100，0 表示关闭自动发布）。按当日 `data: auto-publish issue #N` 提交数统计，不占人工每日 20 条额度。
- **提交与回退**：自动发布提交信息为 `data: auto-publish issue #N (type)`。回退使用 `auto-review.yml` 的 `workflow_dispatch`（输入 Issue 号与自动发布提交哈希）或本地执行 `go run ./cmd/arkmap rollback-auto --issue N --commit HASH --apply`；只接受该 Issue 的自动发布提交（哈希 7–40 位十六进制），执行 `git revert` 恢复数据并重建产物，Issue 移除 `status/published`、加回 `status/ready` 并重新打开。回退后需重新触发数据构建/Pages 部署。
- **启用步骤**：设置仓库变量 `ARKMAP_AUTO_REVIEW=1`（可选 `ARKMAP_AUTO_DAILY_LIMIT`）；确认 `sync-labels` 已完成、分支保护允许 Actions 推送。可先用 `go run ./cmd/arkmap auto-review --event <event.json>` 做 dry-run 核对。
- **停用步骤**：删除或改为 `ARKMAP_AUTO_REVIEW=0` 即关闭，新投稿走原人工路径；已发布数据按回退命令处理。

## 手动维护

```bash
npm run validate
npm test
npm run build
go run ./cmd/arkmap maintain --apply
go run ./cmd/arkmap check-links --apply
go run ./cmd/arkmap sync-labels --repo shendeguize/arkmap
```

修改 Schema、Actions、脚本属于维护者职责，请通过 PR 审核，不开放给普通数据 Issue 自动发布。
