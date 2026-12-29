package arkmap

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

func ReadJSON(path string, v any) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	return dec.Decode(v)
}

func ReadJSONAny(path string) (any, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, err
	}
	return v, nil
}

func MarshalJSONIndent(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func MarshalJSONCompact(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(buf.Bytes(), []byte("\n")), nil
}

func WriteJSON(path string, v any) error {
	b, err := MarshalJSONIndent(v)
	if err != nil {
		return err
	}
	return writeFile(path, b)
}

func WriteFileString(path, content string) error {
	return writeFile(path, []byte(content))
}

func writeFile(path string, content []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return os.WriteFile(path, content, 0o644)
}

func ListJSONFiles(dir string) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	var files []string
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(e.Name(), ".json") {
			files = append(files, filepath.Join(dir, e.Name()))
		}
	}
	sort.Strings(files)
	return files, nil
}

func LoadData(root string) (Data, error) {
	var data Data
	storeFiles, err := ListJSONFiles(filepath.Join(root, "data", "stores"))
	if err != nil {
		return data, err
	}
	for _, f := range storeFiles {
		var s Store
		if err := ReadJSON(f, &s); err != nil {
			return data, fmt.Errorf("read %s: %w", f, err)
		}
		if s.ProductTypes == nil {
			s.ProductTypes = []string{}
		}
		if s.Sources == nil {
			s.Sources = []Source{}
		}
		data.Stores = append(data.Stores, s)
	}
	obsFiles, err := ListJSONFiles(filepath.Join(root, "data", "observations"))
	if err != nil {
		return data, err
	}
	for _, f := range obsFiles {
		var o Observation
		if err := ReadJSON(f, &o); err != nil {
			return data, fmt.Errorf("read %s: %w", f, err)
		}
		if o.BoxIDs == nil {
			o.BoxIDs = []string{}
		}
		if o.ProductTypes == nil {
			o.ProductTypes = []string{}
		}
		data.Observations = append(data.Observations, o)
	}
	boxFiles, err := ListJSONFiles(filepath.Join(root, "data", "catalog", "boxes"))
	if err != nil {
		return data, err
	}
	for _, f := range boxFiles {
		var b Box
		if err := ReadJSON(f, &b); err != nil {
			return data, fmt.Errorf("read %s: %w", f, err)
		}
		if b.Sources == nil {
			b.Sources = []Source{}
		}
		data.Boxes = append(data.Boxes, b)
	}
	sort.Slice(data.Stores, func(i, j int) bool { return data.Stores[i].ID < data.Stores[j].ID })
	sort.Slice(data.Observations, func(i, j int) bool { return data.Observations[i].ID < data.Observations[j].ID })
	sort.Slice(data.Boxes, func(i, j int) bool { return data.Boxes[i].ID < data.Boxes[j].ID })
	return data, nil
}

func SHA256Hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func ShortHash(s string, length int) string {
	h := SHA256Hex(s)
	if length > len(h) {
		length = len(h)
	}
	return h[:length]
}

