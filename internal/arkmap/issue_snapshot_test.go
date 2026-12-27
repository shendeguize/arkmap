package arkmap

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// snapshotIssueResponse mirrors the real GitHub REST "Get an issue" response
// shape (https://docs.github.com/rest/issues/issues#get-an-issue).
func snapshotIssueResponse(number int, repo string, mutate func(map[string]any)) map[string]any {
	payload := map[string]any{
		"url":            fmt.Sprintf("https://api.github.com/repos/%s/issues/%d", repo, number),
		"repository_url": fmt.Sprintf("https://api.github.com/repos/%s", repo),
		"labels_url":     fmt.Sprintf("https://api.github.com/repos/%s/issues/%d/labels{/name}", repo, number),
		"comments_url":   fmt.Sprintf("https://api.github.com/repos/%s/issues/%d/comments", repo, number),
		"events_url":     fmt.Sprintf("https://api.github.com/repos/%s/issues/%d/events", repo, number),
		"html_url":       fmt.Sprintf("https://github.com/%s/issues/%d", repo, number),
		"id":             1900000000 + number,
		"node_id":        "I_kwDOExample",
		"number":         number,
		"title":          "[投稿] 门店信息修正",
		"user": map[string]any{
			"login":      "contributor",
			"id":         12345,
			"node_id":    "U_kgDOExample",
			"avatar_url": "https://avatars.githubusercontent.com/u/12345?v=4",
			"html_url":   "https://github.com/contributor",
			"type":       "User",
			"site_admin": false,
		},
		"labels": []map[string]any{
			{
				"id":          101,
				"node_id":     "LA_kwDOExample1",
				"url":         fmt.Sprintf("https://api.github.com/repos/%s/labels/type%%2Fupdate", repo),
				"name":        "type/update",
				"color":       "bfd4f2",
				"default":     false,
				"description": "门店信息修正",
			},
			{
				"id":          102,
				"node_id":     "LA_kwDOExample2",
				"url":         fmt.Sprintf("https://api.github.com/repos/%s/labels/status%%2Fready", repo),
				"name":        "status/ready",
				"color":       "0e8a16",
				"default":     false,
				"description": "自动检查通过，可顺手确认",
			},
		},
		"state":              "open",
		"locked":             false,
		"assignee":           nil,
		"assignees":          []any{},
		"milestone":          nil,
		"comments":           0,
		"created_at":         "2026-12-20T08:00:00Z",
		"updated_at":         "2026-12-20T08:05:00Z",
		"closed_at":          nil,
		"author_association": "NONE",
		"active_lock_reason": nil,
		"body":               "### 关联门店ID\n\nstore-sh-001\n\n### 楼层\n\n2F\n",
		"reactions": map[string]any{
			"url":         "https://api.github.com/repos/x/issues/1/reactions",
			"total_count": 0,
			"+1":          0,
			"-1":          0,
			"laugh":       0,
			"hooray":      0,
			"confused":    0,
			"heart":       0,
			"rocket":      0,
			"eyes":        0,
		},
		"timeline_url":             "https://api.github.com/repos/x/issues/1/timeline",
		"performed_via_github_app": nil,
		"state_reason":             nil,
	}
	if mutate != nil {
		mutate(payload)
	}
	return payload
}

type snapshotRecorder struct {
	mu       sync.Mutex
	requests []recordedRequest
}

type recordedRequest struct {
	Method string
	Path   string
	Header http.Header
	Body   string
}

func (r *snapshotRecorder) add(req *http.Request) {
	body, _ := io.ReadAll(req.Body)
	r.mu.Lock()
	defer r.mu.Unlock()
	r.requests = append(r.requests, recordedRequest{
		Method: req.Method,
		Path:   req.URL.Path,
		Header: req.Header.Clone(),
		Body:   string(body),
	})
}

func (r *snapshotRecorder) snapshot() []recordedRequest {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]recordedRequest, len(r.requests))
	copy(out, r.requests)
	return out
}

func snapshotTestServer(t *testing.T, handler func(w http.ResponseWriter, r *http.Request)) (*httptest.Server, *GitHubClient, *snapshotRecorder) {
	t.Helper()
	rec := &snapshotRecorder{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rec.add(r)
		handler(w, r)
	}))
	t.Cleanup(srv.Close)
	client := &GitHubClient{
		Repo:    "shendeguize/arkmap",
		Token:   "test-token-not-real",
		BaseURL: srv.URL,
		HTTP:    srv.Client(),
	}
	return srv, client, rec
}

