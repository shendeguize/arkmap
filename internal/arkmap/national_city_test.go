package arkmap

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func copySchemasForTest(t *testing.T, dst string) {
	t.Helper()
	if err := copyDir(filepath.Join(FindRoot(), "schemas"), filepath.Join(dst, "schemas")); err != nil {
		t.Fatal(err)
	}
}

func writeFixtureJSON(t *testing.T, root, rel string, value any) {
	t.Helper()
	if err := WriteJSON(filepath.Join(root, rel), value); err != nil {
		t.Fatal(err)
	}
}

func nationalFixtureRoot(t *testing.T) string {
	t.Helper()
	src := FindRoot()
	root := t.TempDir()
	copySchemasForTest(t, root)
	for _, rel := range []string{"data/cities.json"} {
		raw, err := os.ReadFile(filepath.Join(src, rel))
		if err != nil {
			t.Fatal(err)
		}
		full := filepath.Join(root, rel)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, raw, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	now := "2026-12-28"
	sources := []Source{
		{Type: "official_account", Title: "官方公告", URL: "https://example.com/official-bj", AccessedAt: now},
		{Type: "web_note", Title: "公开笔记", URL: "https://example.com/note-bj", AccessedAt: now},
	}
	shSources := []Source{
		{Type: "official_account", Title: "官方公告", URL: "https://example.com/official-sh", AccessedAt: now},
		{Type: "web_note", Title: "公开笔记", URL: "https://example.com/note-sh", AccessedAt: now},
	}
	// Shanghai: one visible, one community-reported (hidden), one closed (hidden).
	writeFixtureJSON(t, root, "data/stores/store-sh-001.json", Store{
		ID: "store-sh-001", Name: "上海可见店", City: "shanghai", CityName: "上海",
		Mall: "上海商场", Floor: "1F", Address: "上海市测试路 1 号",
		Latitude: 31.2304, Longitude: 121.4737, CoordinateSystem: "GCJ-02",
		CoordinatePrecision: "mall", Status: "open", ArknightsLevel: "some",
		ProductTypes: []string{"pass"}, Verification: "corroborated",
		LastVerifiedAt: now, UpdatedAt: "2026-12-28T00:00:00Z", Sources: shSources,
	})
	writeFixtureJSON(t, root, "data/stores/store-sh-002.json", Store{
		ID: "store-sh-002", Name: "上海未核店", City: "shanghai", CityName: "上海",
		Mall: "上海商场", Floor: "1F", Address: "上海市测试路 2 号",
		Latitude: 31.2304, Longitude: 121.4737, CoordinateSystem: "GCJ-02",
		CoordinatePrecision: "mall", Status: "open", ArknightsLevel: "some",
		ProductTypes: []string{"pass"}, Verification: "community-reported",
		LastVerifiedAt: now, UpdatedAt: "2026-12-28T00:00:00Z", Sources: shSources,
	})
	writeFixtureJSON(t, root, "data/stores/store-sh-003.json", Store{
		ID: "store-sh-003", Name: "上海闭店", City: "shanghai", CityName: "上海",
		Mall: "上海商场", Floor: "1F", Address: "上海市测试路 3 号",
		Latitude: 31.2304, Longitude: 121.4737, CoordinateSystem: "GCJ-02",
		CoordinatePrecision: "mall", Status: "closed", ArknightsLevel: "some",
		ProductTypes: []string{"pass"}, Verification: "reviewed",
		LastVerifiedAt: now, UpdatedAt: "2026-12-28T00:00:00Z", Sources: shSources,
	})
	// Beijing visible store + Shenzhen visible store (different prefixes).
	writeFixtureJSON(t, root, "data/stores/store-bj-001.json", Store{
		ID: "store-bj-001", Name: "北京可见店", City: "beijing", CityName: "北京",
		Mall: "北京商场", Floor: "2F", Address: "北京市测试路 1 号",
		Latitude: 39.9042, Longitude: 116.4074, CoordinateSystem: "GCJ-02",
		CoordinatePrecision: "mall", Status: "open", ArknightsLevel: "many",
		ProductTypes: []string{"official_goods"}, Verification: "reviewed",
		LastVerifiedAt: now, UpdatedAt: "2026-12-28T00:00:00Z", Sources: sources,
	})
	writeFixtureJSON(t, root, "data/stores/store-sz-001.json", Store{
		ID: "store-sz-001", Name: "深圳可见店", City: "shenzhen", CityName: "深圳",
		Mall: "深圳商场", Floor: "B1", Address: "深圳市测试路 1 号",
		Latitude: 22.5431, Longitude: 114.0579, CoordinateSystem: "GCJ-02",
		CoordinatePrecision: "mall", Status: "open", ArknightsLevel: "main",
		ProductTypes: []string{"blind_box"}, Verification: "reviewed",
		LastVerifiedAt: now, UpdatedAt: "2026-12-28T00:00:00Z", Sources: sources,
	})
	// Empty city suzhou must not appear in manifest/cities.
	writeFixtureJSON(t, root, "data/cities/suzhou.json", nil)
	os.Remove(filepath.Join(root, "data/cities/suzhou.json"))
	writeFixtureJSON(t, root, "data/observations/obs-sh-001.json", Observation{
		ID: "obs-sh-001", StoreID: "store-sh-001", BoxIDs: []string{"box-pass-52"},
		ProductTypes: []string{"pass"}, ObservedAt: now, SourceType: "web_note",
		SourceTitle: "公开目击", SourceURL: "https://example.com/obs-sh", Verification: "reviewed",
		UpdatedAt: "2026-12-28T00:00:00Z",
	})
	// Hidden observations linked to hidden Shanghai stores (community-reported / closed).
	writeFixtureJSON(t, root, "data/observations/obs-sh-002.json", Observation{
		ID: "obs-sh-002", StoreID: "store-sh-002", BoxIDs: []string{"box-pass-52"},
		ProductTypes: []string{"pass"}, ObservedAt: now, SourceType: "web_note",
		SourceTitle: "待核门店目击", SourceURL: "https://example.com/obs-sh-002", Verification: "community-reported",
		UpdatedAt: "2026-12-28T00:00:00Z",
	})
	writeFixtureJSON(t, root, "data/observations/obs-sh-003.json", Observation{
		ID: "obs-sh-003", StoreID: "store-sh-003", BoxIDs: []string{"box-pass-52"},
		ProductTypes: []string{"pass"}, ObservedAt: now, SourceType: "web_note",
		SourceTitle: "闭店历史目击", SourceURL: "https://example.com/obs-sh-003", Verification: "reviewed",
		UpdatedAt: "2026-12-28T00:00:00Z",
	})
	writeFixtureJSON(t, root, "data/observations/obs-bj-001.json", Observation{
		ID: "obs-bj-001", StoreID: "store-bj-001", BoxIDs: []string{"box-pass-52", "box-pass-90"},
		ProductTypes: []string{"pass"}, ObservedAt: now, SourceType: "web_note",
		SourceTitle: "公开目击", SourceURL: "https://example.com/obs-bj", Verification: "reviewed",
		UpdatedAt: "2026-12-28T00:00:00Z",
	})
	// Beijing-exclusive box: referenced only by a Beijing observation and must
	// never leak into the Shanghai-compatible default build.
	writeFixtureJSON(t, root, "data/catalog/boxes/box-pass-90.json", Box{
		ID: "box-pass-90", Series: "通行认证", BoxNo: "90.0", Name: "通行认证90.0",
		ProductType: "pass", Status: "on_sale", UpdatedAt: "2026-12-28T00:00:00Z",
		Sources: sources[:1],
	})
	writeFixtureJSON(t, root, "data/catalog/boxes/box-pass-52.json", Box{
		ID: "box-pass-52", Series: "通行认证", BoxNo: "52.0", Name: "通行认证52.0",
		ProductType: "pass", Status: "on_sale", UpdatedAt: "2026-12-28T00:00:00Z",
		Sources: sources[:1],
	})
	writeFixtureJSON(t, root, "data/manifest/manifest.json", Manifest{})
	return root
}

func TestNationalWebBuildMultiCity(t *testing.T) {
	root := nationalFixtureRoot(t)
	now := time.Date(2026, 12, 28, 4, 0, 0, 0, time.UTC)
	// Legacy build must remain Shanghai-only, leave no dist-web, and count
	// only public visible stores/observations (hidden community-reported and
	// closed stores plus their linked observations are excluded).
	legacyRes, err := BuildAll(root, now)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(root, "dist-web")); !os.IsNotExist(err) {
		t.Fatalf("legacy build must not create dist-web")
	}
	var legacy Manifest
	if err := ReadJSON(filepath.Join(root, "dist/manifest.json"), &legacy); err != nil {
		t.Fatal(err)
	}
	if legacy.Counts.Cities != 1 || legacy.Counts.Stores != 1 || legacy.Counts.VisibleStores != 1 ||
		legacy.Counts.Observations != 1 || legacy.Counts.Boxes != 1 {
		t.Fatalf("legacy manifest counts must include only public records: %+v", legacy.Counts)
	}
	if legacyRes.VisibleStores != 1 || legacyRes.PendingStores != 2 || legacyRes.Observations != 1 || legacyRes.Boxes != 1 {
		t.Fatalf("legacy build result counts wrong: %+v", legacyRes)
	}
	if _, ok := legacy.Cities["shanghai"]; !ok || len(legacy.Cities) != 1 {
		t.Fatalf("legacy manifest should contain only shanghai: %+v", legacy.Cities)
	}
	if _, err := os.Stat(filepath.Join(root, "dist/cities/beijing.json")); !os.IsNotExist(err) {
		t.Fatalf("legacy build leaked beijing package")
	}
	if _, err := os.Stat(filepath.Join(root, "dist/stores/store-bj-001.json")); !os.IsNotExist(err) {
		t.Fatalf("legacy build leaked beijing store")
	}
	legacyBoxRaw, _ := os.ReadFile(filepath.Join(root, "dist/catalog/boxes.json"))
	if strings.Contains(string(legacyBoxRaw), "box-pass-90") {
		t.Fatalf("legacy build leaked beijing-exclusive box")
	}
	if !strings.Contains(string(legacyBoxRaw), "box-pass-52") {
		t.Fatalf("legacy build dropped shared box")
	}
	bundled, _ := os.ReadFile(filepath.Join(root, "miniprogram/data/bundled.js"))
	if strings.Contains(string(bundled), "box-pass-90") || strings.Contains(string(bundled), "obs-bj-001") || strings.Contains(string(bundled), "store-bj-001") {
		t.Fatalf("legacy bundled leaked other-city data")
	}
	legacyStore, _ := os.ReadFile(filepath.Join(root, "dist/stores/store-sh-001.json"))
	legacyManifestBytes, _ := os.ReadFile(filepath.Join(root, "dist/manifest.json"))

	// Web build must not touch dist/ or miniprogram/data/ or review/data/.
	if _, err := BuildWeb(root, now); err != nil {
		t.Fatal(err)
	}
	afterStore, _ := os.ReadFile(filepath.Join(root, "dist/stores/store-sh-001.json"))
	afterManifest, _ := os.ReadFile(filepath.Join(root, "dist/manifest.json"))
	if string(afterStore) != string(legacyStore) || string(afterManifest) != string(legacyManifestBytes) {
		t.Fatalf("web build polluted dist/")
	}

	webDir := filepath.Join(root, "dist-web")
	var index WebCityIndex
	if err := ReadJSON(filepath.Join(webDir, "index.json"), &index); err != nil {
		t.Fatal(err)
	}
	contract, err := LoadCityContract(root)
	if err != nil {
		t.Fatal(err)
	}
	if len(index.Cities) != len(contract.Cities) || len(index.Cities) != 20 {
		t.Fatalf("index must list all 20 contract cities in order: %d", len(index.Cities))
	}
	for i, c := range contract.Cities {
		got := index.Cities[i]
		if got.ID != c.ID || got.Name != c.Name || got.Prefix != c.Prefix || got.Target != c.Target || got.Bounds != c.Bounds {
			t.Fatalf("index city order/metadata mismatch at %d: %+v vs %+v", i, got, c)
		}
	}
	counts := map[string]int{}
	for _, c := range index.Cities {
		counts[c.ID] = c.Count
	}
	if counts["shanghai"] != 1 || counts["beijing"] != 1 || counts["shenzhen"] != 1 || counts["suzhou"] != 0 {
		t.Fatalf("unexpected visible counts: %+v", counts)
	}

	var manifest Manifest
	if err := ReadJSON(filepath.Join(webDir, "manifest.json"), &manifest); err != nil {
		t.Fatal(err)
	}
	if index.Version != manifest.Version {
		t.Fatalf("index version %s != manifest version %s", index.Version, manifest.Version)
	}
	if manifest.Counts.VisibleStores != 3 || manifest.Counts.Cities != 3 || manifest.Counts.Stores != 3 || manifest.Counts.Observations != 2 {
		t.Fatalf("web manifest counts wrong: %+v", manifest.Counts)
	}
	for _, city := range []string{"shanghai", "beijing", "shenzhen"} {
		if _, ok := manifest.Cities[city]; !ok {
			t.Fatalf("manifest missing city %s", city)
		}
	}
	for _, empty := range []string{"suzhou", "hangzhou", "wuhan"} {
		if _, ok := manifest.Cities[empty]; ok {
			t.Fatalf("empty city %s must be excluded from manifest", empty)
		}
		if _, err := os.Stat(filepath.Join(webDir, "cities", empty+".json")); !os.IsNotExist(err) {
			t.Fatalf("empty city %s must not have a package", empty)
		}
	}
	for _, hidden := range []string{"store-sh-002", "store-sh-003"} {
		if _, err := os.Stat(filepath.Join(webDir, "stores", hidden+".json")); !os.IsNotExist(err) {
			t.Fatalf("hidden store %s leaked into web stores", hidden)
		}
	}

	// Packages and details per city, box number/hash checks.
	bjPkgRaw, _ := os.ReadFile(filepath.Join(webDir, "cities/beijing.json"))
	var bjPkg CityPackage
	if err := json.Unmarshal(bjPkgRaw, &bjPkg); err != nil {
		t.Fatal(err)
	}
	if bjPkg.City != "beijing" || bjPkg.CityName != "北京" || bjPkg.StoreCount != 1 || len(bjPkg.Stores) != 1 || bjPkg.Stores[0].ID != "store-bj-001" {
		t.Fatalf("unexpected beijing package: %+v", bjPkg)
	}
	shPkgRaw, _ := os.ReadFile(filepath.Join(webDir, "cities/shanghai.json"))
	var shPkg CityPackage
	if err := json.Unmarshal(shPkgRaw, &shPkg); err != nil {
		t.Fatal(err)
	}
	if shPkg.StoreCount != 1 || shPkg.Stores[0].ID != "store-sh-001" {
		t.Fatalf("web shanghai package should only contain visible open store: %+v", shPkg)
	}
	if manifest.Cities["beijing"].SHA256 != SHA256Hex(string(bjPkgRaw)) || manifest.Cities["shanghai"].SHA256 != SHA256Hex(string(shPkgRaw)) {
		t.Fatalf("manifest sha256 mismatch for city package")
	}
	if manifest.Cities["beijing"].SHA256 == manifest.Cities["shanghai"].SHA256 {
		t.Fatalf("different city packages must have different sha256")
	}
	detailRaw, err := os.ReadFile(filepath.Join(webDir, "stores/store-bj-001.json"))
	if err != nil {
		t.Fatal(err)
	}
	var detail StoreDetail
	if err := json.Unmarshal(detailRaw, &detail); err != nil {
		t.Fatal(err)
	}
	if detail.ID != "store-bj-001" || detail.City != "beijing" || len(detail.Boxes) != 2 {
		t.Fatalf("unexpected beijing detail: %+v", detail)
	}
	boxNumbers := map[string]bool{}
	for _, b := range detail.Boxes {
		boxNumbers[b.ID] = true
	}
	if !boxNumbers["box-pass-52"] || !boxNumbers["box-pass-90"] {
		t.Fatalf("beijing detail missing expected boxes: %+v", detail.Boxes)
	}
	var catalog BoxCatalog
	if err := ReadJSON(filepath.Join(webDir, "catalog/boxes.json"), &catalog); err != nil {
		t.Fatal(err)
	}
	if len(catalog.Boxes) != 2 || catalog.Version != manifest.Version {
		t.Fatalf("unexpected catalog: %+v", catalog)
	}
	if !strings.Contains(string(detailRaw), "box-pass-90") {
		t.Fatalf("web beijing detail lost exclusive box")
	}
}

