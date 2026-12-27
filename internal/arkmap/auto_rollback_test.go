package arkmap

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func autoRollbackUpdateBody(store Store, floor string) string {
	return autoChannelUpdateBody(store, floor)
}

func autoRollbackObservationBody(store Store) string {
	return "### 关联门店ID\n\n" + store.ID +
		"\n\n### 门店名称\n\n" + store.Name +
		"\n\n### 商品类型\n\n- [x] 通行证/通行认证\n" +
		"\n### 盒号（可选）\n\n52.0\n" +
		"\n### 探访日期\n\n2026-12-20\n" +
		"\n### 公开来源链接\n\nhttps://example.com/auto-rollback-obs\n" +
		"\n### 来源类型\n\n其他公开来源\n" +
		"\n### 隐私确认\n\n- [x] 我确认不包含手机号、微信号、OpenID、精确当前位置等隐私信息，且来源为公开链接\n"
}

func autoRollbackPublish(t *testing.T, repo string, gh *autoChannelGitHubServer, issue *GitHubIssue, now time.Time) AutoReviewOutcome {
	t.Helper()
	gh.setIssue(issue.Number, autoChannelPayload(*issue, DefaultRepo, issue.LabelNames(), nil))
	outcome, err := AutoReviewIssue(repo, autoChannelEventFile(t, repo, issue, "opened"), true, true, now)
	if err != nil || !outcome.Published || outcome.CommitHash == "" {
		t.Fatalf("setup publish issue #%d failed: %+v %v", issue.Number, outcome, err)
	}
	return outcome
}

