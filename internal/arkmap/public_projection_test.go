package arkmap

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// User-visible public build outputs must not expose internal review metadata
// or review workflow wording; raw data/ keeps the original review trail.
var publicProjectionBannedRe = []string{
	"Issue #",
	"GitHub Issue Form",
	"审核人",
	"payload ",
	"@auto-review",
	"@reviewer",
	"自愿确认",
	"不冒充亲访",
	"非实地核实",
	"非本人实访",
	"坐标依据",
	"探访日期字段含义",
	"坐标先定位",
	"回查线索",
}

func assertNoPublicProjectionTerms(t *testing.T, label, text string) {
	t.Helper()
	for _, banned := range publicProjectionBannedRe {
		if strings.Contains(text, banned) {
			t.Fatalf("%s 泄漏审核/内部术语 %q: %s", label, banned, text)
		}
	}
}

func publicProjectionFixtureRoot(t *testing.T) string {
	t.Helper()
	src := FindRoot()
	root := t.TempDir()
	if err := copyDir(filepath.Join(src, "schemas"), filepath.Join(root, "schemas")); err != nil {
		t.Fatal(err)
	}
	review := intPtr(99)
	reviewer := "reviewer"
	hash := "deadbeefcafebabe"
	store := Store{
		ID:                  "store-sh-099",
		Name:                "示例门店（测试商场店）",
		City:                "shanghai",
		CityName:            "上海",
		Mall:                "测试商场",
		Floor:               "2F",
		Address:             "上海市黄浦区测试路 1 号",
		Latitude:            31.2304,
		Longitude:           121.4737,
		CoordinateSystem:    "GCJ-02",
		CoordinatePrecision: "mall",
		Status:              "open",
		ArknightsLevel:      "some",
		ProductTypes:        []string{"pass"},
		Verification:        "reviewed",
		LastVerifiedAt:      "2026-12-29",
		UpdatedAt:           "2026-12-29T06:00:00Z",
		Sources: []Source{
			{
				Type:        "official_account",
				Title:       "Issue #99: [新增门店] 示例门店（测试商场店）",
				URL:         "https://github.com/example/example/issues/99",
				Author:      "reviewer",
				PublishedAt: "2026-12-29",
				AccessedAt:  "2026-12-29",
				Note:        "GitHub Issue Form 投稿；审核人 @reviewer；payload deadbeefcafe",
			},
			{
				Type:        "official_account",
				Title:       "测试商场公告：示例门店通行证上新",
				URL:         "https://example.com/notice",
				Author:      "测试商场（公开公告）",
				PublishedAt: "2026-12-14",
				AccessedAt:  "2026-12-28",
				Note:        "公开上新记录明确2026-12-14当日有通行证54.0现货，仅指当日，非实地核实，不代表当前库存。",
			},
		},
		Review: &Review{
			SourceIssue:         review,
			ReviewedBy:          &reviewer,
			ApprovedPayloadHash: &hash,
		},
		Notes: "按公开资料整理，非实地核实，不冒充亲访，不代表当前库存。\n" +
			"探访日期字段含义：仅填主要公开来源页面显示日期 12-13（上海；按页面相对日期与笔记编号前缀核对为 2026-12-13，非到店日期）。\n" +
			"主要来源（官方门店账号）：页面编辑于 12-13 的笔记 https://www.xiaohongshu.com/explore/6b1e611b0000000025039ec8 称 54.0 通行证到店上新（即日起），带 #明日方舟 #通行证；仅历史公告，非当前现货。\n" +
			"坐标依据：复用同商场已公开坐标 31.2304,121.4737（GCJ-02，mall）；未单独取得门店级坐标。\n" +
			"本条不填盒号；54.0 仅为历史公告提及，不作当前库存或目击入库依据。\n" +
			"由 Issue #99 投稿并由 @reviewer 自愿确认；建议后续补充第二独立来源。",
	}
	obs := Observation{
		ID:           "obs-sh-099",
		StoreID:      "store-sh-099",
		BoxIDs:       []string{"box-pass-99"},
		ProductTypes: []string{"pass"},
		ObservedAt:   "2026-12-14",
		SourceType:   "official_account",
		SourceTitle:  "Issue #7: [目击记录] 示例门店（测试商场店）",
		SourceURL:    "https://www.xiaohongshu.com/explore/6af02e19000000001a02599b",
		SourceAuthor: "reviewer",
		Verification: "reviewed",
		UpdatedAt:    "2026-12-29T06:00:00Z",
		Notes:        "门店于 2026 年 12 月 14 日公布 54.0 到货消息。仅供回顾，出发前请向店家确认。\n由 Issue #7 投稿并由 @auto-review 自愿确认。",
	}
	box := Box{
		ID:            "box-pass-99",
		Series:        "通行认证",
		BoxNo:         "54.0",
		Name:          "明日方舟 盲盒亚克力挂件-通行认证54.0",
		ProductType:   "pass",
		Status:        "on_sale",
		UpdatedAt:     "2026-12-27T23:35:00Z",
		Notes:         "S18 2026-11-05 视频提到54.0再贩。",
		OperatorsNote: "S3 干员说明保留。",
		Sources: []Source{
			{
				Type:       "official_account",
				Title:      "Issue #3: [信息修正] 示例门店（测试商场店）",
				URL:        "https://github.com/example/example/issues/3",
				Author:     "reviewer",
				AccessedAt: "2026-12-28",
				Note:       "GitHub Issue Form 投稿；审核人 @reviewer；payload cafe12345678",
			},
		},
	}
	for _, item := range []struct {
		rel   string
		value any
	}{
		{"data/stores/store-sh-099.json", store},
		{"data/observations/obs-sh-099.json", obs},
		{"data/catalog/boxes/box-pass-99.json", box},
	} {
		full := filepath.Join(root, item.rel)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := WriteJSON(full, item.value); err != nil {
			t.Fatal(err)
		}
	}
	return root
}

