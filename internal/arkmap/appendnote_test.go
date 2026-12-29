package arkmap

import (
	"fmt"
	"strings"
	"testing"
	"unicode/utf8"
)

func assertValidNote(t *testing.T, got string) {
	t.Helper()
	if !utf8.ValidString(got) {
		t.Fatalf("note is not valid UTF-8: %q", got)
	}
	if strings.ContainsRune(got, utf8.RuneError) {
		t.Fatalf("note contains replacement character U+FFFD: %q", got)
	}
	if n := utf8.RuneCountInString(got); n > 1000 {
		t.Fatalf("note exceeds 1000 runes: %d", n)
	}
}

func TestAppendNoteBasicAndDedup(t *testing.T) {
	got := AppendNote("已有备注", "追加说明")
	if got != "已有备注\n追加说明" {
		t.Fatalf("unexpected append: %q", got)
	}
	if got := AppendNote(" 已有备注 \n", "追加说明"); got != "已有备注\n追加说明" {
		t.Fatalf("existing notes should be trimmed: %q", got)
	}
	if got := AppendNote(got, "追加说明"); got != "已有备注\n追加说明" {
		t.Fatalf("duplicate addition should not append again: %q", got)
	}
}

func TestAppendNoteEmptyBasePreservesChineseAndEmoji(t *testing.T) {
	addition := strings.Repeat("明日方舟🎉", 200) // 1000 runes, 2600 bytes
	if utf8.RuneCountInString(addition) != 1000 {
		t.Fatalf("fixture setup wrong: %d runes", utf8.RuneCountInString(addition))
	}
	got := AppendNote("", addition)
	if got != addition {
		t.Fatalf("empty base should keep full 1000-rune addition")
	}
	assertValidNote(t, got)
}

func TestAppendNoteTruncatesByRunesAtChineseBoundary(t *testing.T) {
	// 999 ASCII bytes + one 3-byte Chinese char is 1000 runes total but >1000 bytes.
	base := strings.Repeat("a", 999)
	got := AppendNote(base, "中")
	want := base + "\n"
	if got != want {
		t.Fatalf("expected truncation to 1000 runes, got len=%d", utf8.RuneCountInString(got))
	}
	assertValidNote(t, got)
	if !strings.HasSuffix(got, "\n") {
		t.Fatalf("unexpected tail: %q", got[len(got)-4:])
	}
}

func TestAppendNoteNeverSplitsMultiByteUTF8(t *testing.T) {
	cases := []struct {
		name     string
		base     string
		addition string
	}{
		{"chinese", strings.Repeat("中", 995), "附加中文"},
		{"emoji", strings.Repeat("🎉", 998), "追加🎊🎈"},
		{"mixed", strings.Repeat("店", 500) + strings.Repeat("a", 490), "柜号说明🧾补充柜号说明"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := AppendNote(tc.base, tc.addition)
			assertValidNote(t, got)
			if utf8.RuneCountInString(got) != 1000 {
				t.Fatalf("expected 1000 runes, got %d", utf8.RuneCountInString(got))
			}
		})
	}
}

func TestAppendNoteMultipleAppendsStayValidAndBounded(t *testing.T) {
	note := "按公开资料整理，非实地核实，不代表当前库存。"
	last := ""
	for i := 0; i < 40; i++ {
		last = fmt.Sprintf("追加备注%02d🔥：柜号/历史来源说明，不代表当前库存。", i)
		note = AppendNote(note, last)
		assertValidNote(t, note)
	}
	if utf8.RuneCountInString(note) != 1000 {
		t.Fatalf("expected truncation to 1000 runes, got %d", utf8.RuneCountInString(note))
	}
	// Appending an already-contained line to a full note must stay stable.
	if again := AppendNote(note, "按公开资料整理，非实地核实，不代表当前库存。"); again != note {
		t.Fatalf("re-appending contained note should not change full note")
	}
}

func TestAppendNoteLargeSingleAppendTruncatesRunewise(t *testing.T) {
	addition := strings.Repeat("萌购通行证🎫", 300) // 1500 runes
	got := AppendNote("简短说明", addition)
	assertValidNote(t, got)
	if utf8.RuneCountInString(got) != 1000 {
		t.Fatalf("expected 1000 runes, got %d", utf8.RuneCountInString(got))
	}
	if !strings.HasPrefix(got, "简短说明\n") {
		t.Fatalf("expected base prefix preserved, got %q", got[:20])
	}
}
