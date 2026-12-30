package arkmap

import (
	"bytes"
	"encoding/json"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type compatJSResult struct {
	Errors []string `json:"errors"`
	Body   string   `json:"body"`
	Labels []string `json:"labels"`
}

// compatBuildViaJS calls the actual cloud function lib.js buildIssueBody with a
// payload shaped like the mini-program submit page, then parses it on the Go
// side. Nothing is written to the repository.
func compatBuildViaJS(t *testing.T, root string, payload map[string]any) compatJSResult {
	t.Helper()
	node, err := exec.LookPath("node")
	if err != nil {
		t.Fatalf("node not available for JS compatibility test: %v", err)
	}
	libPath := filepath.Join(root, "cloudfunctions", "submitStoreIssue", "lib.js")
	script := `
const fs = require('fs');
const lib = require(process.argv[1]);
const e = JSON.parse(fs.readFileSync(0, 'utf8'));
process.stdout.write(JSON.stringify({
  errors: lib.validateInput(e),
  body: lib.buildIssueBody(e),
  labels: lib.buildIssueLabels(e),
}));
`
	input, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(node, "-e", script, libPath)
	cmd.Stdin = bytes.NewReader(input)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		t.Fatalf("node buildIssueBody failed: %v %s", err, stderr.String())
	}
	var out compatJSResult
	if err := json.Unmarshal(stdout.Bytes(), &out); err != nil {
		t.Fatalf("invalid JS result: %v %s", err, stdout.String())
	}
	return out
}

func compatIssueFromJS(t *testing.T, number int, js compatJSResult) GitHubIssue {
	t.Helper()
	if len(js.Errors) > 0 {
		t.Fatalf("JS validateInput rejected fixture: %v", js.Errors)
	}
	issue := GitHubIssue{
		Number:    number,
		Title:     "[兼容测试] 真实表单",
		Body:      js.Body,
		HTMLURL:   "https://github.com/shendeguize/arkmap/issues/999",
		User:      GitHubUser{Login: "tester"},
		CreatedAt: "2026-12-26T10:00:00Z",
		State:     "open",
	}
	for _, name := range js.Labels {
		issue.Labels = append(issue.Labels, GitHubLabel{Name: name})
	}
	return issue
}

// compatUpdatePayload mirrors what miniprogram/pages/submit/submit.js sends
// after prefillStore(): all store fields are pre-filled and posted.
func compatUpdatePayload(store Store, floor string) map[string]any {
	return map[string]any{
		"type":                 "update",
		"city":                 store.City,
		"store_id":             store.ID,
		"name":                 store.Name,
		"mall":                 store.Mall,
		"floor":                floor,
		"address":              store.Address,
		"latitude":             store.Latitude,
		"longitude":            store.Longitude,
		"coordinate_precision": store.CoordinatePrecision,
		"arknights_level":      store.ArknightsLevel,
		"product_types":        append([]string{}, store.ProductTypes...),
		"box_nos":              []string{},
		"visited_at":           "2026-12-20",
		"source_url":           "https://example.com/real-form-update",
		"source_type":          "web_note",
		"privacy_ack":          true,
		"requestId":            "req-real-form-update-12345678",
	}
}

func compatObservationPayload(store Store) map[string]any {
	return map[string]any{
		"type":                 "observation",
		"city":                 store.City,
		"store_id":             store.ID,
		"name":                 store.Name,
		"mall":                 store.Mall,
		"floor":                store.Floor,
		"address":              store.Address,
		"latitude":             store.Latitude,
		"longitude":            store.Longitude,
		"coordinate_precision": store.CoordinatePrecision,
		"arknights_level":      store.ArknightsLevel,
		"product_types":        []string{"pass"},
		"box_nos":              []string{"52.0"},
		"visited_at":           "2026-12-20",
		"source_url":           "https://example.com/real-form-obs",
		"source_type":          "web_note",
		"privacy_ack":          true,
		"requestId":            "req-real-form-obs-12345678",
	}
}

