package arkmap

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func copyDir(src, dst string) error {
	return filepath.Walk(src, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		if rel == "." {
			return os.MkdirAll(dst, 0o755)
		}
		top := strings.Split(filepath.ToSlash(rel), "/")[0]
		if top == ".git" || top == "node_modules" || top == "dist" || rel == "issue-result.json" || filepath.Base(rel) == ".DS_Store" {
			if info.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		target := filepath.Join(dst, rel)
		if info.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return nil
		}
		in, err := os.Open(path)
		if err != nil {
			return err
		}
		defer in.Close()
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		out, err := os.Create(target)
		if err != nil {
			return err
		}
		_, copyErr := io.Copy(out, in)
		closeErr := out.Close()
		if copyErr != nil {
			return copyErr
		}
		return closeErr
	})
}

func e2eEvent(issue GitHubIssue, action string, extraLabels []string, repo string) IssueEvent {
	labels := append([]GitHubLabel{}, issue.Labels...)
	for _, name := range extraLabels {
		labels = append(labels, GitHubLabel{Name: name})
	}
	issue.Labels = labels
	event := IssueEvent{
		Action:     action,
		Issue:      &issue,
		Repository: &GitHubRepo{FullName: repo},
		Sender:     &GitHubUser{Login: "e2e-tester"},
	}
	if action == "labeled" {
		event.Label = &GitHubLabel{Name: "status/reviewed"}
	}
	return event
}

