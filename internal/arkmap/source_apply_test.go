package arkmap

import (
	"strings"
	"testing"
	"time"
)

func sourceTestIssue(number int, body string) *GitHubIssue {
	return &GitHubIssue{
		Number:    number,
		Title:     "[新增门店] 公开来源回归",
		Body:      body,
		HTMLURL:   "https://github.com/example/example/issues/71",
		User:      GitHubUser{Login: "submitter"},
		CreatedAt: "2026-12-30T00:00:00Z",
		State:     "open",
	}
}

func sourceTestNewStore(lat, lng float64, sourceURL, sourceType string) Submission {
	return Submission{
		Type:                "new-store",
		City:                "shanghai",
		Name:                "公开来源回归谷店",
		Mall:                "测试商场",
		Floor:               "4F",
		Address:             "上海市黄浦区测试路 1 号",
		Latitude:            &lat,
		Longitude:           &lng,
		CoordinatePrecision: "mall",
		ArknightsLevel:      "unknown",
		ProductTypes:        []string{"official_goods"},
		VisitedAt:           "2026-12-30",
		SourceURL:           sourceURL,
		SourceType:          sourceType,
		PrivacyAck:          true,
	}
}

func sourceStoreFromApply(t *testing.T, res ApplyResult, id string) Store {
	t.Helper()
	for _, c := range res.Changes {
		if c.Path == "data/stores/"+id+".json" {
			return c.Content.(Store)
		}
	}
	t.Fatalf("store change for %s not found in %v", id, res.Changes)
	return Store{}
}

func sourceByURL(store Store, target string) (Source, bool) {
	for _, s := range store.Sources {
		if s.URL == target {
			return s, true
		}
	}
	return Source{}, false
}

func TestApplyNewStoreKeepsVerifiedPublicSourceAndIssueReference(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	lat, lng := 31.235026, 121.473636
	cases := []struct {
		name       string
		sourceURL  string
		sourceType string
	}{
		{"sanrio-shanghai", "https://www.sanrio.com.cn/store.html", "官方账号/商品页"},
		{"marchmonster-beijing", "https://www.fanfannet.com/portal/offline_stores/index/id/11.html", "官方账号/商品页"},
		{"marchmonster-shenzhen", "https://www.fanfannet.com/portal/offline_stores/index/id/11.html", "官方账号/商品页"},
	}
	for i, tc := range cases {
		sub := sourceTestNewStore(lat, lng, tc.sourceURL, tc.sourceType)
		issue := sourceTestIssue(700+i, "")
		applied := ApplySubmissionToData(sub, data, ApplyOptions{
			Root: root, Issue: issue, Reviewer: "reviewer", Today: "2026-12-30", Now: "2026-12-30T12:00:00Z",
		})
		if !applied.OK {
			t.Fatalf("%s: apply failed: %s", tc.name, applied.Error)
		}
		store := sourceStoreFromApply(t, applied, applied.RecordID)
		if _, ok := sourceByURL(store, issue.HTMLURL); !ok {
			t.Fatalf("%s: Issue reference %s missing from sources: %+v", tc.name, issue.HTMLURL, store.Sources)
		}
		pub, ok := sourceByURL(store, tc.sourceURL)
		if !ok {
			t.Fatalf("%s: public source %s missing from store.sources: %+v", tc.name, tc.sourceURL, store.Sources)
		}
		if pub.Type != MapSourceType(tc.sourceType) || pub.AccessedAt != "2026-12-30" || pub.Title == "" {
			t.Fatalf("%s: public source fields incomplete: %+v", tc.name, pub)
		}
		if len(store.Sources) != 2 {
			t.Fatalf("%s: expected issue + public source only, got %+v", tc.name, store.Sources)
		}
		if store.Verification != "reviewed" || store.ArknightsLevel != "unknown" ||
			len(store.ProductTypes) != 1 || store.ProductTypes[0] != "official_goods" {
			t.Fatalf("%s: unexpected store semantics: %+v", tc.name, store)
		}
		if len(applied.Changes) != 1 {
			t.Fatalf("%s: new-store must not create observations/boxes: %v", tc.name, applied.Changes)
		}
		// The public projection keeps the verified source URL and does not leak
		// internal review wording from the Issue source.
		public := rewriteStorePublic(store)
		if _, ok := sourceByURL(public, tc.sourceURL); !ok {
			t.Fatalf("%s: public projection lost public source: %+v", tc.name, public.Sources)
		}
		for _, s := range public.Sources {
			assertNoPublicProjectionTerms(t, tc.name+":source", s.Title+" "+s.Note)
		}
	}
}

