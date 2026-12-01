package memstore

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// Severity ranks an issue.
type Severity string

const (
	SeverityError   Severity = "error"
	SeverityWarning Severity = "warning"
	SeverityInfo    Severity = "info"
)

// IssueKind names what is wrong, and which fix applies.
type IssueKind string

const (
	// An index line links to a file that does not exist.
	IssueMissingFile IssueKind = "missing-file"
	// A memory has no line in MEMORY.md, so Claude never learns of it.
	IssueNotIndexed IssueKind = "not-indexed"
	// MEMORY.md is longer than Claude Code loads.
	IssueIndexTruncated IssueKind = "index-truncated"
	// MEMORY.md is close to what Claude Code loads.
	IssueIndexNearLimit IssueKind = "index-near-limit"
	// A memory's name differs from its file name.
	IssueNameMismatch IssueKind = "name-mismatch"
	// A memory lacks a name, description or type.
	IssueMissingField IssueKind = "missing-field"
	// A memory's type is not one Claude Code documents.
	IssueUnknownType IssueKind = "unknown-type"
	// A memory has no frontmatter, or one that does not parse.
	IssueBadFrontmatter IssueKind = "bad-frontmatter"
	// Two memories share a name.
	IssueDuplicateName IssueKind = "duplicate-name"
	// Two index lines link to the same file.
	IssueDuplicateEntry IssueKind = "duplicate-entry"
	// An index line links to a file that is past the loaded part.
	IssueEntryNotLoaded IssueKind = "entry-not-loaded"
)

// Issue is a problem of a project's memory.
type Issue struct {
	Kind     IssueKind `json:"kind"`
	Severity Severity  `json:"severity"`
	Message  string    `json:"message"`
	File     string    `json:"file,omitzero"`
	Line     int       `json:"line,omitzero"`
	// Fixable tells whether FixIssue can repair it.
	Fixable bool `json:"fixable"`
}

func check(d ProjectDetail) ([]Issue, []string) {
	var out []Issue
	add := func(i Issue) { out = append(out, i) }
	files := map[string]bool{}
	names := map[string][]string{}
	for _, m := range d.Memories {
		files[m.File] = true
		if m.Name != "" {
			names[m.Name] = append(names[m.Name], m.File)
		}
	}

	st := d.Index.Stats
	switch {
	case st.Truncated:
		add(Issue{Kind: IssueIndexTruncated, Severity: SeverityError, File: IndexFile, Line: st.LoadedLines + 1,
			Message: fmt.Sprintf("MEMORY.md has %d lines and %s; Claude Code loads only the first %d lines, up to %s, and drops the rest", st.Lines, kb(st.Bytes), st.LoadedLines, kb(IndexByteLimit))})
	case st.Lines > IndexLineLimit*9/10 || st.Bytes > IndexByteLimit*9/10:
		add(Issue{Kind: IssueIndexNearLimit, Severity: SeverityWarning, File: IndexFile,
			Message: fmt.Sprintf("MEMORY.md is close to the load limit: %d of %d lines, %s of %s", st.Lines, IndexLineLimit, kb(st.Bytes), kb(IndexByteLimit))})
	}

	seenEntry := map[string]int{}
	indexed := map[string]bool{}
	for _, e := range d.Index.Entries {
		if e.File == "" {
			continue
		}
		indexed[e.File] = true
		if first, dup := seenEntry[e.File]; dup {
			add(Issue{Kind: IssueDuplicateEntry, Severity: SeverityWarning, File: e.File, Line: e.Line, Fixable: true,
				Message: fmt.Sprintf("Line %d links to %s again (first on line %d)", e.Line, e.File, first)})
			continue
		}
		seenEntry[e.File] = e.Line
		if !files[e.File] {
			if _, err := os.Stat(filepath.Join(d.Project.MemoryDir, filepath.FromSlash(e.File))); err != nil {
				add(Issue{Kind: IssueMissingFile, Severity: SeverityError, File: e.File, Line: e.Line, Fixable: true,
					Message: fmt.Sprintf("Line %d links to %s, which does not exist", e.Line, e.File)})
			}
			continue
		}
		if !e.Loaded {
			add(Issue{Kind: IssueEntryNotLoaded, Severity: SeverityError, File: e.File, Line: e.Line,
				Message: fmt.Sprintf("%s is listed on line %d, past what Claude Code loads", e.File, e.Line)})
		}
	}

	for _, m := range d.Memories {
		if !indexed[m.File] {
			add(Issue{Kind: IssueNotIndexed, Severity: SeverityWarning, File: m.File, Fixable: true,
				Message: fmt.Sprintf("%s is not in MEMORY.md, so Claude does not know it exists", m.File)})
		}
		switch {
		case !m.HasFrontmatter:
			add(Issue{Kind: IssueBadFrontmatter, Severity: SeverityWarning, File: m.File, Fixable: true,
				Message: fmt.Sprintf("%s has no frontmatter", m.File)})
			continue
		case m.Invalid != "":
			add(Issue{Kind: IssueBadFrontmatter, Severity: SeverityWarning, File: m.File, Fixable: true,
				Message: fmt.Sprintf("The frontmatter of %s is not valid YAML (%s), so strict parsers reject it; the fix quotes its values", m.File, m.Invalid)})
		}
		var missing []string
		if m.Name == "" {
			missing = append(missing, "name")
		}
		if m.Description == "" {
			missing = append(missing, "description")
		}
		if m.Type == "" {
			missing = append(missing, "type")
		}
		if len(missing) > 0 {
			add(Issue{Kind: IssueMissingField, Severity: SeverityWarning, File: m.File, Fixable: slices.Equal(missing, []string{"name"}),
				Message: fmt.Sprintf("%s has no %s", m.File, strings.Join(missing, " or "))})
		}
		if m.Type != "" && !slices.Contains(Types, m.Type) {
			add(Issue{Kind: IssueUnknownType, Severity: SeverityWarning, File: m.File,
				Message: fmt.Sprintf("%s has type %q; Claude Code knows user, feedback, project and reference", m.File, m.Type)})
		}
		if m.Name != "" && m.Name+".md" != m.File {
			add(Issue{Kind: IssueNameMismatch, Severity: SeverityInfo, File: m.File, Fixable: true,
				Message: fmt.Sprintf("%s is named %q; [[%s]] links reach it by its name", m.File, m.Name, m.Name)})
		}
	}
	for name, fs := range names {
		if len(fs) > 1 {
			slices.Sort(fs)
			add(Issue{Kind: IssueDuplicateName, Severity: SeverityWarning, File: fs[1],
				Message: fmt.Sprintf("%s share the name %q", strings.Join(fs, " and "), name)})
		}
	}

	var unresolved []string
	for _, m := range d.Memories {
		for _, l := range m.Links {
			if len(names[l]) == 0 && !files[l+".md"] && !slices.Contains(unresolved, l) {
				unresolved = append(unresolved, l)
			}
		}
	}
	slices.Sort(unresolved)
	if unresolved == nil {
		unresolved = []string{}
	}
	slices.SortStableFunc(out, func(a, b Issue) int { return rank(a.Severity) - rank(b.Severity) })
	if out == nil {
		out = []Issue{}
	}
	return out, unresolved
}

func rank(s Severity) int {
	switch s {
	case SeverityError:
		return 0
	case SeverityWarning:
		return 1
	}
	return 2
}

func kb(n int) string { return fmt.Sprintf("%.1f KB", float64(n)/1000) }
