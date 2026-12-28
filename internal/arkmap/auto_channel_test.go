package arkmap

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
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

func autoChannelEventFileWith(t *testing.T, dir string, issue *GitHubIssue, action, labelName, sender, repo string) string {
	t.Helper()
	event := IssueEvent{
		Action:     action,
		Issue:      issue,
		Repository: &GitHubRepo{FullName: repo},
	}
	if labelName != "" {
		event.Label = &GitHubLabel{Name: labelName}
	}
	if sender != "" {
		event.Sender = &GitHubUser{Login: sender}
	}
	path := filepath.Join(dir, ".auto-event.json")
	if err := WriteJSON(path, event); err != nil {
		t.Fatal(err)
	}
	return path
}

// autoChannelGitHubServer is a real httptest GitHub API used by the auto
// channel tests. AutoReviewIssue builds its real GitHubClient against it via
// GITHUB_API_URL; no mock client or fake transport is injected.
type autoChannelGitHubServer struct {
	srv         *httptest.Server
	mu          sync.Mutex
	issues      map[int]map[string]any
	sequences   map[int][]map[string]any
	getCounts   map[int]int
	permissions map[string]string
	rec         *snapshotRecorder
}

func newAutoChannelGitHubServer(t *testing.T) *autoChannelGitHubServer {
	t.Helper()
	s := &autoChannelGitHubServer{
		issues:      map[int]map[string]any{},
		sequences:   map[int][]map[string]any{},
		getCounts:   map[int]int{},
		permissions: map[string]string{},
		rec:         &snapshotRecorder{},
	}
	s.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.rec.add(r)
		path := r.URL.Path
		switch {
		case r.Method == http.MethodGet && strings.Contains(path, "/issues/"):
			number, err := strconv.Atoi(path[strings.LastIndex(path, "/")+1:])
			if err != nil {
				http.Error(w, `{"message":"bad number"}`, http.StatusBadRequest)
				return
			}
			s.mu.Lock()
			idx := s.getCounts[number]
			s.getCounts[number] = idx + 1
			var payload map[string]any
			if seq := s.sequences[number]; len(seq) > 0 {
				if idx >= len(seq) {
					idx = len(seq) - 1
				}
				payload = seq[idx]
			} else {
				payload = s.issues[number]
			}
			s.mu.Unlock()
			if payload == nil {
				snapshotWriteJSON(t, w, http.StatusNotFound, map[string]any{"message": "Not Found"})
				return
			}
			snapshotWriteJSON(t, w, http.StatusOK, payload)
		case r.Method == http.MethodGet && strings.Contains(path, "/collaborators/") && strings.HasSuffix(path, "/permission"):
			start := strings.Index(path, "/collaborators/") + len("/collaborators/")
			login := path[start : len(path)-len("/permission")]
			s.mu.Lock()
			perm := s.permissions[login]
			s.mu.Unlock()
			if perm == "" {
				perm = "none"
			}
			snapshotWriteJSON(t, w, http.StatusOK, map[string]any{"permission": perm})
		case r.Method == http.MethodPost && strings.HasSuffix(path, "/comments"):
			snapshotWriteJSON(t, w, http.StatusCreated, map[string]any{"id": 1})
		case r.Method == http.MethodPost && strings.HasSuffix(path, "/labels"):
			snapshotWriteJSON(t, w, http.StatusOK, []any{})
		case r.Method == http.MethodDelete && strings.Contains(path, "/labels/"):
			snapshotWriteJSON(t, w, http.StatusOK, []any{})
		case r.Method == http.MethodPatch && strings.Contains(path, "/issues/"):
			snapshotWriteJSON(t, w, http.StatusOK, map[string]any{})
		default:
			http.Error(w, `{"message":"unexpected"}`, http.StatusNotFound)
		}
	}))
	t.Cleanup(s.srv.Close)
	t.Setenv("GITHUB_TOKEN", "test-token-not-real")
	t.Setenv("GITHUB_API_URL", s.srv.URL)
	t.Setenv("GITHUB_REPOSITORY", "")
	return s
}

