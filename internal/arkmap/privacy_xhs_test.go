package arkmap

import (
	"strings"
	"testing"
	"time"
)

const xhsPublicNoteURL = "https://www.xiaohongshu.com/explore/6af02e19000000001a02599b"

func findingTypes(findings []PrivacyFinding) map[string]bool {
	out := make(map[string]bool, len(findings))
	for _, f := range findings {
		out[f.Type] = true
	}
	return out
}

func TestIsTrustedXHSNoteID(t *testing.T) {
	trusted := []string{
		"6af02e19000000001a02599b",
		"65a1b2c3000000000b00abcd",
	}
	for _, id := range trusted {
		if !isTrustedXHSNoteID(id) {
			t.Fatalf("expected trusted note ID: %s", id)
		}
	}
	untrusted := []string{
		"6AF02E19000000001A02599B",  // 大写不是规范小写十六进制
		"6af02e19000000001a02599",   // 23 位
		"6af02e19000000001a02599b0", // 25 位
		"191900000001234567890123",  // 纯数字
		"abcdefabcdefabcdefabcdef",  // 纯字母
		"6af02e19000000011a02599b",  // 填充非零
		"4fffff19000000001a02599b",  // 时间早于平台可用范围
		"abcdef19000000001a02599b",  // 时间晚于 int32 上限
		"6af02e19000000001a0259%9b", // 百分号编码
	}
	for _, id := range untrusted {
		if isTrustedXHSNoteID(id) {
			t.Fatalf("expected untrusted note ID: %s", id)
		}
	}
}

func TestPrivacyFindingsAcceptsCanonicalXHSNoteURL(t *testing.T) {
	allowed := []string{
		xhsPublicNoteURL,
		"公开店方公告 " + xhsPublicNoteURL,
		"公开来源：" + xhsPublicNoteURL + "。",
		"详见（" + xhsPublicNoteURL + "）",
		"- 官方公告：" + xhsPublicNoteURL + "\n- 补充说明",
		"[官方公告](" + xhsPublicNoteURL + ")",
		"来源 <" + xhsPublicNoteURL + ">",
		"来源 \"" + xhsPublicNoteURL + "\"",
		"第一条\n" + xhsPublicNoteURL + "\n第二条 " + xhsPublicNoteURL,
	}
	for _, text := range allowed {
		if findings := PrivacyFindings(text); len(findings) > 0 {
			t.Fatalf("canonical XHS URL should not trigger privacy scan: %q -> %+v", text, findings)
		}
	}
}

