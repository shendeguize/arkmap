package arkmap

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestOverviewCountsAndFreshnessContract(t *testing.T) {
	root := nationalFixtureRoot(t)
	now := time.Date(2026, 12, 28, 4, 0, 0, 0, time.UTC)

	// Spread observations across every freshness bucket, including observations
	// linked to hidden (community-reported / closed / disputed) Shanghai stores.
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
	// Visible SH store sh-001: recent (1 day old).
	var o Observation
	if err := ReadJSON(filepath.Join(root, "data/observations/obs-sh-001.json"), &o); err != nil {
		t.Fatal(err)
	}
	o.ObservedAt = "2026-12-27"
	writeFixtureJSON(t, root, "data/observations/obs-sh-001.json", o)
	// Hidden SH store sh-002 (community-reported): recent-intel (5 days old).
	if err := ReadJSON(filepath.Join(root, "data/observations/obs-sh-002.json"), &o); err != nil {
		t.Fatal(err)
	}
	o.ObservedAt = "2026-12-23"
	writeFixtureJSON(t, root, "data/observations/obs-sh-002.json", o)
	// Hidden SH store sh-003 (closed): confirm-before-visit (15 days old).
	if err := ReadJSON(filepath.Join(root, "data/observations/obs-sh-003.json"), &o); err != nil {
		t.Fatal(err)
	}
	o.ObservedAt = "2026-12-13"
	writeFixtureJSON(t, root, "data/observations/obs-sh-003.json", o)
	// Hidden SH store sh-004 (disputed): historical (60 days old).
	writeFixtureJSON(t, root, "data/observations/obs-sh-004.json", Observation{
		ID: "obs-sh-004", StoreID: "store-sh-004", BoxIDs: []string{"box-pass-52"},
		ProductTypes: []string{"pass"}, ObservedAt: "2026-10-29", SourceType: "web_note",
		SourceTitle: "争议门店目击", SourceURL: "https://example.com/obs-sh-004", Verification: "community-reported",
		UpdatedAt: "2026-12-28T00:00:00Z",
	})
	// Visible SH store sh-001 second observation: historical (45 days old).
	writeFixtureJSON(t, root, "data/observations/obs-sh-005.json", Observation{
		ID: "obs-sh-005", StoreID: "store-sh-001", BoxIDs: []string{"box-pass-52"},
		ProductTypes: []string{"pass"}, ObservedAt: "2026-11-13", SourceType: "web_note",
		SourceTitle: "可见门店旧目击", SourceURL: "https://example.com/obs-sh-005", Verification: "reviewed",
		UpdatedAt: "2026-12-28T00:00:00Z",
	})

	if _, err := BuildAll(root, now); err != nil {
		t.Fatal(err)
	}
	var manifest Manifest
	if err := ReadJSON(filepath.Join(root, "dist/manifest.json"), &manifest); err != nil {
		t.Fatal(err)
	}
	var overview Overview
	if err := ReadJSON(filepath.Join(root, "review/data/overview.json"), &overview); err != nil {
		t.Fatal(err)
	}
	var pending PendingData
	if err := ReadJSON(filepath.Join(root, "review/data/pending.json"), &pending); err != nil {
		t.Fatal(err)
	}

	// Public counts include only visible open stores and their observations.
	if overview.Counts != manifest.Counts {
		t.Fatalf("overview counts must match manifest counts: %+v != %+v", overview.Counts, manifest.Counts)
	}
	if overview.Counts.Stores != 1 || overview.Counts.VisibleStores != 1 || overview.Counts.Observations != 2 || overview.Counts.Boxes != 1 || overview.Counts.Cities != 1 {
		t.Fatalf("overview public counts wrong: %+v", overview.Counts)
	}
	if len(overview.VisibleStores) != 1 || overview.VisibleStores[0].ID != "store-sh-001" {
		t.Fatalf("overview visible_stores must contain only visible store: %+v", overview.VisibleStores)
	}
	// Review console keeps every non-public Shanghai store visible as pending.
	if overview.PendingStoreCount != 3 || pending.Stores == nil || len(pending.Stores) != 3 {
		t.Fatalf("pending store count wrong: overview=%d pending=%d", overview.PendingStoreCount, len(pending.Stores))
	}
	pendingIDs := map[string]bool{}
	for _, s := range pending.Stores {
		pendingIDs[s.ID] = true
	}
	for _, id := range []string{"store-sh-002", "store-sh-003", "store-sh-004"} {
		if !pendingIDs[id] {
			t.Fatalf("pending.json missing hidden store %s: %+v", id, pendingIDs)
		}
	}
	if len(pending.Observations) != 3 {
		t.Fatalf("pending observations must include all hidden-store observations: %+v", pending.Observations)
	}

	// Freshness is the separate review-audit view over every in-scope
	// observation (including hidden-store sightings) and uses snake_case keys.
	raw, err := os.ReadFile(filepath.Join(root, "review/data/overview.json"))
	if err != nil {
		t.Fatal(err)
	}
	var rawOverview map[string]any
	if err := json.Unmarshal(raw, &rawOverview); err != nil {
		t.Fatal(err)
	}
	freshRaw, ok := rawOverview["freshness"].(map[string]any)
	if !ok {
		t.Fatalf("overview freshness must be an object: %v", rawOverview["freshness"])
	}
	for _, key := range []string{"recent", "recent_intel", "confirm_before_visit", "historical"} {
		if _, ok := freshRaw[key]; !ok {
			t.Fatalf("overview freshness missing snake_case key %q: %v", key, freshRaw)
		}
	}
	for _, key := range []string{"recent-intel", "confirm-before-visit"} {
		if _, ok := freshRaw[key]; ok {
			t.Fatalf("overview freshness must not use kebab-case key %q: %v", key, freshRaw)
		}
	}
	// All 7 legacy observations: sh-001 recent, sh-002 recent-intel, sh-003 confirm,
	// sh-004 historical, sh-005 historical, plus bj-001 (out of legacy scope).
	// Legacy scope = 5 Shanghai observations: recent 1, recent_intel 1, confirm 1, historical 2.
	wantFresh := map[string]int{"recent": 1, "recent_intel": 1, "confirm_before_visit": 1, "historical": 2}
	for key, want := range wantFresh {
		if got := overview.Freshness[key]; got != want {
			t.Fatalf("overview freshness[%q] = %d, want %d (%v)", key, got, want, overview.Freshness)
		}
	}
	totalFresh := 0
	for _, v := range overview.Freshness {
		totalFresh += v
	}
	if totalFresh != 5 {
		t.Fatalf("overview freshness must total all legacy observations (5), got %d: %v", totalFresh, overview.Freshness)
	}
	if overview.Version != manifest.Version || pending.Version != manifest.Version {
		t.Fatalf("overview/pending version must share public manifest version: %s / %s / %s",
			overview.Version, pending.Version, manifest.Version)
	}

	// Hidden-only mutation must not change public version or public counts, but
	// review-audit freshness and pending counts must keep reflecting the data.
	beforeVersion := manifest.Version
	beforeFresh := overview.Freshness["confirm_before_visit"]
	p := filepath.Join(root, "data/observations/obs-sh-003.json")
	var hiddenObs Observation
	if err := ReadJSON(p, &hiddenObs); err != nil {
		t.Fatal(err)
	}
	hiddenObs.ObservedAt = "2026-12-27" // confirm-before-visit -> recent
	if err := WriteJSON(p, hiddenObs); err != nil {
		t.Fatal(err)
	}
	if _, err := BuildAll(root, now); err != nil {
		t.Fatal(err)
	}
	if err := ReadJSON(filepath.Join(root, "dist/manifest.json"), &manifest); err != nil {
		t.Fatal(err)
	}
	if err := ReadJSON(filepath.Join(root, "review/data/overview.json"), &overview); err != nil {
		t.Fatal(err)
	}
	if manifest.Version != beforeVersion {
		t.Fatalf("hidden-only mutation must not change public version: %s != %s", manifest.Version, beforeVersion)
	}
	if overview.Version != beforeVersion {
		t.Fatalf("overview version must stay public version: %s != %s", overview.Version, beforeVersion)
	}
	if overview.Freshness["recent"] != 2 || overview.Freshness["confirm_before_visit"] != beforeFresh-1 {
		t.Fatalf("review-audit freshness must reflect hidden observation change: %v", overview.Freshness)
	}
}
