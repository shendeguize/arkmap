package arkmap

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

type recordingRoundTripper struct {
	calls []string
}

func (rt *recordingRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	rt.calls = append(rt.calls, req.URL.String())
	return &http.Response{
		StatusCode: 200,
		Body:       http.NoBody,
		Header:     make(http.Header),
		Request:    req,
	}, nil
}

func TestIsManualReviewURL(t *testing.T) {
	restricted := []string{
		"https://www.xiaohongshu.com/explore/65a1b2c3d4e5f6a7b8c9d0e1",
		"https://xiaohongshu.com/explore/65a1b2c3d4e5f6a7b8c9d0e1",
		"https://xhslink.com/a/abc",
		"https://mp.weixin.qq.com/s/AbCdEfGh1234567890",
		"https://mp.weixin.qq.com/s?__biz=MzA",
		"https://weixin.qq.com/x",
	}
	for _, u := range restricted {
		if !isManualReviewURL(u) {
			t.Fatalf("expected manual review: %s", u)
		}
	}
	normal := []string{
		"https://www.thepaper.cn/newsDetail_forward_1",
		"https://www.xiaohongshu.com.evil.example/a",
		"https://example.com/weixin.qq.com",
		"not a url",
	}
	for _, u := range normal {
		if isManualReviewURL(u) {
			t.Fatalf("unexpected manual review: %s", u)
		}
	}
}

func TestCheckLinksSkipsManualReviewHostsWithoutRequests(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "data", "stores"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "data", "observations"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "data", "catalog", "boxes"), 0o755); err != nil {
		t.Fatal(err)
	}
	store := Store{
		ID: "store-sh-001",
		Sources: []Source{
			{URL: "https://www.xiaohongshu.com/explore/65a1b2c3d4e5f6a7b8c9d0e1"},
			{URL: "https://mp.weixin.qq.com/s/AbCdEfGh1234567890"},
			{URL: "https://www.thepaper.cn/newsDetail_forward_1"},
		},
	}
	if err := WriteJSON(filepath.Join(root, "data", "stores", "store-sh-001.json"), store); err != nil {
		t.Fatal(err)
	}
	rt := &recordingRoundTripper{}
	client := &http.Client{Transport: rt, Timeout: time.Second}
	report, err := checkLinksWithClient(root, false, time.Second, time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC), client)
	if err != nil {
		t.Fatal(err)
	}
	if len(rt.calls) != 1 || rt.calls[0] != "https://www.thepaper.cn/newsDetail_forward_1" {
		t.Fatalf("unexpected requests: %v", rt.calls)
	}
	if report.Total != 3 || report.OK != 1 {
		t.Fatalf("unexpected counts: %+v", report)
	}
	if len(report.ManualReview) != 2 {
		t.Fatalf("expected 2 manual review entries, got %+v", report.ManualReview)
	}
	for _, r := range report.ManualReview {
		if r.OK || r.Blocked || r.Status != nil || r.Error != "manual_review_required" {
			t.Fatalf("unexpected manual review result: %+v", r)
		}
	}
	if len(report.Unreachable) != 0 || len(report.Blocked) != 0 {
		t.Fatalf("manual review must not leak into blocked/unreachable: %+v", report)
	}
}