func snapshotWriteJSON(t *testing.T, w http.ResponseWriter, status int, payload any) {
	t.Helper()
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(payload); err != nil {
		t.Errorf("encode response: %v", err)
	}
}

func TestIssueSnapshotFetchReadsLatestIssue(t *testing.T) {
	_, client, rec := snapshotTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/repos/shendeguize/arkmap/issues/321" {
			t.Fatalf("unexpected request: %s %s", r.Method, r.URL.Path)
		}
		payload := snapshotIssueResponse(321, "shendeguize/arkmap", func(p map[string]any) {
			p["body"] = "### 关联门店ID\r\n\r\nstore-sh-001\r\n\r\n### 楼层\r\n\r\n2F\r\n"
		})
		snapshotWriteJSON(t, w, http.StatusOK, payload)
	})
	now := time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC)
	snap, err := client.FetchIssueSnapshot(321, now)
	if err != nil {
		t.Fatalf("FetchIssueSnapshot failed: %v", err)
	}
	if snap.Repo != "shendeguize/arkmap" || snap.Number != 321 || snap.Author != "contributor" {
		t.Fatalf("unexpected snapshot identity: %+v", snap)
	}
	if snap.State != "open" || snap.IsPullRequest {
		t.Fatalf("unexpected snapshot state: %+v", snap)
	}
	if snap.Title != "[投稿] 门店信息修正" {
		t.Fatalf("unexpected title: %q", snap.Title)
	}
	if strings.Contains(snap.Body, "\r") || !strings.Contains(snap.Body, "store-sh-001") {
		t.Fatalf("body should be CRLF-normalized: %q", snap.Body)
	}
	if snap.BodyHash != SHA256Hex(snap.Body) || snap.BodyHash == "" {
		t.Fatalf("unexpected body hash: %q", snap.BodyHash)
	}
	if got := strings.Join(snap.Labels, ","); got != "status/ready,type/update" {
		t.Fatalf("labels should be sorted and deduplicated, got %q", got)
	}
	if snap.CreatedAt != "2026-12-20T08:00:00Z" || snap.UpdatedAt != "2026-12-20T08:05:00Z" {
		t.Fatalf("unexpected timestamps: %+v", snap)
	}
	if snap.CapturedAt != "2026-12-20T09:00:00Z" {
		t.Fatalf("unexpected captured_at: %q", snap.CapturedAt)
	}
	requests := rec.snapshot()
	if len(requests) != 1 {
		t.Fatalf("expected exactly one request, got %d", len(requests))
	}
	req := requests[0]
	if req.Method != http.MethodGet || req.Body != "" {
		t.Fatalf("snapshot fetch must be a read-only GET without body: %+v", req)
	}
	if req.Header.Get("Accept") != "application/vnd.github+json" || req.Header.Get("X-GitHub-Api-Version") != "2022-11-28" {
		t.Fatalf("missing GitHub API headers: %+v", req.Header)
	}
	if req.Header.Get("Authorization") != "Bearer test-token-not-real" {
		t.Fatalf("expected bearer token header on read-only request")
	}
}

