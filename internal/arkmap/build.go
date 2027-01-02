package arkmap

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

type BuildResult struct {
	Version       string `json:"version"`
	VisibleStores int    `json:"visible_stores"`
	PendingStores int    `json:"pending_stores"`
	Observations  int    `json:"observations"`
	Boxes         int    `json:"boxes"`
	GeneratedAt   string `json:"generated_at"`
}

// WebCityIndexEntry is one entry of dist-web/index.json.
type WebCityIndexEntry struct {
	ID     string     `json:"id"`
	Name   string     `json:"name"`
	Prefix string     `json:"prefix"`
	Bounds [4]float64 `json:"bounds"`
	Target int        `json:"target"`
	Count  int        `json:"count"`
}

// WebCityIndex is dist-web/index.json: all contract cities in contract order.
type WebCityIndex struct {
	Version string              `json:"version"`
	Cities  []WebCityIndexEntry `json:"cities"`
}

func FreshnessFor(observedAt string, now time.Time) string {
	days, ok := DaysBetweenString(observedAt, TodayString(now))
	if !ok {
		return "historical"
	}
	if days <= ObservationRecentDays {
		return "recent"
	}
	if days <= ObservationRecentIntelDays {
		return "recent-intel"
	}
	if days <= ObservationConfirmDays {
		return "confirm-before-visit"
	}
	return "historical"
}

func summarizeStore(store Store, observations []Observation) StoreSummary {
	var boxIDs []string
	seen := map[string]bool{}
	obsCount := 0
	for _, o := range observations {
		if o.StoreID != store.ID {
			continue
		}
		obsCount++
		for _, id := range o.BoxIDs {
			if !seen[id] {
				seen[id] = true
				boxIDs = append(boxIDs, id)
			}
		}
	}
	if boxIDs == nil {
		boxIDs = []string{}
	}
	return StoreSummary{
		ID:                  store.ID,
		Name:                store.Name,
		City:                store.City,
		CityName:            store.CityName,
		Mall:                store.Mall,
		Floor:               store.Floor,
		Address:             store.Address,
		Latitude:            store.Latitude,
		Longitude:           store.Longitude,
		CoordinatePrecision: store.CoordinatePrecision,
		Status:              store.Status,
		ArknightsLevel:      store.ArknightsLevel,
		ProductTypes:        store.ProductTypes,
		Verification:        store.Verification,
		LastVerifiedAt:      store.LastVerifiedAt,
		UpdatedAt:           store.UpdatedAt,
		SourceCount:         len(UniqueSources(store.Sources)),
		ObservationCount:    obsCount,
		BoxIDs:              boxIDs,
	}
}

func summarizeObservation(obs Observation, now time.Time) Observation {
	obs.Freshness = FreshnessFor(obs.ObservedAt, now)
	return obs
}

type PendingStore struct {
	Store
	Observations []Observation `json:"observations"`
}

type PendingData struct {
	GeneratedAt  string         `json:"generated_at"`
	Version      string         `json:"version"`
	Stores       []PendingStore `json:"stores"`
	Observations []Observation  `json:"observations"`
}

type Overview struct {
	GeneratedAt       string                  `json:"generated_at"`
	Version           string                  `json:"version"`
	Counts            ManifestCounts          `json:"counts"`
	Cities            map[string]ManifestCity `json:"cities"`
	VisibleStores     []StoreSummary          `json:"visible_stores"`
	PendingStoreCount int                     `json:"pending_store_count"`
	Freshness         map[string]int          `json:"freshness"`
}

type Bundled struct {
	Manifest Manifest               `json:"manifest"`
	Catalog  BoxCatalog             `json:"catalog"`
	Cities   map[string]CityPackage `json:"cities"`
	Stores   map[string]StoreDetail `json:"stores"`
}

