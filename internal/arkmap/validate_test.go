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
	if res.Stats["stores"] != 50 || res.Stats["visible_stores"] != 30 || res.Stats["observations"] != 16 || res.Stats["boxes"] != 7 {
		t.Fatalf("unexpected stats: %+v", res.Stats)
	}
	manifestBytes, err := ReadJSONAny(root + "/data/manifest/manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	var manifest Manifest
	if err := ReadJSON(root+"/data/manifest/manifest.json", &manifest); err != nil {
		t.Fatal(err)
	}
	if errs, err := ValidateManifest(root, manifest); err != nil || len(errs) > 0 {
		t.Fatalf("manifest validation failed: %v %v", errs, err)
	}
	_ = manifestBytes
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
