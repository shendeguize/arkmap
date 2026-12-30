# 贡献指南

感谢顺手补充！请先记住三件事：

1. **协作完全自愿**：没有城市责任、处理时限、必须处理的 backlog、贡献 KPI 或排行榜；你可以今天顺手做一条，以后几个月不参与，不做任何解释地退出。
2. **“不确定”是正常选项**：不需要为了完成任务而猜。
3. **只提交公开、低敏、结构化的信息**：不收集手机号、微信号、OpenID、精确当前位置、私人聊天记录；不整篇搬运小红书笔记或图片。

## 你可以怎么参与

### 普通贡献者（无需仓库权限）

- 通过 [Issue Forms](https://github.com/shendeguize/arkmap/issues/new/choose) 提交：
  - 新增门店；
  - 门店信息修正；
  - 商品/盒号目击记录；
  - 闭店/搬迁反馈。
- 也可以通过网页独立投稿入口 `contribute.html?city=shanghai&type=new-store`（同目录相对路径 `./`，保留旧 `?store=` 链接）填写；`type` 为 `new-store` / `update-store` / `observation` / `closure-move`。`store` 仅用于关联已有门店的 `update-store` / `observation` / `closure-move`；新增门店不关联已有门店，误带 `store` 会被忽略并提示。页面最终跳转到 GitHub Issue Form，例如：
  - 新增门店：`https://github.com/shendeguize/arkmap/issues/new?template=new-store.yml&city=上海`（其余字段 ID 同样可作为查询参数，如 `store-id`）
  - 门店修正：`https://github.com/shendeguize/arkmap/issues/new?template=update-store.yml&city=上海&store-id=store-sh-001`
  - 目击记录：`https://github.com/shendeguize/arkmap/issues/new?template=observation.yml&city=上海&store-id=store-sh-001`
  - 闭店/搬迁：`https://github.com/shendeguize/arkmap/issues/new?template=closure-move.yml&city=上海&store-id=store-sh-001`
- 四张表单均新增必填“城市”下拉（中文不带“市”、无默认值），城市契约以 `data/cities.json` 为准（字段 `id`、`name`、`prefix`、`bounds`、`target`；上海 100、北京 50、深圳 50，其余城市各 20，后续扩展至 20 城）。
- 门店 ID 沿用旧上海 `store-sh-NNN`，新增按城市前缀生成 `store-<前缀>-NNN`（如北京 `store-bj-001`、深圳 `store-sz-001`、苏州 `store-su-001`；深圳 `sz` 与苏州 `su` 注意区分）。
- 提交时“隐私确认”需本人手动勾选，不会自动勾选。
- 在已有 Issue 下评论补充公开来源、说明“不确定”或提供本地知识。
- 直接提 PR 修正 `data/` 中的数据（修改前请阅读 [docs/data-schema.md](docs/data-schema.md)）。

### 有 Triage 权限的协作者

- 权限只是能力，不是职责；可以只看自己熟悉的城市、只处理有把握的信息。
- 自动检查通过、来源与坐标看起来合理的 Issue，可以自愿添加 `status/reviewed` 标签；Actions 会再次校验权限、防重复发布、检查批准后正文是否被修改，然后自动写入数据并发布。
- 不确定时请不要添加确认标签，让信息停留在社区协作台即可。
- 闭店/搬迁属于高风险信息，请至少确认公开来源或等待第二位协作者核对。

### 维护者/所有者

- 保留修改 Actions、Schema、仓库设置、云端密钥的权限；
- 处理自动化异常、侵权/违法/恶意内容、紧急撤下与回滚；
- 不承担日常逐条审核职责。

## 投稿字段与隐私要求

- 只使用公开可访问的来源链接（小红书笔记、新闻/公众号、官方账号/商品页等）。
- 不填写联系方式、微信号、手机号、OpenID、用户当前位置、未公开店铺信息。
- 图片上传首版不开放；不要上传带 EXIF 定位的照片。
- 坐标统一为 **GCJ-02**，不确定时请填写商场/建筑位置并在“坐标精度”中注明。坐标可后补，未核实不会发布；请勿填写个人当前位置。城市范围采用宽行政范围约束，不要用个人定位代替。
- “探访日期”原字段名与 label 保持不变，允许填写公开来源的查证日期，**并非亲访**（无需实际到店）；请不要为了填表而声称亲自到访。
- 目击记录只证明“某时间见过/抽到过”，不自动等于“现在有现货”；请写明日期。
- 不写主观指控、贬损商家或未经证实的内容。

## 本地校验

修改数据或脚本后，请运行：

```bash
npm install
npm run check   # Go validate/build/e2e + Go/JS tests
```

数据文件的来源、日期、坐标、隐私格式与疑似重复都会被校验。`npm run build` 会同步更新 `miniprogram/data/`、`review/data/` 与 `data/manifest/`（上海兼容通道）；`npm run build:web` 只生成网页全国通道的 `dist-web/`，不触碰上述产物。

## 许可

提交贡献即表示你同意：

- 代码贡献按 MIT 许可；
- 你自行整理的结构化数据按 CC BY 4.0 许可；
- 你不得提交无权授权的第三方图片、文章原文或带非商业限制的数据库内容。