func (s *autoChannelGitHubServer) setIssue(number int, payload map[string]any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.issues[number] = payload
}

func (s *autoChannelGitHubServer) setSequence(number int, payloads ...map[string]any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sequences[number] = payloads
}

func (s *autoChannelGitHubServer) setPermission(login, permission string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.permissions[login] = permission
}

func (s *autoChannelGitHubServer) requests() []recordedRequest {
	return s.rec.snapshot()
}

func autoChannelPayload(issue GitHubIssue, repo string, labels []string, mutate func(map[string]any)) map[string]any {
	createdAt := issue.CreatedAt
	if createdAt == "" {
		createdAt = "2026-12-26T10:00:00Z"
	}
	updatedAt := issue.UpdatedAt
	if updatedAt == "" {
		updatedAt = createdAt
	}
	author := issue.User.Login
	if author == "" {
		author = "tester"
	}
	payload := snapshotIssueResponse(issue.Number, repo, func(p map[string]any) {
		p["title"] = issue.Title
		p["body"] = issue.Body
		p["user"] = map[string]any{"login": author}
		p["created_at"] = createdAt
		p["updated_at"] = updatedAt
		githubLabels := make([]map[string]any, 0, len(labels))
		for i, name := range labels {
			githubLabels = append(githubLabels, map[string]any{
				"id":    i + 1,
				"name":  name,
				"color": "ededed",
			})
		}
		p["labels"] = githubLabels
	})
	if mutate != nil {
		mutate(payload)
	}
	return payload
}

