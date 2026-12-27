package arkmap

import (
	"regexp"
	"strconv"
	"strings"
)

var (
	issueHeadingRe = regexp.MustCompile(`^###\s+(.+?)\s*$`)
	checkedLineRe  = regexp.MustCompile(`^\s*-\s*\[[xX]\]\s*(.+?)\s*$`)
	nonNumRe       = regexp.MustCompile(`[^\d.+-]`)
	boxSplitRe     = regexp.MustCompile(`[,，、\s]+`)
	leadingPassRe  = regexp.MustCompile(`(?i)^通行认证`)
	leadingVRe     = regexp.MustCompile(`(?i)^v`)
	citySpaceRe    = regexp.MustCompile(`\s+`)
	checkboxTrueRe = regexp.MustCompile(`(?i)^\[?x\]?$`)
	passProductRe  = regexp.MustCompile(`通行证|通行认证`)
	officialRe     = regexp.MustCompile(`官方周边|官谷|朝陇山|官周`)
	blindBoxRe     = regexp.MustCompile(`盲抽|盲盒`)
	secondHandRe   = regexp.MustCompile(`中古|二手`)
	otherRe        = regexp.MustCompile(`其他`)
	webNoteRe      = regexp.MustCompile(`小红书|笔记|攻略`)
	newsRe         = regexp.MustCompile(`新闻|公众号|媒体|报道`)
	officialAccRe  = regexp.MustCompile(`官方账号|官方微博|商品页|官方`)
	playerRe       = regexp.MustCompile(`玩家实拍|玩家投稿|实拍`)
	maintainerRe   = regexp.MustCompile(`维护者`)
	officialSiteRe = regexp.MustCompile(`官网`)
	mapSourceRe    = regexp.MustCompile(`地图`)
	storePrecRe    = regexp.MustCompile(`门店位置|门店`)
	mallPrecRe     = regexp.MustCompile(`商场|建筑`)
	areaPrecRe     = regexp.MustCompile(`大致区域|区域`)
)

var TypeLabels = map[string]string{
	"type/new-store":   "new-store",
	"type/update":      "update",
	"type/observation": "observation",
	"type/closure":     "closure",
	"type/move":        "move",
	"type/catalog":     "catalog",
}

var TypeByChinese = map[string]string{
	"新增门店":    "new-store",
	"门店信息修正":  "update",
	"商品目击记录":  "observation",
	"闭店或搬迁反馈": "closure",
	"盒号目录修正":  "catalog",
}

// ParseIssueFormBody parses GitHub Issue Form markdown into field values.
// Values are either string or []string (for checkbox lists).
func ParseIssueFormBody(body string) map[string]any {
	text := strings.ReplaceAll(body, "\r\n", "\n")
	fields := map[string]any{}
	lines := strings.Split(text, "\n")
	current := ""
	var buffer []string
	flush := func() {
		if current == "" {
			return
		}
		raw := strings.TrimSpace(strings.Join(buffer, "\n"))
		if raw == "" || raw == "_No response_" {
			fields[current] = ""
			return
		}
		var checked []string
		for _, line := range strings.Split(raw, "\n") {
			if m := checkedLineRe.FindStringSubmatch(line); len(m) == 2 {
				checked = append(checked, strings.TrimSpace(m[1]))
			}
		}
		if len(checked) > 0 {
			fields[current] = checked
		} else {
			fields[current] = raw
		}
	}
	for _, line := range lines {
		if m := issueHeadingRe.FindStringSubmatch(line); len(m) == 2 {
			flush()
			current = strings.TrimSpace(m[1])
			buffer = nil
		} else if current != "" {
			buffer = append(buffer, line)
		}
	}
	flush()
	return fields
}

func firstString(value any) string {
	switch v := value.(type) {
	case string:
		return strings.TrimSpace(v)
	case []string:
		if len(v) > 0 {
			return strings.TrimSpace(v[0])
		}
	case []any:
		if len(v) > 0 {
			if s, ok := v[0].(string); ok {
				return strings.TrimSpace(s)
			}
		}
	}
	return ""
}