func TestCompatRealFormUpdateAndObservation(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	store := autoTestStore(t, data, "store-sh-001")

	updateJS := compatBuildViaJS(t, root, compatUpdatePayload(store, "2F"))
	updateIssue := compatIssueFromJS(t, 961, updateJS)
	sub, _, _, _ := IssueToSubmission(updateIssue)
	if sub.StoreID != store.ID || sub.Floor != "2F" || sub.Address != store.Address ||
		sub.Latitude == nil || *sub.Latitude != store.Latitude || sub.Longitude == nil || *sub.Longitude != store.Longitude {
		t.Fatalf("real form update parse mismatch: %+v", sub)
	}
	validation, err := ValidateSubmission(root, data, sub, now)
	if err != nil {
		t.Fatal(err)
	}
	if !validation.Valid {
		t.Fatalf("update should validate: %v", validation.Errors)
	}
	if len(validation.DuplicateCandidates) != 0 {
		t.Fatalf("self store must be excluded from duplicate candidates: %+v", validation.DuplicateCandidates)
	}
	for _, w := range validation.Warnings {
		if strings.HasPrefix(w, "疑似与已有门店重复:") {
			t.Fatalf("self store must not emit duplicate warning: %s", w)
		}
	}
	plan := ComputeIssueLabels(sub, validation, updateIssue.LabelNames())
	if containsString(plan.Add, "risk/duplicate") || containsString(plan.Add, "help/duplicate-check") {
		t.Fatalf("self update must not get duplicate labels: %+v", plan)
	}
	if !containsString(plan.Add, "status/ready") {
		t.Fatalf("update should be ready: %+v", plan)
	}
	if !containsString(updateIssue.LabelNames(), "source/miniprogram") || containsString(plan.Add, "source/github") {
		t.Fatalf("miniprogram label handling changed: existing=%v plan=%+v", updateIssue.LabelNames(), plan)
	}
	decision := AutoReviewSubmission(root, data, &updateIssue, sub, now)
	if !decision.Approved || len(decision.ChangedFields) != 1 || decision.ChangedFields[0] != "floor" {
		t.Fatalf("real form floor update should auto-approve: %+v", decision)
	}

	obsJS := compatBuildViaJS(t, root, compatObservationPayload(store))
	obsIssue := compatIssueFromJS(t, 962, obsJS)
	obsSub, _, _, _ := IssueToSubmission(obsIssue)
	if obsSub.StoreID != store.ID || len(obsSub.BoxNos) != 1 || obsSub.BoxNos[0] != "52.0" ||
		obsSub.Address != store.Address || !obsSub.PrivacyAck {
		t.Fatalf("real form observation parse mismatch: %+v", obsSub)
	}
	obsValidation, err := ValidateSubmission(root, data, obsSub, now)
	if err != nil {
		t.Fatal(err)
	}
	if !obsValidation.Valid {
		t.Fatalf("observation should validate: %v", obsValidation.Errors)
	}
	obsPlan := ComputeIssueLabels(obsSub, obsValidation, obsIssue.LabelNames())
	if !containsString(obsPlan.Add, "status/ready") || containsString(obsPlan.Add, "risk/duplicate") {
		t.Fatalf("pure observation labels mismatch: %+v", obsPlan)
	}
	obsDecision := AutoReviewSubmission(root, data, &obsIssue, obsSub, now)
	if !obsDecision.Approved || !containsString(obsDecision.ChangedFields, "observation") {
		t.Fatalf("pure observation should auto-approve: %+v", obsDecision)
	}

	// Auto apply of the parsed update only touches floor and keeps metadata.
	applied := ApplySubmissionToData(sub, data, ApplyOptions{
		Issue: &updateIssue, Reviewer: AutoReviewer, Today: TodayString(now), Now: NowISO(now), Auto: true,
	})
	if !applied.OK {
		t.Fatalf("auto apply of real update failed: %+v", applied)
	}
	updated := applied.Changes[0].Content.(Store)
	if updated.Floor != "2F" || updated.Name != store.Name || updated.Address != store.Address ||
		updated.LastVerifiedAt != store.LastVerifiedAt || updated.Verification != store.Verification {
		t.Fatalf("auto update touched non-whitelisted fields: %+v", updated)
	}
}

