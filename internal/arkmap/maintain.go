package arkmap

import (
	"fmt"
	"path/filepath"
	"sort"
	"time"
)

func Maintain(root string, apply bool, now time.Time) (FreshnessReport, error) {
	data, err := LoadData(root)
	if err != nil {
		return FreshnessReport{}, err
	}
	today := TodayString(now)
	nowIso := NowISO(now)
	var changedStores []Store
	var changedObservations []Observation

	observations := make([]Observation, 0, len(data.Observations))
	for _, obs := range data.Observations {
		next := FreshnessFor(obs.ObservedAt, now)
		if obs.Freshness != next {
			obs.Freshness = next
			obs.UpdatedAt = nowIso
			changedObservations = append(changedObservations, obs)
		}
		observations = append(observations, obs)
	}

	stores := make([]Store, 0, len(data.Stores))
	for _, store := range data.Stores {
		days, ok := DaysBetweenString(store.LastVerifiedAt, today)
		stale := ok && days > StaleStoreDays && VisibleVerifications[store.Verification] && store.Status != "closed"
		if stale {
			store.Verification = "dormant"
			store.UpdatedAt = nowIso
			store.Notes = AppendNote(store.Notes, fmt.Sprintf("自动降级：超过 %d 天未核对来源，仅代表无人更新，不代表门店已关闭（维护脚本）。", StaleStoreDays))
			changedStores = append(changedStores, store)
		}
		stores = append(stores, store)
	}

	freshnessCounts := map[string]int{
		"recent":               0,
		"recent_intel":         0,
		"confirm_before_visit": 0,
		"historical":           0,
	}
	for _, o := range observations {
		switch o.Freshness {
		case "recent":
			freshnessCounts["recent"]++
		case "recent-intel":
			freshnessCounts["recent_intel"]++
		case "confirm-before-visit":
			freshnessCounts["confirm_before_visit"]++
		default:
			freshnessCounts["historical"]++
		}
	}

	cities := map[string]CityReport{}
	cityKeys := make([]string, 0, len(CityNames))
	for city := range CityNames {
		cityKeys = append(cityKeys, city)
	}
	sort.Strings(cityKeys)
	for _, city := range cityKeys {
		var cityStores []Store
		cityStoreIDs := map[string]bool{}
		for _, s := range stores {
			if s.City == city {
				cityStores = append(cityStores, s)
				cityStoreIDs[s.ID] = true
			}
		}
		var cityObs []Observation
		for _, o := range observations {
			if cityStoreIDs[o.StoreID] {
				cityObs = append(cityObs, o)
			}
		}
		visible, community, dormant, historical := 0, 0, 0, 0
		for _, s := range cityStores {
			if VisibleVerifications[s.Verification] {
				visible++
			}
			if s.Verification == "community-reported" {
				community++
			}
			if s.Verification == "dormant" {
				dormant++
			}
		}
		for _, o := range cityObs {
			if o.Freshness == "historical" {
				historical++
			}
		}
		cities[city] = CityReport{
			Name:                   CityNames[city],
			Stores:                 len(cityStores),
			VisibleStores:          visible,
			CommunityReported:      community,
			Dormant:                dormant,
			Observations:           len(cityObs),
			ObservationsHistorical: historical,
		}
	}

	report := FreshnessReport{
		GeneratedAt: nowIso,
		StaleDays:   StaleStoreDays,
		Counts: map[string]int{
			"stores":                    len(stores),
			"observations":              len(observations),
			"boxes":                     len(data.Boxes),
			"dormant_stores":            countVerification(stores, "dormant"),
			"stale_downgraded_this_run": len(changedStores),
		},
		Freshness:              freshnessCounts,
		Cities:                 cities,
		ObservationsHistorical: []HistoricalObservation{},
		StoresDormant:          []DormantStore{},
		ChangedStores:          len(changedStores),
		ChangedObservations:    len(changedObservations),
	}
	for _, o := range observations {
		if o.Freshness == "historical" {
			report.ObservationsHistorical = append(report.ObservationsHistorical, HistoricalObservation{ID: o.ID, StoreID: o.StoreID, ObservedAt: o.ObservedAt})
		}
	}
	for _, s := range stores {
		if s.Verification == "dormant" {
			report.StoresDormant = append(report.StoresDormant, DormantStore{ID: s.ID, Name: s.Name, LastVerifiedAt: s.LastVerifiedAt})
		}
	}

	if apply {
		for _, obs := range changedObservations {
			if err := WriteJSON(filepath.Join(root, "data", "observations", obs.ID+".json"), obs); err != nil {
				return report, err
			}
		}
		for _, store := range changedStores {
			if err := WriteJSON(filepath.Join(root, "data", "stores", store.ID+".json"), store); err != nil {
				return report, err
			}
		}
		if err := WriteJSON(filepath.Join(root, "data", "manifest", "freshness.json"), report); err != nil {
			return report, err
		}
	}
	return report, nil
}

func countVerification(stores []Store, verification string) int {
	n := 0
	for _, s := range stores {
		if s.Verification == verification {
			n++
		}
	}
	return n
}
