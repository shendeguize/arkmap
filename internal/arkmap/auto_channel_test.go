package arkmap

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func autoChannelRepo(t *testing.T) string {
	t.Helper()
	root := FindRoot()
	temp, err := os.MkdirTemp("", "arkmap-auto-channel-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(temp) })
	if err := copyDir(root, temp); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"init", "-b", "main"},
		{"config", "user.name", "Auto Test"},
		{"config", "user.email", "auto@example.invalid"},
		{"add", "-A"},
		{"commit", "-m", "chore: auto channel baseline"},
	} {
		if out, err := gitRun(temp, args...); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	return temp
}

func autoChannelEventFile(t *testing.T, dir string, issue *GitHubIssue, action string) string {
	t.Helper()
	path := filepath.Join(dir, ".auto-event.json")
	if err := WriteJSON(path, e2eEvent(*issue, action, nil, DefaultRepo)); err != nil {
		t.Fatal(err)
	}
	return path
}

// autoChannelUpdateBody renders a form body matching the update-store Issue Form.
func autoChannelUpdateBody(store Store, floor string) string {
	var products strings.Builder
	for _, p := range store.ProductTypes {
		if label := ProductTypeLabels[p]; label != "" {
			products.WriteString("- [x] " + label + "\n")
		}
	}
	precision := map[string]string{"store": "门店位置", "mall": "商场/建筑位置", "area": "大致区域"}[store.CoordinatePrecision]
	if precision == "" {
		precision = "商场/建筑位置"
	}
	return "### 关联门店ID\n\n" + store.ID +
		"\n\n### 门店名称\n\n" + store.Name +
		"\n\n### 商场或建筑\n\n" + store.Mall +
		"\n\n### 楼层\n\n" + floor +
		"\n\n### 地址\n\n" + store.Address +
		"\n\n### 纬度\n\n" + strconv.FormatFloat(store.Latitude, 'f', -1, 64) +
		"\n\n### 经度\n\n" + strconv.FormatFloat(store.Longitude, 'f', -1, 64) +
		"\n\n### 坐标精度\n\n" + precision +
		"\n\n### 方舟相关度\n\n" + ArknightsLevelLabels[store.ArknightsLevel] +
		"\n\n### 商品类型\n\n" + products.String() +
		"\n### 探访日期\n\n2026-12-20\n\n### 公开来源链接\n\nhttps://example.com/auto-channel" +
		"\n\n### 来源类型\n\n其他公开来源\n\n### 隐私确认\n\n- [x] 我确认不包含手机号、微信号、OpenID、精确当前位置等隐私信息，且来源为公开链接\n"
}

