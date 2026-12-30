package arkmap

import (
	"fmt"
	"strings"
	"time"
)

// autoReviewGitHubClient builds the real GitHub API client used by the auto
// channel. NewGitHubClientExact pins BaseURL through githubAPIBaseURL(): the
// production GitHub API, or an explicitly supported loopback mock server.
// GITHUB_API_URL is never applied verbatim here, so an unexpected environment
// value cannot redirect a request carrying GITHUB_TOKEN to another host.
func autoReviewGitHubClient(repo, token string) *GitHubClient {
	return NewGitHubClientExact(repo, token)
}

// autoSnapshotExpectedFromEvent converts the original event Issue into the
// expected snapshot used for the first consistency check. Only fields that
// intake is allowed to change (known new labels, removal of
// status/community-reported and updated_at) are relaxed by
// VerifyIssueSnapshot(AllowNewLabels: true); title, body, repo and number stay
// strict. Missing event timestamps fall back to the latest snapshot so old
// fixtures without updated_at still verify title/body.
func autoSnapshotExpectedFromEvent(eventIssue *GitHubIssue, repo string, actual IssueSnapshot, now time.Time) IssueSnapshot {
	body := normalizeIssueSnapshotBody(eventIssue.Body)
	labels := make([]string, 0, len(eventIssue.Labels))
	for _, label := range eventIssue.Labels {
		name := strings.TrimSpace(label.Name)
		if name == "" || name == "status/community-reported" {
			continue
		}
		labels = append(labels, name)
	}
	author := strings.TrimSpace(eventIssue.User.Login)
	if author == "" {
		author = actual.Author
	}
	created := strings.TrimSpace(eventIssue.CreatedAt)
	if created == "" {
		created = actual.CreatedAt
	}
	updated := strings.TrimSpace(eventIssue.UpdatedAt)
	if updated == "" {
		if createdFromEvent := strings.TrimSpace(eventIssue.CreatedAt); createdFromEvent != "" {
			updated = createdFromEvent
		} else {
			updated = actual.UpdatedAt
		}
	}
	state := strings.ToLower(strings.TrimSpace(eventIssue.State))
	if state == "" {
		state = "open"
	}
	return IssueSnapshot{
		Repo:          strings.TrimSpace(repo),
		Number:        eventIssue.Number,
		Author:        author,
		Title:         eventIssue.Title,
		Body:          body,
		BodyHash:      SHA256Hex(body),
		Labels:        normalizeIssueSnapshotLabelList(labels),
		State:         state,
		IsPullRequest: false,
		CreatedAt:     created,
		UpdatedAt:     updated,
		CapturedAt:    NowISO(now),
	}
}

func autoIssueFromSnapshot(snap IssueSnapshot) *GitHubIssue {
	labels := make([]GitHubLabel, 0, len(snap.Labels))
	for _, name := range snap.Labels {
		labels = append(labels, GitHubLabel{Name: name})
	}
	htmlURL := ""
	if snap.Repo != "" && snap.Number > 0 {
		htmlURL = fmt.Sprintf("https://github.com/%s/issues/%d", snap.Repo, snap.Number)
	}
	return &GitHubIssue{
		Number:    snap.Number,
		Title:     snap.Title,
		Body:      snap.Body,
		HTMLURL:   htmlURL,
		Labels:    labels,
		User:      GitHubUser{Login: snap.Author},
		CreatedAt: snap.CreatedAt,
		UpdatedAt: snap.UpdatedAt,
		State:     snap.State,
	}
}

// autoReviewTrustedLabelSender reports whether a labeled event was generated
// by an authorized actor. Opened/edited submissions do not need this check:
// ordinary authors trigger the post-intake job without repository permissions.
// A labeled event must never be an unauthenticated bypass, so only the GitHub
// Actions bot (intake) or a collaborator with triage-or-higher permission may
// drive the automatic channel through a label event.
func autoReviewTrustedLabelSender(client *GitHubClient, event *IssueEvent) bool {
	if event == nil || event.Sender == nil {
		return false
	}
	login := strings.TrimSpace(event.Sender.Login)
	if login == "" {
		return false
	}
	if strings.EqualFold(login, "github-actions[bot]") {
		return true
	}
	if client == nil || strings.TrimSpace(client.Token) == "" {
		return false
	}
	permission, err := client.Permission(login)
	if err != nil {
		return false
	}
	switch strings.ToLower(strings.TrimSpace(permission)) {
	case "admin", "maintain", "write", "triage":
		return true
	}
	return false
}

// autoReviewLatestLabelSkip enforces the live Issue label gate: status/ready
// must be present, and any risk/* or status/disputed label blocks automatic
// publishing and leaves the Issue for the trusted human path.
func autoReviewLatestLabelSkip(labels []string) string {
	if containsString(labels, "status/disputed") {
		return "当前 Issue 存在争议标签: status/disputed"
	}
	for _, name := range labels {
		if strings.HasPrefix(name, "risk/") {
			return "当前 Issue 存在风险告警: " + name
		}
	}
	if !containsString(labels, "status/ready") {
		return "当前 Issue 缺少 status/ready"
	}
	return ""
}
