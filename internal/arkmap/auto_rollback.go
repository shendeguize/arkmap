package arkmap

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// rollbackFact is one original data fact changed by an automatic publish
// commit. Only original facts under data/ are rolled back; derived artifacts
// (miniprogram/data, review/data, data/manifest, dist) are always rebuilt.
type rollbackFact struct {
	path          string
	commitContent []byte
	parentExists  bool
	parentContent []byte
}

// isAutoRollbackFactPath reports whether a commit path is an original fact
// file that an automatic publish may have written. Generated files are
// deliberately excluded so rollback never reverts derived output directly.
func isAutoRollbackFactPath(path string) bool {
	if !strings.HasSuffix(path, ".json") {
		return false
	}
	return strings.HasPrefix(path, "data/stores/") ||
		strings.HasPrefix(path, "data/observations/") ||
		strings.HasPrefix(path, "data/catalog/boxes/")
}

func rollbackResolveCommit(root, commit string) (string, error) {
	cmd := exec.Command("git", "rev-parse", "--verify", commit+"^{commit}")
	cmd.Dir = root
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("无法解析提交 %s: %w", commit, err)
	}
	return strings.TrimSpace(string(out)), nil
}

// rollbackGitBlob reads a file blob at rev without trimming content. The
// boolean reports whether the path exists at that revision.
func rollbackGitBlob(root, rev, path string) ([]byte, bool, error) {
	check := exec.Command("git", "cat-file", "-e", rev+":"+path)
	check.Dir = root
	if err := check.Run(); err != nil {
		return nil, false, nil
	}
	show := exec.Command("git", "show", rev+":"+path)
	show.Dir = root
	out, err := show.Output()
	if err != nil {
		return nil, false, fmt.Errorf("无法读取 %s:%s: %w", rev, path, err)
	}
	return out, true, nil
}

func rollbackCollectFacts(root, fullCommit string) ([]rollbackFact, error) {
	if _, err := gitRun(root, "merge-base", "--is-ancestor", fullCommit, "HEAD"); err != nil {
		return nil, fmt.Errorf("提交 %s 不在当前分支历史中", fullCommit)
	}
	out, err := gitRun(root, "diff-tree", "--no-commit-id", "--name-status", "-r", "--root", fullCommit)
	if err != nil {
		return nil, fmt.Errorf("无法读取提交文件列表: %w", err)
	}
	var facts []rollbackFact
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		parts := strings.SplitN(line, "\t", 2)
		if len(parts) != 2 {
			return nil, fmt.Errorf("无法解析提交文件列表: %s", line)
		}
		status, path := parts[0], parts[1]
		if strings.HasPrefix(status, "R") || strings.HasPrefix(status, "C") {
			return nil, fmt.Errorf("自动发布提交包含重命名或复制，拒绝回退: %s", line)
		}
		if !isAutoRollbackFactPath(path) {
			continue
		}
		if status != "A" && status != "M" {
			return nil, fmt.Errorf("自动发布提交对原始事实文件的状态不支持回退: %s", line)
		}
		content, exists, err := rollbackGitBlob(root, fullCommit, path)
		if err != nil {
			return nil, err
		}
		if !exists {
			return nil, fmt.Errorf("无法读取提交中的原始事实文件: %s", path)
		}
		parentContent, parentExists, err := rollbackGitBlob(root, fullCommit+"^", path)
		if err != nil {
			return nil, err
		}
		facts = append(facts, rollbackFact{
			path:          path,
			commitContent: content,
			parentExists:  parentExists,
			parentContent: parentContent,
		})
	}
	return facts, nil
}

// rollbackCheckClean refuses rollback when relevant paths contain local
// changes or when a fact was changed by a later submission. It only reads git
// and the working tree; nothing is written on conflict.
func rollbackCheckClean(root string, facts []rollbackFact) error {
	paths := []string{"data", "miniprogram/data", "review/data"}
	for _, fact := range facts {
		paths = append(paths, fact.path)
	}
	args := append([]string{"status", "--porcelain", "--"}, paths...)
	out, err := gitRun(root, args...)
	if err != nil {
		return fmt.Errorf("无法检查工作区状态: %w", err)
	}
	if strings.TrimSpace(out) != "" {
		return fmt.Errorf("工作区存在未提交修改，拒绝回退以保护本地改动: %s", truncateRunes(strings.TrimSpace(out), 200))
	}
	for _, fact := range facts {
		current, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(fact.path)))
		if err != nil {
			if os.IsNotExist(err) {
				return fmt.Errorf("冲突：原始事实文件已被删除或不存在，拒绝回退: %s", fact.path)
			}
			return err
		}
		if !bytes.Equal(current, fact.commitContent) {
			return fmt.Errorf("冲突：原始事实文件在自动发布后已被修改，拒绝回退: %s", fact.path)
		}
	}
	return nil
}

type rollbackStateSnapshot struct {
	files []fileSnapshot
	dirs  []string
}

