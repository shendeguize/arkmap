# 上海谷店小红书人工关键词与线索分流（离线、无抓取）

本工具只做**人工检索计划**和**已有线索的离线分流摘要**，不联网、不抓取小红书、不写 `data/`、不生成 Issue、不改变门店/盒号/客户端/官网匹配或审核门禁。输出仅含命中的词、店铺/机构名、盒号和理由代码，不回显笔记原文、URL 参数或用户标识；所有候选仍需人工核查，**不代表有库存**。

## 文件

- `scripts/research/xhs-keywords.mjs`：查询计划（`plan`）、线索分流（`analyze`）、持续复查队列（`queue`）CLI 与导出函数。
- `scripts/research/xhs-keywords.json`：词库、语境词、商圈/门店/商场映射、盒号同步说明、错写提示、分流意图词、复查周期与合成样例（无 URL）。
- `tests/xhs-keywords.test.mjs`：正负测试，覆盖查询去重/排序/有限、地点冲突与歧义、多 IP 分段、同来源降级、脱敏和隔离护栏。
- 与 `follow.mjs` / `source-follow.mjs` 完全隔离：不读取、不导入、不修改官网关键词、游标、收件箱或自动转正门禁。

## 使用示例

```bash
node scripts/research/xhs-keywords.mjs plan --district 人广 --max 12
node scripts/research/xhs-keywords.mjs plan --store "AKIBA GO（百联ZX创趣场B1店）" --box 54.0 --max 12
node scripts/research/xhs-keywords.mjs plan --box 54.0 --max 8
node scripts/research/xhs-keywords.mjs analyze --samples
node scripts/research/xhs-keywords.mjs analyze --input /tmp/leads.json --kind player
node scripts/research/xhs-keywords.mjs queue --now 2026-12-29
```

`plan` 按商圈/门店/盒号生成有限、有序去重查询；`analyze` 输入只接受 `kind`/`text`/`observed_at`/`source_key`（合成或脱敏线索），不保存也不输出原文。`--samples` 只运行 `xhs-keywords.json` 内置合成样例，与实际检索无关。

## 分流口径

- **candidate（候选，仍需人工核查）**：明确方舟语境 + 明确上海门店/商场/地标 + 公开目录内盒号（如 `54.0`）+ 补货/到货/上新/现货等库存信号，且无排除/核查信号；缺少目录内盒号标 `no_catalog_box`，缺少库存信号标 `no_stock_signal`，均保持待核；输出 `inventory_claim: "none"`，不暗示库存。
- **verify（待核）**：不同城市、错别字（`玉间星间` 仅提示 `玉见星间`）、预告/即将上架、二手/中古、放生/灭火器旁、快闪、问句、售罄/无货、混池/保配池、单品牌多店未指明分店、迪美单独出现、百联ZX与造趣场混提、跨目录盒号（`49.0`/`49期`/`49盒`）、日期未知、同来源重复、URL/用户标识脱敏等。
- **exclude（排除）**：代购/换卡/置换、纯线上、拼团、无方舟语境且仅其他 IP、无上海且明确其他城市。
- **多 IP 公告分段**：按句号/分号/问号等切段，只保留明确方舟语境段中的盒号与系列词；其他 IP 段的数字记入 `ignored_other_ip_segments`，不关联到方舟；同一段同时出现方舟与其他 IP 时标 `multi_ip_mixed_segment` 转待核。
- 弱别名（`舟`/`舟游`/`舟谷`/`舟通行证`/`通行认证`/`通行证`）需上下文：无明确方舟长词或目录内盒号/门店锚点时标 `alias_requires_context` 转待核。
- 其他 IP 段落只忽略盒号与系列词；售罄/代购/问句等只按含方舟语境的段落判定，避免被其他 IP 段误伤（同段混提仍标 `multi_ip_mixed_segment`）。方舟段内出现问号也标 `question_or_asking`；`每款概率1/14` 等分数不是日期。`南京东路/南京西路` 不按其他城市「南京」处理。
- `--store` 短名命中多家门店时输出 `store_ambiguous` 与 `candidate_stores`，不静默选第一家；`--district 五角场` 归商圈而不绑定造趣场；盒号 `49.0` 等目录外候选项标 `extra_candidate` 且 `in_catalog: false`。
- 输入含 `xsec_token`/`utm_*` 等平台追踪参数（即使无完整 URL）时标 `tracking_params_not_accepted` 转待核。
- 分店消歧：短名命中多家或文本给出其他商圈/商场（如尚未入库的五角场 AKIBA GO）时，不映射到旧分店，标 `store_branch_unresolved` 待人工核实；明确写出已在库分店的商场/全名时仍准确匹配。单独「百联ZX造趣场」只归五角场造趣场，不误触 `place_conflict_bailianzx_vs_zaoqu`；真正同时提到百联ZX创趣场与造趣场仍转待核。
- 日期：`7/8号口`、`地铁7/8号出口`、`每款概率1/14`、`7/8月` 不当作日期；正常日期写法保留。
- 已收录来源：输入的 `note_url`/`url` 为无查询参数的标准链接且与 `data/observations` 中公开 `source_url` 精确匹配时，标 `already_recorded`，摘要显示「已收录（待复核，不重复投稿）」；输出只带公开 observation/store 编号，不回显 URL。带参链接或不同笔记不匹配。`analyze` 计数新增 `new_candidate` 与 `already_recorded`，`candidate` 仍为原判定口径。
- 复查队列支持可选只读状态文件 `queue --now 2026-12-29 --state state.json`：键为队列 id 或来源类别 `kind`（announcement/mall/player），值为 `YYYY-MM-DD` 或 `null`/空串（未核查）。未核查项输出 `status: "pending"`、`next_due_at: null`、`due: null`；非法日期或未知类别直接报错，不联网、不写文件。不传 `--state` 时保持原默认日期行为并额外带 `status`。

## 地点映射与持续复查

- 南京东路百联ZX创趣场与五角场造趣场分开；迪美M³（普陀118广场）与迪美（人民广场迪美购物中心，单独出现标歧义）分开；华盛小亭/华盛街作为地标提示（`landmark_not_store`）。
- 复查队列（`queue`）三类：门店公告 7 天（商品上架/补货公告，不推断分店库存）、商场公告 14 天（公告仅代表发布当日，不推断当前库存）、玩家笔记 7 天（按查询计划人工搜索，不复制原文/用户标识）。周期可按实际维护调整，队列只给下一次到期日与人工动作，不自动执行。

## 测试

```bash
node --test tests/xhs-keywords.test.mjs tests/source-follow.test.mjs
```

回归不涉及本工具文件；官网自动发现测试数量与行为不变。若隔离副本缺 `ajv`，可只读链接已有安装的 `node_modules` 后运行（不改变原工作树）。
