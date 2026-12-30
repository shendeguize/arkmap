package arkmap

import (
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"
	"time"
)

var httpURLRe = regexp.MustCompile(`(?i)^https?://`)

// exactNameKey canonicalizes only formatting (whitespace, full/half width,
// case) while preserving branch names in parentheses. It is shared by intake
// validation and apply so a manual name-only link binds the same unique store
// in both places and never fuzzy-matches a different store.
func exactNameKey(value string) string {
	return normalizeFormatText(value)
}

// matchStoresByExactName returns indexes of stores in the same city whose
// exact name key equals the submitted name. Fuzzy/substring matching is
// deliberately not used for store linkage; ambiguous identical names require
// a store ID.
func matchStoresByExactName(stores []Store, city, name string) []int {
	key := exactNameKey(name)
	if key == "" {
		return nil
	}
	var matches []int
	for i := range stores {
		if stores[i].City == city && exactNameKey(stores[i].Name) == key {
			matches = append(matches, i)
		}
	}
	return matches
}

func findDuplicateCandidates(store Store, stores []Store) []DuplicateCandidate {
	var out []DuplicateCandidate
	for _, other := range stores {
		if other.ID == store.ID {
			continue
		}
		distance := HaversineKM(store.Latitude, store.Longitude, other.Latitude, other.Longitude)
		if distance <= 0.08 && IsNameSimilar(store.Name, other.Name) {
			out = append(out, DuplicateCandidate{
				ID:         other.ID,
				Name:       other.Name,
				Mall:       other.Mall,
				DistanceKM: math.Round(distance*1000) / 1000,
				Reason:     "距离小于 80 米且名称相似",
			})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func privacyErrors(prefix string, fields map[string]string) []string {
	var errs []string
	keys := make([]string, 0, len(fields))
	for k := range fields {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		for _, f := range PrivacyFindings(fields[k]) {
			errs = append(errs, fmt.Sprintf("%s 疑似隐私内容（%s）于 %s", prefix, f.Type, k))
		}
	}
	return errs
}

func ValidateData(root string, data Data, now time.Time) (DataValidation, error) {
	ss, err := LoadSchemas(root)
	if err != nil {
		return DataValidation{}, err
	}
	contract, err := LoadCityContract(root)
	if err != nil {
		return DataValidation{}, err
	}
	result := DataValidation{Errors: []string{}, Warnings: []string{}}
	today := TodayString(now)
	seenIDs := map[string]string{}
	registerID := func(id, kind string) {
		if prev, ok := seenIDs[id]; ok {
			result.Errors = append(result.Errors, fmt.Sprintf("[%s] 重复 ID: %s（已存在于 %s）", kind, id, prev))
		} else {
			seenIDs[id] = kind
		}
	}

	storeIDs := map[string]bool{}
	for _, store := range data.Stores {
		if v, err := ToJSONAny(store); err == nil {
			for _, msg := range ss.Validate("store.schema.json", v) {
				result.Errors = append(result.Errors, fmt.Sprintf("[store %s] %s", store.ID, msg))
			}
		}
		registerID(store.ID, "store")
		storeIDs[store.ID] = true
		if city, ok := contract.Get(store.City); !ok {
			result.Errors = append(result.Errors, fmt.Sprintf("[store %s] 未配置的城市: %s", store.ID, store.City))
		} else {
			if b, ok := contract.Bounds(store.City); ok && !IsInBounds(store.Latitude, store.Longitude, b) {
				result.Errors = append(result.Errors, fmt.Sprintf("[store %s] 坐标 (%v, %v) 不在 %s 范围内，可能写错城市或坐标系", store.ID, store.Latitude, store.Longitude, city.Name))
			}
			if store.CityName != "" && store.CityName != city.Name {
				result.Errors = append(result.Errors, fmt.Sprintf("[store %s] city_name=%s 与城市契约 %s（%s）不一致", store.ID, store.CityName, city.ID, city.Name))
			}
			prefixRe := regexp.MustCompile("^store-" + regexp.QuoteMeta(city.Prefix) + `-[0-9]{3}$`)
			if !prefixRe.MatchString(store.ID) {
				result.Errors = append(result.Errors, fmt.Sprintf("[store %s] ID 前缀与城市 %s 不一致（应为 store-%s-NNN）", store.ID, city.ID, city.Prefix))
			}
		}
		sources := UniqueSources(store.Sources)
		if len(sources) != len(store.Sources) {
			result.Warnings = append(result.Warnings, fmt.Sprintf("[store %s] sources 中存在重复 URL，构建时会自动去重", store.ID))
		}
		if store.Verification == "corroborated" && len(sources) < 2 {
			result.Errors = append(result.Errors, fmt.Sprintf("[store %s] verification=corroborated 但独立来源少于 2 个（%d）", store.ID, len(sources)))
		}
		if store.LastVerifiedAt > today {
			result.Warnings = append(result.Warnings, fmt.Sprintf("[store %s] last_verified_at 晚于今天", store.ID))
		}
		fields := map[string]string{
			"name":    store.Name,
			"mall":    store.Mall,
			"floor":   store.Floor,
			"address": store.Address,
			"notes":   store.Notes,
		}
		for i, s := range store.Sources {
			fields[fmt.Sprintf("sources.%d.title", i)] = s.Title
			fields[fmt.Sprintf("sources.%d.author", i)] = s.Author
			fields[fmt.Sprintf("sources.%d.note", i)] = s.Note
		}
		result.Errors = append(result.Errors, privacyErrors(fmt.Sprintf("[store %s]", store.ID), fields)...)
	}

	boxIDs := map[string]bool{}
	for _, box := range data.Boxes {
		boxIDs[box.ID] = true
	}

	for _, obs := range data.Observations {
		if v, err := ToJSONAny(obs); err == nil {
			for _, msg := range ss.Validate("observation.schema.json", v) {
				result.Errors = append(result.Errors, fmt.Sprintf("[observation %s] %s", obs.ID, msg))
			}
		}
		registerID(obs.ID, "observation")
		if !storeIDs[obs.StoreID] {
			result.Errors = append(result.Errors, fmt.Sprintf("[observation %s] store_id 不存在: %s", obs.ID, obs.StoreID))
		} else {
			for _, store := range data.Stores {
				if store.ID != obs.StoreID {
					continue
				}
				if prefix, ok := contract.Prefix(store.City); ok {
					prefixRe := regexp.MustCompile("^obs-" + regexp.QuoteMeta(prefix) + `-[0-9]{3}$`)
					if !prefixRe.MatchString(obs.ID) {
						result.Errors = append(result.Errors, fmt.Sprintf("[observation %s] ID 前缀与门店城市 %s 不一致（应为 obs-%s-NNN）", obs.ID, store.City, prefix))
					}
				}
				break
			}
		}
		for _, boxID := range obs.BoxIDs {
			if !boxIDs[boxID] {
				result.Errors = append(result.Errors, fmt.Sprintf("[observation %s] box_id 不存在: %s", obs.ID, boxID))
			}
		}
		if obs.ObservedAt > today {
			result.Errors = append(result.Errors, fmt.Sprintf("[observation %s] observed_at 不能晚于今天", obs.ID))
		}
		result.Errors = append(result.Errors, privacyErrors(fmt.Sprintf("[observation %s]", obs.ID), map[string]string{
			"source_title":  obs.SourceTitle,
			"source_author": obs.SourceAuthor,
			"notes":         obs.Notes,
		})...)
	}

	boxKeys := map[string]string{}
	for _, box := range data.Boxes {
		if v, err := ToJSONAny(box); err == nil {
			for _, msg := range ss.Validate("box.schema.json", v) {
				result.Errors = append(result.Errors, fmt.Sprintf("[box %s] %s", box.ID, msg))
			}
		}
		registerID(box.ID, "box")
		key := box.Series + "::" + box.BoxNo
		if prev, ok := boxKeys[key]; ok {
			result.Errors = append(result.Errors, fmt.Sprintf("[box %s] 系列与盒号重复: %s %s（已存在于 %s）", box.ID, box.Series, box.BoxNo, prev))
		} else {
			boxKeys[key] = box.ID
		}
		fields := map[string]string{
			"name":           box.Name,
			"notes":          box.Notes,
			"operators_note": box.OperatorsNote,
		}
		for i, s := range box.Sources {
			fields[fmt.Sprintf("sources.%d.title", i)] = s.Title
			fields[fmt.Sprintf("sources.%d.author", i)] = s.Author
			fields[fmt.Sprintf("sources.%d.note", i)] = s.Note
		}
		result.Errors = append(result.Errors, privacyErrors(fmt.Sprintf("[box %s]", box.ID), fields)...)
	}

	for _, store := range data.Stores {
		for _, candidate := range findDuplicateCandidates(store, data.Stores) {
			if store.ID < candidate.ID {
				result.Warnings = append(result.Warnings, fmt.Sprintf("[store %s] 与 %s（%s）疑似重复：%s，相距 %vkm", store.ID, candidate.ID, candidate.Name, candidate.Reason, candidate.DistanceKM))
			}
		}
	}

	visible, community := 0, 0
	for _, s := range data.Stores {
		if VisibleVerifications[s.Verification] {
			visible++
		}
		if s.Verification == "community-reported" {
			community++
		}
	}
	result.Stats = map[string]int{
		"stores":             len(data.Stores),
		"visible_stores":     visible,
		"community_reported": community,
		"observations":       len(data.Observations),
		"boxes":              len(data.Boxes),
		"errors":             len(result.Errors),
		"warnings":           len(result.Warnings),
	}
	return result, nil
}

func ValidateManifest(root string, manifest Manifest) ([]string, error) {
	ss, err := LoadSchemas(root)
	if err != nil {
		return nil, err
	}
	return validateManifest(ss, manifest), nil
}

func ValidateSubmission(root string, data Data, sub Submission, now time.Time) (ValidationResult, error) {
	ss, err := LoadSchemas(root)
	if err != nil {
		return ValidationResult{}, err
	}
	res := ValidationResult{
		Errors:              []string{},
		Warnings:            []string{},
		DuplicateCandidates: []DuplicateCandidate{},
	}
	if v, err := ToJSONAny(sub); err == nil {
		res.Errors = append(res.Errors, ss.Validate("submission.schema.json", v)...)
	}
	contract, err := LoadCityContract(root)
	if err != nil {
		return ValidationResult{}, err
	}
	if !contract.Has(sub.City) {
		label := sub.City
		if label == "" {
			label = "（空）"
		}
		res.Errors = append(res.Errors, fmt.Sprintf("暂不支持的城市: %s", label))
	} else if b, ok := contract.Bounds(sub.City); ok && sub.Latitude != nil && sub.Longitude != nil {
		if !IsInBounds(*sub.Latitude, *sub.Longitude, b) {
			res.Errors = append(res.Errors, "坐标不在所选城市范围内，请检查纬度/经度是否填反或使用了错误坐标系")
		}
	}
	if sub.SourceURL != "" && !httpURLRe.MatchString(sub.SourceURL) {
		res.Errors = append(res.Errors, "来源链接必须是公开的 http/https 链接")
	}
	if sub.VisitedAt != "" && sub.VisitedAt > TodayString(now) {
		res.Errors = append(res.Errors, "探访日期不能晚于今天")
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
	res.Errors = append(res.Errors, privacyErrors("", privacyFields)...)

	var matched *Store
	if sub.Type == "update" || sub.Type == "observation" || sub.Type == "closure" || sub.Type == "move" {
		if sub.StoreID != "" {
			for i := range data.Stores {
				if data.Stores[i].ID == sub.StoreID {
					matched = &data.Stores[i]
					break
				}
			}
			if matched == nil {
				res.Errors = append(res.Errors, "关联门店ID不存在: "+sub.StoreID)
			} else if sub.City != "" && matched.City != sub.City {
				res.Errors = append(res.Errors, fmt.Sprintf("关联门店ID %s 属于 %s，与所选城市不一致，不能跨城绑定", sub.StoreID, matched.CityName))
				matched = nil
			}
		} else {
			matches := matchStoresByExactName(data.Stores, sub.City, sub.Name)
			if len(matches) == 1 {
				matched = &data.Stores[matches[0]]
			} else if len(matches) > 1 {
				res.Errors = append(res.Errors, "门店名称匹配到多家门店，请填写关联门店ID")
			} else {
				res.Errors = append(res.Errors, "找不到关联门店，请填写正确的关联门店ID或门店名称")
			}
		}
	}
	res.MatchedStore = matched

	if (sub.Type == "new-store" || sub.Type == "update" || sub.Type == "move") && sub.Latitude != nil && sub.Longitude != nil {
		probe := Store{ID: "__probe__", Name: sub.Name, Mall: sub.Mall, Latitude: *sub.Latitude, Longitude: *sub.Longitude}
		candidates := findDuplicateCandidates(probe, data.Stores)
		// An update/move linked to an existing store (by ID or unique exact
		// name) naturally matches that store itself (same name/coordinates).
		// Exclude only that store; any other duplicate candidate is still
		// reported.
		if (sub.Type == "update" || sub.Type == "move") && matched != nil {
			filtered := make([]DuplicateCandidate, 0, len(candidates))
			for _, c := range candidates {
				if c.ID != matched.ID {
					filtered = append(filtered, c)
				}
			}
			candidates = filtered
		}
		res.DuplicateCandidates = candidates
		if len(res.DuplicateCandidates) > 0 {
			parts := make([]string, 0, len(res.DuplicateCandidates))
			for _, c := range res.DuplicateCandidates {
				parts = append(parts, fmt.Sprintf("%s(%s, %vkm)", c.ID, c.Name, c.DistanceKM))
			}
			res.Warnings = append(res.Warnings, "疑似与已有门店重复: "+strings.Join(parts, "; "))
		}
	}
	for _, boxNo := range sub.BoxNos {
		found := false
		for _, b := range data.Boxes {
			if b.BoxNo == boxNo || b.BoxNo == boxNo+".0" || b.ID == boxNo {
				found = true
				break
			}
		}
		if !found {
			res.Warnings = append(res.Warnings, fmt.Sprintf("盒号 %s 尚未收录到目录，发布时会保留文字说明", boxNo))
		}
	}
	res.Valid = len(res.Errors) == 0
	return res, nil
}