// filterLegacyShanghaiData returns the Shanghai-compatible subset used by the
// default (WeChat/map-data) build: Shanghai stores, observations linked to
// those stores, and catalog boxes that are not exclusive to another city.
// Unreferenced global box entries and boxes shared with Shanghai stay available.
func filterLegacyShanghaiData(data Data) Data {
	storeCity := make(map[string]string, len(data.Stores))
	shStores := make([]Store, 0, len(data.Stores))
	for _, store := range data.Stores {
		storeCity[store.ID] = store.City
		if store.City == "shanghai" {
			shStores = append(shStores, store)
		}
	}
	shObs := make([]Observation, 0, len(data.Observations))
	shBoxes := make(map[string]bool)
	nonShBoxes := make(map[string]bool)
	for _, obs := range data.Observations {
		if storeCity[obs.StoreID] == "shanghai" {
			shObs = append(shObs, obs)
			for _, boxID := range obs.BoxIDs {
				shBoxes[boxID] = true
			}
			continue
		}
		for _, boxID := range obs.BoxIDs {
			nonShBoxes[boxID] = true
		}
	}
	boxes := make([]Box, 0, len(data.Boxes))
	for _, box := range data.Boxes {
		if nonShBoxes[box.ID] && !shBoxes[box.ID] {
			continue
		}
		boxes = append(boxes, box)
	}
	return Data{Stores: shStores, Observations: shObs, Boxes: boxes}
}

type cityEntry struct {
	pkg     CityPackage
	content []byte
	sha     string
	size    int
}

// preparedBuild holds all generated public artifacts before any file is written.
type preparedBuild struct {
	manifest      Manifest
	manifestBytes []byte
	manifestSHA   string
	catalog       BoxCatalog
	catalogBytes  []byte
	catalogSHA    string
	cityPackages  map[string]cityEntry
	storeDetails  map[string]StoreDetail
	storeBytes    map[string][]byte
	visibleStores []Store
	pendingStores []Store
	visibleObs    []Observation
	pendingObs    []Observation
	version       string
	generatedAt   string
	observations  []Observation
	boxes         []Box
}

