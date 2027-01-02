package arkmap

import (
	"testing"
	"time"
)

func TestValidateRepoData(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	res, err := ValidateData(root, data, time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Errors) > 0 {
		t.Fatalf("unexpected validation errors: %v", res.Errors)
	}
	visible := 0
	community := 0
	for _, s := range data.Stores {
		if VisibleVerifications[s.Verification] {
			visible++
		}
		if s.Verification == "community-reported" {
			community++
		}
	}
	if res.Stats["stores"] != len(data.Stores) || res.Stats["visible_stores"] != visible ||
		res.Stats["community_reported"] != community || res.Stats["observations"] != len(data.Observations) ||
		res.Stats["boxes"] != len(data.Boxes) {
		t.Fatalf("unexpected stats: %+v", res.Stats)
	}
	legacy := filterLegacyShanghaiData(data)
	if len(legacy.Stores) < 50 || visible < 30 || len(legacy.Observations) < 16 || len(legacy.Boxes) < 7 {
		t.Fatalf("baseline dataset regressed: stores=%d visible=%d obs=%d boxes=%d", len(legacy.Stores), visible, len(legacy.Observations), len(legacy.Boxes))
	}
	legacyVisibleIDs := map[string]bool{}
	legacyVisibleStores := 0
	for _, s := range legacy.Stores {
		if VisibleVerifications[s.Verification] && s.Status != "closed" {
			legacyVisibleIDs[s.ID] = true
			legacyVisibleStores++
		}
	}
	legacyVisibleObs := 0
	for _, o := range legacy.Observations {
		if legacyVisibleIDs[o.StoreID] {
			legacyVisibleObs++
		}
	}
	if legacyVisibleStores >= len(legacy.Stores) || legacyVisibleObs >= len(legacy.Observations) {
		t.Fatalf("baseline dataset must keep hidden Shanghai records to cover public-only counts: stores=%d/%d obs=%d/%d",
			legacyVisibleStores, len(legacy.Stores), legacyVisibleObs, len(legacy.Observations))
	}
	var manifest Manifest
	if err := ReadJSON(root+"/data/manifest/manifest.json", &manifest); err != nil {
		t.Fatal(err)
	}
	if errs, err := ValidateManifest(root, manifest); err != nil || len(errs) > 0 {
		t.Fatalf("manifest validation failed: %v %v", errs, err)
	}
	if manifest.Counts.Stores != legacyVisibleStores || manifest.Counts.VisibleStores != legacyVisibleStores ||
		manifest.Counts.Observations != legacyVisibleObs || manifest.Counts.Boxes != len(legacy.Boxes) || manifest.Counts.Cities != 1 {
		t.Fatalf("manifest counts must count only public Shanghai records: %+v (visible stores=%d obs=%d boxes=%d)",
			manifest.Counts, legacyVisibleStores, legacyVisibleObs, len(legacy.Boxes))
	}
	if manifest.Cities["shanghai"].StoreCount != legacyVisibleStores {
		t.Fatalf("manifest shanghai store_count out of sync: %d != %d", manifest.Cities["shanghai"].StoreCount, legacyVisibleStores)
	}
	if _, ok := manifest.Cities["shanghai"]; !ok || len(manifest.Cities) != 1 {
		t.Fatalf("manifest must contain only shanghai: %+v", manifest.Cities)
	}
	if manifest.Catalog.BoxCount != len(legacy.Boxes) {
		t.Fatalf("manifest catalog count out of sync: %d != %d", manifest.Catalog.BoxCount, len(legacy.Boxes))
	}
}

func TestRejectOutOfBoundsCoordinates(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	data.Stores = append(data.Stores, Store{
		ID: "store-sh-999", Name: "越界测试", City: "shanghai", CityName: "上海",
		Mall: "测试", Floor: "1F", Address: "测试地址", Latitude: 39.9, Longitude: 116.4,
		CoordinateSystem: "GCJ-02", CoordinatePrecision: "mall", Status: "open",
		ArknightsLevel: "some", ProductTypes: []string{"official_goods"}, Verification: "corroborated",
		LastVerifiedAt: "2026-12-20", UpdatedAt: "2026-12-26T00:00:00Z",
		Sources: []Source{
			{Type: "web_note", Title: "a", URL: "https://example.com/a", AccessedAt: "2026-12-20"},
			{Type: "web_note", Title: "b", URL: "https://example.com/b", AccessedAt: "2026-12-20"},
		},
	})
	res, err := ValidateData(root, data, time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, e := range res.Errors {
		if len(e) > 0 && (contains(e, "不在") || contains(e, "坐标")) {
			found = true
		}
	}
	if !found {
		t.Fatalf("expected bounds error, got %v", res.Errors)
	}
}

func contains(s, sub string) bool {
	return len(s) >= len(sub) && (func() bool {
		for i := 0; i+len(sub) <= len(s); i++ {
			if s[i:i+len(sub)] == sub {
				return true
			}
		}
		return false
	})()
}
