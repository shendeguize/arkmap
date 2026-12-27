package arkmap

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf16"
)

const CloudDailyLimit = 5

var cloudAllowedTypes = []string{"new-store", "update", "observation", "closure", "move"}
var cloudAllowedProducts = []string{"pass", "official_goods", "blind_box", "second_hand", "other"}
var cloudAllowedLevels = []string{"main", "many", "some", "formerly", "none", "unknown"}
var cloudAllowedSourceTypes = []string{"news_article", "web_note", "official_account", "official_site", "map", "player_report", "maintainer", "other"}
var cloudAllowedPrecisions = []string{"store", "mall", "area"}

var (
	cloudRequestIDRe    = regexp.MustCompile(`^[a-zA-Z0-9_-]{8,80}$`)
	cloudURLRe          = regexp.MustCompile(`(?i)^https?://[^\t\n\v\f\r \p{Z}\x{feff}]+$`)
	cloudDateRe         = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	cloudControlRe      = regexp.MustCompile(`[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]`)
	cloudSingleLineRe   = regexp.MustCompile(`[\x00-\x1f\x7f]+`)
	cloudBlockHeadingRe = regexp.MustCompile(`^([\t\n\v\f\r \p{Z}\x{feff}]*)(#{1,6}[\t\n\v\f\r \p{Z}\x{feff}])`)
)

var cloudTypeLabels = map[string]string{
	"new-store":   "新增门店",
	"update":      "门店信息修正",
	"observation": "商品目击记录",
	"closure":     "闭店反馈",
	"move":        "搬迁反馈",
}

var cloudSourceTypeLabels = map[string]string{
	"news_article":     "新闻/公众号",
	"web_note":         "小红书笔记",
	"official_account": "官方账号/商品页",
	"official_site":    "官方网站",
	"map":              "地图/地点页",
	"player_report":    "玩家实拍",
	"maintainer":       "维护者整理",
	"other":            "其他公开来源",
}