func TestIssueSnapshotFetchRejectsInvalidResponses(t *testing.T) {
	cases := []struct {
		name   string
		number int
		status int
		mutate func(map[string]any)
		raw    string
		want   string
	}{
		{
			name:   "cross repo repository_url",
			number: 322,
			status: http.StatusOK,
			mutate: func(p map[string]any) { p["repository_url"] = "https://api.github.com/repos/other/arkmap" },
			want:   "跨库",
		},
		{
			name:   "cross repo html_url",
			number: 322,
			status: http.StatusOK,
			mutate: func(p map[string]any) { p["html_url"] = "https://github.com/other/arkmap/issues/322" },
			want:   "html_url",
		},
		{
			name:   "html_url number mismatch",
			number: 322,
			status: http.StatusOK,
			mutate: func(p map[string]any) { p["html_url"] = "https://github.com/shendeguize/arkmap/issues/999" },
			want:   "html_url",
		},
		{
			name:   "number mismatch",
			number: 322,
			status: http.StatusOK,
			mutate: func(p map[string]any) { p["number"] = 323 },
			want:   "编号不一致",
		},
		{
			name:   "closed issue",
			number: 322,
			status: http.StatusOK,
			mutate: func(p map[string]any) {
				p["state"] = "closed"
				p["closed_at"] = "2026-12-21T00:00:00Z"
				p["state_reason"] = "completed"
			},
			want: "仅接受 open",
		},
		{
			name:   "pull request",
			number: 322,
			status: http.StatusOK,
			mutate: func(p map[string]any) {
				p["pull_request"] = map[string]any{
					"url":       "https://api.github.com/repos/shendeguize/arkmap/pulls/322",
					"html_url":  "https://github.com/shendeguize/arkmap/pull/322",
					"diff_url":  "https://github.com/shendeguize/arkmap/pull/322.diff",
					"patch_url": "https://github.com/shendeguize/arkmap/pull/322.patch",
				}
			},
			want: "Pull Request",
		},
		{
			name:   "missing author",
			number: 322,
			status: http.StatusOK,
			mutate: func(p map[string]any) { p["user"] = nil },
			want:   "作者",
		},
		{
			name:   "empty title",
			number: 322,
			status: http.StatusOK,
			mutate: func(p map[string]any) { p["title"] = "  " },
			want:   "标题为空",
		},
		{
			name:   "invalid created_at",
			number: 322,
			status: http.StatusOK,
			mutate: func(p map[string]any) { p["created_at"] = "not-a-time" },
			want:   "创建时间格式异常",
		},
		{
			name:   "updated before created",
			number: 322,
			status: http.StatusOK,
			mutate: func(p map[string]any) { p["updated_at"] = "2026-12-19T08:00:00Z" },
			want:   "早于创建时间",
		},
		{
			name:   "empty label name",
			number: 322,
			status: http.StatusOK,
			mutate: func(p map[string]any) {
				p["labels"] = []map[string]any{{"id": 1, "name": " ", "color": "ffffff"}}
			},
			want: "空标签名",
		},
		{
			name:   "malformed json",
			number: 322,
			status: http.StatusOK,
			raw:    "{not json",
			want:   "解析",
		},
		{
			name:   "api 404",
			number: 322,
			status: http.StatusNotFound,
			raw:    `{"message":"Not Found","documentation_url":"https://docs.github.com/rest/issues/issues#get-an-issue","status":"404"}`,
			want:   "404",
		},
		{
			name:   "api 500",
			number: 322,
			status: http.StatusInternalServerError,
			raw:    `{"message":"Server Error"}`,
			want:   "500",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, client, _ := snapshotTestServer(t, func(w http.ResponseWriter, r *http.Request) {
				if tc.raw != "" {
					w.Header().Set("Content-Type", "application/json; charset=utf-8")
					w.WriteHeader(tc.status)
					_, _ = io.WriteString(w, tc.raw)
					return
				}
				snapshotWriteJSON(t, w, tc.status, snapshotIssueResponse(tc.number, "shendeguize/arkmap", tc.mutate))
			})
			if _, err := client.FetchIssueSnapshot(tc.number, time.Now().UTC()); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("expected error containing %q, got %v", tc.want, err)
			}
		})
	}
}

func TestIssueSnapshotFetchRejectsBadInputs(t *testing.T) {
	_, client, rec := snapshotTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		t.Fatalf("no request should be sent for invalid input")
	})
	if _, err := client.FetchIssueSnapshot(0, time.Now().UTC()); err == nil {
		t.Fatalf("expected error for zero issue number")
	}
	client.Repo = ""
	if _, err := client.FetchIssueSnapshot(1, time.Now().UTC()); err == nil {
		t.Fatalf("expected error for empty repo")
	}
	var nilClient *GitHubClient
	if _, err := nilClient.FetchIssueSnapshot(1, time.Now().UTC()); err == nil {
		t.Fatalf("expected error for nil client")
	}
	if len(rec.snapshot()) != 0 {
		t.Fatalf("invalid inputs must not hit the network")
	}
}

func snapshotFixture(t *testing.T) IssueSnapshot {
	t.Helper()
	_, client, _ := snapshotTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		snapshotWriteJSON(t, w, http.StatusOK, snapshotIssueResponse(321, "shendeguize/arkmap", nil))
	})
	snap, err := client.FetchIssueSnapshot(321, time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatalf("fixture fetch failed: %v", err)
	}
	return snap
}