func TestApplyUpdateObservationMoveKeepPublicSourceDeduped(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 30, 12, 0, 0, 0, time.UTC)
	const publicURL = "https://www.sanrio.com.cn/store.html"

	// update
	upd := Submission{
		Type: "update", City: "shanghai", StoreID: "store-sh-001", Name: "三月兽（百联ZX创趣场店）",
		Floor: "1F", VisitedAt: "2026-12-30", SourceURL: publicURL, SourceType: "official_site", PrivacyAck: true,
	}
	issue := sourceTestIssue(720, "")
	applied := ApplySubmissionToData(upd, data, ApplyOptions{Root: root, Issue: issue, Reviewer: "reviewer", Today: "2026-12-30", Now: NowISO(now)})
	if !applied.OK {
		t.Fatalf("update apply failed: %s", applied.Error)
	}
	store := sourceStoreFromApply(t, applied, "store-sh-001")
	if _, ok := sourceByURL(store, publicURL); !ok {
		t.Fatalf("update lost public source: %+v", store.Sources)
	}
	if _, ok := sourceByURL(store, issue.HTMLURL); !ok {
		t.Fatalf("update lost Issue reference: %+v", store.Sources)
	}
	count := 0
	for _, s := range store.Sources {
		if s.URL == publicURL {
			count++
		}
	}
	if count != 1 {
		t.Fatalf("public source duplicated: %+v", store.Sources)
	}

	// applying the same source again stays idempotent
	again := cloneData(data)
	applied2 := ApplySubmissionToData(upd, again, ApplyOptions{Root: root, Issue: issue, Reviewer: "reviewer", Today: "2026-12-30", Now: NowISO(now)})
	if !applied2.OK {
		t.Fatalf("update apply repeat failed: %s", applied2.Error)
	}
	againStore := sourceStoreFromApply(t, applied2, "store-sh-001")
	if len(againStore.Sources) != len(store.Sources) {
		t.Fatalf("repeat apply changed source count: %d vs %d", len(againStore.Sources), len(store.Sources))
	}

	// observation (manual path) keeps both
	obs := Submission{
		Type: "observation", City: "shanghai", StoreID: "store-sh-001",
		ProductTypes: []string{"pass"}, VisitedAt: "2026-12-30", SourceURL: publicURL,
		SourceType: "official_site", PrivacyAck: true,
	}
	obsIssue := sourceTestIssue(721, "")
	obsApplied := ApplySubmissionToData(obs, data, ApplyOptions{Root: root, Issue: obsIssue, Reviewer: "reviewer", Today: "2026-12-30", Now: NowISO(now)})
	if !obsApplied.OK {
		t.Fatalf("observation apply failed: %s", obsApplied.Error)
	}
	obsStore := sourceStoreFromApply(t, obsApplied, "store-sh-001")
	if _, ok := sourceByURL(obsStore, publicURL); !ok {
		t.Fatalf("observation lost public source: %+v", obsStore.Sources)
	}
}

func TestApplyRejectsUnsafeSourceURLs(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	bad := []string{
		"ftp://example.com/a",
		"https://user:pass@example.com/a",
		"https://www.xiaohongshu.com/explore/6af02e19000000001a02599b?xsec_token=secret",
		"https://www.xiaohongshu.com/explore/6af02e19000000001a02599b?phone=13800138000",
		"https://example.com/a?openid=abc123456789",
		"https://example.com/a?sign=abcdef123",
		"https://example.com/a b",
	}
	lat, lng := 31.235026, 121.473636
	for _, raw := range bad {
		sub := sourceTestNewStore(lat, lng, raw, "web_note")
		if res := ApplySubmissionToData(sub, data, ApplyOptions{Root: root, Issue: sourceTestIssue(730, ""), Reviewer: "reviewer", Today: "2026-12-30", Now: "2026-12-30T12:00:00Z"}); res.OK {
			t.Fatalf("unsafe source URL %q must be rejected, got %+v", raw, res)
		}
	}
	// tracking params and fragments are stripped rather than stored.
	okSub := sourceTestNewStore(lat, lng, "https://www.sanrio.com.cn/store.html?utm_source=x&utm_medium=y#stores", "official_site")
	res := ApplySubmissionToData(okSub, data, ApplyOptions{Root: root, Issue: sourceTestIssue(731, ""), Reviewer: "reviewer", Today: "2026-12-30", Now: "2026-12-30T12:00:00Z"})
	if !res.OK {
		t.Fatalf("tracking-only URL should normalize and apply: %s", res.Error)
	}
	store := sourceStoreFromApply(t, res, res.RecordID)
	if _, ok := sourceByURL(store, "https://www.sanrio.com.cn/store.html"); !ok {
		t.Fatalf("tracking params not stripped: %+v", store.Sources)
	}
	for _, s := range store.Sources {
		if strings.Contains(s.URL, "utm_") || strings.Contains(s.URL, "#") {
			t.Fatalf("tracking param/fragment leaked: %+v", store.Sources)
		}
	}
}