func CloudValidate(e CloudSubmission, now time.Time) []string {
	var errs []string
	if !containsString(cloudAllowedTypes, e.Type) {
		errs = append(errs, "投稿类型不合法")
	}
	if e.City != "shanghai" {
		errs = append(errs, "首版仅支持上海")
	}
	if !cloudRequestIDRe.MatchString(e.RequestID) {
		errs = append(errs, "缺少有效的请求ID")
	}
	if !e.PrivacyAck {
		errs = append(errs, "需要确认不包含隐私信息")
	}
	textFields := []struct {
		key        string
		value      string
		max        int
		singleLine bool
	}{
		{"name", e.Name, 80, true},
		{"mall", e.Mall, 80, true},
		{"floor", e.Floor, 40, true},
		{"address", e.Address, 200, true},
		{"store_id", e.StoreID, 40, true},
		{"notes", e.Notes, 1000, false},
	}
	for _, item := range textFields {
		if cloudUTF16Len(item.value) > item.max {
			errs = append(errs, fmt.Sprintf("%s 超过长度限制", item.key))
		}
		if item.singleLine && strings.ContainsAny(item.value, "\r\n") {
			errs = append(errs, fmt.Sprintf("%s 不能包含换行", item.key))
		}
		if item.key == "notes" && cloudControlRe.MatchString(item.value) {
			errs = append(errs, fmt.Sprintf("%s 包含非法控制字符", item.key))
		}
		if findings := PrivacyFindings(item.value); len(findings) > 0 {
			types := make([]string, 0, len(findings))
			for _, f := range findings {
				types = append(types, f.Type)
			}
			errs = append(errs, fmt.Sprintf("%s 疑似包含隐私内容（%s）", item.key, strings.Join(types, "、")))
		}
	}
	if !cloudURLRe.MatchString(e.SourceURL) || cloudUTF16Len(e.SourceURL) > 500 {
		errs = append(errs, "来源链接必须是 http/https 公开链接")
	}
	if findings := PrivacyFindings(e.SourceURL); len(findings) > 0 {
		types := make([]string, 0, len(findings))
		for _, f := range findings {
			types = append(types, f.Type)
		}
		errs = append(errs, fmt.Sprintf("source_url 疑似包含隐私内容（%s）", strings.Join(types, "、")))
	}
	if !cloudDateRe.MatchString(e.VisitedAt) {
		errs = append(errs, "探访日期格式应为 YYYY-MM-DD")
	} else if !cloudValidDateOnly(e.VisitedAt) {
		errs = append(errs, "探访日期不合法")
	} else if e.VisitedAt > TodayString(now) {
		errs = append(errs, "探访日期不能晚于今天")
	}
	if !containsString(cloudAllowedSourceTypes, e.SourceType) {
		errs = append(errs, "来源类型不合法")
	}
	if e.ArknightsLevel != "" && !containsString(cloudAllowedLevels, e.ArknightsLevel) {
		errs = append(errs, "方舟相关度不合法")
	}
	if e.CoordinatePrecision != "" && !containsString(cloudAllowedPrecisions, e.CoordinatePrecision) {
		errs = append(errs, "坐标精度不合法")
	}
	if len(e.ProductTypes) > len(cloudAllowedProducts) {
		errs = append(errs, "商品类型格式不合法")
	} else {
		for _, p := range e.ProductTypes {
			if !containsString(cloudAllowedProducts, p) {
				errs = append(errs, "商品类型不合法")
			}
		}
	}
	if len(e.BoxNos) > 10 {
		errs = append(errs, "盒号数量过多")
	} else {
		for _, b := range e.BoxNos {
			if cloudUTF16Len(b) > 20 {
				errs = append(errs, "盒号格式不合法")
				break
			}
		}
		for _, b := range e.BoxNos {
			if findings := PrivacyFindings(b); len(findings) > 0 {
				types := make([]string, 0, len(findings))
				for _, f := range findings {
					types = append(types, f.Type)
				}
				errs = append(errs, fmt.Sprintf("box_nos 疑似包含隐私内容（%s）", strings.Join(types, "、")))
			}
		}
	}
	if e.Latitude != nil || e.Longitude != nil {
		if e.Latitude == nil || e.Longitude == nil {
			errs = append(errs, "经纬度必须成对填写")
		} else if isNaNOrInf(*e.Latitude) || isNaNOrInf(*e.Longitude) {
			errs = append(errs, "经纬度必须是有限数字")
		} else if b, ok := CityBounds[e.City]; ok && !IsInBounds(*e.Latitude, *e.Longitude, b) {
			errs = append(errs, "坐标不在所选城市范围内")
		}
	}
	if e.Type == "new-store" {
		if e.Name == "" {
			errs = append(errs, "请填写门店名称")
		}
		if e.Address == "" {
			errs = append(errs, "请填写地址")
		}
		if !containsString(cloudAllowedLevels, e.ArknightsLevel) {
			errs = append(errs, "请选择方舟相关度")
		}
		if len(e.ProductTypes) == 0 {
			errs = append(errs, "请至少选择一种商品类型")
		}
	}
	if e.Type == "update" || e.Type == "observation" || e.Type == "closure" || e.Type == "move" {
		if e.StoreID == "" && e.Name == "" {
			errs = append(errs, "请填写关联门店ID或门店名称")
		}
	}
	if e.Type == "observation" && len(e.ProductTypes) == 0 {
		errs = append(errs, "请至少选择一种商品类型")
	}
	if e.Type == "move" {
		if e.Address == "" {
			errs = append(errs, "搬迁请填写新地址")
		}
	}
	return errs
}

func isNaNOrInf(v float64) bool {
	return math.IsNaN(v) || math.IsInf(v, 0)
}

func cloudValidDateOnly(value string) bool {
	if !cloudDateRe.MatchString(value) {
		return false
	}
	t, err := time.Parse("2006-01-02", value)
	// Match JS Date.UTC, which maps 0000-0099 to 1900-1999 and rejects them
	// in isValidDateOnly's round-trip check.
	return err == nil && t.Year() >= 100
}

func cloudUTF16Len(s string) int {
	return len(utf16.Encode([]rune(s)))
}

func cloudTrimSpace(s string) string {
	return strings.TrimFunc(s, func(r rune) bool {
		if r == '\ufeff' {
			return true
		}
		return r == '\t' || r == '\n' || r == '\v' || r == '\f' || r == '\r' || unicode.Is(unicode.Z, r)
	})
}

func cloudSingleLine(value string) string {
	return cloudTrimSpace(cloudSingleLineRe.ReplaceAllString(value, " "))
}

