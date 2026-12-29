package arkmap

import (
	"fmt"
	"path/filepath"
	"strings"
	"testing"
)

func closedGuardUpdateIssue(t *testing.T, repo string, number int) (*GitHubIssue, string) {
	t.Helper()
	data, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	store := autoTestStore(t, data, "store-sh-001")
	issue := autoTestIssue(number, "type/update", "source/miniprogram", "status/reviewed")
	issue.Body = autoChannelUpdateBody(store, "5F")
	return issue, autoChannelUpdateBody(store, "5F")
}

func closedGuardCountWrites(requests []recordedRequest) int {
	n := 0
	for _, req := range requests {
		if req.Method == "POST" || req.Method == "PATCH" || req.Method == "DELETE" || req.Method == "PUT" {
			n++
		}
	}
	return n
}

func closedGuardStoreFloor(t *testing.T, repo string, id string) string {
	t.Helper()
	data, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	return autoTestStore(t, data, id).Floor
}

func TestIssueIntakeSkipsClosedIssueEvent(t *testing.T) {
	repo := autoChannelRepo(t)
	gh := newAutoChannelGitHubServer(t)
	t.Setenv("GITHUB_REPOSITORY", DefaultRepo)
	issue, _ := closedGuardUpdateIssue(t, repo, 1001)
	issue.State = "closed"
	gh.setIssue(1001, autoChannelPayload(*issue, DefaultRepo, issue.LabelNames(), func(p map[string]any) {
		p["state"] = "closed"
	}))
	result, err := IssueIntake(repo, autoChannelEventFile(t, repo, issue, "opened"), false, autoTestNow())
	if err != nil {
		t.Fatal(err)
	}
	if result.Skipped == "" || !strings.Contains(result.Skipped, "closed") {
		t.Fatalf("closed issue intake must be skipped, got %+v", result)
	}
	if len(result.AddLabels) != 0 || len(result.RemoveLabels) != 0 {
		t.Fatalf("closed issue intake must not plan labels, got %+v", result)
	}
	requests := gh.requests()
	if closedGuardCountWrites(requests) != 0 {
		t.Fatalf("closed issue intake must not write to GitHub, requests=%+v", requests)
	}
	if result.Valid {
		t.Fatalf("closed issue must not be marked valid/ready")
	}
}

func TestIssueIntakeSkipsWhenLiveIssueClosedAfterEvent(t *testing.T) {
	repo := autoChannelRepo(t)
	gh := newAutoChannelGitHubServer(t)
	t.Setenv("GITHUB_REPOSITORY", DefaultRepo)
	issue, _ := closedGuardUpdateIssue(t, repo, 1002)
	issue.State = "open"
	gh.setIssue(1002, autoChannelPayload(*issue, DefaultRepo, issue.LabelNames(), func(p map[string]any) {
		p["state"] = "closed"
	}))
	result, err := IssueIntake(repo, autoChannelEventFile(t, repo, issue, "opened"), false, autoTestNow())
	if err != nil {
		t.Fatal(err)
	}
	if result.Skipped == "" || len(result.AddLabels) != 0 {
		t.Fatalf("live-closed issue intake must be skipped without ready labels, got %+v", result)
	}
	if got := closedGuardCountWrites(gh.requests()); got != 0 {
		t.Fatalf("live-closed issue intake must not write to GitHub, writes=%d", got)
	}
}

func TestIssueIntakeOpenIssueStillGetsReady(t *testing.T) {
	repo := autoChannelRepo(t)
	gh := newAutoChannelGitHubServer(t)
	t.Setenv("GITHUB_REPOSITORY", DefaultRepo)
	issue, _ := closedGuardUpdateIssue(t, repo, 1003)
	issue.State = "open"
	issue.Labels = []GitHubLabel{{Name: "type/update"}, {Name: "source/miniprogram"}, {Name: "status/community-reported"}}
	gh.setIssue(1003, autoChannelPayload(*issue, DefaultRepo, issue.LabelNames(), func(p map[string]any) {
		p["state"] = "open"
	}))
	result, err := IssueIntake(repo, autoChannelEventFile(t, repo, issue, "opened"), false, autoTestNow())
	if err != nil {
		t.Fatal(err)
	}
	if result.Skipped != "" || !result.Valid || !containsString(result.AddLabels, "status/ready") {
		t.Fatalf("open issue intake should still mark ready, got %+v", result)
	}
}

