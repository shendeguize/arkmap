# 公开来源候选收件箱

把待核对的公开来源线索放成本目录下的 `*.json` 文件；`scripts/research/source-follow.mjs`
默认只做离线 dry-run（校验、去重、输出报告），不会写入 `data/`，也不会联网或发布。

- 只允许 `scripts/research/source-follow.mjs` 中受信公开来源白名单内的 https 链接；
- 不允许手机号、邮箱、OpenID/wxid、身份证号等隐私内容；
- 不复制原文、图片或私人聊天记录，只保留结构化事实、日期与公开链接；
- 候选格式与去重规则见 `docs/source-follow.md`。

本目录为空时脚本正常退出（`scanned=0`）。

## 私人收件箱

`*.private.json` 文件被 `.gitignore` 忽略，`source-follow.mjs` 与自动发现都不会读取它们；
请勿把私人内容放进公开的 `*.json` 文件。自动发现（`scripts/research/follow.mjs`）不读取本目录，
只把公开候选写到工作流 artifact 或 `--output` 指定的临时路径。
