package arkmap

import (
	"bytes"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

type ApplyOptions struct {
	Issue    *GitHubIssue
	Reviewer string
	Today    string
	Now      string
	// Auto enables the narrowed low-risk automatic write path. It only
	// applies the whitelisted update/observation differences and never
	// touches store verification dates or other non-whitelisted fields.
	Auto bool
}

func NextID(prefix string, ids []string) string {
	max := 0
	re := regexp.MustCompile("^" + regexp.QuoteMeta(prefix) + `(\d+)$`)
	for _, id := range ids {
		if m := re.FindStringSubmatch(id); len(m) == 2 {
			if n, err := strconv.Atoi(m[1]); err == nil && n > max {
				max = n
			}
		}
	}
	return fmt.Sprintf("%s%03d", prefix, max+1)
}

func CityPrefix(city string) string {
	if p, ok := CityPrefixes[city]; ok {
		return p
	}
	clean := regexp.MustCompile(`[^a-z]`).ReplaceAllString(city, "")
	if len(clean) >= 2 {
		return clean[:2]
	}
	if clean != "" {
		return clean
	}
	return "xx"
}

func truncateRunes(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n])
}

func sourceFromIssue(issue *GitHubIssue, sub Submission, reviewer, today string) Source {
	login := "unknown"
	if issue != nil && issue.User.Login != "" {
		login = issue.User.Login
	}
	created := ""
	url := ""
	title := "local-test"
	number := 0
	if issue != nil {
		number = issue.Number
		title = issue.Title
		url = issue.HTMLURL
		created = issue.CreatedAt
	}
	if title == "" {
		title = "社区投稿"
	}
	if created == "" {
		created = timeNow().Format("2006-01-02T15:04:05Z")
	}
	published := created
	if len(published) >= 10 {
		published = published[:10]
	}
	note := fmt.Sprintf("GitHub Issue Form 投稿；审核人 @%s；payload %s", reviewer, IssuePayloadHash(sub)[:12])
	title = truncateRunes(fmt.Sprintf("Issue #%d: %s", number, title), 200)
	_ = sub
	return Source{
		Type:        MapSourceType(sub.SourceType),
		Title:       title,
		URL:         url,
		Author:      login,
		PublishedAt: published,
		AccessedAt:  today,
		Note:        note,
	}
}

func reviewRecord(issue *GitHubIssue, reviewer, payloadHash, now string) *Review {
	number := 0
	if issue != nil {
		number = issue.Number
	}
	return &Review{
		SourceIssue:         ptr(number),
		ReviewedBy:          ptr(reviewer),
		ApprovedPayloadHash: ptr(payloadHash),
		PublishedVersion:    nil,
		PublishedAt:         ptr(now),
	}
}

func findStore(stores []Store, sub Submission) *Store {
	if sub.StoreID != "" {
		for i := range stores {
			if stores[i].ID == sub.StoreID {
				return &stores[i]
			}
		}
		return nil
	}
	var matches []Store
	for _, s := range stores {
		if s.City == sub.City && s.Name == sub.Name {
			matches = append(matches, s)
		}
	}
	if len(matches) == 1 {
		return &matches[0]
	}
	return nil
}

func cloneData(data Data) Data {
	var out Data
	b, _ := MarshalJSONCompact(data)
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	_ = dec.Decode(&out)
	return out
}

func ReadJSONBytes(b []byte, v any) error {
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	return dec.Decode(v)
}