func cloudSafeBlock(value string) string {
	normalized := strings.NewReplacer("\r\n", "\n", "\r", "\n").Replace(value)
	lines := strings.Split(normalized, "\n")
	for i, line := range lines {
		lines[i] = cloudBlockHeadingRe.ReplaceAllString(line, `${1}\${2}`)
	}
	return strings.Join(lines, "\n")
}

func HashOpenID(openid, salt string) string {
	sum := sha256.Sum256([]byte(salt + ":" + openid))
	return hex.EncodeToString(sum[:])
}

func checkboxList(values []string, labels map[string]string) string {
	var lines []string
	for _, v := range values {
		label := labels[v]
		if label == "" {
			label = v
		}
		lines = append(lines, "- [x] "+label)
	}
	return strings.Join(lines, "\n")
}

func cloudTypeLabel(t string) string {
	if label, ok := cloudTypeLabels[t]; ok {
		return label
	}
	return t
}

func cloudSliceUTF16(s string, n int) string {
	units := utf16.Encode([]rune(s))
	if len(units) <= n {
		return s
	}
	return string(utf16.Decode(units[:n]))
}

func BuildCloudIssueTitle(e CloudSubmission) string {
	raw := e.Name
	if raw == "" {
		raw = e.StoreID
	}
	title := fmt.Sprintf("[小程序投稿] %s %s", cloudTypeLabel(e.Type), cloudSingleLine(raw))
	return cloudSliceUTF16(cloudTrimSpace(title), 200)
}

func TypeByChineseReverse(t string) string {
	for cn, en := range TypeByChinese {
		if en == t {
			return cn
		}
	}
	if t == "move" {
		return "闭店或搬迁反馈"
	}
	return t
}

func BuildCloudIssueBody(e CloudSubmission) string {
	var lines []string
	add := func(heading, value string) {
		if value != "" {
			lines = append(lines, "### "+heading, cloudSingleLine(value), "")
		}
	}
	addBlock := func(heading, value string) {
		if value != "" {
			lines = append(lines, "### "+heading, cloudSafeBlock(value), "")
		}
	}
	addRaw := func(heading, value string) {
		if value != "" {
			lines = append(lines, "### "+heading, value, "")
		}
	}
	if e.Type == "closure" || e.Type == "move" {
		if e.Type == "move" {
			add("反馈类型", "搬迁")
		} else {
			add("反馈类型", "闭店")
		}
	}
	add("关联门店ID（可选）", e.StoreID)
	add("门店名称", e.Name)
	if e.Type == "new-store" || e.Type == "update" {
		add("商场或建筑", e.Mall)
		add("楼层", e.Floor)
	}
	if e.Type == "move" {
		add("新商场或建筑", e.Mall)
		add("新楼层", e.Floor)
		add("新地址", e.Address)
		if e.Latitude != nil {
			add("新纬度", fmt.Sprintf("%v", *e.Latitude))
		}
		if e.Longitude != nil {
			add("新经度", fmt.Sprintf("%v", *e.Longitude))
		}
	} else if e.Type != "closure" {
		add("地址", e.Address)
		if e.Latitude != nil {
			add("纬度", fmt.Sprintf("%v", *e.Latitude))
		}
		if e.Longitude != nil {
			add("经度", fmt.Sprintf("%v", *e.Longitude))
		}
	}
	if e.CoordinatePrecision != "" {
		label := map[string]string{"store": "门店位置", "area": "大致区域"}[e.CoordinatePrecision]
		if label == "" {
			label = "商场/建筑位置"
		}
		add("坐标精度", label)
	}
	if e.ArknightsLevel != "" {
		label := ArknightsLevelLabels[e.ArknightsLevel]
		if label == "" {
			label = e.ArknightsLevel
		}
		add("方舟相关度", label)
	}
	if len(e.ProductTypes) > 0 {
		addRaw("商品类型", checkboxList(e.ProductTypes, ProductTypeLabels))
	}
	if len(e.BoxNos) > 0 {
		boxes := make([]string, len(e.BoxNos))
		for i, b := range e.BoxNos {
			boxes[i] = cloudSingleLine(b)
		}
		add("盒号（可选）", strings.Join(boxes, ", "))
	}
	add("探访日期", e.VisitedAt)
	add("公开来源链接", e.SourceURL)
	sourceType := cloudSourceTypeLabels[e.SourceType]
	if sourceType == "" {
		sourceType = "其他公开来源"
	}
	add("来源类型", sourceType)
	addBlock("补充说明（可选）", e.Notes)
	lines = append(lines,
		"### 隐私确认",
		"- [x] 我确认不包含手机号、微信号、OpenID、精确当前位置等隐私信息，且来源为公开链接",
		"",
	)
	return strings.Join(lines, "\n")
}

