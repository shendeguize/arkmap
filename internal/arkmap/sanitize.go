package arkmap

import (
	"regexp"
	"strings"
)

// Public build outputs must not expose internal review metadata or review
// workflow wording. Raw records in data/ keep the full review trail; these
// helpers only project a copy for dist/, miniprogram/data/ and bundled.js.

var (
	issueConfirmLineRe    = regexp.MustCompile(`^由 Issue #\d+ 投稿并由 @\S+ 自愿确认。?(?:[；;]\s*建议后续补充第二独立来源。?)?$`)
	issueActionLineRe     = regexp.MustCompile(`^Issue #\d+ (?:信息修正|闭店反馈|搬迁反馈)[，,]?\s*由 @\S+ 确认[。；]?$`)
	issueSuggestionLineRe = regexp.MustCompile(`^建议后续补充第二独立来源。?$`)
	issueSourceNoteRe     = regexp.MustCompile(`^GitHub Issue Form 投稿[；;].*$`)
	issueSourceTitleRe    = regexp.MustCompile(`^Issue #\d+:\s*\[([^\]]+)\]\s*(.+)$`)
	issueTitleOnlyRe      = regexp.MustCompile(`^Issue #\d+:\s*(.+)$`)
	sourceRefRe           = regexp.MustCompile(`(^|[\s；;，,、。：:（(【\["'“”])S\d+(?:\s*/\s*S?\d+)*([ \t]|$|[；;，,、。：:）)】\]])`)
	coordFirstLocateRe    = regexp.MustCompile(`坐标先定位到([^；。\n]+?)区域`)
	visitDatePhraseRe     = regexp.MustCompile(`探访日期字段含义：[^。\n]*。?`)
	dateTokenRe           = regexp.MustCompile(`\d{4}-\d{2}-\d{2}|\d{1,2}-\d{1,2}`)
)

const issueSubmissionAuthor = "用户投稿"

func isIssueSourceShape(url, title, note string) bool {
	if regexp.MustCompile(`^https?://github\.com/[^/]+/[^/]+/issues/\d+(?:[/?#]|$)`).MatchString(strings.TrimSpace(url)) {
		return true
	}
	if issueSourceTitleRe.MatchString(strings.TrimSpace(title)) || issueTitleOnlyRe.MatchString(strings.TrimSpace(title)) {
		return true
	}
	trimmedNote := strings.TrimSpace(note)
	return strings.Contains(trimmedNote, "GitHub Issue Form") || strings.Contains(trimmedNote, "审核人 @")
}