func intPtr(v int) *int { return &v }

func TestPublicProjectionRewriteNoteText(t *testing.T) {
	out := rewriteNoteText("按公开资料整理，非实地核实，不冒充亲访，不代表当前库存。\n" +
		"探访日期字段含义：仅填主要公开来源页面显示日期 12-13（上海；按页面相对日期与笔记编号前缀核对为 2026-12-13，非到店日期）。\n" +
		"主要来源（官方门店账号）：页面编辑于 12-13 的笔记 https://www.xiaohongshu.com/explore/6b1e611b0000000025039ec8 称 54.0 通行证到店上新（即日起）。\n" +
		"坐标依据：复用同商场已公开坐标 31.2304,121.4737（GCJ-02，mall）。\n" +
		"由 Issue #99 投稿并由 @reviewer 自愿确认；建议后续补充第二独立来源。")
	assertNoPublicProjectionTerms(t, "rewriteNoteText", out)
	if !strings.Contains(out, "未经实地核实") || !strings.Contains(out, "不代表当前库存") {
		t.Fatalf("missing risk wording: %s", out)
	}
	if !strings.Contains(out, "2026-12-13") || !strings.Contains(out, "54.0") ||
		!strings.Contains(out, "https://www.xiaohongshu.com/explore/6b1e611b0000000025039ec8") {
		t.Fatalf("missing preserved facts: %s", out)
	}
	if strings.Contains(out, "本条不填盒号") || strings.Contains(out, "建议后续补充第二独立来源") {
		t.Fatalf("workflow line kept: %s", out)
	}
}

