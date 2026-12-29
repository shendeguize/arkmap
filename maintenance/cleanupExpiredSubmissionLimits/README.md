# cleanupExpiredSubmissionLimits（维护组件，未部署）

本目录是 `submission_limits` 过期投稿限流/幂等记录的独立清理组件，不在 `cloudfunctions/`、不纳入 `cloud-v*` 打包；当前没有生产部署或自动清理验收证据。不要据此启用 TTL、定时触发器或宣称自动清理。

> **当前 CloudBase CBF V2 官方不支持定时触发（timer trigger）**，详见官方文档
> <https://docs.cloudbase.net/cloud-function/v2/config>。本组件的 `config.json` 仅作为
> 未来平台支持后的候选配置与本地合成测试夹具，**严禁将本组件部署到生产环境**，
> 也不得在生产启用 TTL 或任何自动清理。

## 安全边界

- 仅接受固定定时触发器事件（`Type=Timer`、`TriggerName=cleanupExpiredSubmissionLimits`、`TRIGGER_SRC=timer`、无用户身份/客户端来源）；不使用 HTTP/公网入口。
- 清理对象只限可明确识别的：
  - `req_`：`userKey`、`requestKey`、`day` 合法，`result` 为与 `submitStoreIssue/handler.js` 一致的**明确成功结果**（`ok === true` 且 `issue_number` 为正安全整数；若含 `issue_url` 须为非空合法 URL，若含 `message` 须为非空字符串，且不得同时含 `code`/`error`），`expireAt` 为有效 `Date` 且严格早于当前时间。`result` 缺失/null、空对象 `{}`、错误对象（如 `{ ok: false, code: 'INTERNAL_ERROR' }`）、假成功（如仅 `{ ok: true }` 或非法 `issue_number`）、非法时间、未知字段/结构冲突的记录全部跳过，保护待人工核查的 pending 与不确定记录。
  - `daily_`：`count` 为非负整数、`day` 非空、`updatedAt`/`expireAt` 合法，`expireAt` 为有效 `Date` 且严格早于当前时间。
- 兼容 `reservation.js` 当前单层结构及历史 `{ data: ... }` / `{ data: { data, result, updatedAt } }` 嵌套；任意一层出现非成功结果、缺失/冲突字段、额外业务键或三层嵌套等歧义结构一律跳过，未知前缀和异常结构跳过。
- 删除前在每个文档事务内按当前实际结构、类型和 `Date` 重新判定；并发刷新、冲突、文档消失或失败均不误报删除。
- 单批 `BATCH_SIZE=50`，单次最多 `MAX_BATCHES=4` 批、`MAX_DELETED=200` 条；按进程内 `_id` 游标有界扫描（游标不持久化、不返回、不记录），首批被 pending 占满时继续向后扫描且不会无限循环。`capped=true` 只表示本轮扫描**不完整**（已触及扫描/删除上限）：例如前 200 条均为受保护记录时，不能据此宣称“无到期记录”，也不能保证反复运行一定能清理到后续记录，需要人工分段核查或后续人工处理。
- 日志/结果只输出聚合计数，不输出文档 ID、内容、哈希身份、OpenID、请求 ID、环境或原始错误。

## 只读 dry-run

在定时授权范围内可做预演，不开启事务、不删除/写入：

- 定时事件带精确布尔 `DryRun: true`；或
- 设置环境变量 `ARKMAP_CLEANUP_DRY_RUN=1` 后仅触发 dry-run。

**fail-closed 开关校验**：事件中任何 dry-run 变体键（如 `dryRun`、`dry_run`）或 `DryRun` 传入非布尔值（字符串 `'true'`/`'1'`、数字、`null`、`false` 等）均返回 `INVALID_DRY_RUN` 且零查询/零事务/零写入，绝不降级为真实清理；环境变量 `ARKMAP_CLEANUP_DRY_RUN` 只要存在且值不是精确字符串 `'1'`（包括 `'true'`、`'yes'`、`'0'`、空串等）同样拒绝并零写入。只有未设置该环境变量且事件未携带 dry-run 键时才进入清理路径。

返回字段：`dryRun`、`scanned`、`wouldDelete`、`skipped`、`protectedPending`、`notExpired`、`invalidDate`、`malformed`、`capped`。日志前缀 `cleanupExpiredSubmissionLimits dry-run:` 仅含聚合计数，不包含游标、文档 ID、内容或环境。dry-run 同样受固定定时触发器身份校验，不能通过普通调用或客户端触发。

## 已知限制

- 本组件基于 `wx-server-sdk` 数据库 API 形状编写（`doc.get/remove`、`runTransaction`、`where({_id: gt(...)})`、`orderBy('_id','asc')`、`limit`）；生产 cbf V2 + PG Document 下尚未用真实触发器验证，尤其确认 `TRIGGER_SRC=timer` 是否注入、事务/游标查询行为与 SDK 版本一致性。
- 扫描按 `_id` 遍历全部文档而非仅查询 `expireAt`，因此受 200 条扫描上限约束；集合存在大量未到期或受保护记录时可能触达上限。
- 不实现 TTL、不自动启用定时器、不修改生产配置。当前 CBF V2 官方不支持定时触发（<https://docs.cloudbase.net/cloud-function/v2/config>），**严禁生产部署**。上线前需要独立审阅、非生产验证、人工核对历史 pending/过期记录，并遵守 `docs/runbook.md` 的人工清理流程。
