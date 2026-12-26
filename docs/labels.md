# 标签体系

标签名称保持英文，方便 URL、API 与 Actions 处理；社区协作台与 Issue 中使用中文说明。**审核权限只是能力，不是职责**：不设置城市负责人、认领、排班、时限、KPI、排行榜。

## 状态标签（每条 Issue 至多一个主状态）

| 标签 | 含义 | 进入条件 |
|---|---|---|
| `status/community-reported` | 社区已提交（默认） | Issue 创建或校验失败/需要补充 |
| `status/ready` | 自动检查通过，可顺手确认 | 自动校验通过 |
| `status/corroborated` | 有独立信息相互印证 | 后续可由维护者/多来源流程标记 |
| `status/reviewed` | 有协作者自愿核实（添加后自动入库） | Triage 及以上协作者添加 |
| `status/published` | 已入库发布 | `publish-approved` 工作流成功后 |
| `status/dormant` | 长期无新信息，自动降级 | 定时维护脚本（超过 90 天未核对来源） |
| `status/disputed` | 信息存在争议，暂停争议字段展示 | 人工判断 |

## 类型标签

- `type/new-store`：新增门店
- `type/update`：门店信息修正
- `type/observation`：商品/盒号目击
- `type/closure`：闭店反馈
- `type/move`：搬迁反馈
- `type/catalog`：盒号目录修正

## 城市标签

- `city/shanghai`：上海（首版）
- `city/other`：其他城市（暂未开城，先收集线索）

## 风险标签

- `risk/duplicate`：疑似重复门店
- `risk/source-missing`：缺少公开来源
- `risk/geo-mismatch`：地址与坐标可能不一致
- `risk/conflict`：与已有资料冲突
- `risk/high-impact`：闭店/搬迁等影响较大的修改
- `risk/spam`：疑似垃圾/隐私/无效信息

## 协作需求标签（描述“需要什么帮助”，不是“谁负责”）

- `help/need-source`：缺一条公开来源
- `help/need-location`：缺地址或坐标
- `help/need-confirmation`：需要有人顺手确认
- `help/duplicate-check`：需要判断是否重复
- `help/freshness-check`：信息可能过期，需要更新

## 工作量标签

- `effort/one-minute`：一分钟可完成
- `effort/local-knowledge`：需要本地/到店知识
- `effort/discussion`：需要讨论

## 来源标签

- `source/miniprogram`：来自微信小程序投稿
- `source/github`：来自 GitHub Issue Form
- `source/maintainer`：维护者整理/导入

## 同步标签

标签定义保存在 `internal/arkmap/constants.go`（历史 `scripts/lib/constants.mjs` 保留用于 JS 测试）。创建仓库后运行：

```bash
go run ./cmd/arkmap sync-labels --repo shendeguize/arkmap
```