func TestCityContractCrossValidation(t *testing.T) {
	root := nationalFixtureRoot(t)
	now := time.Date(2026, 12, 28, 4, 0, 0, 0, time.UTC)
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	// Wrong prefix (shanghai id claimed as shenzhen) must fail validation.
	bad := cloneData(data)
	for i := range bad.Stores {
		if bad.Stores[i].ID == "store-bj-001" {
			bad.Stores[i].ID = "store-sh-099"
		}
	}
	res, err := ValidateData(root, bad, now)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Errors) == 0 {
		t.Fatalf("expected prefix mismatch error")
	}
	// Out-of-bounds coordinates in a non-Shanghai city must fail.
	bad2 := cloneData(data)
	for i := range bad2.Stores {
		if bad2.Stores[i].ID == "store-sz-001" {
			bad2.Stores[i].Latitude, bad2.Stores[i].Longitude = 31.23, 121.47
		}
	}
	res2, err := ValidateData(root, bad2, now)
	if err != nil {
		t.Fatal(err)
	}
	if len(res2.Errors) == 0 {
		t.Fatalf("expected bounds error for shenzhen store in Shanghai coords")
	}
	// su/sz prefixes must normalize to distinct cities, never shanghai.
	if NormalizeCity("苏州") != "suzhou" || NormalizeCity("su") != "suzhou" {
		t.Fatalf("suzhou normalization failed")
	}
	if NormalizeCity("深圳") != "shenzhen" || NormalizeCity("sz") != "shenzhen" {
		t.Fatalf("shenzhen normalization failed")
	}
	if NormalizeCity("sh") != "shanghai" || NormalizeCity("上海") != "shanghai" {
		t.Fatalf("shanghai normalization failed")
	}
}

