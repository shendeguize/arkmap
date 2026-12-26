package arkmap

import (
	"strings"
	"testing"
	"time"
)

func issueFixture() GitHubIssue {
	body := `### 投稿类型

新增门店

### 门店名称

Go 测试谷店

### 商场或建筑

测试商场

### 楼层

2F

### 地址

上海市黄浦区测试路 1 号

### 纬度

31.2385

### 经度

121.484

### 坐标精度

商场/建筑位置

### 方舟相关度

有方舟谷

### 商品类型

- [x] 通行证/通行认证
- [x] 官方周边

### 盒号（可选）

52.0

### 探访日期

2026-12-20

### 公开来源链接

https://example.com/go-test

### 来源类型

公开笔记/攻略

### 补充说明（可选）

Go 测试

### 隐私确认

- [x] 我确认不包含手机号、微信号、OpenID、精确当前位置等隐私信息，且来源为公开链接
`
	return GitHubIssue{
		Number: 42, Title: "[测试] Go 测试谷店", Body: body,
		Labels:  []GitHubLabel{{Name: "type/new-store"}, {Name: "source/github"}},
		HTMLURL: "https://github.com/shendeguize/arkmap/issues/42",
		User:    GitHubUser{Login: "tester"}, CreatedAt: "2026-12-26T10:00:00Z", State: "open",
	}
}

func TestIssueToSubmissionAndValidate(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	sub, _, _, resolvedType := IssueToSubmission(issueFixture())
	if resolvedType != "new-store" || sub.Name != "Go 测试谷店" || sub.SourceURL != "https://example.com/go-test" {
		t.Fatalf("unexpected submission: %+v", sub)
	}
	if len(sub.ProductTypes) != 2 || len(sub.BoxNos) != 1 || !sub.PrivacyAck {
		t.Fatalf("unexpected parsed fields: %+v", sub)
	}
	validation, err := ValidateSubmission(root, data, sub, time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	if !validation.Valid {
		t.Fatalf("expected valid, got %v", validation.Errors)
	}
	plan := ComputeIssueLabels(sub, validation, []string{"type/new-store", "source/miniprogram"})
	if !containsString(plan.Add, "status/ready") || containsString(plan.Add, "source/github") {
		t.Fatalf("unexpected label plan: %+v", plan)
	}
}

func TestApplyNewStoreAndObservation(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	sub, _, _, _ := IssueToSubmission(issueFixture())
	var storeIDs []string
	for _, s := range data.Stores {
		storeIDs = append(storeIDs, s.ID)
	}
	wantStoreID := NextID("store-sh-", storeIDs)
	applied := ApplySubmissionToData(sub, data, ApplyOptions{Issue: ptr(issueFixture()), Reviewer: "tester", Today: TodayString(now), Now: NowISO(now)})
	if !applied.OK || applied.RecordType != "store" || applied.RecordID != wantStoreID {
		t.Fatalf("unexpected apply result: %+v", applied)
	}
	var store Store
	for _, c := range applied.Changes {
		if c.Path == "data/stores/"+wantStoreID+".json" {
			store = c.Content.(Store)
		}
	}
	if store.Verification != "reviewed" || store.Review == nil || *store.Review.SourceIssue != 42 {
		t.Fatalf("unexpected store: %+v", store)
	}

	obsSub := Submission{
		Type: "observation", City: "shanghai", StoreID: "store-sh-001",
		ProductTypes: []string{"pass"}, BoxNos: []string{"52.0"},
		VisitedAt: "2026-12-20", SourceURL: "https://example.com/go-obs",
		SourceType: "web_note", PrivacyAck: true,
	}
	obsIssue := issueFixture()
	obsIssue.Number = 43
	obsIssue.Title = "[测试] 目击"
	var obsIDs []string
	for _, o := range data.Observations {
		obsIDs = append(obsIDs, o.ID)
	}
	wantObsID := NextID("obs-sh-", obsIDs)
	obsApplied := ApplySubmissionToData(obsSub, data, ApplyOptions{Issue: &obsIssue, Reviewer: "tester", Today: TodayString(now), Now: NowISO(now)})
	if !obsApplied.OK || obsApplied.RecordType != "observation" || obsApplied.RecordID != wantObsID {
		t.Fatalf("unexpected observation apply: %+v", obsApplied)
	}
	foundBox := false
	for _, c := range obsApplied.Changes {
		if strings.HasSuffix(c.Path, wantObsID+".json") {
			obs := c.Content.(Observation)
			if containsString(obs.BoxIDs, "box-pass-52") {
				foundBox = true
			}
		}
	}
	if !foundBox {
		t.Fatalf("box 52.0 not mapped")
	}
}

func TestPrivacyAndClosure(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	bad := Submission{
		Type: "observation", City: "shanghai", StoreID: "store-sh-001",
		ProductTypes: []string{"pass"}, VisitedAt: "2026-12-20",
		SourceURL: "https://example.com/bad", SourceType: "web_note",
		Notes: "手机号 13800138000", PrivacyAck: true,
	}
	validation, err := ValidateSubmission(root, data, bad, now)
	if err != nil {
		t.Fatal(err)
	}
	if validation.Valid {
		t.Fatalf("expected privacy validation failure")
	}

	closure := Submission{
		Type: "closure", City: "shanghai", StoreID: "store-sh-001",
		VisitedAt: "2026-12-20", SourceURL: "https://example.com/closure",
		SourceType: "web_note", PrivacyAck: true,
	}
	issue := issueFixture()
	issue.Number = 44
	issue.Title = "[测试] 闭店"
	issue.Labels = []GitHubLabel{{Name: "type/closure"}}
	applied := ApplySubmissionToData(closure, data, ApplyOptions{Issue: &issue, Reviewer: "tester", Today: TodayString(now), Now: NowISO(now)})
	if !applied.OK {
		t.Fatalf("closure apply failed: %+v", applied)
	}
	for _, c := range applied.Changes {
		if c.Path == "data/stores/store-sh-001.json" {
			store := c.Content.(Store)
			if store.Status != "closed" || store.Verification != "reviewed" {
				t.Fatalf("unexpected closure store: %+v", store)
			}
		}
	}
}