func TestPrivacyFindingsRejectsNonCanonicalXHSNoteURLVariants(t *testing.T) {
	blocked := []string{
		"http://www.xiaohongshu.com/explore/6af02e19000000001a02599b",
		"https://www.xiaohongshu.com:443/explore/6af02e19000000001a02599b",
		"https://www.xiaohongshu.com:8443/explore/6af02e19000000001a02599b",
		"https://user:pass@www.xiaohongshu.com/explore/6af02e19000000001a02599b",
		"https://www.xiaohongshu.com.evil.example/explore/6af02e19000000001a02599b",
		"https://prefix-www.xiaohongshu.com/explore/6af02e19000000001a02599b",
		"https://xiaohongshu.com/explore/6af02e19000000001a02599b",
		"https://evil.example/https://www.xiaohongshu.com/explore/6af02e19000000001a02599b",
		"xhttps://www.xiaohongshu.com/explore/6af02e19000000001a02599b",
		"见https://www.xiaohongshu.com/explore/6af02e19000000001a02599b",
		"https://www.xiaohongshu.com/explore/6af02e19000000001a02599b/",
		"https://www.xiaohongshu.com/explore/6af02e19000000001a02599b/extra",
		"https://www.xiaohongshu.com/explore/6af02e19000000001a02599b?xsec_token=secret",
		"https://www.xiaohongshu.com/explore/6af02e19000000001a02599b?utm_source=share",
		"https://www.xiaohongshu.com/explore/6af02e19000000001a02599b#frag",
		"https://www.xiaohongshu.com/explore/6af02e19000000001a02599b.extra",
		"https://www.xiaohongshu.com/explore/6af02e19000000001a02599bx",
		"https://www.xiaohongshu.com/explore/6af02e19000000001a02599b0",
		"https://www.xiaohongshu.com/explore/6AF02E19000000001A02599B",
		"https://www.xiaohongshu.com/explore/%36af02e19000000001a02599b",
		"https://www.xiaohongshu.com/explore/6af02e19000000001a0259%39b",
		"https://www.xiaohongshu.com/explore%2F6af02e19000000001a02599b",
		"https://www.xiaohongshu.com/explore/6af02e19000000011a02599b",
		"https://www.xiaohongshu.com/explore/4fffff19000000001a02599b",
		"https://www.xiaohongshu.com/explore/abcdef19000000001a02599b",
		"6af02e19000000001a02599b",
		"公开来源 " + xhsPublicNoteURL + " 联系电话 13800138000",
		"公开来源：" + xhsPublicNoteURL + "，电话 138-1234-5678",
		"公开来源 " + xhsPublicNoteURL + "\n13800138000",
		"https://example.com/13800138000",
	}
	for _, text := range blocked {
		findings := PrivacyFindings(text)
		if !findingTypes(findings)["手机号"] {
			t.Fatalf("expected phone finding for non-canonical/unsafe text: %q -> %+v", text, findings)
		}
	}
}

func TestPrivacyFindingsXHSNoteURLKeepsOtherPrivacyRules(t *testing.T) {
	cases := []struct {
		text string
		want string
	}{
		{"公开来源 " + xhsPublicNoteURL + " 联系 a@b.com", "邮箱"},
		{"公开来源 " + xhsPublicNoteURL + " openid: abc123456789", "OpenID/wxid"},
		{"公开来源 " + xhsPublicNoteURL + " wxid_abc123", "OpenID/wxid"},
		{"公开来源 " + xhsPublicNoteURL + " 身份证 11010519491231002X", "身份证号"},
		{"公开来源 " + xhsPublicNoteURL + " https://user:pass@example.com/note", "URL凭据"},
		{xhsPublicNoteURL + "?openid=abc123456789", "OpenID/wxid"},
		{xhsPublicNoteURL + "?phone=13800138000", "手机号"},
	}
	for _, tc := range cases {
		findings := PrivacyFindings(tc.text)
		if !findingTypes(findings)[tc.want] {
			t.Fatalf("expected %s finding for %q -> %+v", tc.want, tc.text, findings)
		}
	}
}

func TestScanObjectForPrivacyAcceptsCanonicalXHSNoteURL(t *testing.T) {
	obj := map[string]any{
		"source_url": xhsPublicNoteURL,
		"notes":      "公开来源：" + xhsPublicNoteURL + "。",
	}
	if findings := ScanObjectForPrivacy(obj, nil); len(findings) > 0 {
		t.Fatalf("canonical XHS URL in object should not trigger privacy scan: %+v", findings)
	}
	obj["notes"] = "公开来源：" + xhsPublicNoteURL + " 电话 13800138000"
	if !findingTypes(ScanObjectForPrivacy(obj, nil))["手机号"] {
		t.Fatalf("real phone next to canonical XHS URL must still be rejected")
	}
}

