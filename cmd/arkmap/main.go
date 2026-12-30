package main

import (
	"flag"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/shendeguize/arkmap/internal/arkmap"
)

const version = "0.3.5"

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) == 0 {
		printUsage()
		return nil
	}
	root := arkmap.FindRoot()
	switch args[0] {
	case "version", "--version", "-v":
		fmt.Printf("arkmap-go %s\n", version)
		return nil
	case "help", "--help", "-h":
		printUsage()
		return nil
	case "validate":
		now, err := parseNow("")
		if err != nil {
			return err
		}
		data, err := arkmap.LoadData(root)
		if err != nil {
			return err
		}
		res, err := arkmap.ValidateData(root, data, now)
		if err != nil {
			return err
		}
		for _, w := range res.Warnings {
			fmt.Println("warning:", w)
		}
		for _, e := range res.Errors {
			fmt.Println("error:", e)
		}
		fmt.Printf("stores=%d visible=%d community-reported=%d observations=%d boxes=%d\n",
			res.Stats["stores"], res.Stats["visible_stores"], res.Stats["community_reported"],
			res.Stats["observations"], res.Stats["boxes"])
		if len(res.Errors) > 0 {
			return fmt.Errorf("data validation failed (%d errors)", len(res.Errors))
		}
		fmt.Println("✅ data validation passed")
		return nil
	case "build":
		fs := flag.NewFlagSet("build", flag.ContinueOnError)
		web := fs.Bool("web", false, "build national public data into dist-web/ (does not touch dist/ or WeChat data)")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if fs.NArg() > 0 {
			return fmt.Errorf("build: unexpected argument(s): %s", strings.Join(fs.Args(), " "))
		}
		now, err := parseNow("")
		if err != nil {
			return err
		}
		var res arkmap.BuildResult
		if *web {
			res, err = arkmap.BuildWeb(root, now)
		} else {
			res, err = arkmap.BuildAll(root, now)
		}
		if err != nil {
			return err
		}
		fmt.Printf("built version=%s visible_stores=%d pending_stores=%d observations=%d boxes=%d\n",
			res.Version, res.VisibleStores, res.PendingStores, res.Observations, res.Boxes)
		if *web {
			fmt.Println("dist-web: dist-web/ (index.json, manifest.json, cities/, catalog/, stores/)")
		} else {
			fmt.Println("dist: dist/")
			fmt.Println("miniprogram fallback: miniprogram/data/")
		}
		return nil
	case "maintain":
		fs := flag.NewFlagSet("maintain", flag.ContinueOnError)
		apply := fs.Bool("apply", false, "write changes")
		nowFlag := fs.String("now", "", "override now (RFC3339 or YYYY-MM-DD)")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		now, err := parseNow(*nowFlag)
		if err != nil {
			return err
		}
		report, err := arkmap.Maintain(root, *apply, now)
		if err != nil {
			return err
		}
		fmt.Println(arkmap.JSONString(report))
		mode := "dry-run"
		if *apply {
			mode = "applied"
		}
		fmt.Printf("maintain %s: changed_stores=%d changed_observations=%d\n", mode, report.ChangedStores, report.ChangedObservations)
		return nil
	case "issue-intake":
		fs := flag.NewFlagSet("issue-intake", flag.ContinueOnError)
		event := fs.String("event", os.Getenv("GITHUB_EVENT_PATH"), "GitHub event JSON path")
		dryRun := fs.Bool("dry-run", false, "do not call GitHub API")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if *event == "" {
			return fmt.Errorf("缺少 GitHub event 文件；请通过 --event 或 GITHUB_EVENT_PATH 提供")
		}
		now, err := parseNow("")
		if err != nil {
			return err
		}
		result, err := arkmap.IssueIntake(root, *event, *dryRun, now)
		if err != nil {
			return err
		}
		fmt.Println(arkmap.JSONString(result))
		return nil
	case "apply-issue":
		fs := flag.NewFlagSet("apply-issue", flag.ContinueOnError)
		event := fs.String("event", os.Getenv("GITHUB_EVENT_PATH"), "GitHub event JSON path")
		apply := fs.Bool("apply", false, "write data, build, commit, push")
		dryRun := fs.Bool("dry-run", false, "force dry-run")
		noPush := fs.Bool("no-push", false, "skip git push")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if *event == "" {
			return fmt.Errorf("缺少 GitHub event 文件；请通过 --event 或 GITHUB_EVENT_PATH 提供")
		}
		now, err := parseNow("")
		if err != nil {
			return err
		}
		outcome, err := arkmap.ApplyIssue(root, *event, *apply && !*dryRun, *noPush, now)
		if err != nil {
			return err
		}
		if outcome.DryRun {
			fmt.Println(arkmap.JSONString(outcome))
			return nil
		}
		if outcome.Already {
			fmt.Printf("already published: issue #%d\n", outcome.Issue)
			return nil
		}
		if len(outcome.ValidationErrors) > 0 {
			fmt.Println("validation failed:", strings.Join(outcome.ValidationErrors, "; "))
			return nil
		}
		if outcome.Skipped != "" {
			fmt.Println("skip:", outcome.Skipped)
			return nil
		}
		if outcome.Published {
			fmt.Printf("published issue #%d -> %s %s @ %s\n", outcome.Issue, outcome.RecordType, outcome.RecordID, outcome.CommitHash)
		}
		return nil
	case "auto-review":
		fs := flag.NewFlagSet("auto-review", flag.ContinueOnError)
		event := fs.String("event", os.Getenv("GITHUB_EVENT_PATH"), "GitHub event JSON path")
		apply := fs.Bool("apply", false, "write data, build, commit, push")
		dryRun := fs.Bool("dry-run", false, "force dry-run")
		noPush := fs.Bool("no-push", false, "skip git push")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if *event == "" {
			return fmt.Errorf("缺少 GitHub event 文件；请通过 --event 或 GITHUB_EVENT_PATH 提供")
		}
		now, err := parseNow("")
		if err != nil {
			return err
		}
		outcome, err := arkmap.AutoReviewIssue(root, *event, *apply && !*dryRun, *noPush, now)
		if err != nil {
			return err
		}
		if outcome.DryRun {
			fmt.Println(arkmap.JSONString(outcome))
			return nil
		}
		if outcome.Already {
			fmt.Printf("already published: issue #%d\n", outcome.Issue)
			return nil
		}
		if outcome.Published {
			fmt.Printf("auto-published issue #%d -> %s %s @ %s (%s)\n", outcome.Issue, outcome.RecordType, outcome.RecordID, outcome.CommitHash, strings.Join(outcome.ChangedFields, ","))
			return nil
		}
		fmt.Println("skip:", outcome.Skipped)
		if outcome.Reason != "" {
			fmt.Println("reason:", outcome.Reason)
		}
		return nil
	case "rollback-auto":
		fs := flag.NewFlagSet("rollback-auto", flag.ContinueOnError)
		issue := fs.Int("issue", 0, "Issue number")
		commit := fs.String("commit", "", "auto-publish commit hash")
		apply := fs.Bool("apply", false, "revert commit and restore issue")
		noPush := fs.Bool("no-push", false, "skip git push")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		outcome, err := arkmap.RollbackAutoIssue(root, *issue, *commit, *apply, *noPush)
		if err != nil {
			return err
		}
		fmt.Println(arkmap.JSONString(outcome))
		return nil
	case "check-links":
		fs := flag.NewFlagSet("check-links", flag.ContinueOnError)
		apply := fs.Bool("apply", false, "write data/manifest/link-report.json")
		timeoutMS := fs.Int("timeout", 8000, "timeout in milliseconds")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		now, err := parseNow("")
		if err != nil {
			return err
		}
		report, err := arkmap.CheckLinks(root, *apply, time.Duration(*timeoutMS)*time.Millisecond, now)
		if err != nil {
			return err
		}
		fmt.Printf("link check: total=%d ok=%d blocked=%d manual=%d unreachable=%d\n", report.Total, report.OK, len(report.Blocked), len(report.ManualReview), len(report.Unreachable))
		for i, r := range report.Blocked {
			if i >= 20 {
				break
			}
			fmt.Printf("  - blocked %s (%v)\n", r.URL, statusValue(r.Status))
		}
		for i, r := range report.ManualReview {
			if i >= 20 {
				break
			}
			fmt.Printf("  - manual review %s (%s)\n", r.URL, r.Error)
		}
		for i, r := range report.Unreachable {
			if i >= 20 {
				break
			}
			detail := r.Error
			if r.Status != nil {
				detail = fmt.Sprintf("%d", *r.Status)
			}
			fmt.Printf("  - %s (%s)\n", r.URL, detail)
		}
		return nil
	case "archive-issues":
		fs := flag.NewFlagSet("archive-issues", flag.ContinueOnError)
		apply := fs.Bool("apply", false, "comment and close issues")
		daysDefault := 180
		if v := os.Getenv("ARKMAP_ARCHIVE_DAYS"); v != "" {
			if n, err := strconv.Atoi(v); err == nil {
				daysDefault = n
			}
		}
		days := fs.Int("days", daysDefault, "days without updates")
		repo := fs.String("repo", "", "owner/repo")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		res, err := arkmap.ArchiveIssues(*repo, os.Getenv("GITHUB_TOKEN"), *days, *apply, time.Now().UTC())
		if err != nil {
			return err
		}
		if os.Getenv("GITHUB_TOKEN") == "" && *repo == "" && os.Getenv("GITHUB_REPOSITORY") == "" {
			fmt.Println("skip: GITHUB_TOKEN or repo not configured")
			return nil
		}
		for _, n := range res.Issues {
			if *apply {
				fmt.Printf("archived #%d\n", n)
			} else {
				fmt.Printf("would archive #%d\n", n)
			}
		}
		mode := "dry-run"
		if *apply {
			mode = "applied"
		}
		fmt.Printf("archive %s: %d issue(s)\n", mode, len(res.Issues))
		return nil
	case "sync-labels":
		fs := flag.NewFlagSet("sync-labels", flag.ContinueOnError)
		dryRun := fs.Bool("dry-run", false, "print labels only")
		repo := fs.String("repo", os.Getenv("GITHUB_REPOSITORY"), "owner/repo")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if *dryRun {
			for _, def := range arkmap.LabelDefs {
				fmt.Printf("[dry-run] %s (%s) %s\n", def.Name, def.Color, def.Description)
			}
			return nil
		}
		created, updated, err := arkmap.SyncLabels(*repo, "", false)
		if err != nil {
			return err
		}
		fmt.Printf("labels synced: created=%d updated=%d total=%d\n", created, updated, len(arkmap.LabelDefs))
		return nil
	case "deploy-cloud":
		baseURL := os.Getenv("ARKMAP_CLOUD_STORAGE_BASE_URL")
		token := os.Getenv("ARKMAP_CLOUD_STORAGE_TOKEN")
		if baseURL == "" || token == "" {
			fmt.Println("skip cloud deploy: ARKMAP_CLOUD_STORAGE_BASE_URL / ARKMAP_CLOUD_STORAGE_TOKEN not configured")
			return nil
		}
		uploaded, err := arkmap.DeployCloud(root, baseURL, token)
		if err != nil {
			return err
		}
		for _, rel := range uploaded {
			fmt.Println("uploaded", rel)
		}
		fmt.Printf("cloud deploy done: %d files\n", len(uploaded))
		return nil
	case "e2e":
		steps, err := arkmap.RunE2E(root)
		if err != nil {
			return err
		}
		fmt.Println("✅ E2E 模拟测试通过")
		for _, step := range steps {
			fmt.Println("  -", step)
		}
		return nil
	case "serve":
		fs := flag.NewFlagSet("serve", flag.ContinueOnError)
		addr := fs.String("addr", "127.0.0.1:8787", "listen address")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		srv := arkmap.NewServer(root)
		srv.Addr = *addr
		return srv.ListenAndServe()
	default:
		printUsage()
		return fmt.Errorf("unknown command: %s", args[0])
	}
}

