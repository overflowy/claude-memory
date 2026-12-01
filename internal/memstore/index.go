package memstore

import (
	"net/url"
	"path"
	"regexp"
	"strings"
)

// The part of MEMORY.md that Claude Code loads into a session: the first
// 200 lines or 25 KB, whichever comes first. Bytes are counted with the
// smaller reading of "KB" so the app warns before Claude Code cuts.
const (
	IndexLineLimit = 200
	IndexByteLimit = 25_000
)

// IndexEntry is a line of MEMORY.md that links to a memory file.
type IndexEntry struct {
	// Line is the 1-based line number in MEMORY.md.
	Line   int    `json:"line"`
	Title  string `json:"title"`
	Target string `json:"target"`
	// File is the target relative to the memory directory, cleaned.
	File string `json:"file"`
	Hook string `json:"hook"`
	// Loaded tells whether Claude Code loads this line at session start.
	Loaded bool `json:"loaded"`
}

// entryRe matches "- [Title](file.md) — hook", with ": " or " - " also
// separating the hook.
var entryRe = regexp.MustCompile(`^(\s*[-*+]\s+)\[((?:[^\]\\]|\\.)*)\]\(\s*([^)\s]+)\s*\)(\s*(?:—|–|--|-|:)\s+|\s*:\s*|\s*)(.*)$`)

type indexLine struct {
	IndexEntry
	prefix, sep string
}

func parseIndexLines(raw string) []indexLine {
	var out []indexLine
	bytes := 0
	for i, line := range strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n") {
		bytes += len(line) + 1
		m := entryRe.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		e := IndexEntry{
			Line:   i + 1,
			Title:  strings.ReplaceAll(m[2], "\\]", "]"),
			Target: m[3],
			File:   cleanTarget(m[3]),
			Hook:   strings.TrimSpace(m[5]),
			Loaded: i < IndexLineLimit && bytes <= IndexByteLimit,
		}
		out = append(out, indexLine{IndexEntry: e, prefix: m[1], sep: m[4]})
	}
	return out
}

// ParseIndex returns the entries of a MEMORY.md.
func ParseIndex(raw string) []IndexEntry {
	lines := parseIndexLines(raw)
	out := make([]IndexEntry, len(lines))
	for i, l := range lines {
		out[i] = l.IndexEntry
	}
	return out
}

// cleanTarget turns a link target into a path relative to the memory
// directory, or "" for one that leaves it or is not a file.
func cleanTarget(t string) string {
	if strings.Contains(t, "://") || strings.HasPrefix(t, "#") || strings.HasPrefix(t, "mailto:") {
		return ""
	}
	if i := strings.IndexAny(t, "#?"); i >= 0 {
		t = t[:i]
	}
	if u, err := url.PathUnescape(t); err == nil {
		t = u
	}
	p := path.Clean(strings.TrimPrefix(t, "./"))
	if p == "." || strings.HasPrefix(p, "../") || p == ".." || strings.HasPrefix(p, "/") {
		return ""
	}
	return p
}

// IndexStats measures a MEMORY.md against what Claude Code loads.
type IndexStats struct {
	Lines int `json:"lines"`
	Bytes int `json:"bytes"`
	// LoadedLines is how many lines Claude Code loads.
	LoadedLines int  `json:"loadedLines"`
	Truncated   bool `json:"truncated"`
}

func indexStats(raw string) IndexStats {
	raw = strings.ReplaceAll(raw, "\r\n", "\n")
	s := IndexStats{Bytes: len(raw)}
	if raw == "" {
		return s
	}
	lines := strings.Split(strings.TrimSuffix(raw, "\n"), "\n")
	s.Lines = len(lines)
	bytes := 0
	for i, l := range lines {
		bytes += len(l) + 1
		if i >= IndexLineLimit || bytes > IndexByteLimit {
			s.Truncated = true
			break
		}
		s.LoadedLines = i + 1
	}
	return s
}

