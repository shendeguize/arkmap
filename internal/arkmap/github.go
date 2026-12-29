package arkmap

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

type GitHubClient struct {
	Token   string
	Repo    string
	BaseURL string
	HTTP    *http.Client
}

func NewGitHubClient(repo, token string) *GitHubClient {
	if repo == "" {
		repo = os.Getenv("GITHUB_REPOSITORY")
	}
	if repo == "" {
		repo = DefaultRepo
	}
	if token == "" {
		token = os.Getenv("GITHUB_TOKEN")
	}
	if token == "" {
		token = os.Getenv("GH_TOKEN")
	}
	return &GitHubClient{
		Token:   token,
		Repo:    repo,
		BaseURL: "https://api.github.com",
		HTTP:    &http.Client{Timeout: 20 * time.Second},
	}
}

func NewGitHubClientExact(repo, token string) *GitHubClient {
	if repo == "" {
		repo = os.Getenv("GITHUB_REPOSITORY")
	}
	client := &GitHubClient{
		Token:   token,
		Repo:    repo,
		BaseURL: "https://api.github.com",
		HTTP:    &http.Client{Timeout: 20 * time.Second},
	}
	client.BaseURL = githubAPIBaseURL()
	return client
}

// githubAPIBaseURL keeps the production GitHub API fixed. GITHUB_API_URL is
// only honored for loopback test servers so an unexpected environment value
// can never redirect a request carrying GITHUB_TOKEN to another host.
func githubAPIBaseURL() string {
	raw := strings.TrimSpace(os.Getenv("GITHUB_API_URL"))
	if raw == "" {
		return "https://api.github.com"
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return "https://api.github.com"
	}
	if u.User != nil || u.Host == "" {
		return "https://api.github.com"
	}
	switch strings.ToLower(strings.TrimSpace(u.Hostname())) {
	case "127.0.0.1", "localhost", "::1":
		if u.RawQuery != "" || u.Fragment != "" {
			return "https://api.github.com"
		}
		return strings.TrimRight(u.String(), "/")
	default:
		return "https://api.github.com"
	}
}

// FetchIssueState reads the latest Issue state with a single read-only GET.
// It rejects cross-repo or mismatched responses and Pull Requests.
func (c *GitHubClient) FetchIssueState(number int) (string, error) {
	if c == nil || c.HTTP == nil {
		return "", fmt.Errorf("GitHub 客户端未初始化")
	}
	repo := strings.TrimSpace(c.Repo)
	if repo == "" {
		return "", fmt.Errorf("缺少仓库名，拒绝读取 Issue 状态")
	}
	if number <= 0 {
		return "", fmt.Errorf("无效的 issue 编号: %d", number)
	}
	data, _, err := c.Do("GET", fmt.Sprintf("/repos/%s/issues/%d", repo, number), nil)
	if err != nil {
		return "", err
	}
	var payload struct {
		Number        int             `json:"number"`
		State         string          `json:"state"`
		PullRequest   json.RawMessage `json:"pull_request"`
		RepositoryURL string          `json:"repository_url"`
	}
	if err := json.Unmarshal(data, &payload); err != nil {
		return "", fmt.Errorf("解析 GitHub Issue 状态响应失败: %w", err)
	}
	if payload.Number != number {
		return "", fmt.Errorf("Issue 编号不一致: 期望 %d，响应 %d", number, payload.Number)
	}
	if len(payload.PullRequest) > 0 && strings.TrimSpace(string(payload.PullRequest)) != "null" {
		return "", fmt.Errorf("Issue #%d 实际是 Pull Request，拒绝作为投稿", number)
	}
	if payload.RepositoryURL != "" && !issueSnapshotRepoMatches(payload.RepositoryURL, repo) {
		return "", fmt.Errorf("Issue #%d 仓库不一致（跨库响应），期望 %s", number, repo)
	}
	state := strings.ToLower(strings.TrimSpace(payload.State))
	if state == "" {
		return "", fmt.Errorf("Issue #%d 缺少状态", number)
	}
	return state, nil
}

func (c *GitHubClient) Do(method, path string, body any) ([]byte, int, error) {
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, 0, err
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, c.BaseURL+path, reader)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	req.Header.Set("User-Agent", "arkmap-bot")
	if c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := c.HTTP.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	if err != nil {
		return nil, res.StatusCode, err
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return data, res.StatusCode, fmt.Errorf("GitHub API %s %s failed: %d %s", method, path, res.StatusCode, truncateRunes(string(data), 300))
	}
	return data, res.StatusCode, nil
}

