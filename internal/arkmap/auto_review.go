package arkmap

import (
	"strings"
	"time"
	"unicode"
)

// AutoReviewer is recorded as the reviewer for low-risk automatic writes.
const AutoReviewer = "auto-review"

// AutoReviewDecision is the result of evaluating whether a submission may be
// published through the low-risk automatic channel.
type AutoReviewDecision struct {
	Approved      bool     `json:"approved"`
	NeedManual    bool     `json:"need_manual"`
	Reason        string   `json:"reason,omitempty"`
	Reasons       []string `json:"reasons,omitempty"`
	Type          string   `json:"type,omitempty"`
	StoreID       string   `json:"store_id,omitempty"`
	ChangedFields []string `json:"changed_fields,omitempty"`
}

// AutoUpdateDiff lists the actual low-risk differences approved for an update.
type AutoUpdateDiff struct {
	Name  bool
	Mall  bool
	Floor bool
}

func (d AutoUpdateDiff) Fields() []string {
	var out []string
	if d.Name {
		out = append(out, "name")
	}
	if d.Mall {
		out = append(out, "mall")
	}
	if d.Floor {
		out = append(out, "floor")
	}
	return out
}

func (d AutoUpdateDiff) Empty() bool {
	return !d.Name && !d.Mall && !d.Floor
}

// normalizeFormatText canonicalizes only formatting differences (whitespace,
// full/half width punctuation and letters, case). It deliberately keeps
// parenthetical branch names, so distinct branches never compare equal.
func normalizeFormatText(value string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(value) {
		switch {
		case r >= '！' && r <= '～':
			r = r - '！' + '!'
		case r == '　':
			r = ' '
		case r == '（':
			r = '('
		case r == '）':
			r = ')'
		}
		if unicode.IsSpace(r) {
			continue
		}
		b.WriteRune(unicode.ToLower(r))
	}
	return b.String()
}

func formatVariants(value string) []string {
	base := normalizeFormatText(value)
	if base == "" {
		return nil
	}
	out := []string{base}
	for _, suffix := range []string{"门店", "店"} {
		if strings.HasSuffix(base, suffix) {
			out = appendUniqueString(out, strings.TrimSuffix(base, suffix))
		}
		if strings.HasSuffix(base, suffix+")") {
			out = appendUniqueString(out, strings.TrimSuffix(base, suffix+")")+")")
		}
	}
	return out
}

func appendUniqueString(list []string, value string) []string {
	if value == "" || containsString(list, value) {
		return list
	}
	return append(list, value)
}

func formatOnlyMatch(existing, proposed string) bool {
	if normalizeFormatText(existing) == "" || normalizeFormatText(proposed) == "" {
		return false
	}
	for _, a := range formatVariants(existing) {
		for _, b := range formatVariants(proposed) {
			if a == b {
				return true
			}
		}
	}
	return false
}

func sameStringSet(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	counts := map[string]int{}
	for _, v := range a {
		counts[v]++
	}
	for _, v := range b {
		counts[v]--
		if counts[v] < 0 {
			return false
		}
	}
	return true
}

func findStoreByID(stores []Store, id string) *Store {
	for i := range stores {
		if stores[i].ID == id {
			return &stores[i]
		}
	}
	return nil
}

func findBoxByNo(boxes []Box, boxNo string) *Box {
	for i := range boxes {
		box := &boxes[i]
		if box.BoxNo == boxNo || box.BoxNo == boxNo+".0" || box.ID == boxNo {
			return box
		}
	}
	return nil
}