func dominantSep(entries []indexLine) string {
	counts := map[string]int{}
	best, bestN := " — ", 0
	for _, e := range entries {
		sep := e.sep
		if strings.TrimSpace(sep) == "" {
			continue
		}
		counts[sep]++
		if counts[sep] > bestN {
			best, bestN = sep, counts[sep]
		}
	}
	return best
}

func formatEntry(prefix, title, target, sep, hook string) string {
	title = strings.ReplaceAll(oneLine(title), "]", "\\]")
	line := prefix + "[" + title + "](" + target + ")"
	if hook = oneLine(hook); hook != "" {
		line += sep + hook
	}
	return line
}

func oneLine(s string) string {
	return strings.Join(strings.Fields(s), " ")
}

func splitLines(raw string) []string {
	raw = strings.ReplaceAll(raw, "\r\n", "\n")
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	return strings.Split(strings.TrimSuffix(raw, "\n"), "\n")
}

func joinLines(lines []string) string {
	if len(lines) == 0 {
		return ""
	}
	return strings.Join(lines, "\n") + "\n"
}

// indexUpsert sets the entry of file: it rewrites the first line linking to
// it, in that line's own style, or appends one in the file's usual style.
func indexUpsert(raw, file, title, hook string) string {
	entries := parseIndexLines(raw)
	lines := splitLines(raw)
	for _, e := range entries {
		if e.File == file {
			sep := e.sep
			if strings.TrimSpace(sep) == "" {
				sep = dominantSep(entries)
			}
			lines[e.Line-1] = formatEntry(e.prefix, title, e.Target, sep, hook)
			return joinLines(lines)
		}
	}
	for len(lines) > 0 && strings.TrimSpace(lines[len(lines)-1]) == "" {
		lines = lines[:len(lines)-1]
	}
	prefix := "- "
	if len(entries) > 0 {
		prefix = strings.TrimLeft(entries[len(entries)-1].prefix, " \t")
	}
	return joinLines(append(lines, formatEntry(prefix, title, file, dominantSep(entries), hook)))
}

// indexRemove drops every line linking to file.
func indexRemove(raw, file string) string {
	drop := map[int]bool{}
	for _, e := range parseIndexLines(raw) {
		if e.File == file {
			drop[e.Line-1] = true
		}
	}
	if len(drop) == 0 {
		return raw
	}
	var kept []string
	for i, l := range splitLines(raw) {
		if !drop[i] {
			kept = append(kept, l)
		}
	}
	return joinLines(kept)
}

// indexRetarget points the lines linking to from at to instead.
func indexRetarget(raw, from, to string) string {
	lines := splitLines(raw)
	changed := false
	for _, e := range parseIndexLines(raw) {
		if e.File == from {
			l := lines[e.Line-1]
			i := strings.Index(l, "]("+e.Target+")")
			if i < 0 {
				continue
			}
			lines[e.Line-1] = l[:i] + "](" + to + ")" + l[i+len(e.Target)+3:]
			changed = true
		}
	}
	if !changed {
		return raw
	}
	return joinLines(lines)
}

// linkRe matches [[name]] and [[name|label]] links between memories.
var linkRe = regexp.MustCompile(`\[\[([^\[\]|\n]+?)(\|[^\[\]\n]*)?\]\]`)

func extractLinks(body string) []string {
	seen := map[string]bool{}
	var out []string
	for _, m := range linkRe.FindAllStringSubmatch(body, -1) {
		name := strings.TrimSpace(m[1])
		if name != "" && !seen[name] {
			seen[name] = true
			out = append(out, name)
		}
	}
	return out
}

func replaceLinks(body, from, to string) (string, int) {
	n := 0
	out := linkRe.ReplaceAllStringFunc(body, func(s string) string {
		m := linkRe.FindStringSubmatch(s)
		if strings.TrimSpace(m[1]) != from {
			return s
		}
		n++
		return "[[" + to + m[2] + "]]"
	})
	return out, n
}
