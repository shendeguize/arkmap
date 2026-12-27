package arkmap

import (
	"strings"
	"testing"
	"time"
)

func cloudFixture() CloudSubmission {
	lat, lng := 31.2385, 121.484
	return CloudSubmission{
		Submission: Submission{
			Type: "new-store", City: "shanghai", Name: "Go 云函数测试谷店",
			Mall: "测试商场", Floor: "2F", Address: "上海市黄浦区测试路 1 号",
			Latitude: &lat, Longitude: &lng, CoordinatePrecision: "mall",
			ArknightsLevel: "some", ProductTypes: []string{"pass", "official_goods"},
			BoxNos: []string{"52.0"}, VisitedAt: "2026-12-20",
			SourceURL: "https://example.com/go-cloud", SourceType: "web_note",
			Notes: "Go 云函数测试", PrivacyAck: true,
		},
		RequestID: "req-go-12345678",
	}
}

func TestCloudSubmitAndContract(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	svc := NewCloudService()
	svc.Now = func() time.Time { return now }
	res := svc.Submit(cloudFixture(), "go-openid")
	if !res.OK || res.IssueNumber != 1001 {
		t.Fatalf("unexpected cloud result: %+v", res)
	}
	issue := GitHubIssue{
		Number: res.IssueNumber, Title: BuildCloudIssueTitle(cloudFixture()),
		Body:    BuildCloudIssueBody(cloudFixture()),
		Labels:  labelDefsToGitHubLabels(BuildCloudIssueLabels(cloudFixture())),
		HTMLURL: res.IssueURL, User: GitHubUser{Login: "tester"}, CreatedAt: "2026-12-26T10:00:00Z",
	}
	sub, _, _, _ := IssueToSubmission(issue)
	if sub.Type != "new-store" || sub.Name != "Go 云函数测试谷店" || sub.SourceType != "web_note" || !sub.PrivacyAck {
		t.Fatalf("cloud body contract mismatch: %+v", sub)
	}
	validation, err := ValidateSubmission(root, data, sub, now)
	if err != nil || !validation.Valid {
		t.Fatalf("cloud submission should validate: %v %v", validation.Errors, err)
	}
	if !containsString(issue.LabelNames(), "source/miniprogram") {
		t.Fatalf("missing source/miniprogram label")
	}
}

func TestCloudIdempotencyAndRateLimit(t *testing.T) {
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	svc := NewCloudService()
	svc.Now = func() time.Time { return now }
	first := svc.Submit(cloudFixture(), "openid-1")
	second := svc.Submit(cloudFixture(), "openid-1")
	if !first.OK || !second.OK || !second.Duplicate {
		t.Fatalf("idempotency failed: %+v %+v", first, second)
	}
	for i := 0; i < 4; i++ {
		e := cloudFixture()
		e.RequestID = "req-go-limit-" + string(rune('a'+i)) + "xxxx"
		if r := svc.Submit(e, "openid-1"); !r.OK {
			t.Fatalf("submission %d should pass: %+v", i, r)
		}
	}
	sixth := cloudFixture()
	sixth.RequestID = "req-go-limit-six-xxxx"
	if r := svc.Submit(sixth, "openid-1"); r.OK || r.Code != "RATE_LIMITED" {
		t.Fatalf("expected rate limit, got %+v", r)
	}
}

func TestCloudPrivacyAndContentCheck(t *testing.T) {
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	svc := NewCloudService()
	svc.Now = func() time.Time { return now }
	e := cloudFixture()
	e.Notes = "手机号 13800138000"
	if r := svc.Submit(e, "openid-2"); r.OK || r.Code != "VALIDATION_FAILED" {
		t.Fatalf("expected privacy rejection, got %+v", r)
	}
	svc.ContentCheck = func(text string) error { return errString("内容安全检测未通过") }
	e = cloudFixture()
	e.RequestID = "req-go-content-xxxx"
	if r := svc.Submit(e, "openid-3"); r.OK || !strings.Contains(r.Message, "内容安全") {
		t.Fatalf("expected content rejection, got %+v", r)
	}
}

func TestCloudNoCoordinateEntryKeepsPublishContract(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)

	for _, typ := range []string{"new-store", "move"} {
		e := cloudFixture()
		e.RequestID = "req-go-nocoord-" + typ
		e.Type = typ
		e.Latitude, e.Longitude = nil, nil
		if typ == "move" {
			e.Name = ""
			e.StoreID = "store-sh-001"
		}
		if errs := CloudValidate(e, now); len(errs) != 0 {
			t.Fatalf("%s without coordinates should pass entry validation: %v", typ, errs)
		}
		body := BuildCloudIssueBody(e)
		if strings.Contains(body, "### 纬度") || strings.Contains(body, "### 经度") ||
			strings.Contains(body, "### 新纬度") || strings.Contains(body, "### 新经度") {
			t.Fatalf("%s without coordinates must not emit coordinate headings: %s", typ, body)
		}
		issue := GitHubIssue{
			Number: 2001, Title: BuildCloudIssueTitle(e), Body: body,
			HTMLURL: "https://github.com/shendeguize/arkmap/issues/2001",
			User:    GitHubUser{Login: "tester"}, CreatedAt: "2026-12-26T10:00:00Z",
		}
		sub, _, _, _ := IssueToSubmission(issue)
		if sub.Latitude != nil || sub.Longitude != nil {
			t.Fatalf("%s without coordinates should parse without coordinates: %+v", typ, sub)
		}
		validation, err := ValidateSubmission(root, data, sub, now)
		if err != nil {
			t.Fatal(err)
		}
		if validation.Valid {
			t.Fatalf("%s without coordinates must not pass publish validation", typ)
		}
		if !strings.Contains(strings.Join(validation.Errors, "\n"), "latitude") ||
			!strings.Contains(strings.Join(validation.Errors, "\n"), "longitude") {
			t.Fatalf("%s publish validation must require latitude/longitude: %v", typ, validation.Errors)
		}
	}

	lat := 31.2385
	for _, typ := range []string{"new-store", "move"} {
		for _, half := range []*float64{&lat, nil} {
			e := cloudFixture()
			e.RequestID = "req-go-half-" + typ
			e.Type = typ
			if typ == "move" {
				e.Name = ""
				e.StoreID = "store-sh-001"
			}
			if half != nil {
				e.Latitude, e.Longitude = &lat, nil
			} else {
				lng := 121.484
				e.Latitude, e.Longitude = nil, &lng
			}
			errs := CloudValidate(e, now)
			if !containsString(errs, "经纬度必须成对填写") {
				t.Fatalf("%s half coordinate pair should be rejected, got %v", typ, errs)
			}
		}
	}
}

type errString string

func (e errString) Error() string { return string(e) }