func autoChannelRequestCount(requests []recordedRequest, method, pathPart string) int {
	count := 0
	for _, req := range requests {
		if req.Method == method && strings.Contains(req.Path, pathPart) {
			count++
		}
	}
	return count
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
	eventBytes, err := os.ReadFile(eventPath)
	if err != nil {
		t.Fatal(err)
	}
	gh := newAutoChannelGitHubServer(t)
	gh.setIssue(951, autoChannelPayload(*issue, DefaultRepo, issue.LabelNames(), nil))
	t.Setenv(AutoReviewEnableEnv, "1")
	t.Setenv(AutoReviewDailyLimitEnv, "1")

	outcome, err := AutoReviewIssue(repo, eventPath, true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if !outcome.Published || outcome.RecordType != "store" || outcome.CommitHash == "" {
		t.Fatalf("expected auto publish, got %+v", outcome)
	}
	afterEvent, err := os.ReadFile(eventPath)
	if err != nil || string(afterEvent) != string(eventBytes) {
		t.Fatalf("original event file must stay unchanged")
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
	requests := gh.requests()
	if autoChannelRequestCount(requests, http.MethodGet, "/repos/"+DefaultRepo+"/issues/951") != 2 {
		t.Fatalf("expected latest snapshot + strict pre-publish GET, got %+v", requests)
	}
	if autoChannelRequestCount(requests, http.MethodGet, "/collaborators/") != 0 {
		t.Fatalf("opened event must not require collaborator permission check")
	}
	if autoChannelRequestCount(requests, http.MethodPost, "/comments") != 1 {
		t.Fatalf("expected one comment after publish, got %+v", requests)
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
	if other.Floor == "3F" {
		t.Fatalf("fixture store-sh-002 must not already be 3F")
	}
	eventPath2 := autoChannelEventFile(t, repo, issue2, "opened")
	gh.setIssue(952, autoChannelPayload(*issue2, DefaultRepo, issue2.LabelNames(), nil))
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
	gh := newAutoChannelGitHubServer(t)
	t.Setenv(AutoReviewEnableEnv, "1")
	t.Setenv(AutoReviewDailyLimitEnv, "10")

	manual := autoTestIssue(953, "type/update", "status/ready", "status/reviewed")
	manual.Body = autoChannelUpdateBody(store, "2F")
	if outcome, err := AutoReviewIssue(repo, autoChannelEventFile(t, repo, manual, "opened"), true, true, now); err != nil || outcome.Published || !strings.Contains(outcome.Skipped, "人工") {
		t.Fatalf("manual reviewed issue must be left alone: %+v %v", outcome, err)
	}

	bad := autoTestIssue(954, "type/update", "status/ready")
	bad.Body = strings.Replace(autoChannelUpdateBody(store, "2F"), store.Name, "三月兽（人民广场店）", 1)
	gh.setIssue(954, autoChannelPayload(*bad, DefaultRepo, bad.LabelNames(), nil))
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
	gh := newAutoChannelGitHubServer(t)
	gh.setIssue(955, autoChannelPayload(*issue, DefaultRepo, issue.LabelNames(), nil))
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

func TestAutoChannelRejectsStaleEventAndTitleRepoMismatch(t *testing.T) {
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

	// The event body was edited after the event snapshot: latest body differs.
	stale := autoTestIssue(960, "type/update", "status/ready")
	stale.Body = autoChannelUpdateBody(store, "2F")
	latest := *stale
	latest.Body = autoChannelUpdateBody(store, "3F")
	latest.UpdatedAt = stale.CreatedAt
	gh.setIssue(960, autoChannelPayload(latest, DefaultRepo, latest.LabelNames(), func(p map[string]any) {
		p["updated_at"] = "2026-12-26T11:00:00Z"
	}))
	outcome, err := AutoReviewIssue(repo, autoChannelEventFile(t, repo, stale, "opened"), true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Published || !strings.Contains(outcome.Reason, "正文不一致") {
		t.Fatalf("stale event body must be rejected, got %+v", outcome)
	}

	// Title changed after the event.
	titleEvent := autoTestIssue(961, "type/update", "status/ready")
	titleEvent.Body = autoChannelUpdateBody(store, "2F")
	titleLatest := *titleEvent
	titleLatest.Title = "[测试] 自动审核（已改标题）"
	gh.setIssue(961, autoChannelPayload(titleLatest, DefaultRepo, titleLatest.LabelNames(), nil))
	outcome, err = AutoReviewIssue(repo, autoChannelEventFile(t, repo, titleEvent, "opened"), true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Published || !strings.Contains(outcome.Reason, "标题不一致") {
		t.Fatalf("changed title must be rejected, got %+v", outcome)
	}

	// Cross-repo response for the latest Issue fetch.
	repoEvent := autoTestIssue(962, "type/update", "status/ready")
	repoEvent.Body = autoChannelUpdateBody(store, "2F")
	gh.setIssue(962, autoChannelPayload(*repoEvent, "other/arkmap", repoEvent.LabelNames(), nil))
	outcome, err = AutoReviewIssue(repo, autoChannelEventFile(t, repo, repoEvent, "opened"), true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Published || !strings.Contains(outcome.Reason, "跨库") {
		t.Fatalf("cross-repo latest Issue must be rejected, got %+v", outcome)
	}

	if subject, _ := gitRun(repo, "log", "-1", "--pretty=%s"); !strings.Contains(subject, "baseline") {
		t.Fatalf("rejected events must not commit: %s", subject)
	}
}

func TestAutoChannelAllowsIntakeLabelAndTimeDifference(t *testing.T) {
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

	eventIssue := autoTestIssue(963, "type/update", "status/community-reported")
	eventIssue.Body = autoChannelUpdateBody(store, "2F")
	eventIssue.UpdatedAt = "2026-12-26T10:05:00Z"
	// Intake added known labels and changed updated_at.
	latest := *eventIssue
	latest.Labels = append(latest.Labels,
		GitHubLabel{Name: "status/ready"},
		GitHubLabel{Name: "source/github"},
		GitHubLabel{Name: "effort/one-minute"},
		GitHubLabel{Name: "help/need-confirmation"},
		GitHubLabel{Name: "city/shanghai"},
	)
	latest.UpdatedAt = "2026-12-26T10:06:00Z"
	gh.setIssue(963, autoChannelPayload(latest, DefaultRepo, latest.LabelNames(), nil))

	outcome, err := AutoReviewIssue(repo, autoChannelEventFile(t, repo, eventIssue, "opened"), true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if !outcome.Published || outcome.CommitHash == "" {
		t.Fatalf("intake-added known labels and timestamp change should publish, got %+v", outcome)
	}
	after, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	if got := autoTestStore(t, after, store.ID); got.Floor != "2F" {
		t.Fatalf("latest snapshot recomputation should apply floor 2F, got %s", got.Floor)
	}
}

func TestAutoChannelRiskAndManualTakeover(t *testing.T) {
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

	// Latest Issue gained a risk label after the event.
	riskEvent := autoTestIssue(964, "type/update", "status/ready")
	riskEvent.Body = autoChannelUpdateBody(store, "2F")
	riskLatest := *riskEvent
	riskLatest.Labels = append(append([]GitHubLabel{}, riskEvent.Labels...), GitHubLabel{Name: "risk/conflict"})
	gh.setIssue(964, autoChannelPayload(riskLatest, DefaultRepo, riskLatest.LabelNames(), nil))
	outcome, err := AutoReviewIssue(repo, autoChannelEventFile(t, repo, riskEvent, "opened"), true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Published || !strings.Contains(outcome.Skipped, "risk/conflict") {
		t.Fatalf("latest risk label must block auto publish, got %+v", outcome)
	}

	// Latest Issue was taken over by a human with status/reviewed.
	manualEvent := autoTestIssue(965, "type/update", "status/ready")
	manualEvent.Body = autoChannelUpdateBody(store, "2F")
	manualLatest := *manualEvent
	manualLatest.Labels = append(append([]GitHubLabel{}, manualEvent.Labels...), GitHubLabel{Name: "status/reviewed"})
	gh.setIssue(965, autoChannelPayload(manualLatest, DefaultRepo, manualLatest.LabelNames(), nil))
	outcome, err = AutoReviewIssue(repo, autoChannelEventFile(t, repo, manualEvent, "opened"), true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Published || !strings.Contains(outcome.Skipped, "人工") {
		t.Fatalf("human takeover must leave issue alone, got %+v", outcome)
	}

	// Latest Issue lost status/ready (label removed).
	lostEvent := autoTestIssue(966, "type/update", "status/ready")
	lostEvent.Body = autoChannelUpdateBody(store, "2F")
	lostLatest := *lostEvent
	lostLatest.Labels = []GitHubLabel{{Name: "type/update"}}
	gh.setIssue(966, autoChannelPayload(lostLatest, DefaultRepo, lostLatest.LabelNames(), nil))
	outcome, err = AutoReviewIssue(repo, autoChannelEventFile(t, repo, lostEvent, "opened"), true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Published || !strings.Contains(outcome.Reason, "标签缺失") {
		t.Fatalf("removed status/ready must block, got %+v", outcome)
	}

	if subject, _ := gitRun(repo, "log", "-1", "--pretty=%s"); !strings.Contains(subject, "baseline") {
		t.Fatalf("blocked issues must not commit: %s", subject)
	}
}

func TestAutoChannelPrePublishChangeStopsWithoutWritingOrComment(t *testing.T) {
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

	issue := autoTestIssue(967, "type/update", "status/ready")
	issue.Body = autoChannelUpdateBody(store, "2F")
	first := autoChannelPayload(*issue, DefaultRepo, issue.LabelNames(), nil)
	// Between decision and write, the Issue body changes (or a label is added).
	changed := autoChannelPayload(*issue, DefaultRepo, issue.LabelNames(), func(p map[string]any) {
		p["body"] = autoChannelUpdateBody(store, "3F")
		p["updated_at"] = "2026-12-26T11:30:00Z"
	})
	gh.setSequence(967, first, changed)

	outcome, err := AutoReviewIssue(repo, autoChannelEventFile(t, repo, issue, "opened"), true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Published || !strings.Contains(outcome.Skipped, "写入前") || !strings.Contains(outcome.Reason, "正文不一致") {
		t.Fatalf("pre-publish change must stop task, got %+v", outcome)
	}
	if subject, _ := gitRun(repo, "log", "-1", "--pretty=%s"); !strings.Contains(subject, "baseline") {
		t.Fatalf("pre-publish conflict must not commit: %s", subject)
	}
	after, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	if got := autoTestStore(t, after, store.ID); got.Floor != store.Floor {
		t.Fatalf("pre-publish conflict must not write data, got floor %s", got.Floor)
	}
	requests := gh.requests()
	if autoChannelRequestCount(requests, http.MethodPost, "/comments") != 0 ||
		autoChannelRequestCount(requests, http.MethodPost, "/labels") != 0 ||
		autoChannelRequestCount(requests, http.MethodDelete, "/labels/") != 0 {
		t.Fatalf("pre-publish conflict must not comment or change labels, got %+v", requests)
	}
}

func TestAutoChannelRequiresTokenForApplyButKeepsDryRun(t *testing.T) {
	repo := autoChannelRepo(t)
	now := time.Now().UTC()
	data, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	store := autoTestStore(t, data, "store-sh-001")
	issue := autoTestIssue(968, "type/update", "status/ready")
	issue.Body = autoChannelUpdateBody(store, "2F")
	eventPath := autoChannelEventFile(t, repo, issue, "opened")
	gh := newAutoChannelGitHubServer(t)
	gh.setIssue(968, autoChannelPayload(*issue, DefaultRepo, issue.LabelNames(), nil))
	t.Setenv(AutoReviewEnableEnv, "1")
	t.Setenv(AutoReviewDailyLimitEnv, "10")
	t.Setenv("GITHUB_TOKEN", "")

	outcome, err := AutoReviewIssue(repo, eventPath, true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Published || !strings.Contains(outcome.Skipped, "GITHUB_TOKEN") {
		t.Fatalf("apply without token must be refused, got %+v", outcome)
	}
	if len(gh.requests()) != 0 {
		t.Fatalf("no-token apply must not call GitHub API, got %+v", gh.requests())
	}
	if subject, _ := gitRun(repo, "log", "-1", "--pretty=%s"); !strings.Contains(subject, "baseline") {
		t.Fatalf("no-token apply must not commit: %s", subject)
	}

	// Dry-run still works without token (read-only fetch).
	dry, err := AutoReviewIssue(repo, eventPath, false, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if !dry.DryRun || dry.Published || !dry.Auto {
		t.Fatalf("dry-run without token must still succeed read-only, got %+v", dry)
	}
	requests := gh.requests()
	if len(requests) != 1 || requests[0].Method != http.MethodGet || requests[0].Header.Get("Authorization") != "" {
		t.Fatalf("dry-run without token must only GET without auth, got %+v", requests)
	}
}

func TestAutoChannelLabeledRequiresTrustedSender(t *testing.T) {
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

	issue := autoTestIssue(969, "type/update", "status/ready")
	issue.Body = autoChannelUpdateBody(store, "2F")
	gh.setIssue(969, autoChannelPayload(*issue, DefaultRepo, issue.LabelNames(), nil))

	// Ordinary author (no collaborator permission) cannot bypass via labeled.
	gh.setPermission("random-user", "none")
	outcome, err := AutoReviewIssue(repo, autoChannelEventFileWith(t, repo, issue, "labeled", "status/ready", "random-user", DefaultRepo), true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Published || !strings.Contains(outcome.Skipped, "未授权") {
		t.Fatalf("unauthorized labeled sender must be rejected, got %+v", outcome)
	}
	if len(gh.requests()) != 1 || autoChannelRequestCount(gh.requests(), http.MethodGet, "/collaborators/random-user/permission") != 1 {
		t.Fatalf("unauthorized labeled sender must only do the permission lookup, got %+v", gh.requests())
	}

	// Trusted triage collaborator can trigger via labeled.
	gh.setPermission("trusted-triage", "triage")
	outcome, err = AutoReviewIssue(repo, autoChannelEventFileWith(t, repo, issue, "labeled", "status/ready", "trusted-triage", DefaultRepo), true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if !outcome.Published {
		t.Fatalf("trusted triage labeled sender should publish, got %+v", outcome)
	}

	// github-actions[bot] (intake) is trusted without a permission lookup.
	gh2 := newAutoChannelGitHubServer(t)
	issue2 := autoTestIssue(970, "type/update", "status/ready")
	issue2.Body = autoChannelUpdateBody(autoTestStore(t, data, "store-sh-002"), "3F")
	gh2.setIssue(970, autoChannelPayload(*issue2, DefaultRepo, issue2.LabelNames(), nil))
	outcome, err = AutoReviewIssue(repo, autoChannelEventFileWith(t, repo, issue2, "labeled", "status/ready", "github-actions[bot]", DefaultRepo), true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if !outcome.Published {
		t.Fatalf("github-actions[bot] labeled sender should publish, got %+v", outcome)
	}
	if autoChannelRequestCount(gh2.requests(), http.MethodGet, "/collaborators/") != 0 {
		t.Fatalf("github-actions[bot] must not require permission lookup")
	}
}

func TestAutoChannelLabeledNonReadyLabelIgnored(t *testing.T) {
	repo := autoChannelRepo(t)
	now := time.Now().UTC()
	data, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	store := autoTestStore(t, data, "store-sh-001")
	gh := newAutoChannelGitHubServer(t)
	t.Setenv(AutoReviewEnableEnv, "1")
	issue := autoTestIssue(971, "type/update", "status/ready")
	issue.Body = autoChannelUpdateBody(store, "2F")
	gh.setIssue(971, autoChannelPayload(*issue, DefaultRepo, issue.LabelNames(), nil))
	outcome, err := AutoReviewIssue(repo, autoChannelEventFileWith(t, repo, issue, "labeled", "status/reviewed", "trusted-triage", DefaultRepo), true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Published || !strings.Contains(outcome.Skipped, "非 status/ready") {
		t.Fatalf("non-ready label event must be ignored, got %+v", outcome)
	}
	if len(gh.requests()) != 0 {
		t.Fatalf("non-ready label event must not call API")
	}
}

// autoChannelCommitAt creates an empty commit with a fixed committer timestamp
// so the Shanghai natural-day boundary can be exercised deterministically.
func autoChannelCommitAt(t *testing.T, repo, subject string, at time.Time) {
	t.Helper()
	cmd := exec.Command("git", "commit", "--allow-empty", "-m", subject)
	cmd.Dir = repo
	cmd.Env = append(os.Environ(),
		"GIT_AUTHOR_DATE="+at.UTC().Format(time.RFC3339),
		"GIT_COMMITTER_DATE="+at.UTC().Format(time.RFC3339),
	)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git commit at %s: %v %s", at.Format(time.RFC3339), err, out)
	}
}

func TestAutoChannelDailyQuotaUsesShanghaiNaturalDay(t *testing.T) {
	// 2026-12-27T16:00:00Z is 2026-12-28 00:00 Asia/Shanghai.
	shanghaiMidnight := time.Date(2026, 12, 27, 16, 0, 0, 0, time.UTC)
	before := shanghaiMidnight.Add(-time.Second)                 // 2026-12-27 23:59:59 +08:00
	utcMidnight := time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC) // 2026-12-28 08:00 +08:00
	after := shanghaiMidnight.Add(time.Second)

	cases := []struct {
		name      string
		now       time.Time
		want      int
		wantAfter int
	}{
		{"before Shanghai midnight", before, 1, 1},
		{"at Shanghai midnight", shanghaiMidnight, 0, 1},
		{"at UTC midnight same Shanghai day", utcMidnight, 0, 1},
		{"after Shanghai midnight", after, 0, 1},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			repo := autoChannelRepo(t)
			// An automatic commit on the previous Shanghai day (UTC already 12-28).
			autoChannelCommitAt(t, repo, autoCommitPrefix+"981 (update)", before)
			if got := countAutoPublishes(repo, tc.now); got != tc.want {
				t.Fatalf("count at %s = %d, want %d", tc.now.Format(time.RFC3339), got, tc.want)
			}
			// Adding one commit on the new Shanghai day increments the new day only.
			autoChannelCommitAt(t, repo, autoCommitPrefix+"982 (update)", after)
			if got := countAutoPublishes(repo, tc.now); got != tc.wantAfter {
				t.Fatalf("count after new-day commit at %s = %d, want %d", tc.now.Format(time.RFC3339), got, tc.wantAfter)
			}
			// The old Shanghai day still counts only its own commit.
			if got := countAutoPublishes(repo, before); got != 1 {
				t.Fatalf("old Shanghai day count changed: got %d, want 1", got)
			}
		})
	}

	// End-to-end: a commit made at 23:59:59 Shanghai time does not consume the
	// next Shanghai day's quota, even though its UTC date is already the next day.
	repo := autoChannelRepo(t)
	autoChannelCommitAt(t, repo, autoCommitPrefix+"983 (update)", before)
	now := after
	data, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	store := autoTestStore(t, data, "store-sh-001")
	issue := autoTestIssue(984, "type/update", "status/ready")
	issue.Body = autoChannelUpdateBody(store, "2F")
	gh := newAutoChannelGitHubServer(t)
	gh.setIssue(984, autoChannelPayload(*issue, DefaultRepo, issue.LabelNames(), nil))
	t.Setenv(AutoReviewEnableEnv, "1")
	t.Setenv(AutoReviewDailyLimitEnv, "1")
	outcome, err := AutoReviewIssue(repo, autoChannelEventFile(t, repo, issue, "opened"), true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if !outcome.Published || outcome.DailyCount != 1 {
		t.Fatalf("new Shanghai day should publish with count 1, got %+v", outcome)
	}
	// The same day's second publish is limited.
	other := autoTestStore(t, data, "store-sh-002")
	issue2 := autoTestIssue(985, "type/update", "status/ready")
	issue2.Body = autoChannelUpdateBody(other, "3F")
	gh.setIssue(985, autoChannelPayload(*issue2, DefaultRepo, issue2.LabelNames(), nil))
	limited, err := AutoReviewIssue(repo, autoChannelEventFile(t, repo, issue2, "opened"), true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if limited.Published || !strings.Contains(limited.Skipped, "额度") {
		t.Fatalf("expected daily limit skip on same Shanghai day, got %+v", limited)
	}
	// The next Shanghai natural day starts with a fresh quota even though the
	// previous auto-publish commit was created with the controlled clock.
	nextDay := now.Add(24 * time.Hour)
	recovered, err := AutoReviewIssue(repo, autoChannelEventFile(t, repo, issue2, "opened"), true, true, nextDay)
	if err != nil {
		t.Fatal(err)
	}
	if !recovered.Published || recovered.DailyCount != 1 {
		t.Fatalf("next Shanghai day should recover quota and publish with count 1, got %+v", recovered)
	}
}

func TestApplyIssueDailyLimitUsesShanghaiNaturalDay(t *testing.T) {
	// published_at stays absolute; day comparison uses Asia/Shanghai.
	at := "2026-12-27T16:00:00Z" // 2026-12-28 00:00 +08:00
	if got := shanghaiDayOf(&at); got != "2026-12-28" {
		t.Fatalf("shanghaiDayOf(%s) = %q, want 2026-12-28", at, got)
	}
	justBefore := "2026-12-27T15:59:59Z" // 2026-12-27 23:59:59 +08:00
	if got := shanghaiDayOf(&justBefore); got != "2026-12-27" {
		t.Fatalf("shanghaiDayOf(%s) = %q, want 2026-12-27", justBefore, got)
	}
	utcMidnight := "2026-12-28T00:00:00Z" // still 2026-12-28 in Shanghai
	if got := shanghaiDayOf(&utcMidnight); got != "2026-12-28" {
		t.Fatalf("shanghaiDayOf(%s) = %q, want 2026-12-28", utcMidnight, got)
	}
	legacy := "2026-12-28"
	if got := shanghaiDayOf(&legacy); got != "2026-12-28" {
		t.Fatalf("legacy date-only day changed: %q", got)
	}
	if got := shanghaiDayOf(nil); got != "" {
		t.Fatalf("nil timestamp should yield empty day, got %q", got)
	}

	// Full ApplyIssue run at 2026-12-28 00:30 Shanghai (UTC still 12-27):
	// 20 stores published on the previous Shanghai day must not block today,
	// while 20 published today must block.
	repo := autoChannelRepo(t)
	now := time.Date(2026, 12, 27, 16, 30, 0, 0, time.UTC)
	data, err := LoadData(repo)
	if err != nil {
		t.Fatal(err)
	}
	prevDay := "2026-12-27T15:59:59Z"
	for i := 1; i <= 20; i++ {
		s := autoTestStore(t, data, "store-sh-"+fmt.Sprintf("%03d", i))
		s.Review = &Review{PublishedAt: ptr(prevDay)}
		if err := WriteJSON(filepath.Join(repo, "data", "stores", s.ID+".json"), s); err != nil {
			t.Fatal(err)
		}
	}
	gh := newAutoChannelGitHubServer(t)
	store := autoTestStore(t, data, "store-sh-001")
	issue := autoTestIssue(986, "type/update", "status/reviewed")
	issue.Body = autoChannelUpdateBody(store, "2F")
	gh.setIssue(986, autoChannelPayload(*issue, DefaultRepo, issue.LabelNames(), nil))
	t.Setenv("GITHUB_REPOSITORY", DefaultRepo)
	t.Setenv("GITHUB_TOKEN", "")
	outcome, err := ApplyIssue(repo, autoChannelEventFile(t, repo, issue, "labeled"), true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if !outcome.Published {
		t.Fatalf("previous Shanghai day count must not block today, got %+v", outcome)
	}

	repo2 := autoChannelRepo(t)
	data2, err := LoadData(repo2)
	if err != nil {
		t.Fatal(err)
	}
	todayAt := "2026-12-27T16:00:00Z" // 2026-12-28 00:00 +08:00
	for i := 1; i <= 20; i++ {
		s := autoTestStore(t, data2, "store-sh-"+fmt.Sprintf("%03d", i))
		s.Review = &Review{PublishedAt: ptr(todayAt)}
		if err := WriteJSON(filepath.Join(repo2, "data", "stores", s.ID+".json"), s); err != nil {
			t.Fatal(err)
		}
	}
	issue2 := autoTestIssue(987, "type/update", "status/reviewed")
	issue2.Body = autoChannelUpdateBody(autoTestStore(t, data2, "store-sh-001"), "2F")
	gh.setIssue(987, autoChannelPayload(*issue2, DefaultRepo, issue2.LabelNames(), nil))
	limited, err := ApplyIssue(repo2, autoChannelEventFile(t, repo2, issue2, "labeled"), true, true, now)
	if err != nil {
		t.Fatal(err)
	}
	if limited.Published || limited.Skipped != "daily limit reached" {
		t.Fatalf("same Shanghai day 20/20 must be limited, got %+v", limited)
	}
}