func TestCloudValidateAcceptsCanonicalXHSNoteURL(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	e := cloudFixture()
	e.SourceURL = xhsPublicNoteURL
	e.Notes = "公开店方公告：" + xhsPublicNoteURL + "。"
	if errs := CloudValidate(e, now); len(errs) != 0 {
		t.Fatalf("canonical XHS URL should pass CloudValidate: %v", errs)
	}

	badNotes := e
	badNotes.Notes = e.Notes + " 联系电话 13800138000"
	if errs := CloudValidate(badNotes, now); !containsString(errs, "notes 疑似包含隐私内容（手机号）") {
		t.Fatalf("phone in notes must be rejected: %v", errs)
	}

	badURL := e
	badURL.SourceURL = xhsPublicNoteURL + "?phone=13800138000"
	if errs := CloudValidate(badURL, now); !containsSubstring(errs, "source_url 疑似包含隐私内容（手机号）") {
		t.Fatalf("phone in source_url must be rejected: %v", errs)
	}

	fakeHost := e
	fakeHost.SourceURL = "https://www.xiaohongshu.com.evil.example/explore/6af02e19000000001a02599b"
	if errs := CloudValidate(fakeHost, now); !containsSubstring(errs, "source_url 疑似包含隐私内容（手机号）") {
		t.Fatalf("fake host must be rejected: %v", errs)
	}
}

func containsSubstring(list []string, substr string) bool {
	for _, item := range list {
		if strings.Contains(item, substr) {
			return true
		}
	}
	return false
}

func TestValidateSubmissionAcceptsCanonicalXHSNoteURL(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 28, 16, 30, 0, 0, time.UTC)
	base := Submission{
		Type: "observation", City: "shanghai", StoreID: "store-sh-001",
		ProductTypes: []string{"pass"}, VisitedAt: "2026-12-20",
		SourceURL: xhsPublicNoteURL, SourceType: "web_note",
		Notes: "公开店方公告：" + xhsPublicNoteURL + "。", PrivacyAck: true,
	}
	res, err := ValidateSubmission(root, data, base, now)
	if err != nil || !res.Valid {
		t.Fatalf("canonical XHS URL should pass ValidateSubmission: %v %v", res.Errors, err)
	}

	badNotes := base
	badNotes.Notes = base.Notes + " 电话 13800138000"
	res, err = ValidateSubmission(root, data, badNotes, now)
	if err != nil || res.Valid || !containsSubstring(res.Errors, "疑似隐私内容（手机号）") {
		t.Fatalf("real phone in notes must still fail: %v %v", res.Errors, err)
	}

	badURL := base
	badURL.SourceURL = xhsPublicNoteURL + "?xsec_token=secret"
	res, err = ValidateSubmission(root, data, badURL, now)
	if err != nil || res.Valid || !containsSubstring(res.Errors, "疑似隐私内容（手机号）于 source_url") {
		t.Fatalf("non-canonical URL in source_url must still fail: %v %v", res.Errors, err)
	}
}

func TestValidateDataAcceptsCanonicalXHSNoteURLInObservation(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 28, 16, 30, 0, 0, time.UTC)
	obs := Observation{
		ID: "obs-sh-999", StoreID: "store-sh-001", BoxIDs: []string{},
		ProductTypes: []string{"pass"}, ObservedAt: "2026-12-20",
		SourceType: "web_note", SourceTitle: "公开店方公告",
		SourceURL: xhsPublicNoteURL, Verification: "community-reported",
		UpdatedAt: "2026-12-27T17:20:45Z",
		Notes:     "公开店方公告：" + xhsPublicNoteURL + "。",
	}
	data.Observations = append(data.Observations, obs)
	validation, err := ValidateData(root, data, now)
	if err != nil {
		t.Fatal(err)
	}
	if len(validation.Errors) > 0 {
		t.Fatalf("canonical XHS URL observation should validate: %v", validation.Errors)
	}

	data.Observations[len(data.Observations)-1].Notes = obs.Notes + " 电话 13800138000"
	validation, err = ValidateData(root, data, now)
	if err != nil {
		t.Fatal(err)
	}
	if !containsSubstring(validation.Errors, "疑似隐私内容（手机号）于 notes") {
		t.Fatalf("real phone in observation notes must still fail: %v", validation.Errors)
	}
}
