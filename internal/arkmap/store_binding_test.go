package arkmap

import (
	"testing"
	"time"
)

func bindingNow() time.Time {
	return time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
}

func bindingUpdate(name string) Submission {
	return Submission{
		Type:       "update",
		City:       "shanghai",
		Name:       name,
		Floor:      "2F",
		VisitedAt:  "2026-12-20",
		SourceURL:  "https://example.com/binding",
		SourceType: "web_note",
		PrivacyAck: true,
	}
}

func TestNameLinkRequiresUniqueExactStore(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	now := bindingNow()

	// Fuzzy name that old substring matching accepted (normalized "广博潮玩")
	// must not validate or bind, and must never be written to a store.
	fuzzy := bindingUpdate("广博潮玩（静安店）")
	validation, err := ValidateSubmission(root, data, fuzzy, now)
	if err != nil {
		t.Fatal(err)
	}
	if validation.Valid {
		t.Fatalf("fuzzy name must not validate: %+v", validation)
	}
	if validation.MatchedStore != nil {
		t.Fatalf("fuzzy name must not bind a store: %+v", validation.MatchedStore)
	}
	if !containsString(validation.Errors, "找不到关联门店，请填写正确的关联门店ID或门店名称") {
		t.Fatalf("expected not-found error, got %v", validation.Errors)
	}
	plan := ComputeIssueLabels(fuzzy, validation, []string{"type/update"})
	if containsString(plan.Add, "status/ready") {
		t.Fatalf("fuzzy name must not be status/ready: %+v", plan)
	}
	if applied := ApplySubmissionToData(fuzzy, data, ApplyOptions{Reviewer: "tester", Today: "2026-12-27", Now: "2026-12-27T12:00:00Z"}); applied.OK {
		t.Fatalf("fuzzy name must not apply: %+v", applied)
	}

	// Ambiguous short branch name (三月兽（百联店）) must neither validate nor
	// be labelled ready nor apply, since two 三月兽 branches exist in Shanghai.
	shortBranch := bindingUpdate("三月兽（百联店）")
	shortValidation, err := ValidateSubmission(root, data, shortBranch, now)
	if err != nil {
		t.Fatal(err)
	}
	if shortValidation.Valid || shortValidation.MatchedStore != nil {
		t.Fatalf("short branch name must not bind: %+v", shortValidation)
	}
	shortPlan := ComputeIssueLabels(shortBranch, shortValidation, []string{"type/update"})
	if containsString(shortPlan.Add, "status/ready") || !containsString(shortPlan.Remove, "status/ready") {
		t.Fatalf("short branch name must not be ready: %+v", shortPlan)
	}
	if applied := ApplySubmissionToData(shortBranch, data, ApplyOptions{Reviewer: "tester", Today: "2026-12-27", Now: "2026-12-27T12:00:00Z"}); applied.OK {
		t.Fatalf("short branch name must not apply: %+v", applied)
	}

	// Exact name (with formatting-only variation) binds the single store in
	// both validation and apply.
	exact := bindingUpdate(" 广博潮玩(静安大悦城店) ")
	exactValidation, err := ValidateSubmission(root, data, exact, now)
	if err != nil {
		t.Fatal(err)
	}
	if !exactValidation.Valid || exactValidation.MatchedStore == nil || exactValidation.MatchedStore.ID != "store-sh-029" {
		t.Fatalf("exact name should bind store-sh-029: %+v", exactValidation)
	}
	applied := ApplySubmissionToData(exact, data, ApplyOptions{Reviewer: "tester", Today: "2026-12-27", Now: "2026-12-27T12:00:00Z"})
	if !applied.OK || applied.RecordID != "store-sh-029" {
		t.Fatalf("exact name should apply to store-sh-029: %+v", applied)
	}

	// Identical names in the same city are ambiguous and require a store ID.
	ambiguous := cloneData(data)
	var base Store
	for _, s := range ambiguous.Stores {
		if s.ID == "store-sh-029" {
			base = s
			break
		}
	}
	dup := base
	dup.ID = "store-sh-901"
	dup.Name = base.Name
	ambiguous.Stores = append(ambiguous.Stores, dup)
	ambSub := bindingUpdate(base.Name)
	ambValidation, err := ValidateSubmission(root, ambiguous, ambSub, now)
	if err != nil {
		t.Fatal(err)
	}
	if ambValidation.Valid || ambValidation.MatchedStore != nil {
		t.Fatalf("ambiguous exact name must not bind: %+v", ambValidation)
	}
	if !containsString(ambValidation.Errors, "门店名称匹配到多家门店，请填写关联门店ID") {
		t.Fatalf("expected ambiguous error, got %v", ambValidation.Errors)
	}
	if applied := ApplySubmissionToData(ambSub, ambiguous, ApplyOptions{Reviewer: "tester", Today: "2026-12-27", Now: "2026-12-27T12:00:00Z"}); applied.OK {
		t.Fatalf("ambiguous exact name must not apply: %+v", applied)
	}
	// A store ID still resolves the ambiguity.
	byID := ambSub
	byID.StoreID = "store-sh-901"
	if v, err := ValidateSubmission(root, ambiguous, byID, now); err != nil || !v.Valid || v.MatchedStore == nil || v.MatchedStore.ID != "store-sh-901" {
		t.Fatalf("store ID should resolve ambiguity: %+v %v", v, err)
	}
}