var notePhraseReplacements = [][2]string{
	{"按公开资料整理，非实地核实，不代表当前库存。", "按公开资料整理，未经实地核实，不代表当前库存。"},
	{"按公开资料整理，非实地核实，不冒充亲访，不代表当前库存。", "按公开资料整理，未经实地核实，不代表当前库存。"},
	{"探访日期字段含义：仅填主要公开来源发布日期 2026-11-26，不代表到店日期。", "所列日期为公开来源发布日期（2026-11-26），不代表到店日期。"},
	{"坐标依据：腾讯位置服务 https://lbs.qq.com/getPoint/ 前台选上海实查 GCJ-02，商场POI 18210370816736503549，坐标 31.233951,121.473542；柜位无独立POI，使用商场/建筑精度（mall）。", "位置参考腾讯位置服务 https://lbs.qq.com/getPoint/（GCJ-02，商场/建筑精度），未取得柜位级独立坐标。"},
	{"主要来源：门店公告，发布 2026-11-26，明确 49.0 盲抽上新和 B2 DE09。", "主要来源：门店公告（2026-11-26）写明 49.0 盲抽上新和 B2 DE09。"},
	{"第二来源明确提及莉糖屋 49.0 抽取。", "第二来源也写到莉糖屋 49.0 抽取。"},
	{"盒号说明：49.0 未在当前盒号目录中，本条不填盒号；49.0 仅为历史公告记录，不是当前库存。", "49.0 仅为历史公告记录，不代表当前库存，未计入盒号目录。"},
	{"按公开记录整理，日期为来源发布日期（2026-12-07 为门店发布日），非本人实访。", "按公开记录整理，未经实地核实，日期为公开来源发布日期（2026-12-07 为门店发布日）。"},
	{"店方 2026-12-07 小红书笔记称通行证49.0已到货。", "店方 2026-12-07 小红书笔记提到通行证 49.0 到货；仅为当时来源记录，不代表当前库存。"},
	{"独立玩家 2026-08-26 笔记 https://www.xiaohongshu.com/explore/6a8ee22d00000000250262f4 提到华盛街 BE085 有52和53陈列，BE085 与 BE-85 编号等价；该记录仅反映当时的历史陈列，不代表当前现货，也不据此录入目录外商品。", "独立玩家 2026-08-26 笔记 https://www.xiaohongshu.com/explore/6a8ee22d00000000250262f4 写明华盛街 BE085 有 52 和 53 陈列，BE085 与 BE-85 编号等价；该记录仅反映当时的历史陈列，不代表当前现货。"},
	{"位置依据：腾讯位置服务（https://lbs.qq.com/getPoint/）上海搜「树枝谷岛」得到独立POI 10697527196279011458（31.233793,121.473172，GCJ-02，上海市黄浦区），距华盛小亭POI约40m，店名和区域匹配。", "位置参考腾讯位置服务（https://lbs.qq.com/getPoint/），坐标 31.233793,121.473172（GCJ-02，门店精度），距华盛小亭约 40 米，店名和区域匹配。"},
	{"门店位于华盛小亭BE-85柜位，地址按人民广场地铁站7/8号口描述；楼层待确认。", "门店位于华盛小亭 BE-85 柜位，地址按人民广场地铁站 7/8 号口描述，楼层待确认。"},
	{"按公开记录整理，日期为来源发布日期（2026-12-18 为第三方笔记发布日期），非本人实访。", "按公开记录整理，未经实地核实，日期为公开来源发布日期（2026-12-18 为第三方笔记发布日期）。"},
	{"第三方 2026-12-18 小红书笔记 https://www.xiaohongshu.com/explore/6b25387a000000000401b9ba 明确关联该店，作者与店铺是否独立尚未验证。", "第三方 2026-12-18 小红书笔记 https://www.xiaohongshu.com/explore/6b25387a000000000401b9ba 明确关联该店，作者与店铺是否独立尚未核实。"},
	{"店方 2026-11-26 笔记 https://www.xiaohongshu.com/explore/6b07f543000000002b003ff0 是通行证49.0预告（拟11-27发售），预告不算到货。", "店方 2026-11-26 笔记 https://www.xiaohongshu.com/explore/6b07f543000000002b003ff0 是通行证 49.0 预告（拟 11-27 发售），预告不代表到货。"},
	{"店方指路笔记 https://www.xiaohongshu.com/explore/681c877d00000000220374d8 只确认人民广场7/8号口及华盛婚纱街方向；B2 DE16 柜号来自腾讯地图（https://lbs.qq.com/getPoint/ 独立POI 6722270029878144250，31.232962,121.472066，GCJ-02，前台标注上海市黄浦区南京东路街道人民广场华盛街B2 DE16）。", "店方指路笔记 https://www.xiaohongshu.com/explore/681c877d00000000220374d8 只确认人民广场 7/8 号口及华盛婚纱街方向；B2 DE16 柜号参考腾讯地图（https://lbs.qq.com/getPoint/，31.232962,121.472066，GCJ-02）。"},
	{"探访日期字段含义：仅填主要公开来源页面显示日期 12-13（上海；按页面相对日期与笔记编号前缀核对为 2026-12-13，非到店日期）。", "所列日期为公开来源页面显示日期（2026-12-13），不代表到店日期。"},
	{"主要来源（官方门店账号，店铺公开显示名 AKIBA GO五角场旗舰店）：页面编辑于 12-13 的笔记 https://www.xiaohongshu.com/explore/6b1e611b0000000025039ec8 称 54.0 通行证到店上新（即日起），带 #明日方舟 #通行证；仅历史公告，非当前现货。", "主要来源（官方门店账号，公开显示名 AKIBA GO 五角场旗舰店）：页面编辑于 12-13 的笔记 https://www.xiaohongshu.com/explore/6b1e611b0000000025039ec8 写明 54.0 通行证到店上新（即日起），带 #明日方舟 #通行证；仅历史公告，非当前现货。"},
	{"独立玩家原帖：https://www.xiaohongshu.com/explore/69ef4d6e000000003601ee3f 页面显示 04-27（无年份），标题「音律期间粥批去哪d（五角场篇）」；正文第一节明确百联ZX造趣场2L 萌购 & AKIBA GO，称萌购隔壁 AKB（原文写法，疑指 AKIBA GO）收银台能看到通行证，#明日方舟通行证；另提1L Animate与万达广场C栋1L 漫魂（仅回查线索，不涉本店地址）。仅作历史回查，年份与作者身份未核，不据此定精准到货时间，不代表当前库存。", "独立玩家原帖 https://www.xiaohongshu.com/explore/69ef4d6e000000003601ee3f 页面显示 04-27（无年份），标题「音律期间粥批去哪d（五角场篇）」；正文提到百联ZX造趣场 2L 萌购 & AKIBA GO，并写萌购隔壁 AKB（原文写法，疑指 AKIBA GO）收银台能看到通行证；另提 1L Animate 与万达广场 C 栋 1L 漫魂。仅作历史参考，年份与作者身份未核实，不据此定精准到货时间，不代表当前库存。"},
	{"地址/楼层依据：公开活动公告 https://bbs.4399.cn/thread-view-tid-53272818 列明五角场百联ZX造趣场 L2 与南京东路 B1 为不同门店；公开页面 https://www.sina.cn/news/detail/5116671868538432.html 列明杨浦区四平路2500号百联ZX造趣场2楼。与南京东路百联ZX创趣场 B1 的 AKIBA GO 不是同一商场/门店，不混用。", "地址/楼层参考公开活动公告 https://bbs.4399.cn/thread-view-tid-53272818 与公开页面 https://www.sina.cn/news/detail/5116671868538432.html：五角场百联ZX造趣场 L2 位于杨浦区四平路 2500 号，与南京东路百联ZX创趣场 B1 的 AKIBA GO 不是同一商场/门店。"},
	{"坐标依据：复用同商场已核验公开坐标 31.298377,121.516038（GCJ-02，同商场已入库萌购公开店址）；未单独取得 AKIBA GO 独立门店级 POI，坐标精度按商场/建筑位置（mall）标注，不伪造铺位坐标。", "坐标参考同商场公开地址 31.298377,121.516038（GCJ-02，商场/建筑精度），未单独取得门店级坐标。"},
	{"本条不填盒号；54.0 仅为历史公告提及，不作当前库存或目击入库依据。", "54.0 仅为历史公告提及，不代表当前库存。"},
	{"坐标先定位到大学路区域。", "位置为大学路大致区域，到店以现场为准。"},
}