func TestIssueCityTemplatesAndPublishingGates(t *testing.T) {
	root := nationalFixtureRoot(t)
	now := time.Date(2026, 12, 28, 4, 0, 0, 0, time.UTC)
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	// All 20 cities parse from the Chinese dropdown value used by templates.
	contract, _ := LoadCityContract(root)
	for _, city := range contract.Cities {
		body := "### 城市\n\n" + city.Name + "\n\n### 门店名称\n\n测试店\n\n### 地址\n\n测试路\n\n### 隐私确认\n\n- [x] 我确认不包含手机号、微信号、OpenID、精确当前位置等隐私信息，且来源为公开链接\n"
		issue := GitHubIssue{Number: 1, Title: "[新增门店] 测试", Body: body, Labels: []GitHubLabel{{Name: "type/new-store"}}}
		sub, _, _, _ := IssueToSubmission(issue)
		if sub.City != city.ID {
			t.Fatalf("city %s normalized to %q", city.Name, sub.City)
		}
	}
	// Old body without city defaults to Shanghai.
	legacy := GitHubIssue{Number: 2, Title: "[新增门店] 旧模板", Body: "### 门店名称\n\n旧店\n\n### 地址\n\n测试路\n\n### 隐私确认\n\n- [x] ok\n", Labels: []GitHubLabel{{Name: "type/new-store"}}}
	sub, _, _, _ := IssueToSubmission(legacy)
	if sub.City != "shanghai" {
		t.Fatalf("legacy body without city must default to shanghai, got %q", sub.City)
	}
	// Explicitly blank city must be rejected, never fall back to Shanghai.
	blank := GitHubIssue{Number: 3, Title: "[新增门店] 空白城市", Body: "### 城市\n\n\n### 门店名称\n\n测试店\n\n### 地址\n\n测试路\n\n### 隐私确认\n\n- [x] ok\n", Labels: []GitHubLabel{{Name: "type/new-store"}}}
	blankSub, _, _, _ := IssueToSubmission(blank)
	if blankSub.City != "" {
		t.Fatalf("blank city should stay empty, got %q", blankSub.City)
	}
	if v, _ := ValidateSubmission(root, data, blankSub, now); v.Valid {
		t.Fatalf("blank city must be rejected")
	}
	// Unknown city must be rejected, never Shanghai.
	unknown := blank
	unknown.Body = strings.Replace(blank.Body, "### 城市\n\n", "### 城市\n\n东京\n", 1)
	unknownSub, _, _, _ := IssueToSubmission(unknown)
	if unknownSub.City == "shanghai" {
		t.Fatalf("unknown city must not fall back to shanghai")
	}
	if v, _ := ValidateSubmission(root, data, unknownSub, now); v.Valid {
		t.Fatalf("unknown city must be rejected")
	}
	// New store with verified Beijing coordinates is valid and gets store-bj prefix; no coordinates is invalid.
	lat, lng := 39.9042, 116.4074
	okSub := Submission{
		Type: "new-store", City: "beijing", Name: "北京新店", Mall: "北京商场", Address: "北京市测试路 9 号",
		Latitude: &lat, Longitude: &lng, ArknightsLevel: "some", ProductTypes: []string{"official_goods"},
		VisitedAt: "2026-12-20", SourceURL: "https://example.com/bj-new", SourceType: "web_note", PrivacyAck: true,
	}
	if v, err := ValidateSubmission(root, data, okSub, now); err != nil || !v.Valid {
		t.Fatalf("valid beijing submission rejected: %v %v", err, v.Errors)
	}
	applied := ApplySubmissionToData(okSub, data, ApplyOptions{Issue: &GitHubIssue{Number: 10, Title: "bj"}, Reviewer: "tester", Today: TodayString(now), Now: NowISO(now)})
	if !applied.OK || applied.RecordID != "store-bj-002" {
		t.Fatalf("beijing new store should get store-bj-002, got %+v", applied)
	}
	// Unverified (no coordinate) new-store cannot be published via manual apply.
	noCoords := okSub
	noCoords.Latitude, noCoords.Longitude = nil, nil
	if res := ApplySubmissionToData(noCoords, data, ApplyOptions{Issue: &GitHubIssue{Number: 11, Title: "no-coord"}, Reviewer: "tester", Today: TodayString(now), Now: NowISO(now)}); res.OK {
		t.Fatalf("new store without verified coordinates must not publish")
	}
	// Cross-city binding must fail.
	cross := Submission{
		Type: "update", City: "beijing", StoreID: "store-sh-001", Name: "上海可见店", Mall: "新商场",
		VisitedAt: "2026-12-20", SourceURL: "https://example.com/cross", SourceType: "web_note", PrivacyAck: true,
	}
	if v, _ := ValidateSubmission(root, data, cross, now); v.Valid {
		t.Fatalf("cross-city store binding must be rejected")
	}
	if res := ApplySubmissionToData(cross, data, ApplyOptions{Issue: &GitHubIssue{Number: 12, Title: "cross"}, Reviewer: "tester", Today: TodayString(now), Now: NowISO(now)}); res.OK {
		t.Fatalf("cross-city apply must fail")
	}
	// Coordinate change must require manual review (auto channel rejects).
	moveLat := 39.92
	coordUpdate := Submission{
		Type: "update", City: "beijing", StoreID: "store-bj-001", Name: "北京可见店", Latitude: &moveLat,
		VisitedAt: "2026-12-20", SourceURL: "https://example.com/coord", SourceType: "web_note", PrivacyAck: true,
	}
	issue := GitHubIssue{Number: 13, Title: "[信息修正] 北京", Labels: []GitHubLabel{{Name: "type/update"}}}
	decision := AutoReviewSubmission(root, data, &issue, coordUpdate, now)
	if decision.Approved || !decision.NeedManual {
		t.Fatalf("coordinate modification must require manual review: %+v", decision)
	}
	// Move/closure must never auto-publish.
	closureSub := Submission{
		Type: "closure", City: "beijing", StoreID: "store-bj-001", Name: "北京可见店",
		VisitedAt: "2026-12-20", SourceURL: "https://example.com/close", SourceType: "web_note", PrivacyAck: true,
	}
	if decision := AutoReviewSubmission(root, data, &issue, closureSub, now); decision.Approved {
		t.Fatalf("closure must require manual review")
	}
	moveSub := Submission{
		Type: "move", City: "beijing", StoreID: "store-bj-001", Name: "北京可见店",
		Address: "北京市新路", Latitude: &moveLat, Longitude: &lng,
		VisitedAt: "2026-12-20", SourceURL: "https://example.com/move", SourceType: "web_note", PrivacyAck: true,
	}
	if decision := AutoReviewSubmission(root, data, &issue, moveSub, now); decision.Approved {
		t.Fatalf("move must require manual review")
	}
	// City labels remain unchanged: shanghai -> city/shanghai, others -> city/other.
	shSub := Submission{City: "shanghai"}
	bjSub := Submission{City: "beijing"}
	if plan := ComputeIssueLabels(shSub, ValidationResult{Valid: true}, nil); !containsString(plan.Add, "city/shanghai") {
		t.Fatalf("shanghai label missing: %+v", plan)
	}
	plan := ComputeIssueLabels(bjSub, ValidationResult{Valid: true}, []string{"city/shanghai"})
	if !containsString(plan.Add, "city/other") || !containsString(plan.Remove, "city/shanghai") {
		t.Fatalf("beijing label plan wrong: %+v", plan)
	}
	// Web build output exists for the gate checks: blank/closed/community excluded already asserted.
	if _, err := BuildWeb(root, now); err != nil {
		t.Fatal(err)
	}
}

