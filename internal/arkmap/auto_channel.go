package arkmap

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	// AutoReviewEnableEnv is the independent switch for the low-risk automatic
	// channel. When it is not explicitly enabled, the channel does nothing and
	// submissions stay on the human review path.
	AutoReviewEnableEnv = "ARKMAP_AUTO_REVIEW"
	// AutoReviewDailyLimitEnv is the independent daily quota for automatic
	// publishes. It is separate from the manual 20/day limit in apply-issue.
	AutoReviewDailyLimitEnv = "ARKMAP_AUTO_DAILY_LIMIT"
	DefaultAutoDailyLimit   = 10
	MaxAutoDailyLimit       = 100
	autoCommitPrefix        = "data: auto-publish issue #"
)

type AutoReviewOutcome struct {
	Auto          bool     `json:"auto"`
	Published     bool     `json:"published,omitempty"`
	Already       bool     `json:"already_published,omitempty"`
	DryRun        bool     `json:"dry_run,omitempty"`
	Skipped       string   `json:"skipped,omitempty"`
	Issue         int      `json:"issue,omitempty"`
	Type          string   `json:"type,omitempty"`
	RecordType    string   `json:"record_type,omitempty"`
	RecordID      string   `json:"record_id,omitempty"`
	ChangedFields []string `json:"changed_fields,omitempty"`
	Reason        string   `json:"reason,omitempty"`
	Reviewer      string   `json:"reviewer,omitempty"`
	CommitHash    string   `json:"commit_hash,omitempty"`
	DailyLimit    int      `json:"daily_limit,omitempty"`
	DailyCount    int      `json:"daily_count,omitempty"`
}

func AutoReviewEnabled() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(AutoReviewEnableEnv))) {
	case "1", "true", "on", "yes":
		return true
	}
	return false
}

func AutoReviewDailyLimit() int {
	raw := strings.TrimSpace(os.Getenv(AutoReviewDailyLimitEnv))
	if raw == "" {
		return DefaultAutoDailyLimit
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 0 {
		return DefaultAutoDailyLimit
	}
	if n > MaxAutoDailyLimit {
		return MaxAutoDailyLimit
	}
	return n
}

// countAutoPublishes counts today's automatic publishes from local git history.
// "Today" is the Asia/Shanghai natural day (UTC+8), derived from each commit's
// absolute committer timestamp; it never depends on the host TZ or UTC dates.
// It only reads commit metadata/subjects, never external URLs or other repos.
func countAutoPublishes(root string, now time.Time) int {
	day := TodayString(now)
	out, err := gitRun(root, "log", "--grep=^"+autoCommitPrefix, "--format=%ct%x09%s")
	if err != nil {
		return 0
	}
	count := 0
	for _, line := range strings.Split(out, "\n") {
		parts := strings.SplitN(line, "\t", 2)
		if len(parts) != 2 {
			continue
		}
		sec, err := strconv.ParseInt(strings.TrimSpace(parts[0]), 10, 64)
		if err != nil {
			continue
		}
		if TodayString(time.Unix(sec, 0).UTC()) != day {
			continue
		}
		if strings.HasPrefix(strings.TrimSpace(parts[1]), autoCommitPrefix) {
			count++
		}
	}
	return count
}

func checkAutoPublishCommit(out string, issue int) bool {
	auto := fmt.Sprintf("%s%d (", autoCommitPrefix, issue)
	manual := fmt.Sprintf("data: publish issue #%d (", issue)
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, auto) || strings.HasPrefix(line, manual) {
			return true
		}
	}
	return false
}

func issueHasPublishCommit(root string, issue int) bool {
	out, err := gitRun(root, "log", fmt.Sprintf("--grep=issue #%d", issue), "--format=%s")
	if err != nil {
		return false
	}
	return checkAutoPublishCommit(out, issue)
}

type RollbackOutcome struct {
	Applied  bool   `json:"applied"`
	Skipped  string `json:"skipped,omitempty"`
	Issue    int    `json:"issue"`
	Commit   string `json:"commit,omitempty"`
	Revert   string `json:"revert_commit,omitempty"`
	Comment  string `json:"comment,omitempty"`
	Restored bool   `json:"restored,omitempty"`
}

var commitHashRe = regexp.MustCompile(`^[0-9a-fA-F]{7,40}$`)

