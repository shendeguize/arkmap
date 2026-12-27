package arkmap

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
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

	validCoords := cloudFixture()
	validCoords.RequestID = "req-parity-valid-coords"
	edgeLat, edgeLng := 30.6, 122.2
	validCoords.Latitude, validCoords.Longitude = &edgeLat, &edgeLng
	cases = append(cases, validCoords)

	privacyURL := cloudFixture()
	privacyURL.RequestID = "req-parity-priv-url"
	privacyURL.SourceURL = "https://user:pass@example.com/note"
	cases = append(cases, privacyURL)

	openidURL := cloudFixture()
	openidURL.RequestID = "req-parity-priv-openid"
	openidURL.SourceURL = "https://example.com/oABCDEFGHIJKLMNOPQRSTUVWXYZ12"
	cases = append(cases, openidURL)

	guideURL := cloudFixture()
	guideURL.RequestID = "req-parity-openid-guide"
	guideURL.SourceURL = "https://example.com/openid-guide"
	cases = append(cases, guideURL)

	privacyBox := cloudFixture()
	privacyBox.RequestID = "req-parity-priv-box"
	privacyBox.BoxNos = []string{"wxid_abc123"}
	cases = append(cases, privacyBox)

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

func TestCloudPrivacyDateCrossLanguage(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not available")
	}
	root := FindRoot()
	libPath := filepath.Join(root, "cloudfunctions", "submitStoreIssue", "lib.js")
	ioPath := filepath.Join(root, "scripts", "lib", "io.mjs")
	for _, p := range []string{libPath, ioPath} {
		if _, err := os.Stat(p); err != nil {
			t.Skipf("%s not found: %v", p, err)
		}
	}

	times := []string{
		"2026-12-27T15:59:59Z",
		"2026-12-27T16:00:00Z",
		"2026-12-26T16:30:00Z",
		"2026-12-31T15:59:59Z",
		"2026-12-31T16:00:00Z",
	}
	texts := []string{
		"店主手机号 13800138000",
		"电话 138-1234-5678",
		"身份证 11010519491231002X",
		"用户 openid: abc123456789",
		"wxid_abc123",
		"oABCDEFGHIJKLMNOPQRSTUVWXYZ12",
		"o12345678901234567890123456",
		"https://example.com/openid-guide",
		"openid-guide",
		"https://user:pass@example.com/note",
		"https://user@example.com/note",
		"联系 a@b.com",
		"普通说明",
		"见 https://example.com/openid-guide?openid=abc123456789",
	}

	payload, err := json.Marshal(map[string]any{"times": times, "texts": texts})
	if err != nil {
		t.Fatal(err)
	}
	script := `
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const lib = require(process.argv[1]);
const io = await import(process.argv[2]);
const inputs = JSON.parse(fs.readFileSync(0, 'utf8'));
process.stdout.write(JSON.stringify({
  dates: inputs.times.map((t) => lib.todayString(new Date(t))),
  privacy: inputs.texts.map((text) => io.privacyFindings(text).map((f) => f.type)),
}));
`
	cmd := exec.Command(node, "--input-type=module", "-e", script, libPath, ioPath)
	cmd.Stdin = bytes.NewReader(payload)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	output, err := cmd.Output()
	if err != nil {
		t.Fatalf("node cross-language check failed: %v: %s", err, stderr.String())
	}
	var jsResult struct {
		Dates   []string   `json:"dates"`
		Privacy [][]string `json:"privacy"`
	}
	if err := json.Unmarshal(output, &jsResult); err != nil {
		t.Fatalf("decode node output: %v: %s", err, output)
	}
	if len(jsResult.Dates) != len(times) || len(jsResult.Privacy) != len(texts) {
		t.Fatalf("unexpected node output: %s", output)
	}
	for i, ts := range times {
		parsed, err := time.Parse(time.RFC3339, ts)
		if err != nil {
			t.Fatal(err)
		}
		if got := TodayString(parsed); got != jsResult.Dates[i] {
			t.Fatalf("today mismatch for %s: Go=%s JS=%s", ts, got, jsResult.Dates[i])
		}
	}
	for i, text := range texts {
		types := make([]string, 0)
		for _, f := range PrivacyFindings(text) {
			types = append(types, f.Type)
		}
		if !reflect.DeepEqual(types, jsResult.Privacy[i]) {
			t.Fatalf("privacy mismatch for %q: Go=%v JS=%v", text, types, jsResult.Privacy[i])
		}
	}
}

func TestValidateSubmissionBoxNoPrivacy(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 27, 16, 30, 0, 0, time.UTC)
	lat, lng := 31.2385, 121.484
	base := func() Submission {
		return Submission{
			Type: "new-store", City: "shanghai", Name: "测试谷店", Mall: "测试商场",
			Floor: "2F", Address: "上海市黄浦区测试路 1 号", Latitude: &lat, Longitude: &lng,
			CoordinatePrecision: "mall", ArknightsLevel: "some", ProductTypes: []string{"official_goods"},
			BoxNos: []string{"52.0"}, VisitedAt: "2026-12-20", SourceURL: "https://example.com/note",
			SourceType: "web_note", Notes: "普通说明", PrivacyAck: true,
		}
	}
	ok := base()
	res, err := ValidateSubmission(root, data, ok, now)
	if err != nil || !res.Valid {
		t.Fatalf("legal box 52.0 should pass: %v %v", res.Errors, err)
	}
	for _, bad := range []string{"wxid_abc123", "13800138000", "oABCDEFGHIJKLMNOPQRSTUVWXYZ12", "a@b.com"} {
		sub := base()
		sub.BoxNos = []string{"52.0", bad}
		res, err := ValidateSubmission(root, data, sub, now)
		if err != nil {
			t.Fatal(err)
		}
		found := false
		for _, e := range res.Errors {
			if strings.Contains(e, "疑似隐私内容") && strings.Contains(e, "box_nos") {
				found = true
			}
		}
		if !found || res.Valid {
			t.Fatalf("box_nos privacy not rejected for %q: %v", bad, res.Errors)
		}
	}
	guide := base()
	guide.BoxNos = []string{"52.0", "openid-guide"}
	res, err = ValidateSubmission(root, data, guide, now)
	if err != nil || !res.Valid {
		t.Fatalf("openid-guide should not be flagged: %v %v", res.Errors, err)
	}
}