func TestLegacyShanghaiBuildDropsExclusiveBoxesAndKeepsGlobalBoxes(t *testing.T) {
	root := nationalFixtureRoot(t)
	now := time.Date(2026, 12, 28, 4, 0, 0, 0, time.UTC)
	writeFixtureJSON(t, root, "data/catalog/boxes/box-pass-91.json", Box{
		ID: "box-pass-91", Series: "通行认证", BoxNo: "91.0", Name: "通行认证91.0",
		ProductType: "pass", Status: "on_sale", UpdatedAt: "2026-12-28T00:00:00Z",
		Sources: []Source{{Type: "web_note", Title: "公开来源", URL: "https://example.com/box-91", AccessedAt: now.Format("2006-01-02")}},
	})
	if _, err := BuildAll(root, now); err != nil {
		t.Fatal(err)
	}
	for _, rel := range []string{"dist/catalog/boxes.json", "miniprogram/data/catalog/boxes.json", "miniprogram/data/bundled.js"} {
		raw, err := os.ReadFile(filepath.Join(root, rel))
		if err != nil {
			t.Fatal(err)
		}
		text := string(raw)
		if strings.Contains(text, "box-pass-90") || strings.Contains(text, "obs-bj-001") || strings.Contains(text, "store-bj-001") {
			t.Fatalf("%s leaked other-city data", rel)
		}
		if !strings.Contains(text, "box-pass-52") || !strings.Contains(text, "box-pass-91") {
			t.Fatalf("%s dropped shared or global box", rel)
		}
	}
	// Web build still includes Beijing public data and both boxes.
	if _, err := BuildWeb(root, now); err != nil {
		t.Fatal(err)
	}
	webBoxRaw, _ := os.ReadFile(filepath.Join(root, "dist-web/catalog/boxes.json"))
	if !strings.Contains(string(webBoxRaw), "box-pass-90") {
		t.Fatalf("web build lost beijing-exclusive box")
	}
	detailRaw, _ := os.ReadFile(filepath.Join(root, "dist-web/stores/store-bj-001.json"))
	if !strings.Contains(string(detailRaw), "obs-bj-001") || !strings.Contains(string(detailRaw), "box-pass-90") {
		t.Fatalf("web build lost beijing observation/box")
	}
}