func TestIssueSnapshotVerifyExactMatchAndInitialNewLabels(t *testing.T) {
	base := snapshotFixture(t)
	now := time.Date(2026, 12, 20, 9, 10, 0, 0, time.UTC)
	if v := VerifyIssueSnapshot(base, base, SnapshotVerifyOptions{Now: now}); !v.OK {
		t.Fatalf("identical snapshot should verify: %+v", v)
	}

	// Initial review: intake added known workflow labels after the snapshot.
	afterIntake := base
	afterIntake.Labels = append([]string{}, base.Labels...)
	afterIntake.Labels = append(afterIntake.Labels, "status/ready", "source/github", "effort/one-minute")
	afterIntake.UpdatedAt = "2026-12-20T08:30:00Z"
	v := VerifyIssueSnapshot(base, afterIntake, SnapshotVerifyOptions{AllowNewLabels: true, Now: now})
	if !v.OK {
		t.Fatalf("initial review should accept known new labels: %+v", v)
	}
	if got := strings.Join(v.NewLabels, ","); got != "effort/one-minute,source/github" {
		t.Fatalf("unexpected new labels: %q", got)
	}

	// Second pre-publish check: same new labels must be rejected by default.
	v = VerifyIssueSnapshot(base, afterIntake, SnapshotVerifyOptions{Now: now})
	if v.OK || !strings.Contains(strings.Join(v.Reasons, ";"), "新标签") {
		t.Fatalf("strict verification must reject added labels: %+v", v)
	}

	// Explicit allowed new labels still reject sensitive authority labels.
	sensitive := base
	sensitive.Labels = append(append([]string{}, base.Labels...), "status/reviewed")
	sensitive.UpdatedAt = "2026-12-20T08:30:00Z"
	v = VerifyIssueSnapshot(base, sensitive, SnapshotVerifyOptions{AllowNewLabels: true, Now: now})
	if v.OK || !strings.Contains(strings.Join(v.Reasons, ";"), "敏感状态标签") {
		t.Fatalf("status/reviewed must never be accepted as a new label: %+v", v)
	}
	for _, name := range []string{"status/published", "status/disputed"} {
		s := base
		s.Labels = append(append([]string{}, base.Labels...), name)
		if v := VerifyIssueSnapshot(base, s, SnapshotVerifyOptions{AllowNewLabels: true, Now: now}); v.OK {
			t.Fatalf("%s must not be accepted as a new label: %+v", name, v)
		}
	}

	// Unknown labels are rejected even in initial-review mode.
	unknown := base
	unknown.Labels = append(append([]string{}, base.Labels...), "risk/unknown-new")
	unknown.UpdatedAt = "2026-12-20T08:30:00Z"
	v = VerifyIssueSnapshot(base, unknown, SnapshotVerifyOptions{AllowNewLabels: true, Now: now})
	if v.OK || !strings.Contains(strings.Join(v.Reasons, ";"), "未知新标签") {
		t.Fatalf("unknown labels must be rejected: %+v", v)
	}
	// Explicitly allowed custom label passes.
	v = VerifyIssueSnapshot(base, unknown, SnapshotVerifyOptions{
		AllowNewLabels:   true,
		AllowedNewLabels: []string{"risk/unknown-new"},
		Now:              now,
	})
	if !v.OK || len(v.NewLabels) != 1 || v.NewLabels[0] != "risk/unknown-new" {
		t.Fatalf("explicitly allowed new label should pass: %+v", v)
	}

	// Removed labels fail in both modes.
	removed := base
	removed.Labels = []string{"type/update"}
	removed.UpdatedAt = "2026-12-20T08:30:00Z"
	for _, allow := range []bool{false, true} {
		v = VerifyIssueSnapshot(base, removed, SnapshotVerifyOptions{AllowNewLabels: allow, Now: now})
		if v.OK || !strings.Contains(strings.Join(v.Reasons, ";"), "标签缺失") {
			t.Fatalf("removed labels must fail (allowNew=%v): %+v", allow, v)
		}
	}
}