func BuildCloudIssueLabels(e CloudSubmission) []string {
	cityLabel := "city/other"
	if e.City == "shanghai" {
		cityLabel = "city/shanghai"
	}
	return []string{
		"type/" + e.Type,
		"source/miniprogram",
		"status/community-reported",
		cityLabel,
	}
}

type CloudResult struct {
	OK          bool   `json:"ok"`
	Code        string `json:"code,omitempty"`
	Message     string `json:"message,omitempty"`
	IssueNumber int    `json:"issue_number,omitempty"`
	IssueURL    string `json:"issue_url,omitempty"`
	Duplicate   bool   `json:"duplicate,omitempty"`
}

type CloudIssueCreator func(e CloudSubmission, title, body string, labels []string) (int, string, error)

type CloudService struct {
	mu           sync.Mutex
	Daily        map[string]int
	Requests     map[string]CloudResult
	NextIssue    int
	Now          func() time.Time
	Salt         string
	CreateIssue  CloudIssueCreator
	ContentCheck func(text string) error
}

func NewCloudService() *CloudService {
	return &CloudService{
		Daily:     map[string]int{},
		Requests:  map[string]CloudResult{},
		NextIssue: 1000,
		Now:       time.Now,
		Salt:      "arkmap-local-salt",
	}
}

func (s *CloudService) Submit(e CloudSubmission, identity string) CloudResult {
	now := s.Now()
	if errs := CloudValidate(e, now); len(errs) > 0 {
		return CloudResult{OK: false, Code: "VALIDATION_FAILED", Message: strings.Join(errs, "；")}
	}
	if identity == "" {
		return CloudResult{OK: false, Code: "NO_IDENTITY", Message: "无法获取调用身份"}
	}
	openidHash := HashOpenID(identity, s.Salt)
	today := TodayString(now)
	dailyKey := fmt.Sprintf("daily_%s_%s", openidHash[:24], today)

	s.mu.Lock()
	if existing, ok := s.Requests[e.RequestID]; ok {
		s.mu.Unlock()
		existing.Duplicate = true
		return existing
	}
	if s.Daily[dailyKey] >= CloudDailyLimit {
		s.mu.Unlock()
		return CloudResult{OK: false, Code: "RATE_LIMITED", Message: "今天提交次数已达上限，明天再来吧；也可以直接在 GitHub 提交 Issue。"}
	}
	s.mu.Unlock()

	if s.ContentCheck != nil {
		text := strings.Join([]string{e.Name, e.Mall, e.Floor, e.Address, e.Notes}, "\n")
		if err := s.ContentCheck(text); err != nil {
			return CloudResult{OK: false, Code: "INTERNAL_ERROR", Message: err.Error()}
		}
	}

	title := BuildCloudIssueTitle(e)
	body := BuildCloudIssueBody(e)
	labels := BuildCloudIssueLabels(e)
	var number int
	var url string
	var err error
	if s.CreateIssue != nil {
		number, url, err = s.CreateIssue(e, title, body, labels)
	} else {
		s.mu.Lock()
		s.NextIssue++
		number = s.NextIssue
		url = fmt.Sprintf("https://github.com/%s/issues/%d", DefaultRepo, number)
		s.mu.Unlock()
	}
	if err != nil {
		return CloudResult{OK: false, Code: "INTERNAL_ERROR", Message: err.Error()}
	}
	result := CloudResult{
		OK:          true,
		IssueNumber: number,
		IssueURL:    url,
		Message:     "线索已进入社区协作台，将在自动检查后等待有权限的协作者顺手确认。",
	}
	s.mu.Lock()
	s.Daily[dailyKey]++
	s.Requests[e.RequestID] = result
	s.mu.Unlock()
	return result
}