func TestApplyUsesRootCityContract(t *testing.T) {
	root := nationalFixtureRoot(t)
	// Custom contract for this root changes beijing prefix to bj to b? Keep
	// valid 2-letter prefix and add a custom city to prove root is honored.
	custom := []map[string]any{
		{"id": "shanghai", "name": "上海", "prefix": "sh", "bounds": []float64{120.8, 30.6, 122.2, 31.9}, "target": 100},
		{"id": "beijing", "name": "北京", "prefix": "bj", "bounds": []float64{115.4, 39.4, 117.5, 41.1}, "target": 50},
		{"id": "shenzhen", "name": "深圳", "prefix": "sz", "bounds": []float64{113.7, 22.4, 114.7, 22.9}, "target": 50},
		{"id": "suzhou", "name": "苏州", "prefix": "su", "bounds": []float64{119.9, 30.75, 121.6, 32.1}, "target": 20},
		{"id": "xian", "name": "西安", "prefix": "xa", "bounds": []float64{107.7, 33.7, 109.8, 34.8}, "target": 20},
		{"id": "testcity", "name": "测试城", "prefix": "tc", "bounds": []float64{100.0, 20.0, 101.0, 21.0}, "target": 10},
	}
	if err := WriteJSON(filepath.Join(root, "data/cities.json"), custom); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 28, 4, 0, 0, 0, time.UTC)
	lat, lng := 20.5, 100.5
	sub := Submission{
		Type: "new-store", City: "testcity", Name: "测试城新店", Mall: "测试商场", Address: "测试城测试路 1 号",
		Latitude: &lat, Longitude: &lng, ArknightsLevel: "some", ProductTypes: []string{"official_goods"},
		VisitedAt: "2026-12-20", SourceURL: "https://example.com/testcity", SourceType: "web_note", PrivacyAck: true,
	}
	v, err := ValidateSubmission(root, Data{}, sub, now)
	if err != nil {
		t.Fatal(err)
	}
	if !v.Valid {
		t.Fatalf("root contract should allow testcity: %v", v.Errors)
	}
	applied := ApplySubmissionToData(sub, Data{}, ApplyOptions{Root: root, Reviewer: "tester", Today: TodayString(now), Now: NowISO(now)})
	if !applied.OK || applied.RecordID != "store-tc-001" {
		t.Fatalf("apply must honor root contract and prefix: %+v", applied)
	}
}