// planAutoUpdate compares the submission with the existing store and returns
// only the whitelisted low-risk differences (floor correction, name/mall
// formatting). Any other actual difference, or no difference at all, requires
// manual review.
func planAutoUpdate(store Store, sub Submission) (AutoUpdateDiff, string) {
	var diff AutoUpdateDiff
	if sub.City != "" && sub.City != store.City {
		return diff, "城市与关联门店不一致"
	}
	if sub.Name != "" && sub.Name != store.Name {
		if !formatOnlyMatch(store.Name, sub.Name) {
			return diff, "名称并非格式规范，需人工审核"
		}
		diff.Name = true
	}
	if sub.Mall != "" && sub.Mall != store.Mall {
		if !formatOnlyMatch(store.Mall, sub.Mall) {
			return diff, "商场并非格式规范，需人工审核"
		}
		diff.Mall = true
	}
	if sub.Floor != "" && sub.Floor != store.Floor {
		if normalizeFormatText(sub.Floor) == "待确认" {
			return diff, "将楼层改为待确认需人工审核"
		}
		diff.Floor = true
	}
	if sub.Address != "" && sub.Address != store.Address {
		return diff, "包含地址修改"
	}
	if sub.Latitude != nil && *sub.Latitude != store.Latitude {
		return diff, "包含坐标修改（纬度）"
	}
	if sub.Longitude != nil && *sub.Longitude != store.Longitude {
		return diff, "包含坐标修改（经度）"
	}
	if sub.CoordinatePrecision != "" && sub.CoordinatePrecision != store.CoordinatePrecision {
		return diff, "包含坐标精度修改"
	}
	if sub.ArknightsLevel != "" && sub.ArknightsLevel != store.ArknightsLevel {
		return diff, "包含方舟相关度修改"
	}
	if len(sub.ProductTypes) > 0 && !sameStringSet(sub.ProductTypes, store.ProductTypes) {
		return diff, "包含商品类型修改"
	}
	if len(sub.BoxNos) > 0 {
		return diff, "包含盒号字段，类型混合"
	}
	if sub.FeedbackType != "" {
		return diff, "包含闭店/搬迁反馈字段"
	}
	if diff.Empty() {
		return diff, "未检测到白名单内实际差异"
	}
	return diff, ""
}

// checkAutoObservationFields ensures an observation is pure: known store and
// boxes, and no store-changing fields that differ from the existing store.
// Prefilled fields equal to the store are harmless for miniprogram submissions.
func checkAutoObservationFields(store Store, sub Submission, boxes []Box) string {
	if len(sub.BoxNos) == 0 {
		return "缺少已知盒号"
	}
	for _, boxNo := range sub.BoxNos {
		if findBoxByNo(boxes, boxNo) == nil {
			return "盒号未收录到目录: " + boxNo
		}
	}
	if len(sub.ProductTypes) == 0 {
		return "缺少商品类型"
	}
	if sub.City != "" && sub.City != store.City {
		return "城市与关联门店不一致"
	}
	if sub.Name != "" && sub.Name != store.Name {
		return "类型混合：包含门店名称变更"
	}
	if sub.Mall != "" && sub.Mall != store.Mall {
		return "类型混合：包含商场变更"
	}
	if sub.Floor != "" && sub.Floor != store.Floor {
		return "类型混合：包含楼层变更"
	}
	if sub.Address != "" && sub.Address != store.Address {
		return "类型混合：包含地址变更"
	}
	if sub.Latitude != nil && *sub.Latitude != store.Latitude {
		return "类型混合：包含坐标变更"
	}
	if sub.Longitude != nil && *sub.Longitude != store.Longitude {
		return "类型混合：包含坐标变更"
	}
	if sub.CoordinatePrecision != "" && sub.CoordinatePrecision != store.CoordinatePrecision {
		return "类型混合：包含坐标精度变更"
	}
	if sub.ArknightsLevel != "" && sub.ArknightsLevel != store.ArknightsLevel {
		return "类型混合：包含方舟相关度变更"
	}
	if sub.FeedbackType != "" {
		return "包含闭店/搬迁反馈字段"
	}
	return ""
}

func autoObservationBoxIDs(sub Submission, boxes []Box) []string {
	out := make([]string, 0, len(sub.BoxNos))
	for _, boxNo := range sub.BoxNos {
		if box := findBoxByNo(boxes, boxNo); box != nil {
			out = append(out, box.ID)
		}
	}
	return UniqueStrings(out)
}

func findDuplicateObservation(observations []Observation, sub Submission, storeID string, boxIDs []string) *Observation {
	for i := range observations {
		obs := &observations[i]
		if obs.StoreID != storeID || obs.ObservedAt != sub.VisitedAt || obs.SourceURL != sub.SourceURL {
			continue
		}
		if sameStringSet(obs.ProductTypes, sub.ProductTypes) && sameStringSet(obs.BoxIDs, boxIDs) {
			return obs
		}
	}
	return nil
}