func TestAutoChannelDisabledByDefault(t *testing.T) {
	repo := autoChannelRepo(t)
	data, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	store := autoTestStore(t, data, "store-sh-001")
	issue := autoTestIssue(950, "type/update", "status/ready")
	issue.Body = autoChannelUpdateBody(store, "2F")
	eventPath := autoChannelEventFile(t, repo, issue, "opened")
	t.Setenv(AutoReviewEnableEnv, "")
	outcome, err := AutoReviewIssue(repo, eventPath, true, true, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Published || !strings.Contains(outcome.Skipped, AutoReviewEnableEnv) {
		t.Fatalf("expected switch-off skip, got %+v", outcome)
	}
	if subject, _ := gitRun(repo, "log", "-1", "--pretty=%s"); !strings.Contains(subject, "baseline") {
		t.Fatalf("disabled channel must not commit: %s", subject)
	}
}

func TestAutoChannelPublishesIdempotentlyAndRespectsLimit(t *testing.T) {
	repo := autoChannelRepo(t)
	now := time.Now().UTC()
	data, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	store := autoTestStore(t, data, "store-sh-001")
	issue := autoTestIssue(951, "type/update", "status/ready")
	issue.Body = autoChannelUpdateBody(store, "2F")
	eventPath := autoChannelEventFile(t, repo, issue, "opened")
	t.Setenv(AutoReviewEnableEnv, "1")
	t.Setenv(AutoReviewDailyLimitEnv, "1")

	outcome, err := AutoReviewIssue(repo, eventPath, true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if !outcome.Published || outcome.RecordType != "store" || outcome.CommitHash == "" {
		t.Fatalf("expected auto publish, got %+v", outcome)
	}
	subject, _ := gitRun(repo, "log", "-1", "--pretty=%s")
	if !strings.HasPrefix(subject, autoCommitPrefix+"951 ") {
		t.Fatalf("unexpected auto commit subject: %s", subject)
	}
	after, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	updated := autoTestStore(t, after, store.ID)
	if updated.Floor != "2F" || updated.LastVerifiedAt != store.LastVerifiedAt || updated.Verification != store.Verification {
		t.Fatalf("unexpected auto update result: %+v", updated)
	}
	// Re-running the same event is idempotent.
	again, err := AutoReviewIssue(repo, eventPath, true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if again.Published || !again.Already {
		t.Fatalf("expected idempotent already outcome, got %+v", again)
	}
	// Daily quota is independent from the manual 20/day limit.
	other := autoTestStore(t, after, "store-sh-002")
	issue2 := autoTestIssue(952, "type/update", "status/ready")
	issue2.Body = autoChannelUpdateBody(other, "3F")
	eventPath2 := autoChannelEventFile(t, repo, issue2, "opened")
	limited, err := AutoReviewIssue(repo, eventPath2, true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if limited.Published || !strings.Contains(limited.Skipped, "额度") {
		t.Fatalf("expected daily limit skip, got %+v", limited)
	}
}

func TestAutoChannelLeavesManualPathAndSubstantiveChanges(t *testing.T) {
	repo := autoChannelRepo(t)
	now := time.Now().UTC()
	data, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	store := autoTestStore(t, data, "store-sh-001")
	t.Setenv(AutoReviewEnableEnv, "1")
	t.Setenv(AutoReviewDailyLimitEnv, "10")

	manual := autoTestIssue(953, "type/update", "status/ready", "status/reviewed")
	manual.Body = autoChannelUpdateBody(store, "2F")
	if outcome, err := AutoReviewIssue(repo, autoChannelEventFile(t, repo, manual, "opened"), true, true, now); err != nil || outcome.Published || !strings.Contains(outcome.Skipped, "人工") {
		t.Fatalf("manual reviewed issue must be left alone: %+v %v", outcome, err)
	}

	bad := autoTestIssue(954, "type/update", "status/ready")
	bad.Body = strings.Replace(autoChannelUpdateBody(store, "2F"), store.Name, "三月兽（人民广场店）", 1)
	outcome, err := AutoReviewIssue(repo, autoChannelEventFile(t, repo, bad, "opened"), true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Published || !strings.Contains(outcome.Reason, "名称") {
		t.Fatalf("substantive rename must go to manual, got %+v", outcome)
	}
	if subject, _ := gitRun(repo, "log", "-1", "--pretty=%s"); !strings.Contains(subject, "baseline") {
		t.Fatalf("rejected submission must not commit: %s", subject)
	}
}

func TestAutoChannelRollbackRestoresData(t *testing.T) {
	repo := autoChannelRepo(t)
	now := time.Now().UTC()
	data, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	store := autoTestStore(t, data, "store-sh-001")
	original, err := os.ReadFile(filepath.Join(repo, "data", "stores", store.ID+".json"))
	if err != nil {
		t.Fatal(err)
	}
	issue := autoTestIssue(955, "type/update", "status/ready")
	issue.Body = autoChannelUpdateBody(store, "2F")
	eventPath := autoChannelEventFile(t, repo, issue, "opened")
	t.Setenv(AutoReviewEnableEnv, "1")
	outcome, err := AutoReviewIssue(repo, eventPath, true, true, now)
	if err != nil || !outcome.Published {
		t.Fatalf("setup auto publish failed: %+v %v", outcome, err)
	}
	if _, err := RollbackAutoIssue(repo, 955, "baseline", true, true); err == nil {
		t.Fatalf("expected rollback to reject non-hex hash")
	}
	baseline, _ := gitRun(repo, "rev-parse", "--short", "HEAD~1")
	if _, err := RollbackAutoIssue(repo, 955, baseline, true, true); err == nil {
		t.Fatalf("expected rollback to reject non-auto commit")
	}
	rb, err := RollbackAutoIssue(repo, 955, outcome.CommitHash, true, true)
	if err != nil {
		t.Fatal(err)
	}
	if !rb.Applied || !rb.Restored || rb.Revert == "" {
		t.Fatalf("unexpected rollback outcome: %+v", rb)
	}
	restored, err := os.ReadFile(filepath.Join(repo, "data", "stores", store.ID+".json"))
	if err != nil {
		t.Fatal(err)
	}
	if string(restored) != string(original) {
		t.Fatalf("store file not restored after rollback")
	}
	after, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	if got := autoTestStore(t, after, store.ID); got.Floor != store.Floor {
		t.Fatalf("store floor should be restored, got %s", got.Floor)
	}
}