func parseNow(flagValue string) (time.Time, error) {
	raw := flagValue
	if raw == "" {
		raw = os.Getenv("ARKMAP_NOW")
	}
	if raw == "" {
		return time.Now().UTC(), nil
	}
	if t, err := time.Parse(time.RFC3339, raw); err == nil {
		return t.UTC(), nil
	}
	if t, err := time.Parse("2006-01-02", raw); err == nil {
		return t.UTC(), nil
	}
	return time.Time{}, fmt.Errorf("invalid time %q (use RFC3339 or YYYY-MM-DD)", raw)
}

func statusValue(status *int) any {
	if status == nil {
		return "error"
	}
	return *status
}

func printUsage() {
	fmt.Println(`arkmap-go: Go toolchain for arkmap data, GitHub automation and simulation

Usage:
  arkmap validate
  arkmap build
  arkmap maintain [--apply] [--now RFC3339|YYYY-MM-DD]
  arkmap issue-intake [--event file] [--dry-run]
  arkmap apply-issue [--event file] [--apply] [--dry-run] [--no-push]
  arkmap auto-review [--event file] [--apply] [--dry-run] [--no-push]
  arkmap rollback-auto --issue N --commit HASH [--apply] [--no-push]
  arkmap check-links [--apply] [--timeout ms]
  arkmap archive-issues [--apply] [--days N] [--repo owner/repo]
  arkmap sync-labels [--dry-run] [--repo owner/repo]
  arkmap deploy-cloud
  arkmap e2e
  arkmap serve [--addr 127.0.0.1:8787]
  arkmap version

Environment:
  ARKMAP_ROOT        repository root (default: auto-detect)
  ARKMAP_NOW         deterministic time for validate/build/maintain/issue-intake
  GITHUB_TOKEN       GitHub token for issue-intake/apply-issue/archive-issues
  GITHUB_REPOSITORY  default repo owner/name
  GITHUB_EVENT_PATH  default event file
  ARKMAP_AUTO_REVIEW=1 enable low-risk automatic review channel (default off)
  ARKMAP_AUTO_DAILY_LIMIT independent daily quota for auto-review (default 10)
  GITHUB_ISSUE_TOKEN token for "arkmap serve /api/submit" real Issue creation
  ARKMAP_DRY_RUN=1   force "/api/submit" dry-run even with token
  ARKMAP_CLOUD_STORAGE_BASE_URL / ARKMAP_CLOUD_STORAGE_TOKEN for deploy-cloud`)
}