func TestManifestCountsExcludeHiddenRecordsAndTrackVisibleRecords(t *testing.T) {
	root := nationalFixtureRoot(t)
	now := time.Date(2026, 12, 28, 4, 0, 0, 0, time.UTC)
	// Add more hidden Shanghai records (disputed store + its observation)
	// that must not change public counts or public version.
	writeFixtureJSON(t, root, "data/stores/store-sh-004.json", Store{
		ID: "store-sh-004", Name: "上海争议店", City: "shanghai", CityName: "上海",
		Mall: "上海商场", Floor: "1F", Address: "上海市测试路 4 号",
		Latitude: 31.2304, Longitude: 121.4737, CoordinateSystem: "GCJ-02",
		CoordinatePrecision: "mall", Status: "open", ArknightsLevel: "some",
		ProductTypes: []string{"pass"}, Verification: "disputed",
		LastVerifiedAt: "2026-12-28", UpdatedAt: "2026-12-28T00:00:00Z",
		Sources: []Source{
			{Type: "web_note", Title: "公开来源A", URL: "https://example.com/obs-sh-004-a", AccessedAt: "2026-12-28"},
			{Type: "web_note", Title: "公开来源B", URL: "https://example.com/obs-sh-004-b", AccessedAt: "2026-12-28"},
		},
	})
	writeFixtureJSON(t, root, "data/observations/obs-sh-004.json", Observation{
		ID: "obs-sh-004", StoreID: "store-sh-004", BoxIDs: []string{"box-pass-52"},
		ProductTypes: []string{"pass"}, ObservedAt: "2026-12-28", SourceType: "web_note",
		SourceTitle: "争议门店目击", SourceURL: "https://example.com/obs-sh-004", Verification: "community-reported",
		UpdatedAt: "2026-12-28T00:00:00Z",
	})
	writeFixtureJSON(t, root, "data/stores/store-sh-005.json", Store{
		ID: "store-sh-005", Name: "上海可见店二", City: "shanghai", CityName: "上海",
		Mall: "上海商场", Floor: "1F", Address: "上海市测试路 5 号",
		Latitude: 31.2304, Longitude: 121.4737, CoordinateSystem: "GCJ-02",
		CoordinatePrecision: "mall", Status: "open", ArknightsLevel: "some",
		ProductTypes: []string{"pass"}, Verification: "reviewed",
		LastVerifiedAt: "2026-12-28", UpdatedAt: "2026-12-28T00:00:00Z",
		Sources: []Source{
			{Type: "web_note", Title: "公开来源", URL: "https://example.com/store-sh-005", AccessedAt: "2026-12-28"},
		},
	})
	writeFixtureJSON(t, root, "data/observations/obs-sh-005.json", Observation{
		ID: "obs-sh-005", StoreID: "store-sh-005", BoxIDs: []string{"box-pass-52"},
		ProductTypes: []string{"pass"}, ObservedAt: "2026-12-28", SourceType: "web_note",
		SourceTitle: "可见门店目击", SourceURL: "https://example.com/obs-sh-005", Verification: "reviewed",
		UpdatedAt: "2026-12-28T00:00:00Z",
	})
	writeFixtureJSON(t, root, "data/stores/store-sh-006.json", Store{
		ID: "store-sh-006", Name: "上海可见店三", City: "shanghai", CityName: "上海",
		Mall: "上海商场", Floor: "1F", Address: "上海市测试路 6 号",
		Latitude: 31.2304, Longitude: 121.4737, CoordinateSystem: "GCJ-02",
		CoordinatePrecision: "mall", Status: "open", ArknightsLevel: "some",
		ProductTypes: []string{"pass"}, Verification: "published",
		LastVerifiedAt: "2026-12-28", UpdatedAt: "2026-12-28T00:00:00Z",
		Sources: []Source{
			{Type: "web_note", Title: "公开来源", URL: "https://example.com/store-sh-006", AccessedAt: "2026-12-28"},
		},
	})
	writeFixtureJSON(t, root, "data/observations/obs-sh-006.json", Observation{
		ID: "obs-sh-006", StoreID: "store-sh-006", BoxIDs: []string{"box-pass-52"},
		ProductTypes: []string{"pass"}, ObservedAt: "2026-12-28", SourceType: "web_note",
		SourceTitle: "另一可见门店目击", SourceURL: "https://example.com/obs-sh-006", Verification: "reviewed",
		UpdatedAt: "2026-12-28T00:00:00Z",
	})

	// Legacy build: visible 3 stores (sh-001/005/006) and 3 observations; hidden
	// sh-002 (community), sh-003 (closed), sh-004 (disputed) and their linked
	// observations (obs-sh-002/003/004) are excluded.
	legacyRes, err := BuildAll(root, now)
	if err != nil {
		t.Fatal(err)
	}
	var legacy Manifest
	if err := ReadJSON(filepath.Join(root, "dist/manifest.json"), &legacy); err != nil {
		t.Fatal(err)
	}
	if legacy.Counts.Cities != 1 || legacy.Counts.Stores != 3 || legacy.Counts.VisibleStores != 3 ||
		legacy.Counts.Observations != 3 || legacy.Counts.Boxes != 1 {
		t.Fatalf("legacy manifest must count only public records: %+v", legacy.Counts)
	}
	if legacyRes.VisibleStores != 3 || legacyRes.PendingStores != 3 || legacyRes.Observations != 3 || legacyRes.Boxes != 1 {
		t.Fatalf("legacy build result counts wrong: %+v", legacyRes)
	}
	var shPkg CityPackage
	if err := ReadJSON(filepath.Join(root, "dist/cities/shanghai.json"), &shPkg); err != nil {
		t.Fatal(err)
	}
	if shPkg.StoreCount != 3 || shPkg.ObservationCount != 3 || len(shPkg.Stores) != 3 || len(shPkg.Observations) != 3 {
		t.Fatalf("legacy shanghai package counts wrong: %+v", shPkg)
	}
	var overview Overview
	if err := ReadJSON(filepath.Join(root, "review/data/overview.json"), &overview); err != nil {
		t.Fatal(err)
	}
	if overview.Counts.Stores != 3 || overview.Counts.Observations != 3 || overview.PendingStoreCount != 3 {
		t.Fatalf("legacy overview counts wrong: %+v", overview)
	}
	legacyVersion := legacy.Version

	// Web build: visible stores across cities are shanghai 3 + beijing 1 + shenzhen 1 = 5;
	// visible observations shanghai 3 + beijing 1 = 4; hidden records excluded.
	webRes, err := BuildWeb(root, now)
	if err != nil {
		t.Fatal(err)
	}
	var web Manifest
	if err := ReadJSON(filepath.Join(root, "dist-web/manifest.json"), &web); err != nil {
		t.Fatal(err)
	}
	if web.Counts.Cities != 3 || web.Counts.Stores != 5 || web.Counts.VisibleStores != 5 ||
		web.Counts.Observations != 4 || web.Counts.Boxes != 2 {
		t.Fatalf("web manifest must count only public records: %+v", web.Counts)
	}
	if webRes.VisibleStores != 5 || webRes.Observations != 4 || webRes.Boxes != 2 {
		t.Fatalf("web build result counts wrong: %+v", webRes)
	}

	// Mutating hidden-only records must not change either public manifest version.
	hiddenObsPath := filepath.Join(root, "data/observations/obs-sh-002.json")
	var hiddenObs Observation
	if err := ReadJSON(hiddenObsPath, &hiddenObs); err != nil {
		t.Fatal(err)
	}
	hiddenObs.Notes = "隐藏记录仅内部变更"
	if err := WriteJSON(hiddenObsPath, hiddenObs); err != nil {
		t.Fatal(err)
	}
	hiddenStorePath := filepath.Join(root, "data/stores/store-sh-004.json")
	var hiddenStore Store
	if err := ReadJSON(hiddenStorePath, &hiddenStore); err != nil {
		t.Fatal(err)
	}
	hiddenStore.Notes = "隐藏门店内部变更"
	if err := WriteJSON(hiddenStorePath, hiddenStore); err != nil {
		t.Fatal(err)
	}
	if _, err := BuildAll(root, now); err != nil {
		t.Fatal(err)
	}
	var legacyAfterHidden Manifest
	if err := ReadJSON(filepath.Join(root, "dist/manifest.json"), &legacyAfterHidden); err != nil {
		t.Fatal(err)
	}
	if legacyAfterHidden.Version != legacyVersion {
		t.Fatalf("legacy version must ignore hidden-only changes: %s != %s", legacyAfterHidden.Version, legacyVersion)
	}
	if _, err := BuildWeb(root, now); err != nil {
		t.Fatal(err)
	}
	var webAfterHidden Manifest
	if err := ReadJSON(filepath.Join(root, "dist-web/manifest.json"), &webAfterHidden); err != nil {
		t.Fatal(err)
	}
	if webAfterHidden.Version != web.Version {
		t.Fatalf("web version must ignore hidden-only changes: %s != %s", webAfterHidden.Version, web.Version)
	}

	// Adding a visible store + observation must increment both public manifests.
	writeFixtureJSON(t, root, "data/stores/store-sh-007.json", Store{
		ID: "store-sh-007", Name: "上海新增可见店", City: "shanghai", CityName: "上海",
		Mall: "上海商场", Floor: "1F", Address: "上海市测试路 7 号",
		Latitude: 31.2304, Longitude: 121.4737, CoordinateSystem: "GCJ-02",
		CoordinatePrecision: "mall", Status: "open", ArknightsLevel: "some",
		ProductTypes: []string{"pass"}, Verification: "reviewed",
		LastVerifiedAt: "2026-12-28", UpdatedAt: "2026-12-28T00:00:00Z",
		Sources: []Source{
			{Type: "web_note", Title: "公开来源", URL: "https://example.com/store-sh-007", AccessedAt: "2026-12-28"},
		},
	})
	writeFixtureJSON(t, root, "data/observations/obs-sh-007.json", Observation{
		ID: "obs-sh-007", StoreID: "store-sh-007", BoxIDs: []string{"box-pass-52"},
		ProductTypes: []string{"pass"}, ObservedAt: "2026-12-28", SourceType: "web_note",
		SourceTitle: "新增可见目击", SourceURL: "https://example.com/obs-sh-007", Verification: "reviewed",
		UpdatedAt: "2026-12-28T00:00:00Z",
	})
	if _, err := BuildAll(root, now); err != nil {
		t.Fatal(err)
	}
	var legacyAfterVisible Manifest
	if err := ReadJSON(filepath.Join(root, "dist/manifest.json"), &legacyAfterVisible); err != nil {
		t.Fatal(err)
	}
	if legacyAfterVisible.Counts.Stores != 4 || legacyAfterVisible.Counts.VisibleStores != 4 || legacyAfterVisible.Counts.Observations != 4 {
		t.Fatalf("legacy counts must increment for visible record: %+v", legacyAfterVisible.Counts)
	}
	if legacyAfterVisible.Version == legacyVersion {
		t.Fatalf("legacy version must change when public records change")
	}
	if _, err := BuildWeb(root, now); err != nil {
		t.Fatal(err)
	}
	var webAfterVisible Manifest
	if err := ReadJSON(filepath.Join(root, "dist-web/manifest.json"), &webAfterVisible); err != nil {
		t.Fatal(err)
	}
	if webAfterVisible.Counts.Stores != 6 || webAfterVisible.Counts.VisibleStores != 6 || webAfterVisible.Counts.Observations != 5 {
		t.Fatalf("web counts must increment for visible record: %+v", webAfterVisible.Counts)
	}
	if webAfterVisible.Version == web.Version {
		t.Fatalf("web version must change when public records change")
	}
}