func prepareBuild(root string, now time.Time, web bool) (*preparedBuild, error) {
	data, err := LoadData(root)
	if err != nil {
		return nil, err
	}
	validation, err := ValidateData(root, data, now)
	if err != nil {
		return nil, err
	}
	if len(validation.Errors) > 0 {
		return nil, fmt.Errorf("data validation failed:\n  - %s", strings.Join(validation.Errors, "\n  - "))
	}
	contract, err := LoadCityContract(root)
	if err != nil {
		return nil, err
	}
	cloned := cloneData(data)
	rawStores := cloned.Stores
	rawObservations := cloned.Observations
	rawBoxes := cloned.Boxes
	for i := range rawStores {
		rawStores[i].Sources = UniqueSources(rawStores[i].Sources)
	}
	for i := range rawBoxes {
		rawBoxes[i].Sources = UniqueSources(rawBoxes[i].Sources)
	}
	if rawObservations == nil {
		rawObservations = []Observation{}
	}

	// Legacy Go build keeps the Shanghai WeChat/map-data compatibility surface:
	// only Shanghai stores enter dist/miniprogram outputs. The national channel
	// (web) includes every contract city's public stores.
	if !web {
		legacy := filterLegacyShanghaiData(Data{
			Stores:       rawStores,
			Observations: rawObservations,
			Boxes:        rawBoxes,
		})
		rawStores = legacy.Stores
		rawObservations = legacy.Observations
		rawBoxes = legacy.Boxes
	}

	// Public projections strip internal review metadata and review workflow
	// wording while data/ keeps the original review trail untouched.
	stores, observations, boxes := publicProjection(Data{
		Stores:       rawStores,
		Observations: rawObservations,
		Boxes:        rawBoxes,
	})

	var visibleStores, pendingStores []Store
	for _, s := range rawStores {
		if VisibleVerifications[s.Verification] && s.Status != "closed" {
			visibleStores = append(visibleStores, s)
		} else {
			pendingStores = append(pendingStores, s)
		}
	}
	visibleIDs := map[string]bool{}
	for _, s := range visibleStores {
		visibleIDs[s.ID] = true
	}
	storePublicByID := make(map[string]Store, len(stores))
	for _, s := range stores {
		storePublicByID[s.ID] = s
	}
	obsPublicByID := make(map[string]Observation, len(observations))
	for _, o := range observations {
		obsPublicByID[o.ID] = o
	}
	for i := range visibleStores {
		visibleStores[i] = storePublicByID[visibleStores[i].ID]
	}
	for i := range pendingStores {
		pendingStores[i] = storePublicByID[pendingStores[i].ID]
	}
	var visibleObs, pendingObs []Observation
	for _, o := range rawObservations {
		if visibleIDs[o.StoreID] {
			visibleObs = append(visibleObs, obsPublicByID[o.ID])
		} else {
			pendingObs = append(pendingObs, obsPublicByID[o.ID])
		}
	}

	// The version only covers public (visible, open) records so pending/closed
	// records never leak into public version identity on either channel.
	version := strings.ReplaceAll(TodayString(now), "-", ".") + "-" + ShortHash(StableStringify(map[string]any{
		"stores":       visibleStores,
		"observations": visibleObs,
		"boxes":        boxes,
	}), 8)
	generatedAt := NowISO(now)

	boxCatalog := BoxCatalog{Version: version, GeneratedAt: generatedAt, Boxes: boxes}
	catalogContent, err := MarshalJSONIndent(boxCatalog)
	if err != nil {
		return nil, err
	}
	catalogSha := SHA256Hex(string(catalogContent))

	// City build order: legacy is always Shanghai; web follows contract order.
	var cityIDs []string
	if web {
		for _, c := range contract.Cities {
			cityIDs = append(cityIDs, c.ID)
		}
	} else {
		cityIDs = []string{"shanghai"}
	}

	cityPackages := map[string]cityEntry{}
	for _, city := range cityIDs {
		cityMeta, ok := contract.Get(city)
		if !ok {
			return nil, fmt.Errorf("unknown city in contract: %s", city)
		}
		var cityStores []Store
		for _, s := range visibleStores {
			if s.City == city {
				cityStores = append(cityStores, s)
			}
		}
		if web && len(cityStores) == 0 {
			// Empty (no public store) cities stay in index.json with count=0 but
			// are excluded from manifest/cities packages.
			continue
		}
		var cityObs []Observation
		for _, o := range visibleObs {
			for _, s := range stores {
				if s.ID == o.StoreID && s.City == city {
					cityObs = append(cityObs, o)
					break
				}
			}
		}
		cityUpdatedAt := generatedAt
		var updatedDates []string
		for _, s := range cityStores {
			updatedDates = append(updatedDates, s.UpdatedAt)
		}
		sort.Strings(updatedDates)
		if len(updatedDates) > 0 && updatedDates[len(updatedDates)-1] != "" {
			cityUpdatedAt = updatedDates[len(updatedDates)-1]
		}
		summaries := make([]StoreSummary, 0, len(cityStores))
		for _, s := range cityStores {
			summaries = append(summaries, summarizeStore(s, observations))
		}
		obsSummaries := make([]Observation, 0, len(cityObs))
		for _, o := range cityObs {
			obsSummaries = append(obsSummaries, summarizeObservation(o, now))
		}
		pkg := CityPackage{
			City:             city,
			CityName:         cityMeta.Name,
			Version:          version,
			GeneratedAt:      generatedAt,
			UpdatedAt:        cityUpdatedAt,
			StoreCount:       len(cityStores),
			ObservationCount: len(cityObs),
			Stores:           summaries,
			Observations:     obsSummaries,
		}
		content, err := MarshalJSONIndent(pkg)
		if err != nil {
			return nil, err
		}
		cityPackages[city] = cityEntry{pkg: pkg, content: content, sha: SHA256Hex(string(content)), size: len(content)}
	}

	// Public-only counts on both channels: exclude pending/closed records from
	// the public manifest.
	counts := ManifestCounts{
		Stores:        len(visibleStores),
		VisibleStores: len(visibleStores),
		Observations:  len(visibleObs),
		Boxes:         len(boxes),
		Cities:        len(cityPackages),
	}
	manifest := Manifest{
		Version:     version,
		GeneratedAt: generatedAt,
		Counts:      counts,
		Cities:      map[string]ManifestCity{},
		Catalog: ManifestCatalog{
			File:     "catalog/boxes.json",
			SHA256:   catalogSha,
			BoxCount: len(boxes),
		},
	}
	for _, city := range cityIDs {
		entry, ok := cityPackages[city]
		if !ok {
			continue
		}
		cityMeta, _ := contract.Get(city)
		manifest.Cities[city] = ManifestCity{
			Name:       cityMeta.Name,
			File:       "cities/" + city + ".json",
			SHA256:     entry.sha,
			Size:       entry.size,
			StoreCount: entry.pkg.StoreCount,
			UpdatedAt:  entry.pkg.UpdatedAt,
			Version:    version,
		}
	}
	if errs, err := ValidateManifest(root, manifest); err != nil {
		return nil, err
	} else if len(errs) > 0 {
		return nil, fmt.Errorf("manifest validation failed: %s", strings.Join(errs, "; "))
	}
	manifestContent, err := MarshalJSONIndent(manifest)
	if err != nil {
		return nil, err
	}

	storeDetails := map[string]StoreDetail{}
	storeBytes := map[string][]byte{}
	for _, store := range visibleStores {
		var storeObs []Observation
		var storeBoxes []Box
		for _, o := range observations {
			if o.StoreID == store.ID {
				storeObs = append(storeObs, summarizeObservation(o, now))
			}
		}
		for _, b := range boxes {
			for _, o := range observations {
				if o.StoreID == store.ID && containsString(o.BoxIDs, b.ID) {
					storeBoxes = append(storeBoxes, b)
					break
				}
			}
		}
		if storeObs == nil {
			storeObs = []Observation{}
		}
		if storeBoxes == nil {
			storeBoxes = []Box{}
		}
		detail := StoreDetail{Store: store, Observations: storeObs, Boxes: storeBoxes}
		storeDetails[store.ID] = detail
		content, err := MarshalJSONIndent(detail)
		if err != nil {
			return nil, err
		}
		storeBytes[store.ID] = content
	}

	return &preparedBuild{
		manifest:      manifest,
		manifestBytes: manifestContent,
		manifestSHA:   SHA256Hex(string(manifestContent)),
		catalog:       boxCatalog,
		catalogBytes:  catalogContent,
		catalogSHA:    catalogSha,
		cityPackages:  cityPackages,
		storeDetails:  storeDetails,
		storeBytes:    storeBytes,
		visibleStores: visibleStores,
		pendingStores: pendingStores,
		visibleObs:    visibleObs,
		pendingObs:    pendingObs,
		version:       version,
		generatedAt:   generatedAt,
		observations:  observations,
		boxes:         boxes,
	}, nil
}