func TestAutoRollbackKeepsLaterPublishAndRebuilds(t *testing.T) {
	repo := autoChannelRepo(t)
	now := time.Now().UTC()
	data, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	storeA := autoTestStore(t, data, "store-sh-001")
	storeB := autoTestStore(t, data, "store-sh-002")
	originalA, err := os.ReadFile(filepath.Join(repo, "data", "stores", storeA.ID+".json"))
	if err != nil {
		t.Fatal(err)
	}
	gh := newAutoChannelGitHubServer(t)
	t.Setenv(AutoReviewEnableEnv, "1")
	t.Setenv(AutoReviewDailyLimitEnv, "10")

	issueA := autoTestIssue(980, "type/update", "status/ready")
	issueA.Body = autoRollbackUpdateBody(storeA, "9F")
	pubA := autoRollbackPublish(t, repo, gh, issueA, now)

	issueB := autoTestIssue(981, "type/update", "status/ready")
	issueB.Body = autoRollbackUpdateBody(storeB, "8F")
	pubB := autoRollbackPublish(t, repo, gh, issueB, now)
	if pubA.CommitHash == pubB.CommitHash {
		t.Fatalf("expected distinct commits")
	}

	rb, err := RollbackAutoIssue(repo, 980, pubA.CommitHash, true, true)
	if err != nil {
		t.Fatal(err)
	}
	if !rb.Applied || !rb.Restored || rb.Revert == "" {
		t.Fatalf("unexpected rollback outcome: %+v", rb)
	}
	restoredA, err := os.ReadFile(filepath.Join(repo, "data", "stores", storeA.ID+".json"))
	if err != nil {
		t.Fatal(err)
	}
	if string(restoredA) != string(originalA) {
		t.Fatalf("first store must be restored exactly")
	}
	after, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	if got := autoTestStore(t, after, storeA.ID); got.Floor != storeA.Floor {
		t.Fatalf("first publish should be rolled back, got floor %s", got.Floor)
	}
	if got := autoTestStore(t, after, storeB.ID); got.Floor != "8F" {
		t.Fatalf("later publish must remain intact, got floor %s", got.Floor)
	}
	// Derived artifacts are rebuilt: the city package must reflect only the
	// later publish, not the rolled-back one.
	city, err := os.ReadFile(filepath.Join(repo, "miniprogram", "data", "cities", "shanghai.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(city), `"floor": "8F"`) {
		t.Fatalf("derived city package missing later publish")
	}
	if strings.Contains(string(city), `"floor": "9F"`) {
		t.Fatalf("derived city package still contains rolled-back publish")
	}
	status, err := gitRun(repo, "status", "--porcelain", "--", "data", "miniprogram/data", "review/data")
	if err != nil || strings.TrimSpace(status) != "" {
		t.Fatalf("working tree must be clean after rollback: %q %v", status, err)
	}
	subject, _ := gitRun(repo, "log", "-1", "--pretty=%s")
	if !strings.Contains(subject, "rollback auto-publish issue #980") {
		t.Fatalf("unexpected rollback commit subject: %s", subject)
	}
}

func TestAutoRollbackRemovesAddedObservationOnly(t *testing.T) {
	repo := autoChannelRepo(t)
	now := time.Now().UTC()
	data, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	storeA := autoTestStore(t, data, "store-sh-001")
	storeB := autoTestStore(t, data, "store-sh-002")
	gh := newAutoChannelGitHubServer(t)
	t.Setenv(AutoReviewEnableEnv, "1")
	t.Setenv(AutoReviewDailyLimitEnv, "10")

	obsIssue := autoTestIssue(982, "type/observation", "status/ready")
	obsIssue.Body = autoRollbackObservationBody(storeA)
	obsPub := autoRollbackPublish(t, repo, gh, obsIssue, now)
	if obsPub.RecordType != "observation" {
		t.Fatalf("expected observation publish, got %+v", obsPub)
	}
	obsPath := filepath.Join(repo, "data", "observations", obsPub.RecordID+".json")
	if _, err := os.Stat(obsPath); err != nil {
		t.Fatalf("observation file should exist: %v", err)
	}

	updIssue := autoTestIssue(983, "type/update", "status/ready")
	updIssue.Body = autoRollbackUpdateBody(storeB, "8F")
	autoRollbackPublish(t, repo, gh, updIssue, now)

	rb, err := RollbackAutoIssue(repo, 982, obsPub.CommitHash, true, true)
	if err != nil {
		t.Fatal(err)
	}
	if !rb.Applied {
		t.Fatalf("expected applied rollback: %+v", rb)
	}
	if _, err := os.Stat(obsPath); !os.IsNotExist(err) {
		t.Fatalf("rolled-back observation file should be removed, err=%v", err)
	}
	after, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	for _, o := range after.Observations {
		if o.ID == obsPub.RecordID {
			t.Fatalf("rolled-back observation still loaded")
		}
	}
	if got := autoTestStore(t, after, storeB.ID); got.Floor != "8F" {
		t.Fatalf("later publish must remain intact, got floor %s", got.Floor)
	}
	status, err := gitRun(repo, "status", "--porcelain", "--", "data", "miniprogram/data", "review/data")
	if err != nil || strings.TrimSpace(status) != "" {
		t.Fatalf("working tree must be clean: %q %v", status, err)
	}
}

func TestAutoRollbackRefusesConflictWithoutPollution(t *testing.T) {
	repo := autoChannelRepo(t)
	now := time.Now().UTC()
	data, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	store := autoTestStore(t, data, "store-sh-001")
	gh := newAutoChannelGitHubServer(t)
	t.Setenv(AutoReviewEnableEnv, "1")
	t.Setenv(AutoReviewDailyLimitEnv, "10")

	issueA := autoTestIssue(984, "type/update", "status/ready")
	issueA.Body = autoRollbackUpdateBody(store, "9F")
	pubA := autoRollbackPublish(t, repo, gh, issueA, now)

	// A later automatic publish modifies the same store fact.
	issueB := autoTestIssue(985, "type/update", "status/ready")
	issueB.Body = autoRollbackUpdateBody(store, "7F")
	autoRollbackPublish(t, repo, gh, issueB, now)

	headBefore, _ := gitRun(repo, "rev-parse", "HEAD")
	filesBefore, err := snapshotFiles(repo, []Change{
		{Path: "data/stores/" + store.ID + ".json"},
		{Path: "miniprogram/data/cities/shanghai.json"},
	})
	if err != nil {
		t.Fatal(err)
	}
	rb, err := RollbackAutoIssue(repo, 984, pubA.CommitHash, true, true)
	if err == nil {
		t.Fatalf("expected conflict refusal, got %+v", rb)
	}
	if !strings.Contains(err.Error(), "冲突") {
		t.Fatalf("expected conflict error, got %v", err)
	}
	headAfter, _ := gitRun(repo, "rev-parse", "HEAD")
	if headAfter != headBefore {
		t.Fatalf("conflict refusal must not create commits: %s -> %s", headBefore, headAfter)
	}
	status, _ := gitRun(repo, "status", "--porcelain", "--", "data", "miniprogram/data", "review/data")
	if strings.TrimSpace(status) != "" {
		t.Fatalf("conflict refusal must not pollute working tree: %q", status)
	}
	for _, snap := range filesBefore {
		current, readErr := os.ReadFile(snap.path)
		if readErr != nil {
			t.Fatal(readErr)
		}
		if string(current) != string(snap.content) {
			t.Fatalf("conflict refusal modified %s", snap.path)
		}
	}
	after, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	if got := autoTestStore(t, after, store.ID); got.Floor != "7F" {
		t.Fatalf("later publish must stay, got floor %s", got.Floor)
	}
}

func TestAutoRollbackRefusesDirtyWorktreeAndAllowsDryRun(t *testing.T) {
	repo := autoChannelRepo(t)
	now := time.Now().UTC()
	data, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	store := autoTestStore(t, data, "store-sh-001")
	gh := newAutoChannelGitHubServer(t)
	t.Setenv(AutoReviewEnableEnv, "1")
	t.Setenv(AutoReviewDailyLimitEnv, "10")

	issue := autoTestIssue(986, "type/update", "status/ready")
	issue.Body = autoRollbackUpdateBody(store, "9F")
	pub := autoRollbackPublish(t, repo, gh, issue, now)

	dry, err := RollbackAutoIssue(repo, 986, pub.CommitHash, false, true)
	if err != nil {
		t.Fatal(err)
	}
	if dry.Applied || dry.Skipped != "dry-run" {
		t.Fatalf("expected dry-run outcome, got %+v", dry)
	}
	headBefore, _ := gitRun(repo, "rev-parse", "HEAD")

	// Local uncommitted modification to an original fact must block rollback
	// and must not be overwritten or cleaned.
	storePath := filepath.Join(repo, "data", "stores", store.ID+".json")
	original, err := os.ReadFile(storePath)
	if err != nil {
		t.Fatal(err)
	}
	local := []byte(string(original) + "\n")
	if err := os.WriteFile(storePath, local, 0o644); err != nil {
		t.Fatal(err)
	}
	rb, err := RollbackAutoIssue(repo, 986, pub.CommitHash, true, true)
	if err == nil {
		t.Fatalf("expected dirty worktree refusal, got %+v", rb)
	}
	after, err := os.ReadFile(storePath)
	if err != nil || string(after) != string(local) {
		t.Fatalf("local modification must be preserved")
	}
	headAfter, _ := gitRun(repo, "rev-parse", "HEAD")
	if headAfter != headBefore {
		t.Fatalf("dirty refusal must not commit")
	}
	if err := os.WriteFile(storePath, original, 0o644); err != nil {
		t.Fatal(err)
	}
}