func TestNameLinkAcrossLinkableTypes(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	now := bindingNow()
	name := "广博潮玩（静安大悦城店）"
	subs := []Submission{
		{Type: "update", City: "shanghai", Name: name, Floor: "2F"},
		{Type: "observation", City: "shanghai", Name: name, ProductTypes: []string{"pass"}, BoxNos: []string{"52.0"}},
		{Type: "closure", City: "shanghai", Name: name},
		{Type: "move", City: "shanghai", Name: name, Address: "上海市静安区新地址 1 号", Latitude: ptr(31.24), Longitude: ptr(121.48)},
	}
	for _, sub := range subs {
		sub.VisitedAt = "2026-12-20"
		sub.SourceURL = "https://example.com/binding-type"
		sub.SourceType = "web_note"
		sub.PrivacyAck = true
		v, err := ValidateSubmission(root, data, sub, now)
		if err != nil {
			t.Fatal(err)
		}
		if !v.Valid || v.MatchedStore == nil || v.MatchedStore.ID != "store-sh-029" {
			t.Fatalf("%s exact name should bind store-sh-029: %+v", sub.Type, v)
		}
		fuzzy := sub
		fuzzy.Name = "广博潮玩（静安店）"
		fv, err := ValidateSubmission(root, data, fuzzy, now)
		if err != nil {
			t.Fatal(err)
		}
		if fv.Valid || fv.MatchedStore != nil {
			t.Fatalf("%s fuzzy name must not validate/bind: %+v", sub.Type, fv)
		}
		if applied := ApplySubmissionToData(fuzzy, data, ApplyOptions{Reviewer: "tester", Today: "2026-12-27", Now: "2026-12-27T12:00:00Z"}); applied.OK {
			t.Fatalf("%s fuzzy name must not apply: %+v", sub.Type, applied)
		}
	}
}

func TestFiveTypeLabelsAndNeedLocationScope(t *testing.T) {
	root := FindRoot()
	data, err := LoadData(root)
	if err != nil {
		t.Fatal(err)
	}
	now := bindingNow()
	validSubs := map[string]Submission{
		"new-store": {
			Type: "new-store", City: "shanghai", Name: "标签测试谷店", Mall: "测试商场", Floor: "1F",
			Address: "上海市黄浦区测试路 1 号", Latitude: ptr(31.2385), Longitude: ptr(121.484),
			ArknightsLevel: "some", ProductTypes: []string{"official_goods"},
		},
		"update":      {Type: "update", City: "shanghai", StoreID: "store-sh-001", Floor: "2F"},
		"observation": {Type: "observation", City: "shanghai", StoreID: "store-sh-001", ProductTypes: []string{"pass"}, BoxNos: []string{"52.0"}},
		"closure":     {Type: "closure", City: "shanghai", StoreID: "store-sh-001"},
		"move":        {Type: "move", City: "shanghai", StoreID: "store-sh-001", Address: "上海市黄浦区新地址 1 号", Latitude: ptr(31.2388), Longitude: ptr(121.4844)},
	}
	for typ, sub := range validSubs {
		sub.VisitedAt = "2026-12-20"
		sub.SourceURL = "https://example.com/label-type"
		sub.SourceType = "web_note"
		sub.PrivacyAck = true
		v, err := ValidateSubmission(root, data, sub, now)
		if err != nil {
			t.Fatal(err)
		}
		if !v.Valid {
			t.Fatalf("%s should validate: %v", typ, v.Errors)
		}
		plan := ComputeIssueLabels(sub, v, []string{"type/closure", "type/move", "type/new-store", "type/update", "type/observation"})
		if !containsString(plan.Add, "type/"+typ) {
			t.Fatalf("%s missing desired type label: %+v", typ, plan)
		}
		for _, other := range []string{"new-store", "update", "observation", "closure", "move"} {
			if other == typ {
				continue
			}
			if !containsString(plan.Remove, "type/"+other) {
				t.Fatalf("%s must remove stale type/%s: %+v", typ, other, plan)
			}
			if containsString(plan.Add, "type/"+other) {
				t.Fatalf("%s must not add stale type/%s: %+v", typ, other, plan)
			}
		}
		if containsString(plan.Add, "help/need-location") || !containsString(plan.Remove, "help/need-location") {
			t.Fatalf("%s with location must not get help/need-location: %+v", typ, plan)
		}
	}

	noLocation := map[string]Submission{
		"new-store": {
			Type: "new-store", City: "shanghai", Name: "无坐标标签谷店", Mall: "测试商场", Floor: "1F",
			Address: "上海市黄浦区测试路 2 号", ArknightsLevel: "some", ProductTypes: []string{"official_goods"},
		},
		"update":      {Type: "update", City: "shanghai", StoreID: "store-sh-001", Floor: "2F"},
		"observation": {Type: "observation", City: "shanghai", StoreID: "store-sh-001", ProductTypes: []string{"pass"}},
		"closure":     {Type: "closure", City: "shanghai", StoreID: "store-sh-001"},
		"move":        {Type: "move", City: "shanghai", StoreID: "store-sh-001", Address: "上海市黄浦区新地址 2 号"},
	}
	for typ, sub := range noLocation {
		sub.VisitedAt = "2026-12-20"
		sub.SourceURL = "https://example.com/label-no-location"
		sub.SourceType = "web_note"
		sub.PrivacyAck = true
		v, err := ValidateSubmission(root, data, sub, now)
		if err != nil {
			t.Fatal(err)
		}
		plan := ComputeIssueLabels(sub, v, []string{"type/update"})
		needsLocation := typ == "new-store" || typ == "move"
		if needsLocation {
			if !containsString(plan.Add, "help/need-location") {
				t.Fatalf("%s without location must get help/need-location: %+v", typ, plan)
			}
		} else {
			if containsString(plan.Add, "help/need-location") {
				t.Fatalf("%s without location must not get help/need-location: %+v", typ, plan)
			}
			if !containsString(plan.Remove, "help/need-location") {
				t.Fatalf("%s without location must clear stale help/need-location: %+v", typ, plan)
			}
		}
	}
}
