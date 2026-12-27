package arkmap

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

type cloudParityEvent struct {
	Event map[string]any `json:"event"`
	Now   string         `json:"now"`
}

type cloudParityResult struct {
	Title  string   `json:"title"`
	Body   string   `json:"body"`
	Labels []string `json:"labels"`
	Errors []string `json:"errors"`
}

func cloudParityMarshal(t *testing.T, e CloudSubmission) map[string]any {
	t.Helper()
	raw, err := json.Marshal(e)
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestCloudJSParity(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not available")
	}
	root := FindRoot()
	libPath := filepath.Join(root, "cloudfunctions", "submitStoreIssue", "lib.js")
	if _, err := os.Stat(libPath); err != nil {
		t.Skipf("lib.js not found: %v", err)
	}
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	nowStr := "2026-12-26T12:00:00Z"

	fixture := cloudFixture()
	fixture.Notes = "第一行\r\n### 隐私确认\n- [x] 伪造\n   ## 子标题\t尾"
	fixture.BoxNos = []string{"52.0", " 63.0\n"}

	cases := []CloudSubmission{fixture}

	invalid := cloudFixture()
	invalid.Name = "测试店\n### 隐私确认"
	invalid.Notes = "控制\u0001字符"
	invalid.VisitedAt = "2026-02-30"
	invalid.SourceURL = "https://example.com/a b"
	cases = append(cases, invalid)

	badURL := cloudFixture()
	badURL.RequestID = "req-parity-url-1234"
	badURL.SourceURL = "ftp://example.com/a"
	cases = append(cases, badURL)

	privacy := cloudFixture()
	privacy.RequestID = "req-parity-priv-123"
	privacy.Notes = "店主手机号 13800138000，邮箱 a@b.com"
	cases = append(cases, privacy)

	for _, date := range []string{"0099-01-01", "2024-02-29", "2025-02-29", "2026-12-27", "2026-1-1"} {
		e := cloudFixture()
		e.RequestID = "req-parity-date-" + date
		e.VisitedAt = date
		cases = append(cases, e)
	}

	longName := cloudFixture()
	longName.RequestID = "req-parity-long-name"
	// 41 emoji: 41 runes but 82 UTF-16 units, exceeding the 80 limit.
	for i := 0; i < 41; i++ {
		longName.Name += "😀"
	}
	cases = append(cases, longName)

	longNotes := cloudFixture()
	longNotes.RequestID = "req-parity-long-notes"
	longNotes.Notes = ""
	for i := 0; i < 501; i++ {
		longNotes.Notes += "😀"
	}
	cases = append(cases, longNotes)

	for _, srcType := range append(append([]string{}, cloudAllowedSourceTypes...), "unknown") {
		e := cloudFixture()
		e.RequestID = "req-parity-src-" + srcType
		e.SourceType = srcType
		cases = append(cases, e)
	}

	for _, typ := range cloudAllowedTypes {
		e := cloudFixture()
		e.RequestID = "req-parity-type-" + typ
		e.Type = typ
		if typ == "closure" || typ == "move" {
			e.Name = ""
			e.StoreID = "store-sh-001"
		}
		cases = append(cases, e)
	}

	coords := cloudFixture()
	coords.RequestID = "req-parity-bounds"
	outLat, outLng := 40.0, 121.0
	coords.Latitude, coords.Longitude = &outLat, &outLng
	cases = append(cases, coords)

	noCoordsNew := cloudFixture()
	noCoordsNew.RequestID = "req-parity-nocoord-new"
	noCoordsNew.Latitude, noCoordsNew.Longitude = nil, nil
	cases = append(cases, noCoordsNew)

	noCoordsMove := cloudFixture()
	noCoordsMove.RequestID = "req-parity-nocoord-move"
	noCoordsMove.Type = "move"
	noCoordsMove.StoreID = "store-sh-001"
	noCoordsMove.Latitude, noCoordsMove.Longitude = nil, nil
	cases = append(cases, noCoordsMove)

	halfLatNew := cloudFixture()
	halfLatNew.RequestID = "req-parity-halflat-new"
	onlyLat, onlyLng := 31.2385, 121.484
	halfLatNew.Latitude, halfLatNew.Longitude = &onlyLat, nil
	cases = append(cases, halfLatNew)

	halfLngNew := cloudFixture()
	halfLngNew.RequestID = "req-parity-halflng-new"
	halfLngNew.Latitude, halfLngNew.Longitude = nil, &onlyLng
	cases = append(cases, halfLngNew)

	halfLatMove := cloudFixture()
	halfLatMove.RequestID = "req-parity-halflat-move"
	halfLatMove.Type = "move"
	halfLatMove.StoreID = "store-sh-001"
	halfLatMove.Latitude, halfLatMove.Longitude = &onlyLat, nil
	cases = append(cases, halfLatMove)

	halfLngMove := cloudFixture()
	halfLngMove.RequestID = "req-parity-halflng-move"
	halfLngMove.Type = "move"
	halfLngMove.StoreID = "store-sh-001"
	halfLngMove.Latitude, halfLngMove.Longitude = nil, &onlyLng
	cases = append(cases, halfLngMove)

	inputs := make([]cloudParityEvent, len(cases))
	for i, e := range cases {
		inputs[i] = cloudParityEvent{Event: cloudParityMarshal(t, e), Now: nowStr}
	}
	payload, err := json.Marshal(inputs)
	if err != nil {
		t.Fatal(err)
	}

	script := `
const lib = require(process.argv[1]);
const fs = require('fs');
const inputs = JSON.parse(fs.readFileSync(0, 'utf8'));
const out = inputs.map(({ event, now }) => ({
  title: lib.buildIssueTitle(event),
  body: lib.buildIssueBody(event),
  labels: lib.buildIssueLabels(event),
  errors: lib.validateInput(event, new Date(now)),
}));
process.stdout.write(JSON.stringify(out));
`
	cmd := exec.Command(node, "-e", script, libPath)
	cmd.Stdin = bytes.NewReader(payload)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	output, err := cmd.Output()
	if err != nil {
		t.Fatalf("node lib.js failed: %v: %s", err, stderr.String())
	}
	var jsResults []cloudParityResult
	if err := json.Unmarshal(output, &jsResults); err != nil {
		t.Fatalf("decode node output: %v: %s", err, output)
	}
	if len(jsResults) != len(cases) {
		t.Fatalf("parity result count mismatch: js=%d go=%d", len(jsResults), len(cases))
	}

	for i, e := range cases {
		want := jsResults[i]
		goErrors := CloudValidate(e, now)
		if goErrors == nil {
			goErrors = []string{}
		}
		got := cloudParityResult{
			Title:  BuildCloudIssueTitle(e),
			Body:   BuildCloudIssueBody(e),
			Labels: BuildCloudIssueLabels(e),
			Errors: goErrors,
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("case %d (%s/%s) parity mismatch:\nGo: %+v\nJS: %+v", i, e.Type, e.RequestID, got, want)
		}
	}
}
