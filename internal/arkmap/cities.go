package arkmap

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"

	arkdata "github.com/shendeguize/arkmap/data"
)

// City is one entry of the authoritative data/cities.json contract.
// Bounds is [west, south, east, north] (GCJ-02 wide administrative bounds).
type City struct {
	ID     string     `json:"id"`
	Name   string     `json:"name"`
	Prefix string     `json:"prefix"`
	Bounds [4]float64 `json:"bounds"`
	Target int        `json:"target"`
}

// CityContract is an immutable, validated view of data/cities.json.
type CityContract struct {
	Cities   []City
	byID     map[string]City
	byPrefix map[string]City
	lookup   map[string]string
}

var (
	cityIDRe     = regexp.MustCompile(`^[a-z]+$`)
	cityNameRe   = regexp.MustCompile(`^[\x{4e00}-\x{9fff}]+$`)
	cityPrefixRe = regexp.MustCompile(`^[a-z]{2,4}$`)
)

func (c *CityContract) Has(id string) bool {
	if c == nil {
		return false
	}
	_, ok := c.byID[id]
	return ok
}

func (c *CityContract) Get(id string) (City, bool) {
	if c == nil {
		return City{}, false
	}
	city, ok := c.byID[id]
	return city, ok
}

func (c *CityContract) Name(id string) string {
	if city, ok := c.Get(id); ok {
		return city.Name
	}
	return ""
}

func (c *CityContract) Prefix(id string) (string, bool) {
	if city, ok := c.Get(id); ok {
		return city.Prefix, true
	}
	return "", false
}

func (c *CityContract) Bounds(id string) (Bounds, bool) {
	city, ok := c.Get(id)
	if !ok {
		return Bounds{}, false
	}
	return Bounds{
		MinLat: city.Bounds[1],
		MaxLat: city.Bounds[3],
		MinLng: city.Bounds[0],
		MaxLng: city.Bounds[2],
	}, true
}

func (c *CityContract) Center(id string) (Center, bool) {
	city, ok := c.Get(id)
	if !ok {
		return Center{}, false
	}
	if id == "shanghai" {
		return Center{Lat: 31.2304, Lng: 121.4737}, true
	}
	return Center{
		Lat: (city.Bounds[1] + city.Bounds[3]) / 2,
		Lng: (city.Bounds[0] + city.Bounds[2]) / 2,
	}, true
}

// Normalize maps Chinese names (with or without 市), pinyin ids, and unique
// prefixes (sh/sz/su/...) to the contract city id. Blank returns "".
// Unknown non-empty input is preserved (lowercased) so validation rejects it
// instead of ever falling back to Shanghai.
func (c *CityContract) Normalize(value string) string {
	raw := strings.TrimSpace(value)
	if raw == "" {
		return ""
	}
	key := strings.ToLower(strings.NewReplacer(
		" ", "",
		"\t", "",
		"\n", "",
		"\r", "",
		"'", "",
		"’", "",
		"　", "",
	).Replace(toHalfWidthText(raw)))
	if id, ok := c.lookup[key]; ok {
		return id
	}
	return citySpaceRe.ReplaceAllString(strings.ToLower(raw), "-")
}

func toHalfWidthText(value string) string {
	var b strings.Builder
	for _, r := range value {
		if r >= '！' && r <= '～' {
			r = r - '！' + '!'
		}
		b.WriteRune(r)
	}
	return b.String()
}

// NormalizeCity uses the default (embedded) contract. Callers that validate a
// specific root should use contract.Normalize via the root contract.
func NormalizeCity(value string) string {
	return DefaultCityContract().Normalize(value)
}

type rawCity struct {
	ID     string    `json:"id"`
	Name   string    `json:"name"`
	Prefix string    `json:"prefix"`
	Bounds []float64 `json:"bounds"`
	Target int       `json:"target"`
}