// RollbackAutoIssue reverts only the original data facts written by one
// automatic publish commit, rebuilds derived artifacts, and restores the
// Issue to the manual review queue. It refuses commits that are not an
// auto-publish commit for the given Issue number and refuses when the facts
// were modified by a later submission (conflict, no working tree pollution).
func RollbackAutoIssue(root string, issue int, commit string, apply, noPush bool) (RollbackOutcome, error) {
	outcome := RollbackOutcome{Issue: issue, Commit: commit}
	if issue <= 0 {
		return outcome, fmt.Errorf("无效的 issue 编号")
	}
	if !commitHashRe.MatchString(commit) {
		return outcome, fmt.Errorf("无效的提交哈希（仅允许 7-40 位十六进制）")
	}
	fullCommit, err := rollbackResolveCommit(root, commit)
	if err != nil {
		return outcome, err
	}
	subject, err := gitRun(root, "show", "-s", "--format=%s", fullCommit)
	if err != nil {
		return outcome, fmt.Errorf("无法读取提交 %s: %w", commit, err)
	}
	expected := fmt.Sprintf("%s%d (", autoCommitPrefix, issue)
	if !strings.HasPrefix(subject, expected) {
		return outcome, fmt.Errorf("提交 %s 不是 Issue #%d 的自动发布提交", commit, issue)
	}
	return executeRollbackAutoIssue(root, issue, commit, fullCommit, apply, noPush)
}

func autoIssuePublished(data Data, issue int) bool {
	for _, s := range data.Stores {
		if s.Review != nil && s.Review.SourceIssue != nil && *s.Review.SourceIssue == issue {
			return true
		}
	}
	needle := fmt.Sprintf("由 Issue #%d 投稿并由 @%s 自愿确认", issue, AutoReviewer)
	for _, o := range data.Observations {
		if strings.Contains(o.Notes, needle) {
			return true
		}
	}
	return false
}

type fileSnapshot struct {
	path    string
	exists  bool
	content []byte
}

func snapshotFiles(root string, changes []Change) ([]fileSnapshot, error) {
	snaps := make([]fileSnapshot, 0, len(changes))
	for _, change := range changes {
		path := filepath.Join(root, change.Path)
		b, err := os.ReadFile(path)
		if err == nil {
			snaps = append(snaps, fileSnapshot{path: path, exists: true, content: b})
			continue
		}
		if os.IsNotExist(err) {
			snaps = append(snaps, fileSnapshot{path: path})
			continue
		}
		return snaps, err
	}
	return snaps, nil
}

func restoreFiles(snaps []fileSnapshot) {
	for _, snap := range snaps {
		if snap.exists {
			_ = os.WriteFile(snap.path, snap.content, 0o644)
		} else {
			_ = os.Remove(snap.path)
		}
	}
}