func TestCompatRealFormCounterExamples(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	store := autoTestStore(t, data, "store-sh-001")
	other := autoTestStore(t, data, "store-sh-028")

	// 1) Other duplicate candidate is preserved: same city/mall-ish coords as another store.
	dupPayload := compatUpdatePayload(store, "2F")
	dupPayload["name"] = other.Name
	dupPayload["latitude"] = other.Latitude
	dupPayload["longitude"] = other.Longitude
	dupJS := compatBuildViaJS(t, root, dupPayload)
	dupIssue := compatIssueFromJS(t, 963, dupJS)
	dupSub, _, _, _ := IssueToSubmission(dupIssue)
	dupValidation, err := ValidateSubmission(root, data, dupSub, now)
	if err != nil {
		t.Fatal(err)
	}
	if len(dupValidation.DuplicateCandidates) != 1 || dupValidation.DuplicateCandidates[0].ID != other.ID {
		t.Fatalf("other duplicate candidate must be preserved: %+v", dupValidation.DuplicateCandidates)
	}
	dupPlan := ComputeIssueLabels(dupSub, dupValidation, dupIssue.LabelNames())
	if !containsString(dupPlan.Add, "risk/duplicate") || !containsString(dupPlan.Add, "help/duplicate-check") {
		t.Fatalf("other candidate must still get risk/duplicate: %+v", dupPlan)
	}
	if decision := AutoReviewSubmission(root, data, &dupIssue, dupSub, now); decision.Approved || !decision.NeedManual {
		t.Fatalf("other duplicate candidate must go manual: %+v", decision)
	}

	// 2) A genuinely duplicate new-store still gets risk/duplicate.
	newPayload := compatUpdatePayload(store, store.Floor)
	newPayload["type"] = "new-store"
	newPayload["source_url"] = "https://example.com/real-form-new-dup"
	newJS := compatBuildViaJS(t, root, newPayload)
	newIssue := compatIssueFromJS(t, 964, newJS)
	newSub, _, _, _ := IssueToSubmission(newIssue)
	newValidation, err := ValidateSubmission(root, data, newSub, now)
	if err != nil {
		t.Fatal(err)
	}
	candidates := map[string]bool{}
	for _, c := range newValidation.DuplicateCandidates {
		candidates[c.ID] = true
	}
	if !candidates[store.ID] {
		t.Fatalf("new-store duplicate must report existing store: %+v", newValidation.DuplicateCandidates)
	}
	newPlan := ComputeIssueLabels(newSub, newValidation, newIssue.LabelNames())
	if !containsString(newPlan.Add, "risk/duplicate") {
		t.Fatalf("new-store duplicate must get risk/duplicate: %+v", newPlan)
	}

	// 3) Mixed update: prefilled fields unchanged but extra box numbers -> manual.
	mixedPayload := compatUpdatePayload(store, "2F")
	mixedPayload["box_nos"] = []string{"52.0"}
	mixedJS := compatBuildViaJS(t, root, mixedPayload)
	mixedIssue := compatIssueFromJS(t, 965, mixedJS)
	mixedSub, _, _, _ := IssueToSubmission(mixedIssue)
	if decision := AutoReviewSubmission(root, data, &mixedIssue, mixedSub, now); decision.Approved || !decision.NeedManual || !strings.Contains(decision.Reason, "类型混合") {
		t.Fatalf("mixed update must go manual: %+v", decision)
	}

	// 4) Prefilled field differs (address) -> not a pure observation, manual.
	badObsPayload := compatObservationPayload(store)
	badObsPayload["address"] = "上海市黄浦区另一路 9 号"
	badObsJS := compatBuildViaJS(t, root, badObsPayload)
	badObsIssue := compatIssueFromJS(t, 966, badObsJS)
	badObsSub, _, _, _ := IssueToSubmission(badObsIssue)
	if decision := AutoReviewSubmission(root, data, &badObsIssue, badObsSub, now); decision.Approved || !decision.NeedManual || !strings.Contains(decision.Reason, "地址") {
		t.Fatalf("observation with changed prefilled field must go manual: %+v", decision)
	}

	// 5) True duplicate observation (same store/date/source/product/box) -> manual.
	// 使用真实分店级 54.0 目击 obs-sh-018（051）；52.0 为品牌公告、无分店级盒号关联，不再作为重复基线。
	dupStore := autoTestStore(t, data, "store-sh-051")
	dupObsPayload := compatObservationPayload(dupStore)
	dupObsPayload["product_types"] = []string{"pass", "official_goods"}
	dupObsPayload["box_nos"] = []string{"54.0"}
	dupObsPayload["visited_at"] = "2026-12-14"
	dupObsPayload["source_url"] = "https://www.xiaohongshu.com/explore/6b1f6bbf000000000e000890"
	dupObsPayload["source_type"] = "official_account"
	dupObsJS := compatBuildViaJS(t, root, dupObsPayload)
	dupObsIssue := compatIssueFromJS(t, 967, dupObsJS)
	dupObsSub, _, _, _ := IssueToSubmission(dupObsIssue)
	if decision := AutoReviewSubmission(root, data, &dupObsIssue, dupObsSub, now); decision.Approved || !decision.NeedManual || !strings.Contains(decision.Reason, "重复目击") {
		t.Fatalf("true duplicate observation must go manual: %+v", decision)
	}
}