func parseCityContract(raw []byte) (*CityContract, error) {
	var items []rawCity
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&items); err != nil {
		return nil, fmt.Errorf("城市契约解析失败: %w", err)
	}
	if len(items) == 0 {
		return nil, fmt.Errorf("城市契约必须为非空数组")
	}
	contract := &CityContract{
		Cities:   make([]City, 0, len(items)),
		byID:     make(map[string]City, len(items)),
		byPrefix: make(map[string]City, len(items)),
		lookup:   make(map[string]string, len(items)*4),
	}
	names := make(map[string]bool, len(items))
	for i, item := range items {
		where := fmt.Sprintf("cities[%d]", i)
		if !cityIDRe.MatchString(item.ID) {
			return nil, fmt.Errorf("%s.id 必须为小写拼音", where)
		}
		if !cityNameRe.MatchString(item.Name) || strings.HasSuffix(item.Name, "市") {
			return nil, fmt.Errorf("%s.name 必须为不带“市”的中文名", where)
		}
		if !cityPrefixRe.MatchString(item.Prefix) {
			return nil, fmt.Errorf("%s.prefix 必须为小写字母前缀", where)
		}
		if len(item.Bounds) != 4 {
			return nil, fmt.Errorf("%s.bounds 必须为 [west,south,east,north] 数值数组", where)
		}
		west, south, east, north := item.Bounds[0], item.Bounds[1], item.Bounds[2], item.Bounds[3]
		if west < -180 || east > 180 || south < -90 || north > 90 || !(west < east) || !(south < north) {
			return nil, fmt.Errorf("%s.bounds 范围非法", where)
		}
		if item.Target <= 0 {
			return nil, fmt.Errorf("%s.target 必须为正整数", where)
		}
		if _, dup := contract.byID[item.ID]; dup {
			return nil, fmt.Errorf("%s.id 重复: %s", where, item.ID)
		}
		if _, dup := contract.byPrefix[item.Prefix]; dup {
			return nil, fmt.Errorf("%s.prefix 重复: %s", where, item.Prefix)
		}
		if names[item.Name] {
			return nil, fmt.Errorf("%s.name 重复: %s", where, item.Name)
		}
		names[item.Name] = true
		city := City{
			ID:     item.ID,
			Name:   item.Name,
			Prefix: item.Prefix,
			Bounds: [4]float64{west, south, east, north},
			Target: item.Target,
		}
		contract.Cities = append(contract.Cities, city)
		contract.byID[city.ID] = city
		contract.byPrefix[city.Prefix] = city
		contract.lookup[city.ID] = city.ID
		contract.lookup[city.Prefix] = city.ID
		contract.lookup[city.Name] = city.ID
		contract.lookup[city.Name+"市"] = city.ID
	}
	return contract, nil
}

var (
	defaultContractOnce sync.Once
	defaultContract     *CityContract
	defaultContractErr  error
)

// DefaultCityContract returns the contract embedded from data/cities.json.
func DefaultCityContract() *CityContract {
	defaultContractOnce.Do(func() {
		defaultContract, defaultContractErr = parseCityContract(arkdata.CitiesJSON)
		if defaultContractErr != nil {
			panic("embedded data/cities.json 无效: " + defaultContractErr.Error())
		}
	})
	return defaultContract
}

// LoadCityContract reads root/data/cities.json (the single source of truth).
// Only when the file is absent in an isolated fixture does it fall back to the
// identical embedded copy; an existing but invalid file is an error.
func LoadCityContract(root string) (*CityContract, error) {
	if strings.TrimSpace(root) == "" {
		return DefaultCityContract(), nil
	}
	file := filepath.Join(root, "data", "cities.json")
	raw, err := os.ReadFile(file)
	if err != nil {
		if os.IsNotExist(err) {
			return DefaultCityContract(), nil
		}
		return nil, fmt.Errorf("无法读取城市契约 data/cities.json: %w", err)
	}
	return parseCityContract(raw)
}

// populateCityGlobals mirrors the embedded contract into the legacy exported
// maps used by code paths without a root (cloud simulation, defaults).
func populateCityGlobals(contract *CityContract) {
	names := make(map[string]string, len(contract.Cities))
	prefixes := make(map[string]string, len(contract.Cities))
	bounds := make(map[string]Bounds, len(contract.Cities))
	centers := make(map[string]Center, len(contract.Cities))
	for _, city := range contract.Cities {
		names[city.ID] = city.Name
		prefixes[city.ID] = city.Prefix
		bounds[city.ID] = Bounds{
			MinLat: city.Bounds[1],
			MaxLat: city.Bounds[3],
			MinLng: city.Bounds[0],
			MaxLng: city.Bounds[2],
		}
		if city.ID == "shanghai" {
			centers[city.ID] = Center{Lat: 31.2304, Lng: 121.4737}
		} else {
			centers[city.ID] = Center{
				Lat: (city.Bounds[1] + city.Bounds[3]) / 2,
				Lng: (city.Bounds[0] + city.Bounds[2]) / 2,
			}
		}
	}
	CityNames = names
	CityPrefixes = prefixes
	CityBounds = bounds
	CityCenters = centers
}

func init() {
	populateCityGlobals(DefaultCityContract())
}