func fieldValue(fields map[string]any, names ...string) any {
	for _, name := range names {
		if v, ok := fields[name]; ok {
			return v
		}
	}
	for _, name := range names {
		keys := make([]string, 0, len(fields))
		for k := range fields {
			keys = append(keys, k)
		}
		// deterministic prefix match
		sortStrings(keys)
		for _, k := range keys {
			if strings.HasPrefix(k, name) {
				return fields[k]
			}
		}
	}
	return nil
}

func sortStrings(values []string) {
	for i := 1; i < len(values); i++ {
		for j := i; j > 0 && values[j] < values[j-1]; j-- {
			values[j], values[j-1] = values[j-1], values[j]
		}
	}
}

func checkboxChecked(value any) bool {
	switch v := value.(type) {
	case []string:
		return len(v) > 0
	case []any:
		return len(v) > 0
	case string:
		s := strings.TrimSpace(v)
		return s == "true" || checkboxTrueRe.MatchString(s)
	}
	return false
}

func parseNumberField(value any) *float64 {
	raw := nonNumRe.ReplaceAllString(firstString(value), "")
	if raw == "" {
		return nil
	}
	n, err := strconv.ParseFloat(raw, 64)
	if err != nil {
		return nil
	}
	return &n
}

func parseBoxNosField(value any) []string {
	var raw string
	switch v := value.(type) {
	case []string:
		raw = strings.Join(v, ",")
	case []any:
		parts := make([]string, 0, len(v))
		for _, item := range v {
			parts = append(parts, firstString(item))
		}
		raw = strings.Join(parts, ",")
	case string:
		raw = v
	}
	var out []string
	for _, s := range boxSplitRe.Split(raw, -1) {
		s = strings.TrimSpace(s)
		s = leadingPassRe.ReplaceAllString(s, "")
		s = leadingVRe.ReplaceAllString(s, "")
		if s != "" {
			out = append(out, s)
		}
	}
	return out
}

func NormalizeCity(value string) string {
	raw := strings.TrimSpace(value)
	switch raw {
	case "上海", "上海市", "shanghai", "Shanghai":
		return "shanghai"
	case "北京", "北京市", "beijing":
		return "beijing"
	case "广州", "广州市", "guangzhou":
		return "guangzhou"
	case "深圳", "深圳市", "shenzhen":
		return "shenzhen"
	}
	raw = strings.ToLower(raw)
	return citySpaceRe.ReplaceAllString(raw, "-")
}

func MapArknightsLevel(value string) string {
	raw := strings.TrimSpace(value)
	m := map[string]string{
		"主营方舟谷": "main", "主营": "main",
		"方舟谷较多": "many", "较多": "many",
		"有方舟谷": "some", "少量": "some",
		"曾经有售":   "formerly",
		"目前无方舟谷": "none", "无": "none",
		"方舟相关度待核实": "unknown", "未知": "unknown", "待核实": "unknown",
	}
	if v, ok := m[raw]; ok {
		return v
	}
	for _, allowed := range []string{"main", "many", "some", "formerly", "none", "unknown"} {
		if raw == allowed {
			return raw
		}
	}
	return "unknown"
}

func MapProductTypes(value any) []string {
	var list []string
	switch v := value.(type) {
	case []string:
		list = v
	case []any:
		for _, item := range v {
			if s, ok := item.(string); ok {
				list = append(list, s)
			}
		}
	case string:
		if v != "" {
			list = []string{v}
		}
	}
	seen := map[string]bool{}
	var out []string
	for _, item := range list {
		raw := strings.TrimSpace(item)
		var mapped string
		switch {
		case passProductRe.MatchString(raw):
			mapped = "pass"
		case officialRe.MatchString(raw):
			mapped = "official_goods"
		case blindBoxRe.MatchString(raw):
			mapped = "blind_box"
		case secondHandRe.MatchString(raw):
			mapped = "second_hand"
		case otherRe.MatchString(raw):
			mapped = "other"
		case containsString([]string{"pass", "official_goods", "blind_box", "second_hand", "other"}, raw):
			mapped = raw
		}
		if mapped != "" && !seen[mapped] {
			seen[mapped] = true
			out = append(out, mapped)
		}
	}
	return out
}