func rewriteNoteText(raw string) string {
	text := strings.ReplaceAll(raw, "\r\n", "\n")
	lines := strings.Split(text, "\n")
	out := make([]string, 0, len(lines))
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			out = append(out, "")
			continue
		}
		if issueConfirmLineRe.MatchString(trimmed) || issueActionLineRe.MatchString(trimmed) || issueSuggestionLineRe.MatchString(trimmed) || issueSourceNoteRe.MatchString(trimmed) {
			continue
		}
		out = append(out, line)
	}
	joined := strings.Join(out, "\n")
	for _, pair := range notePhraseReplacements {
		joined = strings.ReplaceAll(joined, pair[0], pair[1])
	}
	joined = visitDatePhraseRe.ReplaceAllStringFunc(joined, func(line string) string {
		if d := dateTokenRe.FindString(line); d != "" {
			return "所列日期为公开来源日期（" + d + "），不代表到店日期。"
		}
		return "所列日期为公开来源日期，不代表到店日期。"
	})
	joined = sourceRefRe.ReplaceAllString(joined, "$1$2")
	joined = coordFirstLocateRe.ReplaceAllString(joined, "位置为$1大致区域，到店以现场为准")
	joined = strings.ReplaceAll(joined, "非实地核实", "未经实地核实")
	joined = strings.ReplaceAll(joined, "非本人实访", "未经实地核实")
	joined = strings.ReplaceAll(joined, "不冒充亲访，", "")
	joined = strings.ReplaceAll(joined, "坐标依据：", "位置参考：")
	joined = strings.ReplaceAll(joined, "位置依据：", "位置参考：")
	joined = strings.ReplaceAll(joined, "本条不填盒号；", "")
	lines = strings.Split(joined, "\n")
	compact := make([]string, 0, len(lines))
	blank := false
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			if !blank && len(compact) > 0 {
				compact = append(compact, "")
			}
			blank = true
			continue
		}
		blank = false
		compact = append(compact, strings.TrimSpace(line))
	}
	for len(compact) > 0 && compact[len(compact)-1] == "" {
		compact = compact[:len(compact)-1]
	}
	for len(compact) > 0 && compact[0] == "" {
		compact = compact[1:]
	}
	return strings.TrimSpace(strings.Join(compact, "\n"))
}

