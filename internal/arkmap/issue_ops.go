package arkmap

import (
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

func writeIssueResult(root string, result IssueResult) error {
	return WriteJSON(filepath.Join(root, "issue-result.json"), result)
}

func appendGitHubOutput(lines []string) {
	path := os.Getenv("GITHUB_OUTPUT")
	if path == "" {
		return
	}
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	_, _ = f.WriteString(strings.Join(lines, "\n") + "\n")
}

func isClosedIssueState(state string) bool {
	normalized := strings.ToLower(strings.TrimSpace(state))
	return normalized == "closed" || normalized == "completed" || normalized == "not_planned"
}

func skipIntakeResult(root string, event *IssueEvent, issue *GitHubIssue, reason string) (IssueResult, error) {
	action := ""
	if event != nil {
		action = event.Action
	}
	result := IssueResult{
		Action:  action,
		Issue:   issue.Number,
		Skipped: reason,
	}
	if err := writeIssueResult(root, result); err != nil {
		return result, err
	}
	return result, nil
}

func IssueIntake(root, eventPath string, dryRun bool, now time.Time) (IssueResult, error) {
	event, err := ReadEvent(eventPath)
	if err != nil {
		return IssueResult{}, err
	}
	if event.Issue == nil {
		return IssueResult{}, fmt.Errorf("event 中缺少 issue")
	}
	issue := event.Issue
	repo := event.RepoName()
	if repo == "" {
		repo = os.Getenv("GITHUB_REPOSITORY")
	}
	labels := issue.LabelNames()
	client := NewGitHubClientExact(repo, os.Getenv("GITHUB_TOKEN"))
	hasToken := repo != "" && client.Token != ""

	if event.Action == "edited" && (containsString(labels, "status/reviewed") || containsString(labels, "status/published")) {
		comment := "⚠️ 这条投稿在确认/发布后正文被修改，已撤销 `status/reviewed` / `status/published`，请重新核对后由有权限的协作者再次添加 `status/reviewed`。"
		result := IssueResult{
			Action:       "revoke-confirmation",
			Issue:        issue.Number,
			Comment:      comment,
			AddLabels:    []string{"status/community-reported"},
			RemoveLabels: []string{"status/reviewed", "status/published"},
		}
		if err := writeIssueResult(root, result); err != nil {
			return result, err
		}
		if !dryRun && hasToken {
			for _, name := range result.RemoveLabels {
				_ = client.RemoveLabel(issue.Number, name)
			}
			_ = client.AddLabels(issue.Number, result.AddLabels)
			_ = client.Comment(issue.Number, comment)
		}
		return result, nil
	}

	// Closed submissions must never be marked ready or otherwise mutated by
	// intake. Check the event state first, then the live GitHub state to close
	// the race where an issue is closed between event delivery and job run.
	if isClosedIssueState(issue.State) {
		return skipIntakeResult(root, event, issue, "issue is closed; skip intake")
	}
	if hasToken {
		latestState, stateErr := client.FetchIssueState(issue.Number)
		if stateErr != nil {
			return skipIntakeResult(root, event, issue, "无法确认最新 Issue 状态，跳过 intake")
		}
		if isClosedIssueState(latestState) {
			return skipIntakeResult(root, event, issue, "issue is closed; skip intake")
		}
	}

	data, err := LoadData(root)
	if err != nil {
		return IssueResult{}, err
	}
	sub, _, _, resolvedType := IssueToSubmission(*issue)
	validation, err := ValidateSubmission(root, data, sub, now)
	if err != nil {
		return IssueResult{}, err
	}
	labelPlan := ComputeIssueLabels(sub, validation, labels)
	comment := BuildIssueComment(sub, validation)
	result := IssueResult{
		Action:              event.Action,
		Issue:               issue.Number,
		Type:                resolvedType,
		Valid:               validation.Valid,
		Errors:              validation.Errors,
		Warnings:            validation.Warnings,
		DuplicateCandidates: validation.DuplicateCandidates,
		AddLabels:           labelPlan.Add,
		RemoveLabels:        labelPlan.Remove,
		Comment:             comment,
	}
	if err := writeIssueResult(root, result); err != nil {
		return result, err
	}
	appendGitHubOutput([]string{
		fmt.Sprintf("valid=%t", validation.Valid),
		"type=" + resolvedType,
		"add_labels=" + strings.Join(labelPlan.Add, ","),
		"remove_labels=" + strings.Join(labelPlan.Remove, ","),
	})
	if !dryRun && hasToken {
		for _, name := range labelPlan.Remove {
			_ = client.RemoveLabel(issue.Number, name)
		}
		if err := client.AddLabels(issue.Number, labelPlan.Add); err != nil {
			return result, err
		}
		if err := client.Comment(issue.Number, comment); err != nil {
			return result, err
		}
	}
	return result, nil
}

type ApplyOutcome struct {
	Published        bool     `json:"published,omitempty"`
	Already          bool     `json:"already_published,omitempty"`
	Skipped          string   `json:"skipped,omitempty"`
	DryRun           bool     `json:"dry_run,omitempty"`
	Issue            int      `json:"issue,omitempty"`
	Reviewer         string   `json:"reviewer,omitempty"`
	Type             string   `json:"type,omitempty"`
	RecordType       string   `json:"record_type,omitempty"`
	RecordID         string   `json:"record_id,omitempty"`
	Changes          []string `json:"changes,omitempty"`
	CommitHash       string   `json:"commit_hash,omitempty"`
	ValidationErrors []string `json:"validation_errors,omitempty"`
}

// shanghaiDayOf returns the Asia/Shanghai natural day (YYYY-MM-DD) of an
// absolute review timestamp. Stored timestamps stay absolute (RFC3339); only
// the day comparison uses UTC+8. Legacy date-only values are treated as-is.
func shanghaiDayOf(value *string) string {
	if value == nil {
		return ""
	}
	raw := strings.TrimSpace(*value)
	if raw == "" {
		return ""
	}
	if t, err := time.Parse(time.RFC3339, raw); err == nil {
		return TodayString(t)
	}
	if len(raw) >= 10 {
		return raw[:10]
	}
	return ""
}

func gitRun(root string, args ...string) (string, error) {
	return gitRunEnv(root, nil, args...)
}

func gitRunEnv(root string, env []string, args ...string) (string, error) {
	cmd := exec.Command("git", args...)
	cmd.Dir = root
	if len(env) > 0 {
		cmd.Env = append(os.Environ(), env...)
	}
	out, err := cmd.CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

func replaceIssueStatus(client *GitHubClient, number int, current, next []string) {
	if client == nil || client.Token == "" {
		return
	}
	for _, name := range current {
		_ = client.RemoveLabel(number, name)
	}
	if len(next) > 0 {
		_ = client.AddLabels(number, next)
	}
}

func ApplyIssue(root, eventPath string, apply, noPush bool, now time.Time) (ApplyOutcome, error) {
	event, err := ReadEvent(eventPath)
	if err != nil {
		return ApplyOutcome{}, err
	}
	if event.Issue == nil {
		return ApplyOutcome{}, fmt.Errorf("event 中缺少 issue")
	}
	issue := event.Issue
	repo := event.RepoName()
	if repo == "" {
		repo = os.Getenv("GITHUB_REPOSITORY")
	}
	labels := issue.LabelNames()
	labelName := ""
	if event.Label != nil {
		labelName = event.Label.Name
	}
	reviewer := event.Reviewer()
	if labelName != "" && labelName != "status/reviewed" {
		return ApplyOutcome{Skipped: fmt.Sprintf("label %s is not status/reviewed", labelName)}, nil
	}
	if !containsString(labels, "status/reviewed") && labelName != "status/reviewed" {
		return ApplyOutcome{Skipped: "issue has no status/reviewed label"}, nil
	}

	data, err := LoadData(root)
	if err != nil {
		return ApplyOutcome{}, err
	}
	today := TodayString(now)
	nowIso := NowISO(now)
	client := NewGitHubClientExact(repo, os.Getenv("GITHUB_TOKEN"))
	hasToken := repo != "" && client.Token != ""
	comment := func(body string) {
		if hasToken {
			_ = client.Comment(issue.Number, body)
		}
	}
	closeIssue := func() {
		if hasToken && issue.State == "open" {
			_ = client.CloseIssue(issue.Number)
		}
	}

	already := issue.HasLabel("status/published")
	if !already {
		for _, s := range data.Stores {
			if s.Review != nil && s.Review.SourceIssue != nil && *s.Review.SourceIssue == issue.Number {
				already = true
				break
			}
		}
	}
	if !already {
		for _, o := range data.Observations {
			if o.ID == "" {
				continue
			}
			// Observations do not carry review records in v1; published status is tracked via labels.
		}
	}
	if already {
		comment("ℹ️ 这条 Issue 已经发布过，Actions 不会重复写入数据。")
		replaceIssueStatus(client, issue.Number, []string{"status/reviewed", "status/ready", "status/community-reported"}, []string{"status/published"})
		closeIssue()
		return ApplyOutcome{Already: true, Issue: issue.Number}, nil
	}

	// Closed submissions must never be published. Check both the event state
	// and the live GitHub state; an unreachable state check fails closed.
	if isClosedIssueState(issue.State) {
		return ApplyOutcome{Skipped: "issue is closed", Issue: issue.Number}, nil
	}
	latestState := "open"
	if hasToken {
		state, stateErr := client.FetchIssueState(issue.Number)
		if stateErr != nil {
			return ApplyOutcome{Skipped: "无法确认最新 Issue 状态，跳过发布", Issue: issue.Number}, nil
		}
		latestState = state
		if !strings.EqualFold(strings.TrimSpace(latestState), "open") {
			return ApplyOutcome{Skipped: "issue is closed", Issue: issue.Number}, nil
		}
	}

	if apply && hasToken {
		permission, err := client.Permission(reviewer)
		if err != nil {
			return ApplyOutcome{}, err
		}
		if !containsString([]string{"admin", "maintain", "write", "triage"}, permission) {
			comment(fmt.Sprintf("⛔ @%s 没有 Triage 及以上权限，不能添加确认标签。审核权限只是能力，不是职责；如你是普通贡献者，可以补充来源或评论说明。", reviewer))
			replaceIssueStatus(client, issue.Number, []string{"status/reviewed"}, []string{"status/ready"})
			return ApplyOutcome{Skipped: fmt.Sprintf("permission denied for @%s: %s", reviewer, permission)}, nil
		}
	}

	publishedToday := 0
	for _, s := range data.Stores {
		if s.Review != nil && shanghaiDayOf(s.Review.PublishedAt) == today {
			publishedToday++
		}
	}
	if publishedToday >= 20 {
		comment(fmt.Sprintf("⏸️ 今日自动发布已达到上限（20 条），这条投稿会在后续继续处理；可先保留 status/reviewed 或由维护者手动发布。"))
		return ApplyOutcome{Skipped: "daily limit reached"}, nil
	}

	sub, _, _, resolvedType := IssueToSubmission(*issue)
	validation, err := ValidateSubmission(root, data, sub, now)
	if err != nil {
		return ApplyOutcome{}, err
	}
	if !validation.Valid {
		labelPlan := ComputeIssueLabels(sub, validation, nil)
		comment(fmt.Sprintf("❌ 自动发布前校验失败，已撤销确认状态：\n\n- %s\n\n请修正后由有权限的协作者重新添加 `status/reviewed`。", strings.Join(validation.Errors, "\n- ")))
		next := append([]string{"status/community-reported"}, labelPlan.Add...)
		replaceIssueStatus(client, issue.Number, []string{"status/reviewed"}, UniqueStrings(next))
		return ApplyOutcome{ValidationErrors: validation.Errors, Issue: issue.Number}, nil
	}

	applied := ApplySubmissionToData(sub, data, ApplyOptions{
		Root:     root,
		Issue:    issue,
		Reviewer: reviewer,
		Today:    today,
		Now:      nowIso,
	})
	if !applied.OK {
		comment("❌ 自动入库失败：" + applied.Error)
		replaceIssueStatus(client, issue.Number, []string{"status/reviewed"}, []string{"status/ready"})
		return ApplyOutcome{Skipped: "apply failed: " + applied.Error}, nil
	}
	if !apply {
		paths := make([]string, 0, len(applied.Changes))
		for _, c := range applied.Changes {
			paths = append(paths, c.Path)
		}
		return ApplyOutcome{
			DryRun:     true,
			Issue:      issue.Number,
			Reviewer:   reviewer,
			Type:       resolvedType,
			RecordType: applied.RecordType,
			RecordID:   applied.RecordID,
			Changes:    paths,
		}, nil
	}

	if hasToken {
		// Re-read the live issue immediately before writing data so a close or
		// reopen race between the first check and this point stops the publish.
		state, stateErr := client.FetchIssueState(issue.Number)
		if stateErr != nil {
			return ApplyOutcome{Skipped: "写入前无法确认最新 Issue 状态，已停止且未写入", Issue: issue.Number}, nil
		}
		if !strings.EqualFold(strings.TrimSpace(state), "open") {
			return ApplyOutcome{Skipped: "issue is closed", Issue: issue.Number}, nil
		}
	}
	for _, change := range applied.Changes {
		if err := WriteJSON(filepath.Join(root, change.Path), change.Content); err != nil {
			return ApplyOutcome{}, err
		}
	}
	if _, err := BuildAll(root, now); err != nil {
		return ApplyOutcome{}, err
	}
	if _, err := gitRun(root, "add", "data", "miniprogram/data", "review/data"); err != nil {
		return ApplyOutcome{}, err
	}
	commitMessage := fmt.Sprintf("data: publish issue #%d (%s)", issue.Number, resolvedType)
	if out, err := gitRun(root, "commit", "-m", commitMessage); err != nil {
		if !strings.Contains(strings.ToLower(out), "nothing to commit") && !strings.Contains(strings.ToLower(out), "no changes added") {
			return ApplyOutcome{}, fmt.Errorf("git commit failed: %v %s", err, out)
		}
	}
	if !noPush {
		if out, err := gitRun(root, "push"); err != nil {
			comment("⚠️ 数据已写入但推送失败，需要维护者排查：" + truncateRunes(err.Error()+" "+out, 300))
			return ApplyOutcome{}, fmt.Errorf("git push failed: %v %s", err, out)
		}
	}
	commitHash, _ := gitRun(root, "rev-parse", "--short", "HEAD")
	replaceIssueStatus(client, issue.Number, []string{"status/reviewed", "status/ready", "status/community-reported", "status/corroborated"}, []string{"status/published"})
	comment(fmt.Sprintf("✅ 已由 @%s 确认并自动入库。\n\n- 类型：%s\n- 记录：`%s`\n- 提交：`%s`\n\n数据构建与发布工作流会在本次推送后自动运行；如果后续发现错误，可以重新打开 Issue 或由维护者回滚提交。", reviewer, resolvedType, applied.RecordID, commitHash))
	if hasToken {
		_ = client.CloseIssue(issue.Number)
	}
	return ApplyOutcome{
		Published:  true,
		Issue:      issue.Number,
		Reviewer:   reviewer,
		Type:       resolvedType,
		RecordType: applied.RecordType,
		RecordID:   applied.RecordID,
		CommitHash: commitHash,
	}, nil
}

type LinkCheckResult struct {
	URL          string `json:"url"`
	OK           bool   `json:"ok"`
	Blocked      bool   `json:"blocked"`
	ManualReview bool   `json:"manual_review,omitempty"`
	Status       *int   `json:"status"`
	Error        string `json:"error,omitempty"`
	MS           int64  `json:"ms"`
}

type LinkReport struct {
	GeneratedAt  string            `json:"generated_at"`
	Total        int               `json:"total"`
	OK           int               `json:"ok"`
	Blocked      []LinkCheckResult `json:"blocked"`
	ManualReview []LinkCheckResult `json:"manual_review"`
	Unreachable  []LinkCheckResult `json:"unreachable"`
	Results      []LinkCheckResult `json:"results"`
}

// manualReviewHostSuffixes lists platforms whose links are verified by humans
// and must never be fetched automatically by link checking (they may require
// login or block crawlers, so an automated failure would be misleading).
var manualReviewHostSuffixes = []string{"xiaohongshu.com", "xhslink.com", "weixin.qq.com"}

func isManualReviewHost(hostname string) bool {
	host := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(hostname)), ".")
	if host == "" {
		return false
	}
	for _, suffix := range manualReviewHostSuffixes {
		if host == suffix || strings.HasSuffix(host, "."+suffix) {
			return true
		}
	}
	return false
}