func StableStringify(v any) string {
	// Normalize through JSON so structs, json.Number and maps behave consistently.
	b, err := json.Marshal(v)
	if err != nil {
		return "null"
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	var normalized any
	if err := dec.Decode(&normalized); err != nil {
		return "null"
	}
	var buf bytes.Buffer
	writeStable(&buf, normalized)
	return buf.String()
}

func writeStable(buf *bytes.Buffer, v any) {
	switch val := v.(type) {
	case nil:
		buf.WriteString("null")
	case bool:
		if val {
			buf.WriteString("true")
		} else {
			buf.WriteString("false")
		}
	case json.Number:
		buf.WriteString(val.String())
	case float64:
		buf.WriteString(fmt.Sprintf("%v", val))
	case string:
		b, _ := json.Marshal(val)
		buf.Write(b)
	case []any:
		buf.WriteByte('[')
		for i, item := range val {
			if i > 0 {
				buf.WriteByte(',')
			}
			writeStable(buf, item)
		}
		buf.WriteByte(']')
	case map[string]any:
		keys := make([]string, 0, len(val))
		for k := range val {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		buf.WriteByte('{')
		for i, k := range keys {
			if i > 0 {
				buf.WriteByte(',')
			}
			kb, _ := json.Marshal(k)
			buf.Write(kb)
			buf.WriteByte(':')
			writeStable(buf, val[k])
		}
		buf.WriteByte('}')
	default:
		b, _ := json.Marshal(val)
		buf.Write(b)
	}
}

func ToJSONAny(v any) (any, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	var out any
	if err := dec.Decode(&out); err != nil {
		return nil, err
	}
	return out, nil
}

func ParseDateOnly(value string) (time.Time, bool) {
	if !dateOnlyRe.MatchString(value) {
		return time.Time{}, false
	}
	t, err := time.Parse("2006-01-02", value)
	if err != nil {
		return time.Time{}, false
	}
	return t.UTC(), true
}

func TodayString(now time.Time) string {
	return now.In(time.FixedZone("UTC+8", 8*60*60)).Format("2006-01-02")
}

func NowISO(now time.Time) string {
	return now.UTC().Format(time.RFC3339)
}

func DaysBetween(from, to time.Time) (int, bool) {
	from = time.Date(from.Year(), from.Month(), from.Day(), 0, 0, 0, 0, time.UTC)
	to = time.Date(to.Year(), to.Month(), to.Day(), 0, 0, 0, 0, time.UTC)
	return int(to.Sub(from).Hours() / 24), true
}

func DaysBetweenString(from, to string) (int, bool) {
	a, ok := ParseDateOnly(from)
	if !ok {
		return 0, false
	}
	b, ok := ParseDateOnly(to)
	if !ok {
		return 0, false
	}
	return DaysBetween(a, b)
}

var normalizeRe = regexp.MustCompile(`[\s\-_—–·•,，.。()（）【】\[\]「」『』/\\|:：;；'"“”‘’]`)
var parenRe = regexp.MustCompile(`（.*?）|\(.*?\)`)
var dateOnlyRe = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

func NormalizeText(value string) string {
	s := strings.ToLower(strings.TrimSpace(value))
	s = normalizeRe.ReplaceAllString(s, "")
	s = parenRe.ReplaceAllString(s, "")
	return s
}

func IsNameSimilar(a, b string) bool {
	na, nb := NormalizeText(a), NormalizeText(b)
	if na == "" || nb == "" {
		return false
	}
	return na == nb || strings.Contains(na, nb) || strings.Contains(nb, na)
}

type PrivacyFinding struct {
	Type   string `json:"type"`
	Sample string `json:"sample,omitempty"`
	Path   string `json:"path,omitempty"`
}

var privacyPatterns = []struct {
	name string
	re   *regexp.Regexp
}{
	{"手机号", regexp.MustCompile(`(?:^|[^0-9])1[3-9][0-9](?:[ -]?[0-9]{4}){2}(?:[^0-9]|$)`)},
	{"身份证号", regexp.MustCompile(`(?:^|[^0-9])[0-9]{17}[0-9Xx](?:[^0-9]|$)`)},
	{"OpenID/wxid", regexp.MustCompile(`(?i)(?:wxid[_-]|(?:^|[^A-Za-z0-9])openid(?:[\s:=：_-]+[A-Za-z0-9_-]{6,}|(?:[^A-Za-z0-9_-]|$))|(?:^|[^A-Za-z0-9])o[A-Za-z0-9_-]{27,})`)},
	{"URL凭据", regexp.MustCompile(`(?i)https?://[^/\s@]+@[^/\s]+`)},
	{"邮箱", regexp.MustCompile(`(?i)[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}`)},
}

func PrivacyFindings(text string) []PrivacyFinding {
	var out []PrivacyFinding
	if text == "" {
		return out
	}
	phoneText := maskTrustedXHSNoteURLs(text)
	for _, p := range privacyPatterns {
		scanText := text
		if p.name == "手机号" {
			scanText = phoneText
		}
		m := p.re.FindString(scanText)
		if m != "" {
			m = strings.TrimSpace(m)
			// Remove the leading non-token boundary we consumed for lookbehind emulation.
			if p.name == "手机号" || p.name == "身份证号" || p.name == "OpenID/wxid" {
				if len(m) > 0 {
					c := m[0]
					if !(c >= '0' && c <= '9') && !(c >= 'A' && c <= 'Z') && !(c >= 'a' && c <= 'z') {
						_, size := utf8.DecodeRuneInString(m)
						m = m[size:]
					}
				}
			}
			if len(m) > 6 {
				m = m[:6] + "…"
			}
			out = append(out, PrivacyFinding{Type: p.name, Sample: m})
		}
	}
	return out
}

func ScanObjectForPrivacy(obj any, keys map[string]bool) []PrivacyFinding {
	var out []PrivacyFinding
	var walk func(v any, path []string)
	walk = func(v any, path []string) {
		switch val := v.(type) {
		case string:
			if keys == nil || len(path) == 0 || keys[path[0]] {
				for _, f := range PrivacyFindings(val) {
					f.Path = strings.Join(path, ".")
					out = append(out, f)
				}
			}
		case []any:
			for i, item := range val {
				walk(item, append(append([]string{}, path...), fmt.Sprintf("%d", i)))
			}
		case map[string]any:
			for k, item := range val {
				walk(item, append(append([]string{}, path...), k))
			}
		}
	}
	walk(obj, nil)
	return out
}

func UniqueSources(sources []Source) []Source {
	seen := map[string]bool{}
	out := make([]Source, 0, len(sources))
	for _, s := range sources {
		if s.URL == "" || seen[s.URL] {
			continue
		}
		seen[s.URL] = true
		out = append(out, s)
	}
	return out
}

func UniqueStrings(values []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(values))
	for _, v := range values {
		if seen[v] {
			continue
		}
		seen[v] = true
		out = append(out, v)
	}
	return out
}

func HaversineKM(lat1, lng1, lat2, lng2 float64) float64 {
	const earthRadius = 6371.0088
	toRad := func(deg float64) float64 { return deg * math.Pi / 180 }
	dLat := toRad(lat2 - lat1)
	dLng := toRad(lng2 - lng1)
	a := math.Sin(dLat/2)*math.Sin(dLat/2) +
		math.Cos(toRad(lat1))*math.Cos(toRad(lat2))*math.Sin(dLng/2)*math.Sin(dLng/2)
	return 2 * earthRadius * math.Asin(math.Sqrt(a))
}

func IsInBounds(lat, lng float64, b Bounds) bool {
	return lat >= b.MinLat && lat <= b.MaxLat && lng >= b.MinLng && lng <= b.MaxLng
}

func AppendNote(existing, addition string) string {
	base := strings.TrimSpace(existing)
	if base == "" {
		if len(addition) > 1000 {
			return addition[:1000]
		}
		return addition
	}
	if strings.Contains(base, addition) {
		return base
	}
	out := base + "\n" + addition
	if len(out) > 1000 {
		out = out[:1000]
	}
	return out
}

func ReadEvent(path string) (*IssueEvent, error) {
	var event IssueEvent
	if err := ReadJSON(path, &event); err != nil {
		return nil, err
	}
	return &event, nil
}