func BuildAll(root string, now time.Time) (BuildResult, error) {
	prep, err := prepareBuild(root, now, false)
	if err != nil {
		return BuildResult{}, err
	}
	manifestContent := prep.manifestBytes
	manifest := prep.manifest
	catalogContent := prep.catalogBytes
	boxCatalog := prep.catalog
	version := prep.version
	generatedAt := prep.generatedAt
	cityPackages := prep.cityPackages
	storeDetails := prep.storeDetails
	storeBytes := prep.storeBytes
	visibleStores := prep.visibleStores
	pendingStores := prep.pendingStores
	pendingObs := prep.pendingObs
	observations := prep.observations

	distDir := filepath.Join(root, "dist")
	if err := os.RemoveAll(distDir); err != nil {
		return BuildResult{}, err
	}
	if err := writeFile(filepath.Join(distDir, "manifest.json"), manifestContent); err != nil {
		return BuildResult{}, err
	}
	if err := writeFile(filepath.Join(distDir, "catalog", "boxes.json"), catalogContent); err != nil {
		return BuildResult{}, err
	}
	for _, city := range sortedKeysOfEntries(cityPackages) {
		if err := writeFile(filepath.Join(distDir, "cities", city+".json"), cityPackages[city].content); err != nil {
			return BuildResult{}, err
		}
	}
	for id, detail := range storeDetails {
		content, err := MarshalJSONIndent(detail)
		if err != nil {
			return BuildResult{}, err
		}
		if err := writeFile(filepath.Join(distDir, "stores", id+".json"), content); err != nil {
			return BuildResult{}, err
		}
	}

	miniData := filepath.Join(root, "miniprogram", "data")
	if err := os.RemoveAll(miniData); err != nil {
		return BuildResult{}, err
	}
	if err := writeFile(filepath.Join(miniData, "manifest.json"), manifestContent); err != nil {
		return BuildResult{}, err
	}
	if err := writeFile(filepath.Join(miniData, "catalog", "boxes.json"), catalogContent); err != nil {
		return BuildResult{}, err
	}
	for _, city := range sortedKeysOfEntries(cityPackages) {
		if err := writeFile(filepath.Join(miniData, "cities", city+".json"), cityPackages[city].content); err != nil {
			return BuildResult{}, err
		}
	}
	for id, content := range storeBytes {
		if err := writeFile(filepath.Join(miniData, "stores", id+".json"), content); err != nil {
			return BuildResult{}, err
		}
	}
	bundled := Bundled{
		Manifest: manifest,
		Catalog:  boxCatalog,
		Cities:   map[string]CityPackage{},
		Stores:   storeDetails,
	}
	for _, city := range sortedKeysOfEntries(cityPackages) {
		bundled.Cities[city] = cityPackages[city].pkg
	}
	bundledJSON, err := MarshalJSONCompact(bundled)
	if err != nil {
		return BuildResult{}, err
	}
	if err := writeFile(filepath.Join(miniData, "bundled.js"), []byte("module.exports = "+string(bundledJSON)+";\n")); err != nil {
		return BuildResult{}, err
	}

	reviewData := filepath.Join(root, "review", "data")
	if err := os.RemoveAll(reviewData); err != nil {
		return BuildResult{}, err
	}
	pending := PendingData{
		GeneratedAt:  generatedAt,
		Version:      version,
		Stores:       make([]PendingStore, 0, len(pendingStores)),
		Observations: make([]Observation, 0, len(pendingObs)),
	}
	for _, s := range pendingStores {
		var storeObs []Observation
		for _, o := range observations {
			if o.StoreID == s.ID {
				storeObs = append(storeObs, summarizeObservation(o, now))
			}
		}
		if storeObs == nil {
			storeObs = []Observation{}
		}
		pending.Stores = append(pending.Stores, PendingStore{Store: s, Observations: storeObs})
	}
	for _, o := range pendingObs {
		pending.Observations = append(pending.Observations, summarizeObservation(o, now))
	}
	if err := WriteJSON(filepath.Join(reviewData, "pending.json"), pending); err != nil {
		return BuildResult{}, err
	}
	overview := Overview{
		GeneratedAt:       generatedAt,
		Version:           version,
		Counts:            manifest.Counts,
		Cities:            manifest.Cities,
		VisibleStores:     make([]StoreSummary, 0, len(visibleStores)),
		PendingStoreCount: len(pendingStores),
		// JSON contract uses snake_case keys for the review console
		// (scripts/build-datasets.mjs and review/app.js read recent_intel /
		// confirm_before_visit).
		Freshness: map[string]int{
			"recent":               0,
			"recent_intel":         0,
			"confirm_before_visit": 0,
			"historical":           0,
		},
	}
	for _, s := range visibleStores {
		overview.VisibleStores = append(overview.VisibleStores, summarizeStore(s, observations))
	}
	for _, o := range observations {
		switch FreshnessFor(o.ObservedAt, now) {
		case "recent-intel":
			overview.Freshness["recent_intel"]++
		case "confirm-before-visit":
			overview.Freshness["confirm_before_visit"]++
		case "recent":
			overview.Freshness["recent"]++
		default:
			overview.Freshness["historical"]++
		}
	}
	if err := WriteJSON(filepath.Join(reviewData, "overview.json"), overview); err != nil {
		return BuildResult{}, err
	}
	if err := writeFile(filepath.Join(root, "data", "manifest", "manifest.json"), manifestContent); err != nil {
		return BuildResult{}, err
	}

	return BuildResult{
		Version:       version,
		VisibleStores: len(visibleStores),
		PendingStores: len(pendingStores),
		Observations:  len(prep.visibleObs),
		Boxes:         len(boxesOf(prep)),
		GeneratedAt:   generatedAt,
	}, nil
}