// ApplySubmissionToData merges a reviewed submission into a data copy.
func ApplySubmissionToData(sub Submission, data Data, options ApplyOptions) ApplyResult {
	issue := options.Issue
	if issue == nil {
		issue = &GitHubIssue{
			Number:    0,
			Title:     "local-test",
			HTMLURL:   "https://github.com/example/example/issues/0",
			User:      GitHubUser{Login: "local-tester"},
			CreatedAt: timeNow().Format("2006-01-02T15:04:05Z"),
		}
	}
	reviewer := options.Reviewer
	if reviewer == "" {
		reviewer = issue.User.Login
	}
	if reviewer == "" {
		reviewer = "local-tester"
	}
	today := options.Today
	if today == "" {
		today = TodayString(timeNow())
	}
	now := options.Now
	if now == "" {
		now = NowISO(timeNow())
	}
	payloadHash := IssuePayloadHash(sub)
	cloned := cloneData(data)
	stores := cloned.Stores
	observations := cloned.Observations
	boxes := data.Boxes
	if stores == nil {
		stores = []Store{}
	}
	if observations == nil {
		observations = []Observation{}
	}
	issueSource := sourceFromIssue(issue, sub, reviewer, today)
	review := reviewRecord(issue, reviewer, payloadHash, now)
	var changes []Change

	commitStore := func(store Store) {
		found := false
		for i := range stores {
			if stores[i].ID == store.ID {
				stores[i] = store
				found = true
				break
			}
		}
		if !found {
			stores = append(stores, store)
		}
		changes = append(changes, Change{Path: "data/stores/" + store.ID + ".json", Content: store})
	}
	commitObservation := func(obs Observation) {
		found := false
		for i := range observations {
			if observations[i].ID == obs.ID {
				observations[i] = obs
				found = true
				break
			}
		}
		if !found {
			observations = append(observations, obs)
		}
		changes = append(changes, Change{Path: "data/observations/" + obs.ID + ".json", Content: obs})
	}

	switch sub.Type {
	case "new-store":
		prefix := "store-" + CityPrefix(sub.City) + "-"
		ids := make([]string, 0, len(stores))
		for _, s := range stores {
			ids = append(ids, s.ID)
		}
		id := NextID(prefix, ids)
		center := CityCenters[sub.City]
		lat, lng := center.Lat, center.Lng
		if sub.Latitude != nil {
			lat = *sub.Latitude
		}
		if sub.Longitude != nil {
			lng = *sub.Longitude
		}
		mall := sub.Mall
		if mall == "" {
			mall = "待确认"
		}
		floor := sub.Floor
		if floor == "" {
			floor = "待确认"
		}
		precision := sub.CoordinatePrecision
		if precision == "" {
			precision = "mall"
		}
		level := sub.ArknightsLevel
		if level == "" {
			level = "unknown"
		}
		products := sub.ProductTypes
		if len(products) == 0 {
			products = []string{"official_goods"}
		}
		cityName := CityNames[sub.City]
		if cityName == "" {
			cityName = sub.City
		}
		store := Store{
			ID:                  id,
			Name:                sub.Name,
			City:                sub.City,
			CityName:            cityName,
			Mall:                mall,
			Floor:               floor,
			Address:             sub.Address,
			Latitude:            lat,
			Longitude:           lng,
			CoordinateSystem:    "GCJ-02",
			CoordinatePrecision: precision,
			Status:              "open",
			ArknightsLevel:      level,
			ProductTypes:        products,
			Verification:        "reviewed",
			LastVerifiedAt:      today,
			UpdatedAt:           now,
			Sources:             []Source{issueSource},
			Review:              review,
			Notes:               AppendNote(sub.Notes, fmt.Sprintf("由 Issue #%d 投稿并由 @%s 自愿确认；建议后续补充第二独立来源。", issue.Number, reviewer)),
		}
		commitStore(store)
		return ApplyResult{OK: true, Changes: changes, RecordType: "store", RecordID: id}

	case "observation":
		store := findStore(stores, sub)
		if store == nil {
			return ApplyResult{OK: false, Error: "找不到关联门店"}
		}
		if options.Auto {
			if reason := checkAutoObservationFields(*store, sub, boxes); reason != "" {
				return ApplyResult{OK: false, Error: reason}
			}
		}
		prefix := "obs-" + CityPrefix(store.City) + "-"
		ids := make([]string, 0, len(observations))
		for _, o := range observations {
			ids = append(ids, o.ID)
		}
		id := NextID(prefix, ids)
		var boxIDs []string
		var unknownBoxNos []string
		for _, boxNo := range sub.BoxNos {
			found := false
			for _, box := range boxes {
				if box.BoxNo == boxNo || box.BoxNo == boxNo+".0" || box.ID == boxNo {
					boxIDs = append(boxIDs, box.ID)
					found = true
					break
				}
			}
			if !found {
				unknownBoxNos = append(unknownBoxNos, boxNo)
			}
		}
		if boxIDs == nil {
			boxIDs = []string{}
		}
		var noteParts []string
		if sub.Notes != "" {
			noteParts = append(noteParts, sub.Notes)
		}
		if len(unknownBoxNos) > 0 {
			noteParts = append(noteParts, "盒号未收录到目录："+strings.Join(unknownBoxNos, "、"))
		}
		noteParts = append(noteParts, fmt.Sprintf("由 Issue #%d 投稿并由 @%s 自愿确认。", issue.Number, reviewer))
		obs := Observation{
			ID:           id,
			StoreID:      store.ID,
			BoxIDs:       boxIDs,
			ProductTypes: sub.ProductTypes,
			ObservedAt:   sub.VisitedAt,
			SourceType:   sub.SourceType,
			SourceTitle:  truncateRunes(fmt.Sprintf("Issue #%d: %s", issue.Number, defaultIfEmpty(issue.Title, "商品目击记录")), 200),
			SourceURL:    sub.SourceURL,
			SourceAuthor: defaultIfEmpty(issue.User.Login, "unknown"),
			Verification: "reviewed",
			UpdatedAt:    now,
			Notes:        truncateRunes(strings.Join(noteParts, "\n"), 1000),
		}
		commitObservation(obs)
		if !options.Auto {
			store.LastVerifiedAt = today
			store.UpdatedAt = now
			store.Sources = UniqueSources(append(store.Sources, issueSource))
			commitStore(*store)
		}
		return ApplyResult{OK: true, Changes: changes, RecordType: "observation", RecordID: id}

	case "update", "closure", "move":
		store := findStore(stores, sub)
		if store == nil {
			return ApplyResult{OK: false, Error: "找不到关联门店"}
		}
		if options.Auto {
			if sub.Type != "update" {
				return ApplyResult{OK: false, Error: "自动通道不允许 " + sub.Type}
			}
			diff, reason := planAutoUpdate(*store, sub)
			if reason != "" {
				return ApplyResult{OK: false, Error: reason}
			}
			if diff.Name {
				store.Name = sub.Name
			}
			if diff.Mall {
				store.Mall = sub.Mall
			}
			if diff.Floor {
				store.Floor = sub.Floor
			}
			commitStore(*store)
			return ApplyResult{OK: true, Changes: changes, RecordType: "store", RecordID: store.ID}
		}
		switch sub.Type {
		case "update":
			if sub.Name != "" {
				store.Name = sub.Name
			}
			if sub.Mall != "" {
				store.Mall = sub.Mall
			}
			if sub.Floor != "" {
				store.Floor = sub.Floor
			}
			if sub.Address != "" {
				store.Address = sub.Address
			}
			if sub.Latitude != nil {
				store.Latitude = *sub.Latitude
			}
			if sub.Longitude != nil {
				store.Longitude = *sub.Longitude
			}
			if sub.CoordinatePrecision != "" {
				store.CoordinatePrecision = sub.CoordinatePrecision
			}
			if sub.ArknightsLevel != "" {
				store.ArknightsLevel = sub.ArknightsLevel
			}
			if len(sub.ProductTypes) > 0 {
				store.ProductTypes = sub.ProductTypes
			}
			store.Notes = AppendNote(store.Notes, fmt.Sprintf("Issue #%d 信息修正，由 @%s 确认。", issue.Number, reviewer))
		case "closure":
			store.Status = "closed"
			store.Notes = AppendNote(store.Notes, fmt.Sprintf("Issue #%d 闭店反馈，由 @%s 确认。", issue.Number, reviewer))
		case "move":
			store.Status = "open"
			store.Address = sub.Address
			if sub.Latitude != nil {
				store.Latitude = *sub.Latitude
			}
			if sub.Longitude != nil {
				store.Longitude = *sub.Longitude
			}
			if sub.Mall != "" {
				store.Mall = sub.Mall
			}
			if sub.Floor != "" {
				store.Floor = sub.Floor
			}
			if sub.CoordinatePrecision != "" {
				store.CoordinatePrecision = sub.CoordinatePrecision
			}
			store.Notes = AppendNote(store.Notes, fmt.Sprintf("Issue #%d 搬迁反馈，由 @%s 确认。", issue.Number, reviewer))
		}
		store.Verification = "reviewed"
		store.LastVerifiedAt = today
		store.UpdatedAt = now
		store.Sources = UniqueSources(append(store.Sources, issueSource))
		store.Review = review
		commitStore(*store)
		return ApplyResult{OK: true, Changes: changes, RecordType: "store", RecordID: store.ID}

	case "catalog":
		return ApplyResult{OK: false, Error: "盒号目录修正暂由维护者通过 PR 处理（v1 不自动写入目录）"}
	}
	return ApplyResult{OK: false, Error: fmt.Sprintf("不支持的投稿类型: %s", sub.Type)}
}

func PayloadDigest(sub Submission) string {
	return SHA256Hex(StableStringify(sub))
}
