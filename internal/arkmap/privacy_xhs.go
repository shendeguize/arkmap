package arkmap

import (
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	xhsNoteURLPrefix = "https://www.xiaohongshu.com/explore/"
	xhsNoteIDLen     = 24
	// Xiaohongshu launched in 2013; note IDs embed an 8-hex-second platform
	// timestamp followed by 8 zero padding characters and an 8-hex suffix.
	xhsNoteMinUnix = 1356998400 // 2013-01-01T00:00:00Z
	xhsNoteMaxUnix = 2147472000 // 2038-01-19T03:14:40Z
)

// isTrustedXHSNoteID reports whether id has the canonical Xiaohongshu note ID
// shape (lowercase mixed hex, platform timestamp, zero padding). It is only
// used to suppress the phone-number false positive for digits that are part of
// a strictly anchored public note URL, never as a general exemption for IDs.
func isTrustedXHSNoteID(id string) bool {
	if len(id) != xhsNoteIDLen {
		return false
	}
	hasLetter, hasDigit := false, false
	for i := 0; i < len(id); i++ {
		c := id[i]
		switch {
		case c >= '0' && c <= '9':
			hasDigit = true
		case c >= 'a' && c <= 'f':
			hasLetter = true
		default:
			return false
		}
	}
	if !hasLetter || !hasDigit {
		return false
	}
	if id[8:16] != "00000000" {
		return false
	}
	ts, err := strconv.ParseInt(id[:8], 16, 64)
	if err != nil || ts < xhsNoteMinUnix || ts > xhsNoteMaxUnix {
		return false
	}
	return true
}

// isTrustedXHSBoundary reports whether r can safely separate an independent
// public URL from surrounding prose. ASCII URL characters (and '?' '#' '/'
// ':' '.' etc.) are deliberately excluded so a URL with params, fragments,
// path suffixes, ports or fake hosts is never treated as the canonical link.
func isTrustedXHSBoundary(r rune) bool {
	if unicode.IsSpace(r) {
		return true
	}
	switch r {
	case '(', ')', '<', '>', '"', '（', '）', '【', '】', '「', '」', '『', '』',
		'《', '》', '〈', '〉', '“', '”', '‘', '’', '，', '。', '；', '：', '、',
		'！', '？':
		return true
	}
	return false
}

func trustedXHSBoundaryBefore(text string, at int) bool {
	if at == 0 {
		return true
	}
	r, size := utf8.DecodeLastRuneInString(text[:at])
	return size > 0 && r != utf8.RuneError && isTrustedXHSBoundary(r)
}

func trustedXHSBoundaryAfter(text string, at int) bool {
	if at >= len(text) {
		return true
	}
	r, size := utf8.DecodeRuneInString(text[at:])
	return size > 0 && r != utf8.RuneError && isTrustedXHSBoundary(r)
}

// maskTrustedXHSNoteURLs replaces only strictly canonical Xiaohongshu note
// URLs with spaces so their 24-hex ID digits cannot match the phone regex.
// Everything outside those URL spans (and every other privacy pattern) is
// scanned unchanged.
func maskTrustedXHSNoteURLs(text string) string {
	if !strings.Contains(text, xhsNoteURLPrefix) {
		return text
	}
	var masked []byte
	search := 0
	for {
		rel := strings.Index(text[search:], xhsNoteURLPrefix)
		if rel < 0 {
			break
		}
		start := search + rel
		idStart := start + len(xhsNoteURLPrefix)
		end := idStart + xhsNoteIDLen
		if end <= len(text) &&
			isTrustedXHSNoteID(text[idStart:end]) &&
			trustedXHSBoundaryBefore(text, start) &&
			trustedXHSBoundaryAfter(text, end) {
			if masked == nil {
				masked = []byte(text)
			}
			for i := start; i < end; i++ {
				masked[i] = ' '
			}
			search = end
			continue
		}
		search = start + len(xhsNoteURLPrefix)
	}
	if masked == nil {
		return text
	}
	return string(masked)
}
