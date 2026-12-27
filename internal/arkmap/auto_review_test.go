package arkmap

import (
	"strings"
	"testing"
	"time"
)

func autoTestNow() time.Time {
	return time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
}

func autoTestIssue(number int, labels ...string) *GitHubIssue {
	issue := &GitHubIssue{
		Number:    number,
		Title:     "[测试] 自动审核",
		HTMLURL:   "https://github.com/shendeguize/arkmap/issues/900",
		User:      GitHubUser{Login: "tester"},
		CreatedAt: "2026-12-26T10:00:00Z",
		State:     "open",
	}
	for _, name := range labels {
		issue.Labels = append(issue.Labels, GitHubLabel{Name: name})
	}
	return issue
}

func autoTestStore(t *testing.T, data Data, id string) Store {
	t.Helper()
	for _, s := range data.Stores {
		if s.ID == id {
			return s
		}
	}
	t.Fatalf("store %s not found", id)
	return Store{}
}

func autoTestUpdate(store Store, floor string) Submission {
	return Submission{
		Type:                "update",
		City:                store.City,
		StoreID:             store.ID,
		Name:                store.Name,
		Mall:                store.Mall,
		Floor:               floor,
		Address:             store.Address,
		Latitude:            ptr(store.Latitude),
		Longitude:           ptr(store.Longitude),
		CoordinatePrecision: store.CoordinatePrecision,
		ArknightsLevel:      store.ArknightsLevel,
		ProductTypes:        append([]string{}, store.ProductTypes...),
		SourceURL:           "https://example.com/auto-update",
		VisitedAt:           "2026-12-20",
		SourceType:          "web_note",
		PrivacyAck:          true,
	}
}

func autoTestObservation(store Store) Submission {
	return Submission{
		Type:         "observation",
		City:         store.City,
		StoreID:      store.ID,
		Name:         store.Name,
		Mall:         store.Mall,
		Floor:        store.Floor,
		Address:      store.Address,
		Latitude:     ptr(store.Latitude),
		Longitude:    ptr(store.Longitude),
		ProductTypes: []string{"pass"},
		BoxNos:       []string{"52.0"},
		VisitedAt:    "2026-12-20",
		SourceURL:    "https://example.com/auto-obs",
		SourceType:   "web_note",
		PrivacyAck:   true,
	}
}

func TestAutoReviewObservationPureAndDateProtection(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	now := autoTestNow()
	store := autoTestStore(t, data, "store-sh-001")
	sub := autoTestObservation(store)
	issue := autoTestIssue(901, "type/observation", "status/ready")
	decision := AutoReviewSubmission(root, data, issue, sub, now)
	if !decision.Approved || decision.NeedManual {
		t.Fatalf("expected approved pure observation, got %+v", decision)
	}
	applied := ApplySubmissionToData(sub, data, ApplyOptions{
		Issue: issue, Reviewer: AutoReviewer, Today: TodayString(now), Now: NowISO(now), Auto: true,
	})
	if !applied.OK || applied.RecordType != "observation" {
		t.Fatalf("auto observation failed: %+v", applied)
	}
	for _, c := range applied.Changes {
		if !strings.HasPrefix(c.Path, "data/observations/") {
			t.Fatalf("auto observation must not write non-observation file: %s", c.Path)
		}
		obs := c.Content.(Observation)
		if obs.Verification != "reviewed" || obs.SourceURL != sub.SourceURL || !containsString(obs.BoxIDs, "box-pass-52") {
			t.Fatalf("unexpected auto observation: %+v", obs)
		}
	}
	after := autoTestStore(t, data, store.ID)
	if after.LastVerifiedAt != store.LastVerifiedAt || after.UpdatedAt != store.UpdatedAt || after.Verification != store.Verification {
		t.Fatalf("auto observation changed store metadata: before=%+v after=%+v", store, after)
	}
	// Manual path keeps its existing behavior of touching store verification.
	manualSub := sub
	manualSub.SourceURL = "https://example.com/manual-obs"
	manualIssue := autoTestIssue(902, "type/observation", "status/reviewed")
	manual := ApplySubmissionToData(manualSub, data, ApplyOptions{
		Issue: manualIssue, Reviewer: "tester", Today: "2026-12-27", Now: NowISO(now),
	})
	if !manual.OK {
		t.Fatalf("manual observation failed: %+v", manual)
	}
	var manualStore *Store
	for _, c := range manual.Changes {
		if c.Path == "data/stores/store-sh-001.json" {
			s := c.Content.(Store)
			manualStore = &s
		}
	}
	if manualStore == nil || manualStore.LastVerifiedAt != "2026-12-27" {
		t.Fatalf("manual path should still update last_verified_at, got %+v", manualStore)
	}
}

