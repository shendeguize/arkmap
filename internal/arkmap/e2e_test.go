package arkmap

import (
	"strings"
	"testing"
	"time"
)

func TestRunE2E(t *testing.T) {
	steps, err := RunE2E(FindRoot())
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) < 6 {
		t.Fatalf("unexpected e2e steps: %v", steps)
	}
	if !strings.Contains(strings.Join(steps, "\n"), "apply-issue") {
		t.Fatalf("missing apply step: %v", steps)
	}
}

func TestHelpers(t *testing.T) {
	if got := FreshnessFor("2026-12-26", timeMust("2026-12-26T12:00:00Z")); got != "recent" {
		t.Fatalf("freshness recent: %s", got)
	}
	if got := FreshnessFor("2026-12-20", timeMust("2026-12-26T12:00:00Z")); got != "recent-intel" {
		t.Fatalf("freshness recent-intel: %s", got)
	}
	if got := FreshnessFor("2026-12-10", timeMust("2026-12-26T12:00:00Z")); got != "confirm-before-visit" {
		t.Fatalf("freshness confirm: %s", got)
	}
	if got := FreshnessFor("2026-01-01", timeMust("2026-12-26T12:00:00Z")); got != "historical" {
		t.Fatalf("freshness historical: %s", got)
	}
	if d := HaversineKM(31.2304, 121.4737, 31.2304, 121.4737); d > 0.0001 {
		t.Fatalf("distance should be zero: %v", d)
	}
	if got := NextID("store-sh-", []string{"store-sh-001", "store-sh-050"}); got != "store-sh-051" {
		t.Fatalf("next id: %s", got)
	}
	if NormalizeText("百联ZX（创趣场）") == NormalizeText("三月兽") {
		t.Fatalf("normalize text collision")
	}
}

func timeMust(s string) (t time.Time) {
	parsed, err := time.Parse(time.RFC3339, s)
	if err != nil {
		panic(err)
	}
	return parsed
}