func containsString(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

func MapSourceType(value string) string {
	raw := strings.TrimSpace(value)
	switch {
	case webNoteRe.MatchString(raw):
		return "web_note"
	case newsRe.MatchString(raw):
		return "news_article"
	case officialAccRe.MatchString(raw):
		return "official_account"
	case playerRe.MatchString(raw):
		return "player_report"
	case maintainerRe.MatchString(raw):
		return "maintainer"
	case officialSiteRe.MatchString(raw):
		return "official_site"
	case mapSourceRe.MatchString(raw):
		return "map"
	}
	if containsString([]string{"news_article", "web_note", "official_account", "official_site", "map", "player_report", "maintainer", "other"}, raw) {
		return raw
	}
	return "other"
}

func MapCoordinatePrecision(value string) string {
	raw := strings.TrimSpace(value)
	switch {
	case storePrecRe.MatchString(raw):
		return "store"
	case mallPrecRe.MatchString(raw):
		return "mall"
	case areaPrecRe.MatchString(raw):
		return "area"
	}
	if containsString([]string{"store", "mall", "area"}, raw) {
		return raw
	}
	return "mall"
}

func TypeFromLabels(labels []string) string {
	for _, label := range labels {
		if t, ok := TypeLabels[label]; ok {
			return t
		}
	}
	return ""
}

func IssueToSubmission(issue GitHubIssue) (Submission, map[string]any, []string, string) {
	labels := issue.LabelNames()
	fields := ParseIssueFormBody(issue.Body)
	typ := TypeFromLabels(labels)
	if typ == "" {
		if v, ok := TypeByChinese[firstString(fields["投稿类型"])]; ok {
			typ = v
		} else if v, ok := TypeByChinese[firstString(fields["类型"])]; ok {
			typ = v
		} else {
			typ = "new-store"
		}
	}
	feedbackRaw := firstString(fieldValue(fields, "反馈类型"))
	feedbackType := ""
	if feedbackRaw == "搬迁" || feedbackRaw == "move" {
		feedbackType = "move"
	} else if feedbackRaw == "闭店" || feedbackRaw == "closure" {
		feedbackType = "closure"
	}
	resolvedType := typ
	if typ == "closure" && feedbackType == "move" {
		resolvedType = "move"
	}
	sub := Submission{
		Type:       resolvedType,
		City:       NormalizeCity(defaultIfEmpty(firstString(fieldValue(fields, "城市")), "上海")),
		SourceURL:  firstString(fieldValue(fields, "公开来源链接")),
		VisitedAt:  firstString(fieldValue(fields, "探访日期")),
		SourceType: MapSourceType(defaultIfEmpty(firstString(fieldValue(fields, "来源类型")), "GitHub")),
		PrivacyAck: checkboxChecked(fieldValue(fields, "隐私确认", "我确认不包含手机号、微信号、OpenID、精确当前位置等隐私信息")),
	}
	if v := firstString(fieldValue(fields, "关联门店ID", "门店ID")); v != "" {
		sub.StoreID = v
	}
	if v := firstString(fieldValue(fields, "门店名称")); v != "" {
		sub.Name = v
	}
	if v := firstString(fieldValue(fields, "商场或建筑", "新商场或建筑")); v != "" {
		sub.Mall = v
	}
	if v := firstString(fieldValue(fields, "楼层", "新楼层")); v != "" {
		sub.Floor = v
	}
	if v := firstString(fieldValue(fields, "地址", "新地址")); v != "" {
		sub.Address = v
	}
	if v := parseNumberField(fieldValue(fields, "纬度", "新纬度")); v != nil {
		sub.Latitude = v
	}
	if v := parseNumberField(fieldValue(fields, "经度", "新经度")); v != nil {
		sub.Longitude = v
	}
	if v := firstString(fieldValue(fields, "方舟相关度")); v != "" {
		sub.ArknightsLevel = MapArknightsLevel(v)
	}
	if products := MapProductTypes(fieldValue(fields, "商品类型")); len(products) > 0 {
		sub.ProductTypes = products
	}
	if boxes := parseBoxNosField(fieldValue(fields, "盒号（可选）", "盒号")); len(boxes) > 0 {
		sub.BoxNos = boxes
	}
	if v := firstString(fieldValue(fields, "补充说明（可选）", "补充说明")); v != "" {
		runes := []rune(v)
		if len(runes) > 1000 {
			runes = runes[:1000]
		}
		sub.Notes = string(runes)
	}
	if v := firstString(fieldValue(fields, "坐标精度")); v != "" {
		sub.CoordinatePrecision = MapCoordinatePrecision(v)
	}
	if feedbackType != "" {
		sub.FeedbackType = feedbackType
	}
	return sub, fields, labels, resolvedType
}

func defaultIfEmpty(value, fallback string) string {
	if value == "" {
		return fallback
	}
	return value
}

func IssuePayloadHash(sub Submission) string {
	return SHA256Hex(StableStringify(sub))
}

func ComputeIssueLabels(sub Submission, validation ValidationResult, existingLabels []string) LabelPlan {
	var add, remove []string
	addSeen := map[string]bool{}
	removeSeen := map[string]bool{}
	addLabel := func(name string) {
		if !addSeen[name] {
			addSeen[name] = true
			add = append(add, name)
		}
	}
	removeLabel := func(name string) {
		if !removeSeen[name] {
			removeSeen[name] = true
			remove = append(remove, name)
		}
	}
	desiredType := "type/" + sub.Type
	addLabel(desiredType)
	for _, label := range existingLabels {
		if strings.HasPrefix(label, "type/") && label != desiredType {
			removeLabel(label)
		}
	}
	if sub.City == "shanghai" {
		addLabel("city/shanghai")
	} else {
		addLabel("city/other")
	}
	if !containsString(existingLabels, "source/miniprogram") {
		addLabel("source/github")
	}
	if sub.SourceURL == "" {
		addLabel("risk/source-missing")
		addLabel("help/need-source")
		addLabel("effort/one-minute")
	}
	if (sub.Type == "new-store" || sub.Type == "move") && (sub.Latitude == nil || sub.Longitude == nil) {
		addLabel("help/need-location")
	} else {
		removeLabel("help/need-location")
	}
	if len(validation.DuplicateCandidates) > 0 {
		addLabel("risk/duplicate")
		addLabel("help/duplicate-check")
		addLabel("effort/one-minute")
	}
	for _, e := range validation.Errors {
		if strings.Contains(e, "隐私") || strings.Contains(e, "privacy_ack") {
			addLabel("risk/spam")
			break
		}
	}
	if validation.Valid {
		removeLabel("status/community-reported")
		addLabel("status/ready")
		addLabel("help/need-confirmation")
		addLabel("effort/one-minute")
	} else {
		removeLabel("status/ready")
		addLabel("status/community-reported")
		addLabel("effort/one-minute")
	}
	return LabelPlan{Add: add, Remove: remove}
}

func BuildIssueComment(sub Submission, validation ValidationResult) string {
	var lines []string
	if validation.Valid {
		lines = append(lines,
			"✅ 自动检查通过。",
			"",
			"这是一条自愿协作线索：任何有权限的协作者都可以顺手核对来源；确认无误后添加 `status/reviewed` 标签，Actions 会自动入库并发布。",
			"",
			"不确定是正常选项：如果无法确认，请不要添加确认标签，让信息停留在社区协作台即可。",
		)
	} else {
		lines = append(lines, "⚠️ 自动检查发现需要补充/修正的地方：", "")
		for _, err := range validation.Errors {
			lines = append(lines, "- "+err)
		}
	}
	if len(validation.Warnings) > 0 {
		lines = append(lines, "", "提示：")
		for _, w := range validation.Warnings {
			lines = append(lines, "- "+w)
		}
	}
	lines = append(lines, "", "> 协作完全自愿：没有城市责任、处理时限和贡献 KPI。")
	return strings.Join(lines, "\n")
}

func IsMeaningfulChange(previous, next string) bool {
	return NormalizeText(previous) != NormalizeText(next)
}
