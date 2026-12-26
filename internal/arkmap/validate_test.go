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
	if len(data.Stores) < 50 || visible < 30 || len(data.Observations) < 16 || len(data.Boxes) < 7 {
		t.Fatalf("baseline dataset regressed: stores=%d visible=%d obs=%d boxes=%d", len(data.Stores), visible, len(data.Observations), len(data.Boxes))
	}
	var manifest Manifest
	if err := ReadJSON(root+"/data/manifest/manifest.json", &manifest); err != nil {
		t.Fatal(err)
	}
	if errs, err := ValidateManifest(root, manifest); err != nil || len(errs) > 0 {
		t.Fatalf("manifest validation failed: %v %v", errs, err)
	}
	if manifest.Counts.Stores != len(data.Stores) || manifest.Counts.Observations != len(data.Observations) || manifest.Counts.Boxes != len(data.Boxes) {
		t.Fatalf("manifest counts out of sync: %+v", manifest.Counts)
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