func TestPublicProjectionRewriteSourceAndTitles(t *testing.T) {
	if got := rewriteSourceTitle("Issue #9: [新增门店] AKIBA GO（百联ZX造趣场店）"); got != "新增门店：AKIBA GO（百联ZX造趣场店）" {
		t.Fatalf("unexpected title: %s", got)
	}
	if got := rewriteSourceTitle("Issue #7: [目击记录] 树枝谷岛（华盛小亭店）"); got != "目击记录：树枝谷岛（华盛小亭店）" {
		t.Fatalf("unexpected obs title: %s", got)
	}
	if got := rewriteSourceTitle("测试商场公告：示例门店通行证上新"); got != "测试商场公告：示例门店通行证上新" {
		t.Fatalf("normal title changed: %s", got)
	}
	if got := rewriteSourceNote("GitHub Issue Form 投稿；审核人 @reviewer；payload deadbeefcafe"); got != "" {
		t.Fatalf("issue note should be dropped: %s", got)
	}
	if got := rewriteSourceNote("非实地核实。"); got != "" {
		t.Fatalf("bare non-fieldwork note should be dropped: %s", got)
	}
	note := rewriteSourceNote("公开上新记录明确2026-12-14当日有通行证54.0现货；仅指当日，非实地核实，不代表当前库存。")
	assertNoPublicProjectionTerms(t, "rewriteSourceNote", note)
	if !strings.Contains(note, "2026-12-14") || !strings.Contains(note, "不代表当前库存") {
		t.Fatalf("facts lost: %s", note)
	}
	if got := rewriteSourceNote("公开公告：2026-12-14 当日通行证 54.0 现货。"); got != "公开公告：2026-12-14 当日通行证 54.0 现货。" {
		t.Fatalf("normal source note changed: %s", got)
	}
	generic := rewriteNoteText("探访日期字段含义：仅填主要公开来源页面显示日期 2026-12-13（非到店日期）。\n事实保留。")
	assertNoPublicProjectionTerms(t, "generic-date-note", generic)
	if !strings.Contains(generic, "2026-12-13") || !strings.Contains(generic, "事实保留") {
		t.Fatalf("generic date note lost facts: %s", generic)
	}
	proj := rewriteSource(Source{URL: "https://github.com/example/example/issues/99", Title: "Issue #99: [新增门店] 示例门店", Author: "reviewer", Note: "GitHub Issue Form 投稿；审核人 @reviewer；payload deadbeefcafe"})
	if proj.Author != "用户投稿" {
		t.Fatalf("issue source author not anonymized: %s", proj.Author)
	}
	normalSrc := rewriteSource(Source{URL: "https://example.com/notice", Title: "测试商场公告", Author: "测试商场（公开公告）", Note: "公开公告"})
	if normalSrc.Author != "测试商场（公开公告）" || normalSrc.Title != "测试商场公告" {
		t.Fatalf("normal source changed: %+v", normalSrc)
	}
}

