package arkmap

import (
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// SchemaSet is a small JSON Schema draft-07 subset validator covering the
// keywords used by the repository schemas. It avoids external dependencies so
// the Go toolchain works offline.
type SchemaSet struct {
	docs map[string]map[string]any
}

func LoadSchemas(root string) (*SchemaSet, error) {
	dir := filepath.Join(root, "schemas")
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	ss := &SchemaSet{docs: map[string]map[string]any{}}
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		v, err := ReadJSONAny(filepath.Join(dir, e.Name()))
		if err != nil {
			return nil, err
		}
		m, ok := v.(map[string]any)
		if !ok {
			continue
		}
		ss.docs[e.Name()] = m
	}
	return ss, nil
}

func (s *SchemaSet) Validate(schemaName string, value any) []string {
	root, ok := s.docs[schemaName]
	if !ok {
		return []string{"schema not found: " + schemaName}
	}
	var errs []string
	s.validateNode(root, value, root, "", &errs)
	return errs
}

func (s *SchemaSet) resolveRef(ref string, currentRoot map[string]any) (map[string]any, map[string]any, error) {
	parts := strings.SplitN(ref, "#", 2)
	file := parts[0]
	pointer := ""
	if len(parts) == 2 {
		pointer = parts[1]
	}
	root := currentRoot
	if file != "" {
		root = s.docs[file]
		if root == nil {
			for _, doc := range s.docs {
				if id, _ := doc["$id"].(string); strings.HasSuffix(id, "/"+file) {
					root = doc
					break
				}
			}
		}
	}
	if root == nil {
		return nil, nil, fmt.Errorf("schema ref not found: %s", ref)
	}
	var target any = root
	if pointer != "" {
		for _, raw := range strings.Split(strings.TrimPrefix(pointer, "/"), "/") {
			if raw == "" {
				continue
			}
			token := strings.ReplaceAll(strings.ReplaceAll(raw, "~1", "/"), "~0", "~")
			m, ok := target.(map[string]any)
			if !ok {
				return nil, nil, fmt.Errorf("schema ref pointer invalid: %s", ref)
			}
			target, ok = m[token]
			if !ok {
				return nil, nil, fmt.Errorf("schema ref pointer not found: %s", ref)
			}
		}
	}
	node, ok := target.(map[string]any)
	if !ok {
		return nil, nil, fmt.Errorf("schema ref target is not an object: %s", ref)
	}
	return node, root, nil
}