func (c *GitHubClient) AddLabels(number int, labels []string) error {
	if len(labels) == 0 {
		return nil
	}
	_, _, err := c.Do("POST", fmt.Sprintf("/repos/%s/issues/%d/labels", c.Repo, number), map[string]any{"labels": labels})
	return err
}

func (c *GitHubClient) RemoveLabel(number int, name string) error {
	_, _, err := c.Do("DELETE", fmt.Sprintf("/repos/%s/issues/%d/labels/%s", c.Repo, number, url.PathEscape(name)), nil)
	return err
}

func (c *GitHubClient) Comment(number int, body string) error {
	_, _, err := c.Do("POST", fmt.Sprintf("/repos/%s/issues/%d/comments", c.Repo, number), map[string]string{"body": body})
	return err
}

func (c *GitHubClient) CloseIssue(number int) error {
	_, _, err := c.Do("PATCH", fmt.Sprintf("/repos/%s/issues/%d", c.Repo, number), map[string]string{"state": "closed", "state_reason": "completed"})
	return err
}

func (c *GitHubClient) Permission(login string) (string, error) {
	data, _, err := c.Do("GET", fmt.Sprintf("/repos/%s/collaborators/%s/permission", c.Repo, url.PathEscape(login)), nil)
	if err != nil {
		return "none", err
	}
	var out struct {
		Permission string `json:"permission"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return "none", err
	}
	if out.Permission == "" {
		return "none", nil
	}
	return out.Permission, nil
}

func (c *GitHubClient) CreateIssue(title, body string, labels []string) (int, string, error) {
	data, _, err := c.Do("POST", fmt.Sprintf("/repos/%s/issues", c.Repo), map[string]any{
		"title":  title,
		"body":   body,
		"labels": labels,
	})
	if err != nil {
		return 0, "", err
	}
	var out struct {
		Number  int    `json:"number"`
		HTMLURL string `json:"html_url"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return 0, "", err
	}
	return out.Number, out.HTMLURL, nil
}