// AutoReviewIssue runs the low-risk automatic channel for one Issue event.
// It is idempotent, gated by its own switch and daily quota, and never
// replaces the human review path. When anything is uncertain it returns a
// Skipped outcome and leaves the Issue untouched for manual review.
//
// Before deciding it always fetches the latest Issue through the GitHub API:
// the original event is checked against the latest snapshot (allowing only
// known labels added by intake and the intake timestamp change), and all
// label/status/risk gates and the submission itself are recomputed from that
// latest snapshot. Real writes additionally require GITHUB_TOKEN and perform
// a second strict pre-publish verification immediately before writing; any
// change or conflict stops the task without writing data or commenting.
func AutoReviewIssue(root, eventPath string, apply, noPush bool, now time.Time) (AutoReviewOutcome, error) {
	outcome := AutoReviewOutcome{Auto: true}
	event, err := ReadEvent(eventPath)
	if err != nil {
		return outcome, err
	}
	if event.Issue == nil {
		return outcome, fmt.Errorf("event 中缺少 issue")
	}
	issue := event.Issue
	outcome.Issue = issue.Number
	labelName := ""
	if event.Label != nil {
		labelName = event.Label.Name
	}
	// Closed submissions must never be auto-published, even if labels were
	// added by a bot after close. The live snapshot below enforces open state
	// again, and VerifyIssueBeforePublish re-checks it immediately before write.
	if isClosedIssueState(issue.State) {
		outcome.Skipped = "issue is closed，自动通道不处理"
		return outcome, nil
	}
	switch event.Action {
	case "opened", "edited":
	case "labeled":
		if labelName != "status/ready" {
			outcome.Skipped = "非 status/ready 标签事件: " + labelName
			return outcome, nil
		}
	default:
		outcome.Skipped = "unsupported action: " + event.Action
		return outcome, nil
	}
	eventLabels := issue.LabelNames()
	if containsString(eventLabels, "status/published") {
		if event.Action == "edited" {
			outcome.Skipped = "已发布 Issue 正文被修改，需人工复核"
			return outcome, nil
		}
		outcome.Already = true
		outcome.Skipped = "issue has status/published"
		return outcome, nil
	}
	if containsString(eventLabels, "status/reviewed") || labelName == "status/reviewed" {
		outcome.Skipped = "issue has status/reviewed，交由人工发布路径"
		return outcome, nil
	}
	if event.Action == "labeled" && !containsString(eventLabels, "status/ready") {
		outcome.Skipped = "labeled 事件缺少 status/ready"
		return outcome, nil
	}
	if containsString(eventLabels, "status/disputed") {
		outcome.Skipped = "issue has status/disputed，自动通道不处理"
		return outcome, nil
	}
	for _, name := range eventLabels {
		if strings.HasPrefix(name, "risk/") {
			outcome.Skipped = "当前 Issue 存在风险告警: " + name
			return outcome, nil
		}
	}
	if issueHasPublishCommit(root, issue.Number) {
		if event.Action == "edited" {
			outcome.Skipped = "该 Issue 曾发布且正文被修改，需人工复核"
			return outcome, nil
		}
		outcome.Already = true
		outcome.Skipped = "git 历史中已存在该 Issue 的发布提交"
		return outcome, nil
	}
	if !AutoReviewEnabled() {
		outcome.Skipped = "自动审核开关未启用（" + AutoReviewEnableEnv + "）"
		return outcome, nil
	}
	repo := event.RepoName()
	if repo == "" {
		repo = os.Getenv("GITHUB_REPOSITORY")
	}
	if strings.TrimSpace(repo) == "" {
		return outcome, fmt.Errorf("缺少仓库名，无法核验最新 Issue")
	}
	token := os.Getenv("GITHUB_TOKEN")
	if apply && strings.TrimSpace(token) == "" {
		outcome.Skipped = "自动发布需要 GITHUB_TOKEN，拒绝无 token 写入"
		return outcome, nil
	}
	client := autoReviewGitHubClient(repo, token)
	if event.Action == "labeled" && !autoReviewTrustedLabelSender(client, event) {
		outcome.Skipped = "labeled 事件操作者未授权，拒绝自动审核绕过"
		return outcome, nil
	}
	latest, err := client.FetchIssueSnapshot(issue.Number, now)
	if err != nil {
		outcome.Skipped = "读取最新 Issue 失败或最新 Issue 不符合 open 非 PR 条件"
		outcome.Reason = err.Error()
		return outcome, nil
	}
	if containsString(latest.Labels, "status/published") {
		if event.Action == "edited" {
			outcome.Skipped = "已发布 Issue 正文被修改，需人工复核"
			return outcome, nil
		}
		outcome.Already = true
		outcome.Skipped = "issue has status/published"
		return outcome, nil
	}
	if containsString(latest.Labels, "status/reviewed") {
		outcome.Skipped = "issue has status/reviewed，交由人工发布路径"
		return outcome, nil
	}
	expected := autoSnapshotExpectedFromEvent(issue, repo, latest, now)
	verification := VerifyIssueSnapshot(expected, latest, SnapshotVerifyOptions{
		AllowNewLabels: true,
		Now:            now,
	})
	if !verification.OK {
		outcome.Skipped = "事件与最新 Issue 不一致，需人工复核"
		outcome.Reason = strings.Join(verification.Reasons, "；")
		return outcome, nil
	}
	latestIssue := autoIssueFromSnapshot(latest)
	labels := latest.Labels
	if containsString(labels, "status/published") {
		if event.Action == "edited" {
			outcome.Skipped = "已发布 Issue 正文被修改，需人工复核"
			return outcome, nil
		}
		outcome.Already = true
		outcome.Skipped = "issue has status/published"
		return outcome, nil
	}
	if containsString(labels, "status/reviewed") {
		outcome.Skipped = "issue has status/reviewed，交由人工发布路径"
		return outcome, nil
	}
	if skip := autoReviewLatestLabelSkip(labels); skip != "" {
		outcome.Skipped = skip
		return outcome, nil
	}
	data, err := LoadData(root)
	if err != nil {
		return outcome, err
	}
	if autoIssuePublished(data, issue.Number) {
		outcome.Already = true
		outcome.Skipped = "数据中已存在该 Issue 的发布记录"
		return outcome, nil
	}
	sub, _, _, resolvedType := IssueToSubmission(*latestIssue)
	outcome.Type = resolvedType
	decision := AutoReviewSubmission(root, data, latestIssue, sub, now)
	outcome.ChangedFields = decision.ChangedFields
	if !decision.Approved || decision.NeedManual {
		outcome.Skipped = "未通过低风险自动审核，转人工"
		outcome.Reason = decision.Reason
		return outcome, nil
	}
	limit := AutoReviewDailyLimit()
	count := countAutoPublishes(root, now)
	outcome.DailyLimit = limit
	outcome.DailyCount = count
	if limit == 0 || count >= limit {
		outcome.Skipped = fmt.Sprintf("自动发布今日额度已用完（%d/%d），转人工", count, limit)
		return outcome, nil
	}
	if !apply {
		outcome.DryRun = true
		return outcome, nil
	}

	applied := ApplySubmissionToData(sub, data, ApplyOptions{
		Root:     root,
		Issue:    latestIssue,
		Reviewer: AutoReviewer,
		Today:    TodayString(now),
		Now:      NowISO(now),
		Auto:     true,
	})
	if !applied.OK {
		outcome.Skipped = "自动写入失败：" + applied.Error
		return outcome, nil
	}
	// Second strict check immediately before writing: the latest Issue must
	// still exactly match the snapshot used for the decision (labels, title,
	// body, repo, number, open non-PR, fresh). Any conflict stops without
	// writing data, committing, or commenting.
	_, prePublish, err := client.VerifyIssueBeforePublish(latest, now)
	if err != nil {
		outcome.Skipped = "写入前核验最新 Issue 失败，已停止且未写入"
		outcome.Reason = err.Error()
		return outcome, nil
	}
	if !prePublish.OK {
		outcome.Skipped = "写入前 Issue 发生变动或冲突，已停止且未写入"
		outcome.Reason = strings.Join(prePublish.Reasons, "；")
		return outcome, nil
	}
	snaps, err := snapshotFiles(root, applied.Changes)
	if err != nil {
		return outcome, err
	}
	for _, change := range applied.Changes {
		if err := WriteJSON(filepath.Join(root, change.Path), change.Content); err != nil {
			restoreFiles(snaps)
			return outcome, err
		}
	}
	if _, err := BuildAll(root, now); err != nil {
		restoreFiles(snaps)
		return outcome, fmt.Errorf("构建失败，已恢复数据文件: %w", err)
	}
	if _, err := gitRun(root, "add", "data", "miniprogram/data", "review/data"); err != nil {
		restoreFiles(snaps)
		return outcome, err
	}
	commitMessage := fmt.Sprintf("%s%d (%s)", autoCommitPrefix, issue.Number, resolvedType)
	commitAt := now.UTC().Format(time.RFC3339)
	if out, err := gitRunEnv(root, []string{
		"GIT_AUTHOR_DATE=" + commitAt,
		"GIT_COMMITTER_DATE=" + commitAt,
	}, "commit", "-m", commitMessage); err != nil {
		if !strings.Contains(strings.ToLower(out), "nothing to commit") && !strings.Contains(strings.ToLower(out), "no changes added") {
			return outcome, fmt.Errorf("git commit failed: %v %s", err, out)
		}
	}
	hasToken := repo != "" && client.Token != ""
	if !noPush {
		if out, err := gitRun(root, "push"); err != nil {
			if hasToken {
				_ = client.Comment(issue.Number, "⚠️ 自动审核已写入并提交，但推送失败，需要维护者排查，可先回退本地提交。")
			}
			return outcome, fmt.Errorf("git push failed: %v %s", err, out)
		}
	}
	commitHash, _ := gitRun(root, "rev-parse", "--short", "HEAD")
	comment := fmt.Sprintf("🤖 低风险自动审核通过并已入库（审核标识 `%s`）。\n\n- 类型：%s\n- 记录：`%s`\n- 变更字段：%s\n- 提交：`%s`\n\n如发现误发，可由维护者回退该提交并把 Issue 改回 `status/ready` 重新人工核对；人工审核路径不变。",
		AutoReviewer, resolvedType, applied.RecordID, strings.Join(decision.ChangedFields, ", "), commitHash)
	replaceIssueStatus(client, latest.Number, []string{"status/reviewed", "status/ready", "status/community-reported", "status/corroborated"}, []string{"status/published"})
	if hasToken {
		_ = client.Comment(latest.Number, comment)
		if latest.State == "open" {
			_ = client.CloseIssue(latest.Number)
		}
	}
	appendGitHubOutput([]string{
		"published=true",
		"issue=" + strconv.Itoa(issue.Number),
		"record_type=" + applied.RecordType,
		"record_id=" + applied.RecordID,
	})
	return AutoReviewOutcome{
		Auto:          true,
		Published:     true,
		Issue:         issue.Number,
		Type:          resolvedType,
		RecordType:    applied.RecordType,
		RecordID:      applied.RecordID,
		ChangedFields: decision.ChangedFields,
		Reviewer:      AutoReviewer,
		CommitHash:    commitHash,
		DailyLimit:    limit,
		DailyCount:    count + 1,
	}, nil
}