func TestAutoReviewFloorAndFormat(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	now := autoTestNow()
	store := autoTestStore(t, data, "store-sh-001")
	issue := autoTestIssue(903, "type/update", "status/ready")

	floorSub := autoTestUpdate(store, "2F")
	decision := AutoReviewSubmission(root, data, issue, floorSub, now)
	if !decision.Approved || !containsString(decision.ChangedFields, "floor") || len(decision.ChangedFields) != 1 {
		t.Fatalf("expected floor-only approval, got %+v", decision)
	}
	applied := ApplySubmissionToData(floorSub, data, ApplyOptions{
		Issue: issue, Reviewer: AutoReviewer, Today: TodayString(now), Now: NowISO(now), Auto: true,
	})
	if !applied.OK || applied.RecordType != "store" || len(applied.Changes) != 1 {
		t.Fatalf("auto floor update failed: %+v", applied)
	}
	updated := applied.Changes[0].Content.(Store)
	if updated.Floor != "2F" || updated.Name != store.Name || updated.Mall != store.Mall ||
		updated.Address != store.Address || updated.Latitude != store.Latitude ||
		updated.LastVerifiedAt != store.LastVerifiedAt || updated.Verification != store.Verification ||
		updated.UpdatedAt != store.UpdatedAt || len(updated.Sources) != len(store.Sources) || updated.Review != nil {
		t.Fatalf("auto update wrote non-whitelisted store fields: %+v", updated)
	}

	formatSub := autoTestUpdate(store, store.Floor)
	formatSub.Name = "  三月兽(百联ZX创趣场店) "
	formatSub.Mall = "百联 ZX 创趣场"
	formatDecision := AutoReviewSubmission(root, data, issue, formatSub, now)
	if !formatDecision.Approved || !containsString(formatDecision.ChangedFields, "name") ||
		!containsString(formatDecision.ChangedFields, "mall") || len(formatDecision.ChangedFields) != 2 {
		t.Fatalf("expected name/mall format approval, got %+v", formatDecision)
	}
	formatApplied := ApplySubmissionToData(formatSub, data, ApplyOptions{
		Issue: issue, Reviewer: AutoReviewer, Today: TodayString(now), Now: NowISO(now), Auto: true,
	})
	if !formatApplied.OK {
		t.Fatalf("auto format update failed: %+v", formatApplied)
	}
	formatted := formatApplied.Changes[0].Content.(Store)
	if formatted.Name != formatSub.Name || formatted.Mall != formatSub.Mall || formatted.Floor != store.Floor ||
		formatted.LastVerifiedAt != store.LastVerifiedAt || formatted.Verification != store.Verification {
		t.Fatalf("unexpected formatted store: %+v", formatted)
	}
}

