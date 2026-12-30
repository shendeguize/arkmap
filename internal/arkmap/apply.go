package arkmap

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

type ApplyOptions struct {
	// Root locates data/cities.json for the authoritative city contract.
	// Empty uses the embedded default contract (repository-level fixture).
	Root     string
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

func cityPrefixFor(contract *CityContract, city string) string {
	if p, ok := contract.Prefix(city); ok {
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

func CityPrefix(city string) string {
	return cityPrefixFor(DefaultCityContract(), city)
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

// sourceSensitiveQueryPartRe matches query keys/values that could carry
// credentials, signatures, tracking secrets or personal identifiers. Such
// links are never projected into public store sources.
var sourceSensitiveQueryPartRe = regexp.MustCompile(`(?i)(token|xsec|sign|sig|secret|pass|pwd|auth|openid|unionid|phone|mobile|tel|session|ticket|cookie|credential|api[_-]?key|access[_-]?key|^key$)`)

// normalizePublicSourceURL trims and canonicalizes a submission's public
// source link for durable publication: http/https only, no credentials, no
// privacy findings, no fragment, no tracking params and no credential or
// signature query parameters. Returns false when the link must not be stored.
func normalizePublicSourceURL(raw string) (string, bool) {
	s := strings.TrimSpace(raw)
	if s == "" || len(s) > 500 {
		return "", false
	}
	for _, r := range s {
		if r <= 0x20 || r == 0x7f {
			return "", false
		}
	}
	if len(PrivacyFindings(s)) > 0 {
		return "", false
	}
	u, err := url.Parse(s)
	if err != nil || u.Opaque != "" || u.Host == "" || u.Hostname() == "" || u.User != nil {
		return "", false
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", false
	}
	u.Scheme = scheme
	q := u.Query()
	for key, vals := range q {
		if sourceSensitiveQueryPartRe.MatchString(key) {
			return "", false
		}
		lk := strings.ToLower(key)
		if strings.HasPrefix(lk, "utm_") || lk == "spm" || lk == "fbclid" || lk == "gclid" {
			delete(q, key)
			continue
		}
		for _, v := range vals {
			if sourceSensitiveQueryPartRe.MatchString(v) || len(PrivacyFindings(v)) > 0 {
				return "", false
			}
		}
	}
	u.Fragment = ""
	u.RawFragment = ""
	if len(q) > 0 {
		u.RawQuery = q.Encode()
	} else {
		u.RawQuery = ""
		u.ForceQuery = false
	}
	out := u.String()
	if len(out) > 500 || len(PrivacyFindings(out)) > 0 {
		return "", false
	}
	return out, true
}

// publicSourceFromSubmission builds the public, non-internal source record
// for the link supplied in the submission form. It intentionally omits
// review workflow wording so the public projection stays clean.
func publicSourceFromSubmission(sub Submission, today string) (Source, bool) {
	normalized, ok := normalizePublicSourceURL(sub.SourceURL)
	if !ok {
		return Source{}, false
	}
	name := strings.TrimSpace(sub.Name)
	title := "公开来源"
	if name != "" {
		title = name + " 公开来源"
	}
	return Source{
		Type:       MapSourceType(sub.SourceType),
		Title:      truncateRunes(title, 200),
		URL:        normalized,
		AccessedAt: today,
		Note:       "投稿表单提供的公开来源链接，未实地核实。",
	}, true
}

// sourcesWithSubmission keeps existing sources, the Issue reference and the
// validated public submission link, deduplicated by URL.
func sourcesWithSubmission(existing []Source, issueSource Source, sub Submission, today string, includePublic bool) ([]Source, error) {
	out := make([]Source, 0, len(existing)+2)
	out = append(out, existing...)
	out = append(out, issueSource)
	if includePublic && strings.TrimSpace(sub.SourceURL) != "" {
		pub, ok := publicSourceFromSubmission(sub, today)
		if !ok {
			return nil, fmt.Errorf("公开来源链接不规范或含隐私/签名/凭据参数，不得发布")
		}
		out = append(out, pub)
	}
	return UniqueSources(out), nil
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
				if sub.City != "" && stores[i].City != sub.City {
					return nil
				}
				return &stores[i]
			}
		}
		return nil
	}
	matches := matchStoresByExactName(stores, sub.City, sub.Name)
	if len(matches) == 1 {
		return &stores[matches[0]]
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
	// Publish hard gates: the city must be in the contract, new-store/move
	// must have verified coordinates, and privacy must be acknowledged with no
	// sensitive content. These never auto-approve; they block publication.
	contract, err := LoadCityContract(options.Root)
	if err != nil {
		return ApplyResult{OK: false, Error: "加载城市契约失败: " + err.Error()}
	}
	if !contract.Has(sub.City) {
		label := sub.City
		if label == "" {
			label = "（空）"
		}
		return ApplyResult{OK: false, Error: "暂不支持的城市: " + label}
	}
	if sub.Type == "new-store" || sub.Type == "move" {
		if sub.Latitude == nil || sub.Longitude == nil {
			return ApplyResult{OK: false, Error: "缺少已核实坐标，不得发布"}
		}
	}
	if sub.Latitude != nil && sub.Longitude != nil {
		if b, ok := contract.Bounds(sub.City); ok && !IsInBounds(*sub.Latitude, *sub.Longitude, b) {
			return ApplyResult{OK: false, Error: "坐标不在所选城市范围内，不得发布"}
		}
	}
	if !sub.PrivacyAck {
		return ApplyResult{OK: false, Error: "缺少隐私确认，不得发布"}
	}
	privacyFields := map[string]string{
		"name":       sub.Name,
		"mall":       sub.Mall,
		"floor":      sub.Floor,
		"address":    sub.Address,
		"notes":      sub.Notes,
		"source_url": sub.SourceURL,
	}
	for i, b := range sub.BoxNos {
		privacyFields[fmt.Sprintf("box_nos.%d", i)] = b
	}
	if errs := privacyErrors("", privacyFields); len(errs) > 0 {
		return ApplyResult{OK: false, Error: errs[0] + "，不得发布"}
	}
	if strings.TrimSpace(sub.SourceURL) != "" {
		if _, ok := normalizePublicSourceURL(sub.SourceURL); !ok {
			return ApplyResult{OK: false, Error: "公开来源链接不规范或含隐私/签名/凭据参数，不得发布"}
		}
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
		prefix := "store-" + cityPrefixFor(contract, sub.City) + "-"
		ids := make([]string, 0, len(stores))
		for _, s := range stores {
			ids = append(ids, s.ID)
		}
		id := NextID(prefix, ids)
		center, _ := contract.Center(sub.City)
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
		cityName := contract.Name(sub.City)
		if cityName == "" {
			cityName = sub.City
		}
		sources, err := sourcesWithSubmission(nil, issueSource, sub, today, true)
		if err != nil {
			return ApplyResult{OK: false, Error: err.Error()}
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
			Sources:             sources,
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
		prefix := "obs-" + cityPrefixFor(contract, store.City) + "-"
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
			sources, err := sourcesWithSubmission(store.Sources, issueSource, sub, today, true)
			if err != nil {
				return ApplyResult{OK: false, Error: err.Error()}
			}
			store.Sources = sources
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
		sources, err := sourcesWithSubmission(store.Sources, issueSource, sub, today, true)
		if err != nil {
			return ApplyResult{OK: false, Error: err.Error()}
		}
		store.Sources = sources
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