func rewriteSourceNote(raw string) string {
	text := strings.TrimSpace(raw)
	if text == "" {
		return ""
	}
	if issueSourceNoteRe.MatchString(text) || text == "非实地核实。" {
		return ""
	}
	for _, pair := range notePhraseReplacements {
		text = strings.ReplaceAll(text, pair[0], pair[1])
	}
	text = sourceRefRe.ReplaceAllString(text, "$1$2")
	text = strings.ReplaceAll(text, "非实地核实", "未经实地核实")
	text = strings.ReplaceAll(text, "非本人实访", "未经实地核实")
	text = strings.TrimSpace(text)
	if text == "非实地核实。" {
		return ""
	}
	return text
}

func rewriteSourceTitle(raw string) string {
	text := strings.TrimSpace(raw)
	if m := issueSourceTitleRe.FindStringSubmatch(text); len(m) == 3 {
		return strings.TrimSpace(m[1] + "：" + m[2])
	}
	if m := issueTitleOnlyRe.FindStringSubmatch(text); len(m) == 2 {
		return strings.TrimSpace(m[1])
	}
	return raw
}

func rewriteSource(source Source) Source {
	if isIssueSourceShape(source.URL, source.Title, source.Note) {
		source.Author = issueSubmissionAuthor
	}
	source.Title = rewriteSourceTitle(source.Title)
	source.Note = rewriteSourceNote(source.Note)
	return source
}

func rewriteSources(sources []Source) []Source {
	out := make([]Source, 0, len(sources))
	for _, source := range sources {
		out = append(out, rewriteSource(source))
	}
	return out
}

func rewriteStorePublic(store Store) Store {
	store.Sources = rewriteSources(store.Sources)
	store.Notes = rewriteNoteText(store.Notes)
	store.Review = nil
	return store
}

func rewriteObservationPublic(obs Observation) Observation {
	if isIssueSourceShape(obs.SourceURL, obs.SourceTitle, obs.Notes) {
		obs.SourceAuthor = issueSubmissionAuthor
	}
	obs.SourceTitle = rewriteSourceTitle(obs.SourceTitle)
	obs.Notes = rewriteNoteText(obs.Notes)
	return obs
}

func rewriteBoxPublic(box Box) Box {
	box.Notes = rewriteNoteText(box.Notes)
	box.OperatorsNote = rewriteNoteText(box.OperatorsNote)
	box.Sources = rewriteSources(box.Sources)
	return box
}

func publicProjection(data Data) (stores []Store, observations []Observation, boxes []Box) {
	stores = make([]Store, 0, len(data.Stores))
	for _, store := range data.Stores {
		stores = append(stores, rewriteStorePublic(store))
	}
	observations = make([]Observation, 0, len(data.Observations))
	for _, obs := range data.Observations {
		observations = append(observations, rewriteObservationPublic(obs))
	}
	boxes = make([]Box, 0, len(data.Boxes))
	for _, box := range data.Boxes {
		boxes = append(boxes, rewriteBoxPublic(box))
	}
	return stores, observations, boxes
}