func TestIssueSnapshotVerifyRejectsTamperingAndStaleBody(t *testing.T) {
	base := snapshotFixture(t)
	now := time.Date(2026, 12, 20, 9, 10, 0, 0, time.UTC)

	cases := []struct {
		name   string
		mutate func(*IssueSnapshot)
		want   string
	}{
		{"body edited after snapshot", func(s *IssueSnapshot) { s.Body = base.Body + "\n补充：楼层改为 3F" }, "正文不一致"},
		{"body hash tampered", func(s *IssueSnapshot) { s.BodyHash = SHA256Hex("other") }, "正文哈希"},
		{"title changed", func(s *IssueSnapshot) { s.Title = base.Title + "（已编辑）" }, "标题不一致"},
		{"author changed", func(s *IssueSnapshot) { s.Author = "someone-else" }, "作者不一致"},
		{"repo changed cross-repo", func(s *IssueSnapshot) { s.Repo = "other/arkmap" }, "跨库"},
		{"number changed", func(s *IssueSnapshot) { s.Number = 999 }, "编号不一致"},
		{"closed remotely", func(s *IssueSnapshot) { s.State = "closed" }, "不是 open"},
		{"pull request", func(s *IssueSnapshot) { s.IsPullRequest = true }, "Pull Request"},
		{"updated_at earlier", func(s *IssueSnapshot) { s.UpdatedAt = "2026-12-20T08:01:00Z" }, "更新时间早于快照"},
		{"updated_at changed strict", func(s *IssueSnapshot) { s.UpdatedAt = "2026-12-20T08:06:00Z" }, "更新时间已变化"},
		{"created_at changed", func(s *IssueSnapshot) { s.CreatedAt = "2026-12-20T08:00:01Z" }, "创建时间不一致"},
		{"bad timestamp", func(s *IssueSnapshot) { s.UpdatedAt = "yesterday" }, "更新时间格式异常"},
		{"bad body hash format", func(s *IssueSnapshot) { s.BodyHash = ""; s.Body = "changed" }, "正文不一致"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			actual := base
			actual.Labels = append([]string{}, base.Labels...)
			tc.mutate(&actual)
			v := VerifyIssueSnapshot(base, actual, SnapshotVerifyOptions{Now: now})
			if v.OK || !strings.Contains(strings.Join(v.Reasons, ";"), tc.want) {
				t.Fatalf("expected failure containing %q, got %+v", tc.want, v)
			}
		})
	}

	// Initial-review mode still rejects body/title/author tampering.
	edited := base
	edited.Body = base.Body + "\n改"
	edited.UpdatedAt = "2026-12-20T08:30:00Z"
	if v := VerifyIssueSnapshot(base, edited, SnapshotVerifyOptions{AllowNewLabels: true, Now: now}); v.OK {
		t.Fatalf("edited body must fail even when new labels are allowed: %+v", v)
	}

	// CRLF-only differences normalize to the same body.
	crlf := base
	crlf.Body = strings.ReplaceAll(base.Body, "\n", "\r\n")
	if v := VerifyIssueSnapshot(base, crlf, SnapshotVerifyOptions{Now: now}); !v.OK {
		t.Fatalf("CRLF-only difference should not fail: %+v", v)
	}
}

func TestIssueSnapshotVerifyFreshness(t *testing.T) {
	base := snapshotFixture(t) // captured 2026-12-20T09:00:00Z
	captured := time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC)

	// Within default max age (15m).
	if v := VerifyIssueSnapshot(base, base, SnapshotVerifyOptions{Now: captured.Add(10 * time.Minute)}); !v.OK || v.Stale {
		t.Fatalf("fresh snapshot should pass: %+v", v)
	}
	// Beyond default max age.
	v := VerifyIssueSnapshot(base, base, SnapshotVerifyOptions{Now: captured.Add(16 * time.Minute)})
	if v.OK || !v.Stale || !strings.Contains(strings.Join(v.Reasons, ";"), "陈旧") {
		t.Fatalf("stale snapshot must fail: %+v", v)
	}
	// Explicit max age.
	if v := VerifyIssueSnapshot(base, base, SnapshotVerifyOptions{MaxAge: time.Hour, Now: captured.Add(30 * time.Minute)}); !v.OK {
		t.Fatalf("snapshot within explicit max age should pass: %+v", v)
	}
	if v := VerifyIssueSnapshot(base, base, SnapshotVerifyOptions{MaxAge: time.Minute, Now: captured.Add(2 * time.Minute)}); v.OK || !v.Stale {
		t.Fatalf("snapshot beyond explicit max age must fail: %+v", v)
	}
	// Negative max age disables the age check.
	if v := VerifyIssueSnapshot(base, base, SnapshotVerifyOptions{MaxAge: -1, Now: captured.Add(24 * time.Hour)}); !v.OK {
		t.Fatalf("negative max age should disable age check: %+v", v)
	}
	// Missing or future captured_at fails.
	missing := base
	missing.CapturedAt = ""
	if v := VerifyIssueSnapshot(missing, missing, SnapshotVerifyOptions{Now: captured}); v.OK {
		t.Fatalf("missing captured_at must fail: %+v", v)
	}
	future := base
	future.CapturedAt = "2026-12-20T10:00:00Z"
	if v := VerifyIssueSnapshot(future, future, SnapshotVerifyOptions{Now: captured}); v.OK {
		t.Fatalf("future captured_at must fail: %+v", v)
	}
}