func TestAutoReviewManualFallbacks(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	now := autoTestNow()
	store := autoTestStore(t, data, "store-sh-001")
	updateIssue := autoTestIssue(904, "type/update", "status/ready")
	obsIssue := autoTestIssue(905, "type/observation", "status/ready")

	cases := []struct {
		name   string
		issue  *GitHubIssue
		sub    Submission
		reason string
	}{
		{
			name: "实质改名", issue: updateIssue, reason: "名称",
			sub: func() Submission {
				s := autoTestUpdate(store, store.Floor)
				s.Name = "三月兽（人民广场店）"
				return s
			}(),
		},
		{
			name: "地址修改", issue: updateIssue, reason: "地址",
			sub: func() Submission {
				s := autoTestUpdate(store, store.Floor)
				s.Address = "上海市黄浦区另一路 1 号"
				return s
			}(),
		},
		{
			name: "坐标修改", issue: updateIssue, reason: "坐标",
			sub: func() Submission { s := autoTestUpdate(store, store.Floor); s.Latitude = ptr(31.24); return s }(),
		},
		{
			name: "精度修改", issue: updateIssue, reason: "坐标精度",
			sub: func() Submission { s := autoTestUpdate(store, store.Floor); s.CoordinatePrecision = "store"; return s }(),
		},
		{
			name: "方舟相关度修改", issue: updateIssue, reason: "方舟相关度",
			sub: func() Submission { s := autoTestUpdate(store, store.Floor); s.ArknightsLevel = "many"; return s }(),
		},
		{
			name: "商品类型修改", issue: updateIssue, reason: "商品类型",
			sub: func() Submission {
				s := autoTestUpdate(store, store.Floor)
				s.ProductTypes = []string{"pass"}
				return s
			}(),
		},
		{
			name: "楼层改待确认", issue: updateIssue, reason: "待确认",
			sub: autoTestUpdate(store, "待确认"),
		},
		{
			name: "混合盒号", issue: updateIssue, reason: "类型混合",
			sub: func() Submission { s := autoTestUpdate(store, "2F"); s.BoxNos = []string{"52.0"}; return s }(),
		},
		{
			name: "更新无实际差异", issue: updateIssue, reason: "未检测到",
			sub: autoTestUpdate(store, store.Floor),
		},
		{
			name: "闭店迁移不自动", issue: autoTestIssue(906, "type/closure", "status/ready"), reason: "不在自动白名单",
			sub: func() Submission { s := autoTestUpdate(store, store.Floor); s.Type = "closure"; return s }(),
		},
		{
			name: "类型标签不一致", issue: obsIssue, reason: "类型标签",
			sub: autoTestUpdate(store, "2F"),
		},
		{
			name: "风险标签", issue: autoTestIssue(907, "type/update", "risk/conflict", "status/ready"), reason: "risk/conflict",
			sub: autoTestUpdate(store, "2F"),
		},
		{
			name: "争议标签", issue: autoTestIssue(908, "type/update", "status/disputed", "status/ready"), reason: "status/disputed",
			sub: autoTestUpdate(store, "2F"),
		},
		{
			name: "缺来源", issue: updateIssue, reason: "来源",
			sub: func() Submission { s := autoTestUpdate(store, "2F"); s.SourceURL = ""; return s }(),
		},
		{
			name: "非公开来源", issue: updateIssue, reason: "http/https",
			sub: func() Submission { s := autoTestUpdate(store, "2F"); s.SourceURL = "ftp://example.com/a"; return s }(),
		},
		{
			name: "缺门店ID", issue: updateIssue, reason: "关联门店ID",
			sub: func() Submission { s := autoTestUpdate(store, "2F"); s.StoreID = ""; return s }(),
		},
		{
			name: "未知门店ID", issue: updateIssue, reason: "不存在",
			sub: func() Submission { s := autoTestUpdate(store, "2F"); s.StoreID = "store-sh-999"; return s }(),
		},
		{
			name: "最近距离重复告警", issue: autoTestIssue(909, "type/update", "status/ready"), reason: "重复",
			sub: func() Submission {
				s := autoTestUpdate(store, "2F")
				s.Name = "三月兽（静安大悦城店）"
				other := autoTestStore(t, data, "store-sh-028")
				s.Latitude = ptr(other.Latitude)
				s.Longitude = ptr(other.Longitude)
				return s
			}(),
		},
		{
			name: "目击含门店改动", issue: obsIssue, reason: "类型混合",
			sub: func() Submission { s := autoTestObservation(store); s.Floor = "9F"; return s }(),
		},
		{
			name: "目击缺盒号", issue: obsIssue, reason: "盒号",
			sub: func() Submission { s := autoTestObservation(store); s.BoxNos = nil; return s }(),
		},
		{
			name: "目击未知盒号", issue: obsIssue, reason: "盒号",
			sub: func() Submission { s := autoTestObservation(store); s.BoxNos = []string{"99.0"}; return s }(),
		},
		{
			name: "目击缺来源", issue: obsIssue, reason: "来源",
			sub: func() Submission { s := autoTestObservation(store); s.SourceURL = ""; return s }(),
		},
		{
			name: "缺少隐私确认", issue: updateIssue, reason: "隐私",
			sub: func() Submission { s := autoTestUpdate(store, "2F"); s.PrivacyAck = false; return s }(),
		},
		{
			name: "缺少issue上下文", issue: nil, reason: "issue",
			sub: autoTestUpdate(store, "2F"),
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			decision := AutoReviewSubmission(root, data, tc.issue, tc.sub, now)
			if decision.Approved || !decision.NeedManual {
				t.Fatalf("expected manual fallback, got %+v", decision)
			}
			if !strings.Contains(decision.Reason, tc.reason) {
				t.Fatalf("expected reason containing %q, got %q", tc.reason, decision.Reason)
			}
		})
	}
}

func TestAutoReviewDuplicateObservationAndApplyGuard(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	now := autoTestNow()
	store := autoTestStore(t, data, "store-sh-001")
	sub := autoTestObservation(store)
	issue := autoTestIssue(910, "type/observation", "status/ready")
	applied := ApplySubmissionToData(sub, data, ApplyOptions{
		Issue: issue, Reviewer: AutoReviewer, Today: TodayString(now), Now: NowISO(now), Auto: true,
	})
	if !applied.OK {
		t.Fatalf("setup auto observation failed: %+v", applied)
	}
	for _, c := range applied.Changes {
		if strings.HasPrefix(c.Path, "data/observations/") {
			data.Observations = append(data.Observations, c.Content.(Observation))
		}
	}
	decision := AutoReviewSubmission(root, data, issue, sub, now)
	if decision.Approved || !decision.NeedManual || !strings.Contains(decision.Reason, "重复目击") {
		t.Fatalf("expected duplicate observation fallback, got %+v", decision)
	}
	// Even if the caller bypasses AutoReviewSubmission, the Auto write path
	// rejects non-whitelisted diffs and never mutates non-whitelisted fields.
	mixed := autoTestObservation(store)
	mixed.Address = "上海市黄浦区另一路 2 号"
	if res := ApplySubmissionToData(mixed, data, ApplyOptions{
		Issue: issue, Reviewer: AutoReviewer, Today: TodayString(now), Now: NowISO(now), Auto: true,
	}); res.OK {
		t.Fatalf("auto apply should reject mixed observation: %+v", res)
	}
	badUpdate := autoTestUpdate(store, "2F")
	badUpdate.Name = "三月兽（人民广场店）"
	if res := ApplySubmissionToData(badUpdate, data, ApplyOptions{
		Issue: issue, Reviewer: AutoReviewer, Today: TodayString(now), Now: NowISO(now), Auto: true,
	}); res.OK {
		t.Fatalf("auto apply should reject substantive rename: %+v", res)
	}
}