func rollbackSnapshotState(root string, facts []rollbackFact) (rollbackStateSnapshot, error) {
	state := rollbackStateSnapshot{
		dirs: []string{
			filepath.Join(root, "miniprogram", "data"),
			filepath.Join(root, "review", "data"),
			filepath.Join(root, "data", "manifest"),
			filepath.Join(root, "dist"),
		},
	}
	seen := map[string]bool{}
	addFile := func(abs string) error {
		if seen[abs] {
			return nil
		}
		seen[abs] = true
		b, err := os.ReadFile(abs)
		if err == nil {
			state.files = append(state.files, fileSnapshot{path: abs, exists: true, content: b})
			return nil
		}
		if os.IsNotExist(err) {
			state.files = append(state.files, fileSnapshot{path: abs})
			return nil
		}
		return err
	}
	for _, fact := range facts {
		if err := addFile(filepath.Join(root, filepath.FromSlash(fact.path))); err != nil {
			return state, err
		}
	}
	for _, dir := range state.dirs {
		err := filepath.Walk(dir, func(path string, info os.FileInfo, err error) error {
			if err != nil {
				if os.IsNotExist(err) {
					return nil
				}
				return err
			}
			if info.IsDir() {
				return nil
			}
			return addFile(path)
		})
		if err != nil {
			return state, err
		}
	}
	return state, nil
}

func rollbackRestoreState(state rollbackStateSnapshot) {
	keep := map[string]bool{}
	for _, snap := range state.files {
		keep[snap.path] = true
		if snap.exists {
			_ = os.MkdirAll(filepath.Dir(snap.path), 0o755)
			_ = os.WriteFile(snap.path, snap.content, 0o644)
		} else {
			_ = os.Remove(snap.path)
		}
	}
	for _, dir := range state.dirs {
		_ = filepath.Walk(dir, func(path string, info os.FileInfo, err error) error {
			if err != nil || info.IsDir() {
				return nil
			}
			if !keep[path] {
				_ = os.Remove(path)
			}
			return nil
		})
	}
}

// rollbackApplyFacts restores each original fact to its pre-publish content,
// or removes it when the auto-publish commit added it (for example a new
// observation). Other files, including later submissions, are left intact.
func rollbackApplyFacts(root string, facts []rollbackFact) error {
	for _, fact := range facts {
		abs := filepath.Join(root, filepath.FromSlash(fact.path))
		if fact.parentExists {
			if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
				return err
			}
			if err := os.WriteFile(abs, fact.parentContent, 0o644); err != nil {
				return err
			}
			continue
		}
		if err := os.Remove(abs); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	return nil
}

// executeRollbackAutoIssue performs the safe rollback for a validated
// automatic publish commit. It is called by RollbackAutoIssue after the
// commit subject check and handles dry-run, conflict refusal, rebuild, commit
// and optional push.
func executeRollbackAutoIssue(root string, issue int, commit, fullCommit string, apply, noPush bool) (RollbackOutcome, error) {
	outcome := RollbackOutcome{Issue: issue, Commit: commit}
	facts, err := rollbackCollectFacts(root, fullCommit)
	if err != nil {
		return outcome, err
	}
	if len(facts) == 0 {
		return outcome, fmt.Errorf("提交 %s 不包含可回退的原始事实文件", commit)
	}
	if err := rollbackCheckClean(root, facts); err != nil {
		return outcome, err
	}
	outcome.Comment = fmt.Sprintf("↩️ 已回退自动发布提交 `%s`（Issue #%d），数据文件恢复为回退前状态，Issue 回到 `status/ready` 等待人工复核。", commit, issue)
	if !apply {
		outcome.Skipped = "dry-run"
		return outcome, nil
	}
	state, err := rollbackSnapshotState(root, facts)
	if err != nil {
		return outcome, err
	}
	cleanup := func() {
		rollbackRestoreState(state)
		_, _ = gitRun(root, "reset", "-q", "HEAD", "--", "data", "miniprogram/data", "review/data")
	}
	if err := rollbackApplyFacts(root, facts); err != nil {
		cleanup()
		return outcome, err
	}
	if _, err := BuildAll(root, time.Now().UTC()); err != nil {
		cleanup()
		return outcome, fmt.Errorf("构建失败，已恢复数据文件: %w", err)
	}
	if out, err := gitRun(root, "add", "-A", "--", "data", "miniprogram/data", "review/data"); err != nil {
		cleanup()
		return outcome, fmt.Errorf("git add failed: %v %s", err, out)
	}
	short := fullCommit
	if len(short) > 7 {
		short = short[:7]
	}
	commitMessage := fmt.Sprintf("revert: rollback auto-publish issue #%d (%s)", issue, short)
	if out, err := gitRun(root, "commit", "-m", commitMessage); err != nil {
		cleanup()
		return outcome, fmt.Errorf("git commit failed: %v %s", err, out)
	}
	if !noPush {
		if out, err := gitRun(root, "push"); err != nil {
			return outcome, fmt.Errorf("git push failed: %v %s", err, out)
		}
	}
	outcome.Applied = true
	outcome.Restored = true
	outcome.Revert, _ = gitRun(root, "rev-parse", "--short", "HEAD")
	repo := os.Getenv("GITHUB_REPOSITORY")
	client := autoReviewGitHubClient(repo, os.Getenv("GITHUB_TOKEN"))
	if repo != "" && client.Token != "" {
		replaceIssueStatus(client, issue, []string{"status/published"}, []string{"status/ready"})
		_, _, _ = client.Do("PATCH", fmt.Sprintf("/repos/%s/issues/%d", repo, issue), map[string]string{"state": "open"})
		_ = client.Comment(issue, outcome.Comment)
	}
	return outcome, nil
}