func RunE2E(root string) ([]string, error) {
	temp, err := os.MkdirTemp("", "arkmap-go-e2e-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(temp)
	if err := copyDir(root, temp); err != nil {
		return nil, err
	}
	for _, args := range [][]string{
		{"init", "-b", "main"},
		{"config", "user.name", "E2E Simulator"},
		{"config", "user.email", "e2e@example.invalid"},
		{"add", "-A"},
		{"commit", "-m", "chore: e2e baseline"},
	} {
		if out, err := gitRun(temp, args...); err != nil {
			return nil, fmt.Errorf("git %v: %v %s", args, err, out)
		}
	}
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	var steps []string
	steps = append(steps, "临时仓库初始化完成")
	initialData, err := LoadData(temp)
	if err != nil {
		return steps, err
	}
	legacyInitial := filterLegacyShanghaiData(initialData)
	baseVisibleIDs := map[string]bool{}
	baseStoreCount := 0
	for _, s := range legacyInitial.Stores {
		if VisibleVerifications[s.Verification] && s.Status != "closed" {
			baseVisibleIDs[s.ID] = true
			baseStoreCount++
		}
	}
	baseObsCount := 0
	for _, o := range legacyInitial.Observations {
		if baseVisibleIDs[o.StoreID] {
			baseObsCount++
		}
	}

	cloud := NewCloudService()
	cloud.Now = func() time.Time { return now }
	cloud.Salt = "e2e-salt"
	lat, lng := 31.2385, 121.484
	baseSub := Submission{
		Type:                "new-store",
		City:                "shanghai",
		Name:                "E2E 端到端模拟谷店",
		Mall:                "E2E 模拟商场",
		Floor:               "3F",
		Address:             "上海市黄浦区端到端模拟路 1 号",
		Latitude:            &lat,
		Longitude:           &lng,
		CoordinatePrecision: "mall",
		ArknightsLevel:      "some",
		ProductTypes:        []string{"pass", "official_goods"},
		BoxNos:              []string{"52.0"},
		VisitedAt:           "2026-12-20",
		SourceURL:           "https://example.com/arkmap-e2e",
		SourceType:          "web_note",
		Notes:               "E2E 端到端模拟测试（不会提交到真实仓库）",
		PrivacyAck:          true,
	}
	cloudSub := CloudSubmission{Submission: baseSub, RequestID: "req-e2e-12345678"}
	result := cloud.Submit(cloudSub, "e2e-openid")
	if !result.OK {
		return steps, fmt.Errorf("云函数模拟投稿失败: %s", result.Message)
	}
	issueNumber := result.IssueNumber
	issue := GitHubIssue{
		Number:    issueNumber,
		Title:     BuildCloudIssueTitle(cloudSub),
		Body:      BuildCloudIssueBody(cloudSub),
		Labels:    labelDefsToGitHubLabels(BuildCloudIssueLabels(cloudSub)),
		HTMLURL:   fmt.Sprintf("https://github.com/%s/issues/%d", DefaultRepo, issueNumber),
		User:      GitHubUser{Login: "shendeguize"},
		CreatedAt: "2026-12-26T10:00:00Z",
		State:     "open",
	}
	steps = append(steps, fmt.Sprintf("云函数模拟创建 Issue #%d", issueNumber))

	openedPath := filepath.Join(temp, ".e2e-opened.json")
	if err := WriteJSON(openedPath, e2eEvent(issue, "opened", nil, DefaultRepo)); err != nil {
		return steps, err
	}
	intake, err := IssueIntake(temp, openedPath, true, now)
	if err != nil {
		return steps, err
	}
	if !intake.Valid {
		return steps, fmt.Errorf("issue-intake 校验失败: %v", intake.Errors)
	}
	if !containsString(intake.AddLabels, "status/ready") {
		return steps, fmt.Errorf("issue-intake 未添加 status/ready")
	}
	if containsString(intake.AddLabels, "source/github") {
		return steps, fmt.Errorf("小程序来源不应误加 source/github")
	}
	steps = append(steps, "issue-intake 自动检查通过并生成标签计划")

	labeledPath := filepath.Join(temp, ".e2e-labeled.json")
	labeledIssue := issue
	labeledIssue.Labels = append(labeledIssue.Labels, GitHubLabel{Name: "status/ready"}, GitHubLabel{Name: "status/reviewed"})
	if err := WriteJSON(labeledPath, e2eEvent(labeledIssue, "labeled", nil, DefaultRepo)); err != nil {
		return steps, err
	}
	outcome, err := ApplyIssue(temp, labeledPath, true, true, now)
	if err != nil {
		return steps, err
	}
	if !outcome.Published {
		return steps, fmt.Errorf("apply-issue 未发布: %+v", outcome)
	}
	data, err := LoadData(temp)
	if err != nil {
		return steps, err
	}
	var newStore *Store
	for i := range data.Stores {
		if data.Stores[i].Name == "E2E 端到端模拟谷店" {
			newStore = &data.Stores[i]
			break
		}
	}
	if newStore == nil {
		return steps, fmt.Errorf("apply-issue 未写入新门店")
	}
	if newStore.Verification != "reviewed" {
		return steps, fmt.Errorf("新门店 verification 应为 reviewed，实际 %s", newStore.Verification)
	}
	if newStore.Review == nil || newStore.Review.SourceIssue == nil || *newStore.Review.SourceIssue != issueNumber {
		return steps, fmt.Errorf("review.source_issue 未记录")
	}
	if newStore.Review.ReviewedBy == nil || *newStore.Review.ReviewedBy != "e2e-tester" {
		return steps, fmt.Errorf("review.reviewed_by 未记录")
	}
	manifestBytes, err := os.ReadFile(filepath.Join(temp, "data", "manifest", "manifest.json"))
	if err != nil {
		return steps, err
	}
	var manifest Manifest
	if err := json.Unmarshal(manifestBytes, &manifest); err != nil {
		return steps, err
	}
	if manifest.Counts.Stores != baseStoreCount+1 {
		return steps, fmt.Errorf("发布后 stores 应为 %d，实际 %d", baseStoreCount+1, manifest.Counts.Stores)
	}
	bundledText, err := os.ReadFile(filepath.Join(temp, "miniprogram", "data", "bundled.js"))
	if err != nil {
		return steps, err
	}
	if !strings.Contains(string(bundledText), "E2E 端到端模拟谷店") {
		return steps, fmt.Errorf("小程序内置兜底数据未包含新门店")
	}
	overviewBytes, err := os.ReadFile(filepath.Join(temp, "review", "data", "overview.json"))
	if err != nil {
		return steps, err
	}
	var overview Overview
	if err := json.Unmarshal(overviewBytes, &overview); err != nil {
		return steps, err
	}
	if overview.Counts.Stores != baseStoreCount+1 {
		return steps, fmt.Errorf("协作台 overview 未同步新门店")
	}
	lastCommit, _ := gitRun(temp, "log", "-1", "--pretty=%s")
	if !strings.Contains(lastCommit, fmt.Sprintf("publish issue #%d", issueNumber)) {
		return steps, fmt.Errorf("发布提交信息异常: %s", lastCommit)
	}
	steps = append(steps, fmt.Sprintf("apply-issue 写入 %s，提交并同步小程序/协作台产物", newStore.ID))

	// Observation flow
	obsSub := Submission{
		Type:         "observation",
		City:         "shanghai",
		StoreID:      "store-sh-001",
		ProductTypes: []string{"pass"},
		BoxNos:       []string{"52.0"},
		VisitedAt:    "2026-12-20",
		SourceURL:    "https://example.com/arkmap-e2e-observation",
		SourceType:   "web_note",
		Notes:        "E2E 目击记录",
		PrivacyAck:   true,
	}
	obsCloudSub := CloudSubmission{Submission: obsSub, RequestID: "req-e2e-obs-12345678"}
	obsResult := cloud.Submit(obsCloudSub, "e2e-openid")
	if !obsResult.OK {
		return steps, fmt.Errorf("云函数模拟目击投稿失败: %s", obsResult.Message)
	}
	obsIssue := GitHubIssue{
		Number:    obsResult.IssueNumber,
		Title:     BuildCloudIssueTitle(obsCloudSub),
		Body:      BuildCloudIssueBody(obsCloudSub),
		Labels:    labelDefsToGitHubLabels(BuildCloudIssueLabels(obsCloudSub)),
		HTMLURL:   fmt.Sprintf("https://github.com/%s/issues/%d", DefaultRepo, obsResult.IssueNumber),
		User:      GitHubUser{Login: "shendeguize"},
		CreatedAt: "2026-12-26T10:05:00Z",
		State:     "open",
	}
	obsOpenedPath := filepath.Join(temp, ".e2e-obs-opened.json")
	if err := WriteJSON(obsOpenedPath, e2eEvent(obsIssue, "opened", nil, DefaultRepo)); err != nil {
		return steps, err
	}
	obsIntake, err := IssueIntake(temp, obsOpenedPath, true, now)
	if err != nil {
		return steps, err
	}
	if !obsIntake.Valid {
		return steps, fmt.Errorf("目击 intake 校验失败: %v", obsIntake.Errors)
	}
	obsLabeledPath := filepath.Join(temp, ".e2e-obs-labeled.json")
	obsLabeledIssue := obsIssue
	obsLabeledIssue.Labels = append(obsLabeledIssue.Labels, GitHubLabel{Name: "status/ready"}, GitHubLabel{Name: "status/reviewed"})
	if err := WriteJSON(obsLabeledPath, e2eEvent(obsLabeledIssue, "labeled", nil, DefaultRepo)); err != nil {
		return steps, err
	}
	obsOutcome, err := ApplyIssue(temp, obsLabeledPath, true, true, now)
	if err != nil {
		return steps, err
	}
	if !obsOutcome.Published {
		return steps, fmt.Errorf("目击 apply-issue 未发布: %+v", obsOutcome)
	}
	data, err = LoadData(temp)
	if err != nil {
		return steps, err
	}
	var newObs *Observation
	for i := range data.Observations {
		if data.Observations[i].SourceURL == "https://example.com/arkmap-e2e-observation" {
			newObs = &data.Observations[i]
			break
		}
	}
	if newObs == nil {
		return steps, fmt.Errorf("apply-issue 未写入目击记录")
	}
	if !containsString(newObs.BoxIDs, "box-pass-52") {
		return steps, fmt.Errorf("目击记录未映射盒号 52.0: %v", newObs.BoxIDs)
	}
	manifestBytes, _ = os.ReadFile(filepath.Join(temp, "data", "manifest", "manifest.json"))
	_ = json.Unmarshal(manifestBytes, &manifest)
	if manifest.Counts.Observations != baseObsCount+1 {
		return steps, fmt.Errorf("目击发布后 observations 应为 %d，实际 %d", baseObsCount+1, manifest.Counts.Observations)
	}
	steps = append(steps, fmt.Sprintf("目击记录 %s 入库并映射 box-pass-52", newObs.ID))

	validation, err := ValidateData(temp, data, now)
	if err != nil {
		return steps, err
	}
	if len(validation.Errors) > 0 {
		return steps, fmt.Errorf("发布后全量校验未通过: %v", validation.Errors)
	}
	steps = append(steps, "发布后全量数据校验通过")

	targetStorePath := filepath.Join(temp, "data", "stores", "store-sh-001.json")
	var target Store
	if err := ReadJSON(targetStorePath, &target); err != nil {
		return steps, err
	}
	target.LastVerifiedAt = "2026-01-01"
	if err := WriteJSON(targetStorePath, target); err != nil {
		return steps, err
	}
	if _, err := Maintain(temp, true, now); err != nil {
		return steps, err
	}
	var downgraded Store
	if err := ReadJSON(targetStorePath, &downgraded); err != nil {
		return steps, err
	}
	if downgraded.Verification != "dormant" {
		return steps, fmt.Errorf("维护脚本未把长期未核对门店降级为 dormant")
	}
	var freshness FreshnessReport
	if err := ReadJSON(filepath.Join(temp, "data", "manifest", "freshness.json"), &freshness); err != nil {
		return steps, err
	}
	if freshness.Counts["dormant_stores"] < 1 {
		return steps, fmt.Errorf("freshness 报告 dormant_stores 应至少为 1，实际 %d", freshness.Counts["dormant_stores"])
	}
	if _, err := BuildAll(temp, now); err != nil {
		return steps, err
	}
	steps = append(steps, "维护脚本自动降级 dormant 并重建数据成功")
	return steps, nil
}

func labelDefsToGitHubLabels(labels []string) []GitHubLabel {
	out := make([]GitHubLabel, 0, len(labels))
	for _, name := range labels {
		out = append(out, GitHubLabel{Name: name})
	}
	return out
}