func (c *GitHubClient) ListOpenIssues(label string) ([]GitHubIssue, error) {
	data, _, err := c.Do("GET", fmt.Sprintf("/repos/%s/issues?state=open&per_page=100&labels=%s", c.Repo, url.QueryEscape(label)), nil)
	if err != nil {
		return nil, err
	}
	var out []GitHubIssue
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func (c *GitHubClient) UpdateLabel(def LabelDef) error {
	data, status, err := c.Do("PATCH", fmt.Sprintf("/repos/%s/labels/%s", c.Repo, url.PathEscape(def.Name)), map[string]string{
		"new_name":    def.Name,
		"color":       def.Color,
		"description": def.Description,
	})
	if err == nil {
		return nil
	}
	if status != 404 {
		return fmt.Errorf("sync label %s failed: %w %s", def.Name, err, truncateRunes(string(data), 200))
	}
	_, _, err = c.Do("POST", fmt.Sprintf("/repos/%s/labels", c.Repo), map[string]string{
		"name":        def.Name,
		"color":       def.Color,
		"description": def.Description,
	})
	return err
}

func ResolveGitHubToken() string {
	if t := os.Getenv("GITHUB_TOKEN"); t != "" {
		return t
	}
	if t := os.Getenv("GH_TOKEN"); t != "" {
		return t
	}
	out, err := exec.Command("gh", "auth", "token").Output()
	if err == nil {
		return strings.TrimSpace(string(out))
	}
	return ""
}

func SyncLabels(repo, token string, dryRun bool) (created, updated int, err error) {
	if repo == "" {
		repo = os.Getenv("GITHUB_REPOSITORY")
	}
	if repo == "" {
		return 0, 0, fmt.Errorf("请通过 --repo 或 GITHUB_REPOSITORY 指定仓库")
	}
	if token == "" {
		token = ResolveGitHubToken()
	}
	if token == "" {
		return 0, 0, fmt.Errorf("没有 GITHUB_TOKEN/GH_TOKEN，且 gh auth token 不可用")
	}
	if dryRun {
		return 0, 0, nil
	}
	client := NewGitHubClient(repo, token)
	for _, def := range LabelDefs {
		_, status, patchErr := client.Do("PATCH", fmt.Sprintf("/repos/%s/labels/%s", repo, url.PathEscape(def.Name)), map[string]string{
			"new_name":    def.Name,
			"color":       def.Color,
			"description": def.Description,
		})
		if patchErr == nil {
			updated++
			continue
		}
		if status == 404 {
			_, _, createErr := client.Do("POST", fmt.Sprintf("/repos/%s/labels", repo), map[string]string{
				"name":        def.Name,
				"color":       def.Color,
				"description": def.Description,
			})
			if createErr != nil {
				return created, updated, createErr
			}
			created++
			continue
		}
		return created, updated, fmt.Errorf("sync label %s failed: %w", def.Name, patchErr)
	}
	return created, updated, nil
}

type ArchiveResult struct {
	Applied bool
	Issues  []int
}

func ArchiveIssues(repo, token string, days int, apply bool, now time.Time) (ArchiveResult, error) {
	var result ArchiveResult
	if repo == "" {
		repo = os.Getenv("GITHUB_REPOSITORY")
	}
	if token == "" {
		token = os.Getenv("GITHUB_TOKEN")
	}
	if token == "" || repo == "" {
		return result, nil
	}
	client := NewGitHubClient(repo, token)
	cutoff := now.Add(-time.Duration(days) * 24 * time.Hour)
	found := map[int]GitHubIssue{}
	for _, label := range []string{"status/community-reported", "status/ready"} {
		issues, err := client.ListOpenIssues(label)
		if err != nil {
			return result, err
		}
		for _, issue := range issues {
			if issue.UpdatedAt == "" {
				continue
			}
			t, err := time.Parse(time.RFC3339, issue.UpdatedAt)
			if err == nil && t.Before(cutoff) {
				found[issue.Number] = issue
			}
		}
	}
	numbers := make([]int, 0, len(found))
	for n := range found {
		numbers = append(numbers, n)
	}
	sortInts(numbers)
	if len(numbers) > 20 {
		numbers = numbers[:20]
	}
	result.Applied = apply
	for _, n := range numbers {
		result.Issues = append(result.Issues, n)
		if apply {
			body := fmt.Sprintf("这条投稿已经 %d 天没有新信息，自动归档；归档不等于拒绝。以后有新来源时可以直接重新打开或重新投稿。\n\n> 协作完全自愿：没有城市责任、处理时限和贡献 KPI。", days)
			if err := client.Comment(n, body); err != nil {
				return result, err
			}
			if _, _, err := client.Do("PATCH", fmt.Sprintf("/repos/%s/issues/%d", repo, n), map[string]string{"state": "closed", "state_reason": "not_planned"}); err != nil {
				return result, err
			}
		}
	}
	return result, nil
}

func sortInts(values []int) {
	for i := 1; i < len(values); i++ {
		for j := i; j > 0 && values[j] < values[j-1]; j-- {
			values[j], values[j-1] = values[j-1], values[j]
		}
	}
}

func DeployCloud(root, baseURL, token string) ([]string, error) {
	if baseURL == "" || token == "" {
		return nil, nil
	}
	distDir := filepath.Join(root, "dist")
	if _, err := os.Stat(filepath.Join(distDir, "manifest.json")); err != nil {
		return nil, fmt.Errorf("dist/manifest.json 不存在，请先运行 npm run build")
	}
	var files []string
	err := filepath.Walk(distDir, func(path string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() {
			return err
		}
		files = append(files, path)
		return nil
	})
	if err != nil {
		return nil, err
	}
	var uploaded []string
	client := &http.Client{Timeout: 60 * time.Second}
	for _, file := range files {
		rel, _ := filepath.Rel(distDir, file)
		rel = filepath.ToSlash(rel)
		data, err := os.ReadFile(file)
		if err != nil {
			return uploaded, err
		}
		req, err := http.NewRequest("PUT", strings.TrimRight(baseURL, "/")+"/"+rel, bytes.NewReader(data))
		if err != nil {
			return uploaded, err
		}
		req.Header.Set("Authorization", "Bearer "+token)
		if strings.HasSuffix(rel, ".json") {
			req.Header.Set("Content-Type", "application/json")
		} else {
			req.Header.Set("Content-Type", "application/octet-stream")
		}
		res, err := client.Do(req)
		if err != nil {
			return uploaded, err
		}
		body, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.StatusCode < 200 || res.StatusCode >= 300 {
			return uploaded, fmt.Errorf("upload %s failed: %d %s", rel, res.StatusCode, truncateRunes(string(body), 200))
		}
		uploaded = append(uploaded, rel)
	}
	return uploaded, nil
}