func TestIssueSnapshotVerifyBeforePublish(t *testing.T) {
	var handlerMu sync.Mutex
	current := snapshotIssueResponse(321, "shendeguize/arkmap", nil)
	var method string
	_, client, rec := snapshotTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		handlerMu.Lock()
		defer handlerMu.Unlock()
		method = r.Method
		snapshotWriteJSON(t, w, http.StatusOK, current)
	})
	base, err := client.FetchIssueSnapshot(321, time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 20, 9, 5, 0, 0, time.UTC)

	// Exact match before publish.
	actual, v, err := client.VerifyIssueBeforePublish(base, now)
	if err != nil {
		t.Fatalf("VerifyIssueBeforePublish failed: %v", err)
	}
	if !v.OK || actual.Number != 321 {
		t.Fatalf("expected OK before publish, got %+v actual=%+v", v, actual)
	}
	if method != http.MethodGet {
		t.Fatalf("pre-publish check must only GET, saw %s", method)
	}

	// A label was added after the snapshot: strict pre-publish check rejects.
	handlerMu.Lock()
	current = snapshotIssueResponse(321, "shendeguize/arkmap", func(p map[string]any) {
		p["updated_at"] = "2026-12-20T09:01:00Z"
		p["labels"] = append(p["labels"].([]map[string]any), map[string]any{
			"id": 103, "node_id": "LA_kwDOExample3", "name": "status/reviewed", "color": "5319e7",
		})
	})
	handlerMu.Unlock()
	_, v, err = client.VerifyIssueBeforePublish(base, now)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if v.OK || !strings.Contains(strings.Join(v.Reasons, ";"), "新标签") {
		t.Fatalf("new label before publish must fail strict check: %+v", v)
	}

	// Body edited between snapshot and publish (stale body).
	handlerMu.Lock()
	current = snapshotIssueResponse(321, "shendeguize/arkmap", func(p map[string]any) {
		p["updated_at"] = "2026-12-20T09:02:00Z"
		p["body"] = "### 关联门店ID\n\nstore-sh-002\n\n### 楼层\n\n3F\n"
	})
	handlerMu.Unlock()
	_, v, err = client.VerifyIssueBeforePublish(base, now)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if v.OK || !strings.Contains(strings.Join(v.Reasons, ";"), "正文不一致") {
		t.Fatalf("edited body before publish must fail: %+v", v)
	}

	// Issue closed between snapshot and publish.
	handlerMu.Lock()
	current = snapshotIssueResponse(321, "shendeguize/arkmap", func(p map[string]any) {
		p["state"] = "closed"
	})
	handlerMu.Unlock()
	if _, v, err = client.VerifyIssueBeforePublish(base, now); err == nil {
		// FetchIssueSnapshot rejects closed issues as errors.
		t.Fatalf("closed issue should be rejected by fetch, got verification %+v", v)
	}

	// Stale snapshot age is enforced in pre-publish verification.
	handlerMu.Lock()
	current = snapshotIssueResponse(321, "shendeguize/arkmap", nil)
	handlerMu.Unlock()
	_, v, err = client.VerifyIssueBeforePublish(base, time.Date(2026, 12, 20, 9, 30, 0, 0, time.UTC))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if v.OK || !v.Stale {
		t.Fatalf("stale snapshot must fail pre-publish check: %+v", v)
	}

	// Cross-repo expectation is rejected without any request.
	before := len(rec.snapshot())
	cross := base
	cross.Repo = "other/arkmap"
	_, v, err = client.VerifyIssueBeforePublish(cross, now)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if v.OK || !strings.Contains(strings.Join(v.Reasons, ";"), "跨库") {
		t.Fatalf("cross-repo expectation must fail: %+v", v)
	}
	if len(rec.snapshot()) != before {
		t.Fatalf("cross-repo check must not send a request")
	}

	// Network failure propagates as error.
	client.BaseURL = "http://127.0.0.1:1"
	if _, _, err = client.VerifyIssueBeforePublish(base, now); err == nil {
		t.Fatalf("expected fetch error to propagate")
	}

	// All observed requests were read-only GETs.
	for _, req := range rec.snapshot() {
		if req.Method != http.MethodGet || req.Body != "" {
			t.Fatalf("snapshot APIs must be read-only, saw %s %s body=%q", req.Method, req.Path, req.Body)
		}
		if req.Path != "/repos/shendeguize/arkmap/issues/321" {
			t.Fatalf("unexpected path: %s", req.Path)
		}
	}
}