func boxesOf(prep *preparedBuild) []Box { return prep.boxes }

func sortedKeysOfEntries(m map[string]cityEntry) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// BuildWeb writes the national public dataset to dist-web/ only (same layout
// as dist plus index.json); it never touches dist/, miniprogram/data/,
// review/data/ or data/manifest/.
func BuildWeb(root string, now time.Time) (BuildResult, error) {
	contract, err := LoadCityContract(root)
	if err != nil {
		return BuildResult{}, err
	}
	prep, err := prepareBuild(root, now, true)
	if err != nil {
		return BuildResult{}, err
	}
	visibleCounts := map[string]int{}
	for _, s := range prep.visibleStores {
		visibleCounts[s.City]++
	}
	index := WebCityIndex{Version: prep.version}
	for _, c := range contract.Cities {
		index.Cities = append(index.Cities, WebCityIndexEntry{
			ID:     c.ID,
			Name:   c.Name,
			Prefix: c.Prefix,
			Bounds: c.Bounds,
			Target: c.Target,
			Count:  visibleCounts[c.ID],
		})
	}
	indexContent, err := MarshalJSONIndent(index)
	if err != nil {
		return BuildResult{}, err
	}

	outDir := filepath.Join(root, "dist-web")
	if err := os.RemoveAll(outDir); err != nil {
		return BuildResult{}, err
	}
	if err := writeFile(filepath.Join(outDir, "index.json"), indexContent); err != nil {
		return BuildResult{}, err
	}
	if err := writeFile(filepath.Join(outDir, "manifest.json"), prep.manifestBytes); err != nil {
		return BuildResult{}, err
	}
	if err := writeFile(filepath.Join(outDir, "catalog", "boxes.json"), prep.catalogBytes); err != nil {
		return BuildResult{}, err
	}
	for _, city := range sortedKeysOfEntries(prep.cityPackages) {
		if err := writeFile(filepath.Join(outDir, "cities", city+".json"), prep.cityPackages[city].content); err != nil {
			return BuildResult{}, err
		}
	}
	for id, content := range prep.storeBytes {
		if err := writeFile(filepath.Join(outDir, "stores", id+".json"), content); err != nil {
			return BuildResult{}, err
		}
	}
	return BuildResult{
		Version:       prep.version,
		VisibleStores: len(prep.visibleStores),
		PendingStores: 0,
		Observations:  len(prep.visibleObs),
		Boxes:         len(prep.boxes),
		GeneratedAt:   prep.generatedAt,
	}, nil
}