func TestPublicProjectionPublicCopies(t *testing.T) {
	root := publicProjectionFixtureRoot(t)
	now := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
	before, err := os.ReadFile(filepath.Join(root, "data/stores/store-sh-099.json"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := BuildAll(root, now); err != nil {
		t.Fatal(err)
	}
	after, err := os.ReadFile(filepath.Join(root, "data/stores/store-sh-099.json"))
	if err != nil {
		t.Fatal(err)
	}
	if string(before) != string(after) {
		t.Fatalf("raw data store must not be modified by public projection")
	}

	// dist/ 与 miniprogram/data/ 的公开副本
	for _, rel := range []string{"dist/stores/store-sh-099.json", "miniprogram/data/stores/store-sh-099.json"} {
		raw, err := os.ReadFile(filepath.Join(root, rel))
		if err != nil {
			t.Fatal(err)
		}
		text := string(raw)
		assertNoPublicProjectionTerms(t, rel, text)
		if strings.Contains(text, `"review"`) || strings.Contains(text, "approved_payload_hash") {
			t.Fatalf("%s 仍含 review 元数据", rel)
		}
		var detail StoreDetail
		if err := ReadJSON(filepath.Join(root, rel), &detail); err != nil {
			t.Fatal(err)
		}
		if len(detail.Sources) != 2 {
			t.Fatalf("%s sources count: %d", rel, len(detail.Sources))
		}
		if detail.Sources[0].Title != "新增门店：示例门店（测试商场店）" ||
			detail.Sources[0].URL != "https://github.com/example/example/issues/99" ||
			detail.Sources[0].Author != "用户投稿" || detail.Sources[0].Note != "" {
			t.Fatalf("%s source[0] unexpected: %+v", rel, detail.Sources[0])
		}
		if detail.Sources[1].Title != "测试商场公告：示例门店通行证上新" ||
			detail.Sources[1].Author != "测试商场（公开公告）" {
			t.Fatalf("%s source[1] unexpected: %+v", rel, detail.Sources[1])
		}
		if !strings.Contains(detail.Sources[1].Note, "2026-12-14") || !strings.Contains(detail.Sources[1].Note, "未经实地核实") {
			t.Fatalf("%s source[1] note unexpected: %s", rel, detail.Sources[1].Note)
		}
		if !strings.Contains(detail.Notes, "不代表当前库存") || !strings.Contains(detail.Notes, "54.0") ||
			!strings.Contains(detail.Notes, "https://www.xiaohongshu.com/explore/6b1e611b0000000025039ec8") {
			t.Fatalf("%s notes lost facts: %s", rel, detail.Notes)
		}
		if len(detail.Observations) != 1 {
			t.Fatalf("%s observations: %d", rel, len(detail.Observations))
		}
		obs := detail.Observations[0]
		if obs.SourceTitle != "目击记录：示例门店（测试商场店）" {
			t.Fatalf("%s obs title: %s", rel, obs.SourceTitle)
		}
		if obs.SourceAuthor != "用户投稿" {
			t.Fatalf("%s obs author: %s", rel, obs.SourceAuthor)
		}
		if !strings.Contains(obs.Notes, "仅供回顾") || strings.Contains(obs.Notes, "Issue #7") ||
			strings.Contains(obs.Notes, "@auto-review") {
			t.Fatalf("%s obs notes: %s", rel, obs.Notes)
		}
		if len(detail.Boxes) != 1 || detail.Boxes[0].Notes != "2026-11-05 视频提到54.0再贩。" ||
			detail.Boxes[0].OperatorsNote != "干员说明保留。" {
			t.Fatalf("%s boxes unexpected: %+v", rel, detail.Boxes)
		}
	}

	// 城市包与协作台数据
	for _, rel := range []string{"miniprogram/data/cities/shanghai.json", "review/data/pending.json", "review/data/overview.json"} {
		raw, err := os.ReadFile(filepath.Join(root, rel))
		if err != nil {
			t.Fatal(err)
		}
		assertNoPublicProjectionTerms(t, rel, string(raw))
	}
	rawCity, err := os.ReadFile(filepath.Join(root, "miniprogram/data/cities/shanghai.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(rawCity), "目击记录：示例门店（测试商场店）") {
		t.Fatalf("city package missing rewritten obs title: %s", rawCity)
	}
	rawCatalog, err := os.ReadFile(filepath.Join(root, "miniprogram/data/catalog/boxes.json"))
	if err != nil {
		t.Fatal(err)
	}
	assertNoPublicProjectionTerms(t, "catalog/boxes.json", string(rawCatalog))
	if !strings.Contains(string(rawCatalog), "2026-11-05 视频提到54.0再贩。") {
		t.Fatalf("catalog lost box facts: %s", rawCatalog)
	}
	rawBundled, err := os.ReadFile(filepath.Join(root, "miniprogram/data/bundled.js"))
	if err != nil {
		t.Fatal(err)
	}
	assertNoPublicProjectionTerms(t, "bundled.js", string(rawBundled))
}
