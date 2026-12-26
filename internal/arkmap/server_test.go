package arkmap

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestServerHealthStaticAndSubmit(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "review"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "dist"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "review", "index.html"), []byte("<h1>arkmap</h1>"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "dist", "manifest.json"), []byte(`{"version":"test"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	srv := NewServer(root)
	srv.DryRun = true
	srv.Cloud = NewCloudService()
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	res, err := http.Get(ts.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatalf("healthz status %d", res.StatusCode)
	}
	res, err = http.Get(ts.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatalf("index status %d", res.StatusCode)
	}
	res, err = http.Get(ts.URL + "/dist/manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatalf("dist manifest status %d", res.StatusCode)
	}

	body, _ := json.Marshal(cloudFixture())
	res, err = http.Post(ts.URL+"/api/submit", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var result CloudResult
	if err := json.NewDecoder(res.Body).Decode(&result); err != nil {
		t.Fatal(err)
	}
	if !result.OK || result.IssueNumber == 0 {
		t.Fatalf("unexpected submit result: %+v", result)
	}
	res2, err := http.Post(ts.URL+"/api/submit", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer res2.Body.Close()
	var duplicate CloudResult
	_ = json.NewDecoder(res2.Body).Decode(&duplicate)
	if !duplicate.OK || !duplicate.Duplicate {
		t.Fatalf("expected duplicate result: %+v", duplicate)
	}

	bad, _ := http.Post(ts.URL+"/api/submit", "application/json", strings.NewReader("{bad"))
	bad.Body.Close()
	if bad.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid JSON, got %d", bad.StatusCode)
	}
}