func TestApplyIssueRejectsClosedIssueEvent(t *testing.T) {
	repo := autoChannelRepo(t)
	gh := newAutoChannelGitHubServer(t)
	gh.setPermission("e2e-tester", "triage")
	t.Setenv("GITHUB_REPOSITORY", DefaultRepo)
	issue, _ := closedGuardUpdateIssue(t, repo, 1004)
	issue.State = "closed"
	gh.setIssue(1004, autoChannelPayload(*issue, DefaultRepo, issue.LabelNames(), func(p map[string]any) {
		p["state"] = "closed"
	}))
	before := closedGuardStoreFloor(t, repo, "store-sh-001")
	outcome, err := ApplyIssue(repo, autoChannelEventFile(t, repo, issue, "labeled"), true, true, autoTestNow())
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Published || outcome.Skipped != "issue is closed" {
		t.Fatalf("closed issue must not publish, got %+v", outcome)
	}
	if after := closedGuardStoreFloor(t, repo, "store-sh-001"); after != before {
		t.Fatalf("closed issue must not write data: floor %s -> %s", before, after)
	}
	if got := closedGuardCountWrites(gh.requests()); got != 0 {
		t.Fatalf("closed issue must not write to GitHub, writes=%d", got)
	}
}

func TestApplyIssueRejectsLiveClosedIssueAfterEvent(t *testing.T) {
	repo := autoChannelRepo(t)
	gh := newAutoChannelGitHubServer(t)
	t.Setenv("GITHUB_REPOSITORY", DefaultRepo)
	issue, _ := closedGuardUpdateIssue(t, repo, 1005)
	issue.State = "open"
	gh.setIssue(1005, autoChannelPayload(*issue, DefaultRepo, issue.LabelNames(), func(p map[string]any) {
		p["state"] = "closed"
	}))
	before := closedGuardStoreFloor(t, repo, "store-sh-001")
	outcome, err := ApplyIssue(repo, autoChannelEventFile(t, repo, issue, "labeled"), true, true, autoTestNow())
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Published || outcome.Skipped != "issue is closed" {
		t.Fatalf("issue closed after event delivery must not publish, got %+v", outcome)
	}
	if after := closedGuardStoreFloor(t, repo, "store-sh-001"); after != before {
		t.Fatalf("live-closed issue must not write data: floor %s -> %s", before, after)
	}
	if got := closedGuardCountWrites(gh.requests()); got != 0 {
		t.Fatalf("live-closed issue must not write to GitHub, writes=%d", got)
	}
}

func TestApplyIssuePublishesOpenAndReopenedIssue(t *testing.T) {
	for _, tc := range []struct {
		name  string
		state string
	}{
		{name: "open", state: "open"},
		{name: "reopened", state: "open"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo := autoChannelRepo(t)
			gh := newAutoChannelGitHubServer(t)
			gh.setPermission("e2e-tester", "triage")
			t.Setenv("GITHUB_REPOSITORY", DefaultRepo)
			number := 1006
			if tc.name == "reopened" {
				number = 1007
			}
			issue, body := closedGuardUpdateIssue(t, repo, number)
			issue.State = tc.state
			issue.Body = body
			gh.setIssue(number, autoChannelPayload(*issue, DefaultRepo, issue.LabelNames(), func(p map[string]any) {
				p["state"] = tc.state
				p["state_reason"] = ""
			}))
			outcome, err := ApplyIssue(repo, autoChannelEventFile(t, repo, issue, "labeled"), true, true, autoTestNow())
			if err != nil {
				t.Fatal(err)
			}
			if !outcome.Published {
				t.Fatalf("open/reopened issue should publish normally, got %+v", outcome)
			}
			if got := closedGuardStoreFloor(t, repo, "store-sh-001"); got != "5F" {
				t.Fatalf("expected floor update to 5F, got %s", got)
			}
		})
	}
}

