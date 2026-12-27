package arkmap

import (
	"encoding/json"
	"fmt"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

// DefaultIssueSnapshotMaxAge is the default maximum age of a snapshot when it
// is used for a pre-publish consistency check. A non-positive MaxAge disables
// the age check in SnapshotVerifyOptions.
const DefaultIssueSnapshotMaxAge = 15 * time.Minute

// issueSnapshotForbiddenNewLabels are labels that change publication
// authority. They are never accepted as "new labels" added after an initial
// review snapshot, even in AllowNewLabels mode.
var issueSnapshotForbiddenNewLabels = map[string]bool{
	"status/reviewed":  true,
	"status/published": true,
	"status/disputed":  true,
}

// IssueSnapshot is the immutable, read-only content of a GitHub Issue captured
// for later consistency verification. It contains no credentials.
type IssueSnapshot struct {
	Repo          string   `json:"repo"`
	Number        int      `json:"number"`
	Author        string   `json:"author"`
	Title         string   `json:"title"`
	Body          string   `json:"body"`
	BodyHash      string   `json:"body_hash"`
	Labels        []string `json:"labels"`
	State         string   `json:"state"`
	IsPullRequest bool     `json:"is_pull_request,omitempty"`
	CreatedAt     string   `json:"created_at"`
	UpdatedAt     string   `json:"updated_at"`
	CapturedAt    string   `json:"captured_at"`
}

// githubIssueSnapshotResponse mirrors the GitHub REST "Get an issue" response
// fields needed for snapshot verification, including pull_request detection.
type githubIssueSnapshotResponse struct {
	Number        int             `json:"number"`
	Title         string          `json:"title"`
	Body          string          `json:"body"`
	State         string          `json:"state"`
	HTMLURL       string          `json:"html_url"`
	RepositoryURL string          `json:"repository_url"`
	User          *GitHubUser     `json:"user"`
	Labels        []GitHubLabel   `json:"labels"`
	CreatedAt     string          `json:"created_at"`
	UpdatedAt     string          `json:"updated_at"`
	PullRequest   json.RawMessage `json:"pull_request"`
}

// FetchIssueSnapshot reads the latest Issue with a single read-only GET
// /repos/{repo}/issues/{number} request. It rejects cross-repo responses,
// number mismatches, closed issues, Pull Requests and malformed payloads.
func (c *GitHubClient) FetchIssueSnapshot(number int, now time.Time) (IssueSnapshot, error) {
	if c == nil || c.HTTP == nil {
		return IssueSnapshot{}, fmt.Errorf("GitHub 客户端未初始化")
	}
	repo := strings.TrimSpace(c.Repo)
	if repo == "" {
		return IssueSnapshot{}, fmt.Errorf("缺少仓库名，拒绝读取 Issue")
	}
	if number <= 0 {
		return IssueSnapshot{}, fmt.Errorf("无效的 issue 编号: %d", number)
	}
	data, _, err := c.Do("GET", fmt.Sprintf("/repos/%s/issues/%d", repo, number), nil)
	if err != nil {
		return IssueSnapshot{}, err
	}
	var payload githubIssueSnapshotResponse
	if err := json.Unmarshal(data, &payload); err != nil {
		return IssueSnapshot{}, fmt.Errorf("解析 GitHub Issue 响应失败: %w", err)
	}
	return buildIssueSnapshot(repo, number, payload, now)
}

func buildIssueSnapshot(repo string, number int, payload githubIssueSnapshotResponse, now time.Time) (IssueSnapshot, error) {
	repo = strings.TrimSpace(repo)
	if payload.Number != number {
		return IssueSnapshot{}, fmt.Errorf("Issue 编号不一致: 期望 %d，响应 %d", number, payload.Number)
	}
	if len(payload.PullRequest) > 0 && strings.TrimSpace(string(payload.PullRequest)) != "null" {
		return IssueSnapshot{}, fmt.Errorf("Issue #%d 实际是 Pull Request，拒绝作为投稿快照", number)
	}
	if strings.ToLower(strings.TrimSpace(payload.State)) != "open" {
		return IssueSnapshot{}, fmt.Errorf("Issue #%d 状态为 %q，仅接受 open", number, payload.State)
	}
	if !issueSnapshotRepoMatches(payload.RepositoryURL, repo) {
		return IssueSnapshot{}, fmt.Errorf("Issue #%d 仓库不一致（跨库响应），期望 %s", number, repo)
	}
	if payload.HTMLURL != "" && !issueSnapshotHTMLURLMatches(payload.HTMLURL, repo, number) {
		return IssueSnapshot{}, fmt.Errorf("Issue #%d html_url 与期望仓库或编号不一致", number)
	}
	if payload.User == nil || strings.TrimSpace(payload.User.Login) == "" {
		return IssueSnapshot{}, fmt.Errorf("Issue #%d 缺少作者信息", number)
	}
	title := strings.TrimSpace(payload.Title)
	if title == "" {
		return IssueSnapshot{}, fmt.Errorf("Issue #%d 标题为空", number)
	}
	createdAt, err := time.Parse(time.RFC3339, payload.CreatedAt)
	if err != nil {
		return IssueSnapshot{}, fmt.Errorf("Issue #%d 创建时间格式异常: %q", number, payload.CreatedAt)
	}
	updatedAt, err := time.Parse(time.RFC3339, payload.UpdatedAt)
	if err != nil {
		return IssueSnapshot{}, fmt.Errorf("Issue #%d 更新时间格式异常: %q", number, payload.UpdatedAt)
	}
	if updatedAt.Before(createdAt) {
		return IssueSnapshot{}, fmt.Errorf("Issue #%d 更新时间早于创建时间，数据异常", number)
	}
	labels, err := normalizeIssueSnapshotLabels(payload.Labels)
	if err != nil {
		return IssueSnapshot{}, fmt.Errorf("Issue #%d %w", number, err)
	}
	body := normalizeIssueSnapshotBody(payload.Body)
	return IssueSnapshot{
		Repo:          repo,
		Number:        number,
		Author:        strings.TrimSpace(payload.User.Login),
		Title:         title,
		Body:          body,
		BodyHash:      SHA256Hex(body),
		Labels:        labels,
		State:         "open",
		IsPullRequest: false,
		CreatedAt:     payload.CreatedAt,
		UpdatedAt:     payload.UpdatedAt,
		CapturedAt:    NowISO(now),
	}, nil
}

func issueSnapshotRepoMatches(repositoryURL, repo string) bool {
	raw := strings.TrimSpace(repositoryURL)
	if raw == "" || repo == "" {
		return false
	}
	idx := strings.LastIndex(strings.ToLower(raw), "/repos/")
	if idx < 0 {
		return false
	}
	got := strings.Trim(strings.TrimSpace(raw[idx+len("/repos/"):]), "/")
	return strings.EqualFold(got, repo)
}

func issueSnapshotHTMLURLMatches(htmlURL, repo string, number int) bool {
	parsed, err := url.Parse(strings.TrimSpace(htmlURL))
	if err != nil {
		return false
	}
	path := strings.Trim(parsed.Path, "/")
	parts := strings.Split(path, "/")
	if len(parts) != 4 {
		return false
	}
	gotRepo := parts[0] + "/" + parts[1]
	return strings.EqualFold(gotRepo, repo) && parts[2] == "issues" && parts[3] == strconv.Itoa(number)
}

func normalizeIssueSnapshotBody(body string) string {
	body = strings.ReplaceAll(body, "\r\n", "\n")
	body = strings.ReplaceAll(body, "\r", "\n")
	return body
}

func normalizeIssueSnapshotLabels(labels []GitHubLabel) ([]string, error) {
	seen := map[string]bool{}
	out := make([]string, 0, len(labels))
	for _, label := range labels {
		name := strings.TrimSpace(label.Name)
		if name == "" {
			return nil, fmt.Errorf("标签数据异常：存在空标签名")
		}
		if seen[name] {
			continue
		}
		seen[name] = true
		out = append(out, name)
	}
	sort.Strings(out)
	return out, nil
}

func normalizeIssueSnapshotLabelList(labels []string) []string {
	converted := make([]GitHubLabel, 0, len(labels))
	for _, name := range labels {
		converted = append(converted, GitHubLabel{Name: name})
	}
	out, err := normalizeIssueSnapshotLabels(converted)
	if err != nil {
		return nil
	}
	return out
}

func issueSnapshotKnownLabels() map[string]bool {
	known := make(map[string]bool, len(LabelDefs))
	for _, def := range LabelDefs {
		known[def.Name] = true
	}
	return known
}

// SnapshotVerifyOptions controls VerifyIssueSnapshot.
//
// AllowNewLabels is intended for initial review: labels added after the
// snapshot (for example status/ready, source/github, effort/one-minute) are
// accepted when they are known LabelDefs (or listed in AllowedNewLabels) and
// not in the forbidden publication-authority set. For a pre-publish check
// leave it false so the label set must match exactly.
//
// MaxAge defaults to DefaultIssueSnapshotMaxAge when zero; a negative value
// disables the snapshot age check. Now defaults to time.Now().UTC() when zero.
type SnapshotVerifyOptions struct {
	AllowNewLabels   bool
	MaxAge           time.Duration
	Now              time.Time
	AllowedNewLabels []string
}

// SnapshotVerification is the result of comparing an expected snapshot with
// the latest Issue snapshot. OK is true only when every check passes.
type SnapshotVerification struct {
	OK        bool     `json:"ok"`
	Reasons   []string `json:"reasons,omitempty"`
	NewLabels []string `json:"new_labels,omitempty"`
	Stale     bool     `json:"stale,omitempty"`
}

// VerifyIssueSnapshot checks that actual still matches expected: repository,
// number, open non-PR state, author, title, body (including body hash),
// labels, and timestamps. Any mismatch, malformed timestamp, cross-repo
// response or stale snapshot yields OK=false with reasons.
func VerifyIssueSnapshot(expected, actual IssueSnapshot, opts SnapshotVerifyOptions) SnapshotVerification {
	result := SnapshotVerification{OK: true}
	fail := func(reason string) {
		result.OK = false
		result.Reasons = append(result.Reasons, reason)
	}
	expRepo := strings.TrimSpace(expected.Repo)
	actRepo := strings.TrimSpace(actual.Repo)
	if expRepo == "" {
		fail("快照缺少仓库")
	} else if actRepo == "" {
		fail("远端快照缺少仓库")
	} else if !strings.EqualFold(expRepo, actRepo) {
		fail("仓库不一致（跨库）")
	}
	if expected.Number <= 0 {
		fail("快照缺少有效 Issue 编号")
	} else if actual.Number != expected.Number {
		fail(fmt.Sprintf("Issue 编号不一致: 期望 %d，实际 %d", expected.Number, actual.Number))
	}
	if expected.IsPullRequest {
		fail("快照对应 Pull Request，不是投稿 Issue")
	}
	if actual.IsPullRequest {
		fail("远端对象是 Pull Request，不是投稿 Issue")
	}
	if expected.State != "" && strings.ToLower(strings.TrimSpace(expected.State)) != "open" {
		fail("快照状态不是 open")
	}
	if strings.ToLower(strings.TrimSpace(actual.State)) != "open" {
		fail("远端 Issue 状态不是 open")
	}
	expAuthor := strings.TrimSpace(expected.Author)
	actAuthor := strings.TrimSpace(actual.Author)
	if expAuthor == "" {
		fail("快照缺少作者")
	} else if actAuthor == "" {
		fail("远端快照缺少作者")
	} else if !strings.EqualFold(expAuthor, actAuthor) {
		fail("作者不一致")
	}
	if strings.TrimSpace(expected.Title) == "" {
		fail("快照缺少标题")
	} else if strings.TrimSpace(actual.Title) == "" {
		fail("远端快照缺少标题")
	} else if strings.TrimSpace(expected.Title) != strings.TrimSpace(actual.Title) {
		fail("标题不一致")
	}
	expBody := normalizeIssueSnapshotBody(expected.Body)
	actBody := normalizeIssueSnapshotBody(actual.Body)
	expHash := SHA256Hex(expBody)
	actHash := SHA256Hex(actBody)
	if expected.BodyHash != "" && expected.BodyHash != expHash {
		fail("快照正文哈希与正文不一致")
	}
	if actual.BodyHash != "" && actual.BodyHash != actHash {
		fail("远端正文哈希与正文不一致")
	}
	if expBody != actBody || expHash != actHash {
		fail("正文不一致（快照正文已陈旧或被修改）")
	}

	expCreated, expCreatedErr := parseSnapshotTime(expected.CreatedAt)
	actCreated, actCreatedErr := parseSnapshotTime(actual.CreatedAt)
	if expCreatedErr != nil {
		fail("快照创建时间格式异常")
	}
	if actCreatedErr != nil {
		fail("远端创建时间格式异常")
	}
	if expCreatedErr == nil && actCreatedErr == nil && !expCreated.Equal(actCreated) {
		fail("创建时间不一致")
	}
	expUpdated, expUpdatedErr := parseSnapshotTime(expected.UpdatedAt)
	actUpdated, actUpdatedErr := parseSnapshotTime(actual.UpdatedAt)
	if expUpdatedErr != nil {
		fail("快照更新时间格式异常")
	}
	if actUpdatedErr != nil {
		fail("远端更新时间格式异常")
	}
	if expUpdatedErr == nil && actUpdatedErr == nil {
		if actUpdated.Before(expUpdated) {
			fail("远端更新时间早于快照，数据异常")
		} else if !opts.AllowNewLabels && !actUpdated.Equal(expUpdated) {
			fail("Issue 更新时间已变化，需重新采集快照")
		}
	}
	if expUpdatedErr == nil && expCreatedErr == nil && expUpdated.Before(expCreated) {
		fail("快照更新时间早于创建时间")
	}
	if actUpdatedErr == nil && actCreatedErr == nil && actUpdated.Before(actCreated) {
		fail("远端更新时间早于创建时间")
	}

	maxAge := opts.MaxAge
	if maxAge == 0 {
		maxAge = DefaultIssueSnapshotMaxAge
	}
	if maxAge > 0 {
		now := opts.Now
		if now.IsZero() {
			now = time.Now().UTC()
		}
		captured, err := parseSnapshotTime(expected.CapturedAt)
		if err != nil {
			fail("快照捕获时间格式异常")
		} else if captured.After(now.Add(time.Minute)) {
			fail("快照捕获时间晚于当前时间")
		} else if now.Sub(captured) > maxAge {
			result.Stale = true
			fail("快照已超过有效期，正文可能陈旧")
		}
	}

	expLabels := normalizeIssueSnapshotLabelList(expected.Labels)
	actLabels, labelErr := normalizeIssueSnapshotLabels(labelsFromStrings(actual.Labels))
	if labelErr != nil {
		fail("远端标签数据异常")
	} else {
		expSet := map[string]bool{}
		for _, name := range expLabels {
			expSet[name] = true
		}
		actSet := map[string]bool{}
		for _, name := range actLabels {
			actSet[name] = true
		}
		var missing []string
		for _, name := range expLabels {
			if !actSet[name] {
				missing = append(missing, name)
			}
		}
		if len(missing) > 0 {
			fail("标签缺失: " + strings.Join(missing, ", "))
		}
		var added []string
		for _, name := range actLabels {
			if !expSet[name] {
				added = append(added, name)
			}
		}
		if len(added) > 0 {
			if !opts.AllowNewLabels {
				fail("出现新标签: " + strings.Join(added, ", "))
			} else {
				known := issueSnapshotKnownLabels()
				allowedExtra := map[string]bool{}
				for _, name := range opts.AllowedNewLabels {
					allowedExtra[strings.TrimSpace(name)] = true
				}
				for _, name := range added {
					switch {
					case issueSnapshotForbiddenNewLabels[name]:
						fail("新增了敏感状态标签: " + name)
					case !known[name] && !allowedExtra[name]:
						fail("出现未知新标签: " + name)
					default:
						result.NewLabels = append(result.NewLabels, name)
					}
				}
			}
		}
	}
	return result
}

func labelsFromStrings(names []string) []GitHubLabel {
	out := make([]GitHubLabel, 0, len(names))
	for _, name := range names {
		out = append(out, GitHubLabel{Name: name})
	}
	return out
}

func parseSnapshotTime(value string) (time.Time, error) {
	t, err := time.Parse(time.RFC3339, strings.TrimSpace(value))
	if err != nil {
		return time.Time{}, err
	}
	return t, nil
}

// VerifyIssueBeforePublish is the second pre-publish consistency check. It
// fetches the latest Issue with a read-only GET and strictly verifies it
// against the expected snapshot: labels must match exactly (no new labels),
// title/body/author/repo/number/state/timestamps must be unchanged, and the
// snapshot must be fresh. On fetch failure an error is returned; on a
// verification mismatch it returns the latest snapshot, OK=false and nil error.
func (c *GitHubClient) VerifyIssueBeforePublish(expected IssueSnapshot, now time.Time) (IssueSnapshot, SnapshotVerification, error) {
	if c == nil || c.HTTP == nil {
		return IssueSnapshot{}, SnapshotVerification{}, fmt.Errorf("GitHub 客户端未初始化")
	}
	if expected.Number <= 0 {
		return IssueSnapshot{}, SnapshotVerification{}, fmt.Errorf("无效的 issue 编号: %d", expected.Number)
	}
	expectedRepo := strings.TrimSpace(expected.Repo)
	clientRepo := strings.TrimSpace(c.Repo)
	if expectedRepo == "" || clientRepo == "" || !strings.EqualFold(expectedRepo, clientRepo) {
		verification := SnapshotVerification{OK: false, Reasons: []string{"仓库不一致（跨库）"}}
		return IssueSnapshot{}, verification, nil
	}
	actual, err := c.FetchIssueSnapshot(expected.Number, now)
	if err != nil {
		return IssueSnapshot{}, SnapshotVerification{}, err
	}
	verification := VerifyIssueSnapshot(expected, actual, SnapshotVerifyOptions{
		AllowNewLabels: false,
		Now:            now,
	})
	return actual, verification, nil
}