func isManualReviewURL(raw string) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return false
	}
	return isManualReviewHost(u.Hostname())
}

func CheckLinks(root string, apply bool, timeout time.Duration, now time.Time) (LinkReport, error) {
	return checkLinksWithClient(root, apply, timeout, now, &http.Client{Timeout: timeout})
}

func checkLinksWithClient(root string, apply bool, timeout time.Duration, now time.Time, client *http.Client) (LinkReport, error) {
	data, err := LoadData(root)
	if err != nil {
		return LinkReport{}, err
	}
	urlSet := map[string]bool{}
	for _, s := range data.Stores {
		for _, src := range s.Sources {
			urlSet[src.URL] = true
		}
	}
	for _, b := range data.Boxes {
		for _, src := range b.Sources {
			urlSet[src.URL] = true
		}
	}
	for _, o := range data.Observations {
		urlSet[o.SourceURL] = true
	}
	urls := make([]string, 0, len(urlSet))
	for u := range urlSet {
		if u != "" {
			urls = append(urls, u)
		}
	}
	sort.Strings(urls)
	results := make([]LinkCheckResult, len(urls))
	sem := make(chan struct{}, 5)
	var wg sync.WaitGroup
	for i, u := range urls {
		wg.Add(1)
		go func(i int, u string) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			if isManualReviewURL(u) {
				results[i] = LinkCheckResult{
					URL:          u,
					ManualReview: true,
					Error:        "manual_review_required",
				}
				return
			}
			started := time.Now()
			req, err := http.NewRequest("GET", u, nil)
			res := LinkCheckResult{URL: u, MS: time.Since(started).Milliseconds()}
			if err != nil {
				res.Error = err.Error()
				results[i] = res
				return
			}
			req.Header.Set("User-Agent", "arkmap-link-check/0.1")
			resp, err := client.Do(req)
			if err != nil {
				res.Error = err.Error()
				res.MS = time.Since(started).Milliseconds()
				results[i] = res
				return
			}
			io.Copy(io.Discard, resp.Body)
			resp.Body.Close()
			res.Status = &resp.StatusCode
			res.OK = resp.StatusCode >= 200 && resp.StatusCode < 300
			res.Blocked = resp.StatusCode == 401 || resp.StatusCode == 403 || resp.StatusCode == 429
			res.MS = time.Since(started).Milliseconds()
			results[i] = res
		}(i, u)
	}
	wg.Wait()
	report := LinkReport{
		GeneratedAt:  NowISO(now),
		Total:        len(results),
		Blocked:      []LinkCheckResult{},
		ManualReview: []LinkCheckResult{},
		Unreachable:  []LinkCheckResult{},
		Results:      results,
	}
	for _, r := range results {
		if r.ManualReview {
			report.ManualReview = append(report.ManualReview, r)
		} else if r.OK {
			report.OK++
		} else if r.Blocked {
			report.Blocked = append(report.Blocked, r)
		} else {
			report.Unreachable = append(report.Unreachable, r)
		}
	}
	if apply {
		if err := WriteJSON(filepath.Join(root, "data", "manifest", "link-report.json"), report); err != nil {
			return report, err
		}
	}
	return report, nil
}

func JSONString(v any) string {
	b, _ := MarshalJSONIndent(v)
	return string(b)
}