func TestApplyIssueAlreadyPublishedRerunKeepsCompensation(t *testing.T) {
	repo := autoChannelRepo(t)
	gh := newAutoChannelGitHubServer(t)
	t.Setenv("GITHUB_REPOSITORY", DefaultRepo)
	const number = 1008
	data, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	store := autoTestStore(t, data, "store-sh-001")
	store.Review = &Review{SourceIssue: ptr(number)}
	if err := WriteJSON(filepath.Join(repo, "data", "stores", store.ID+".json"), store); err != nil {
		t.Fatal(err)
	}
	issue, _ := closedGuardUpdateIssue(t, repo, number)
	issue.State = "closed"
	gh.setIssue(number, autoChannelPayload(*issue, DefaultRepo, issue.LabelNames(), func(p map[string]any) {
		p["state"] = "closed"
	}))
	outcome, err := ApplyIssue(repo, autoChannelEventFile(t, repo, issue, "labeled"), true, true, autoTestNow())
	if err != nil {
		t.Fatal(err)
	}
	if !outcome.Already || outcome.Published {
		t.Fatalf("already-published rerun must stay idempotent, got %+v", outcome)
	}
	if got := closedGuardCountWrites(gh.requests()); got == 0 {
		t.Fatalf("already-published rerun must keep label/comment compensation, writes=%d", got)
	}
	if !strings.Contains(fmt.Sprint(gh.requests()), "status/published") {
		t.Fatalf("already-published compensation must restore status/published, requests=%+v", gh.requests())
	}
}

func TestGitHubAPIBaseURLOnlyAllowsLoopbackOverride(t *testing.T) {
	cases := []struct {
		value string
		want  string
	}{
		{"", "https://api.github.com"},
		{"http://127.0.0.1:8080", "http://127.0.0.1:8080"},
		{"http://localhost:9000/", "http://localhost:9000"},
		{"https://evil.example", "https://api.github.com"},
		{"http://127.0.0.1.evil.example", "https://api.github.com"},
		{"http://10.0.0.1:8080", "https://api.github.com"},
		{"ftp://127.0.0.1", "https://api.github.com"},
	}
	for _, tc := range cases {
		t.Setenv("GITHUB_API_URL", tc.value)
		if got := githubAPIBaseURL(); got != tc.want {
			t.Fatalf("GITHUB_API_URL=%q => %q, want %q", tc.value, got, tc.want)
		}
	}
}

func TestApplyIssueStateReadFailureFailsClosed(t *testing.T) {
	repo := autoChannelRepo(t)
	gh := newAutoChannelGitHubServer(t)
	gh.setPermission("e2e-tester", "triage")
	t.Setenv("GITHUB_REPOSITORY", DefaultRepo)
	issue, _ := closedGuardUpdateIssue(t, repo, 1009)
	issue.State = "open"
	gh.setSequence(1009)
	gh.issues[1009] = nil
	// 200 OK but malformed state payload should also stop without writes.
	gh.setIssue(1009, map[string]any{"number": 1009, "state": ""})
	before := closedGuardStoreFloor(t, repo, "store-sh-001")
	outcome, err := ApplyIssue(repo, autoChannelEventFile(t, repo, issue, "labeled"), true, true, autoTestNow())
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Published || outcome.Skipped == "" {
		t.Fatalf("live state read failure must skip publishing, got %+v", outcome)
	}
	if after := closedGuardStoreFloor(t, repo, "store-sh-001"); after != before {
		t.Fatalf("state read failure must not write data: %s -> %s", before, after)
	}
}

func TestAutoReviewSkipsClosedIssueEvent(t *testing.T) {
	repo := autoChannelRepo(t)
	gh := newAutoChannelGitHubServer(t)
	t.Setenv("GITHUB_REPOSITORY", DefaultRepo)
	t.Setenv("ARKMAP_AUTO_REVIEW", "1")
	issue, _ := closedGuardUpdateIssue(t, repo, 1010)
	issue.State = "closed"
	gh.setIssue(1010, autoChannelPayload(*issue, DefaultRepo, issue.LabelNames(), func(p map[string]any) {
		p["state"] = "closed"
	}))
	outcome, err := AutoReviewIssue(repo, autoChannelEventFile(t, repo, issue, "opened"), false, true, autoTestNow())
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Published || outcome.Skipped == "" || !strings.Contains(outcome.Skipped, "closed") {
		t.Fatalf("closed event must skip auto review, got %+v", outcome)
	}
}