// AutoReviewSubmission is the pure decision API for the low-risk automatic
// channel. It checks risk labels, source, store association, validation
// results and the actual data diff. When anything is uncertain, NeedManual is
// true and Approved is false; the human review path remains the default.
func AutoReviewSubmission(root string, data Data, issue *GitHubIssue, sub Submission, now time.Time) AutoReviewDecision {
	decision := AutoReviewDecision{
		NeedManual: true,
		Type:       sub.Type,
		StoreID:    sub.StoreID,
	}
	manual := func(reasons ...string) AutoReviewDecision {
		decision.Approved = false
		decision.NeedManual = true
		decision.Reasons = append(decision.Reasons, reasons...)
		decision.Reason = strings.Join(decision.Reasons, "；")
		return decision
	}
	if issue == nil {
		return manual("缺少 issue 上下文，无法确认告警")
	}
	expectedTypeLabel := "type/" + sub.Type
	if sub.Type != "update" && sub.Type != "observation" {
		return manual("投稿类型不在自动白名单: " + sub.Type)
	}
	if sub.FeedbackType != "" {
		return manual("包含闭店/搬迁反馈字段")
	}
	var typeLabels []string
	for _, label := range issue.Labels {
		name := label.Name
		if strings.HasPrefix(name, "risk/") || name == "status/disputed" {
			return manual("存在风险或争议告警: " + name)
		}
		if strings.HasPrefix(name, "type/") {
			typeLabels = append(typeLabels, name)
		}
	}
	if len(typeLabels) == 0 {
		return manual("缺少类型标签，无法确认投稿类型")
	}
	for _, name := range typeLabels {
		if name != expectedTypeLabel {
			return manual("类型标签混合或不一致: " + name)
		}
	}
	if strings.TrimSpace(sub.SourceURL) == "" {
		return manual("缺少公开来源链接")
	}
	if !httpURLRe.MatchString(strings.TrimSpace(sub.SourceURL)) {
		return manual("来源链接不是公开的 http/https 链接")
	}
	if !sub.PrivacyAck {
		return manual("缺少隐私确认")
	}
	if sub.StoreID == "" {
		return manual("缺少关联门店ID")
	}
	store := findStoreByID(data.Stores, sub.StoreID)
	if store == nil {
		return manual("关联门店ID不存在")
	}
	if root != "" {
		validation, err := ValidateSubmission(root, data, sub, now)
		if err != nil {
			return manual("投稿校验无法完成: " + err.Error())
		}
		if !validation.Valid {
			reasons := []string{"投稿校验未通过"}
			reasons = append(reasons, validation.Errors...)
			return manual(reasons...)
		}
		// A pre-filled update naturally matches its own store coordinates;
		// self-match is not a duplicate conflict, but any other candidate is.
		var otherCandidates []DuplicateCandidate
		for _, c := range validation.DuplicateCandidates {
			if c.ID != store.ID {
				otherCandidates = append(otherCandidates, c)
			}
		}
		var warnings []string
		for _, w := range validation.Warnings {
			if len(otherCandidates) == 0 && strings.HasPrefix(w, "疑似与已有门店重复:") {
				continue
			}
			warnings = append(warnings, w)
		}
		if len(warnings) > 0 || len(otherCandidates) > 0 {
			reasons := []string{"自动检查存在告警"}
			reasons = append(reasons, warnings...)
			for _, c := range otherCandidates {
				reasons = append(reasons, "疑似重复门店: "+c.ID)
			}
			return manual(reasons...)
		}
	}
	switch sub.Type {
	case "update":
		diff, reason := planAutoUpdate(*store, sub)
		if reason != "" {
			return manual(reason)
		}
		decision.ChangedFields = diff.Fields()
	case "observation":
		if reason := checkAutoObservationFields(*store, sub, data.Boxes); reason != "" {
			return manual(reason)
		}
		boxIDs := autoObservationBoxIDs(sub, data.Boxes)
		if dup := findDuplicateObservation(data.Observations, sub, store.ID, boxIDs); dup != nil {
			return manual("重复目击记录: " + dup.ID)
		}
		decision.ChangedFields = []string{"observation"}
	}
	decision.Approved = true
	decision.NeedManual = false
	decision.Reason = ""
	decision.Reasons = nil
	return decision
}