func (s *SchemaSet) validateNode(schema map[string]any, value any, root map[string]any, path string, errs *[]string) {
	if ref, ok := schema["$ref"].(string); ok {
		target, newRoot, err := s.resolveRef(ref, root)
		if err != nil {
			*errs = append(*errs, path+" "+err.Error())
			return
		}
		s.validateNode(target, value, newRoot, path, errs)
		return
	}
	if allOf, ok := schema["allOf"].([]any); ok {
		for _, sub := range allOf {
			if m, ok := sub.(map[string]any); ok {
				s.validateNode(m, value, root, path, errs)
			}
		}
	}
	if ifSchema, ok := schema["if"].(map[string]any); ok {
		var ifErrs []string
		s.validateNode(ifSchema, value, root, path, &ifErrs)
		if len(ifErrs) == 0 {
			if thenSchema, ok := schema["then"].(map[string]any); ok {
				s.validateNode(thenSchema, value, root, path, errs)
			}
		}
	}
	if typ, ok := schema["type"]; ok && !schemaTypeMatches(typ, value) {
		*errs = append(*errs, fmt.Sprintf("%s: type mismatch (expected %v)", pathOrRoot(path), typ))
		return
	}
	if c, ok := schema["const"]; ok && !jsonEqual(c, value) {
		*errs = append(*errs, fmt.Sprintf("%s: must equal %v", pathOrRoot(path), c))
	}
	if enum, ok := schema["enum"].([]any); ok {
		found := false
		for _, candidate := range enum {
			if jsonEqual(candidate, value) {
				found = true
				break
			}
		}
		if !found {
			*errs = append(*errs, fmt.Sprintf("%s: must be one of %v", pathOrRoot(path), enum))
		}
	}

	switch val := value.(type) {
	case map[string]any:
		if required, ok := schema["required"].([]any); ok {
			for _, r := range required {
				key, _ := r.(string)
				if _, exists := val[key]; !exists {
					*errs = append(*errs, fmt.Sprintf("%s: missing required property %q", pathOrRoot(path), key))
				}
			}
		}
		props, _ := schema["properties"].(map[string]any)
		for key, propSchema := range props {
			if child, exists := val[key]; exists {
				if m, ok := propSchema.(map[string]any); ok {
					s.validateNode(m, child, root, joinPath(path, key), errs)
				}
			}
		}
		if ap, exists := schema["additionalProperties"]; exists {
			if allowed, ok := ap.(bool); ok && !allowed {
				for key := range val {
					if _, known := props[key]; !known {
						*errs = append(*errs, fmt.Sprintf("%s: additional property %q is not allowed", pathOrRoot(path), key))
					}
				}
			} else if apSchema, ok := ap.(map[string]any); ok {
				for key, child := range val {
					if _, known := props[key]; !known {
						s.validateNode(apSchema, child, root, joinPath(path, key), errs)
					}
				}
			}
		}
	case []any:
		if minItems, ok := numberValue(schema["minItems"]); ok && float64(len(val)) < minItems {
			*errs = append(*errs, fmt.Sprintf("%s: must contain at least %v items", pathOrRoot(path), minItems))
		}
		if maxItems, ok := numberValue(schema["maxItems"]); ok && float64(len(val)) > maxItems {
			*errs = append(*errs, fmt.Sprintf("%s: must contain at most %v items", pathOrRoot(path), maxItems))
		}
		if unique, _ := schema["uniqueItems"].(bool); unique {
			seen := map[string]bool{}
			for _, item := range val {
				key := canonicalJSON(item)
				if seen[key] {
					*errs = append(*errs, fmt.Sprintf("%s: items must be unique", pathOrRoot(path)))
					break
				}
				seen[key] = true
			}
		}
		if items, ok := schema["items"].(map[string]any); ok {
			for i, item := range val {
				s.validateNode(items, item, root, joinPath(path, strconv.Itoa(i)), errs)
			}
		}
	case string:
		if minLen, ok := numberValue(schema["minLength"]); ok && float64(utf8.RuneCountInString(val)) < minLen {
			*errs = append(*errs, fmt.Sprintf("%s: shorter than %v characters", pathOrRoot(path), minLen))
		}
		if maxLen, ok := numberValue(schema["maxLength"]); ok && float64(utf8.RuneCountInString(val)) > maxLen {
			*errs = append(*errs, fmt.Sprintf("%s: longer than %v characters", pathOrRoot(path), maxLen))
		}
		if pattern, ok := schema["pattern"].(string); ok {
			if re, err := regexp.Compile(pattern); err == nil && !re.MatchString(val) {
				*errs = append(*errs, fmt.Sprintf("%s: does not match pattern %s", pathOrRoot(path), pattern))
			}
		}
		if format, ok := schema["format"].(string); ok && !formatValid(format, val) {
			*errs = append(*errs, fmt.Sprintf("%s: invalid %s format", pathOrRoot(path), format))
		}
	}

	if num, ok := numberValue(value); ok {
		if min, ok := numberValue(schema["minimum"]); ok && num < min {
			*errs = append(*errs, fmt.Sprintf("%s: must be >= %v", pathOrRoot(path), min))
		}
		if max, ok := numberValue(schema["maximum"]); ok && num > max {
			*errs = append(*errs, fmt.Sprintf("%s: must be <= %v", pathOrRoot(path), max))
		}
	}
}

func pathOrRoot(path string) string {
	if path == "" {
		return "/"
	}
	return path
}

func joinPath(base, key string) string {
	return base + "/" + key
}

func schemaTypeMatches(typ any, value any) bool {
	switch t := typ.(type) {
	case string:
		return valueTypeMatches(t, value)
	case []any:
		for _, item := range t {
			if s, ok := item.(string); ok && valueTypeMatches(s, value) {
				return true
			}
		}
		return false
	default:
		return true
	}
}

func valueTypeMatches(t string, value any) bool {
	switch t {
	case "object":
		_, ok := value.(map[string]any)
		return ok
	case "array":
		_, ok := value.([]any)
		return ok
	case "string":
		_, ok := value.(string)
		return ok
	case "boolean":
		_, ok := value.(bool)
		return ok
	case "null":
		return value == nil
	case "number":
		_, ok := numberValue(value)
		return ok
	case "integer":
		n, ok := numberValue(value)
		return ok && math.Trunc(n) == n
	default:
		return true
	}
}

func numberValue(v any) (float64, bool) {
	switch n := v.(type) {
	case json.Number:
		f, err := n.Float64()
		return f, err == nil
	case float64:
		return n, true
	case float32:
		return float64(n), true
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	default:
		return 0, false
	}
}

func canonicalJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func jsonEqual(a, b any) bool {
	return canonicalJSON(a) == canonicalJSON(b)
}

func formatValid(format, value string) bool {
	switch format {
	case "date":
		_, err := time.Parse("2006-01-02", value)
		return err == nil
	case "date-time":
		_, err := time.Parse(time.RFC3339, value)
		return err == nil
	case "uri":
		u, err := url.Parse(value)
		return err == nil && u.Scheme != "" && u.Host != ""
	default:
		return true
	}
}

func validateManifest(ss *SchemaSet, manifest Manifest) []string {
	v, err := ToJSONAny(manifest)
	if err != nil {
		return []string{err.Error()}
	}
	return ss.Validate("manifest.schema.json", v)
}

// sortedKeys returns sorted map keys for deterministic iteration.
func sortedKeys(m map[string]any) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}
