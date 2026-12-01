package memstore

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	yaml "go.yaml.in/yaml/v4"
)

var fixedNow = time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)

const stamp = "2026-12-01T10:00:00.000Z"

// newTestStore makes a configuration directory with one project.
func newTestStore(t *testing.T) (*Store, string, string) {
	t.Helper()
	cfg := t.TempDir()
	id := "-tmp-proj"
	mem := filepath.Join(cfg, "projects", id, "memory")
	if err := os.MkdirAll(mem, 0o755); err != nil {
		t.Fatal(err)
	}
	s := New(cfg)
	s.Now = func() time.Time { return fixedNow }
	return s, id, mem
}

func put(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func read(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

const sample = "---\n" +
	"name: no-auto-commits\n" +
	"description: Only commit when asked\n" +
	"metadata: \n" +
	"  node_type: memory\n" +
	"  type: feedback\n" +
	"  originSessionId: 53fc97d1\n" +
	"  modified: 2026-09-08T20:33:41.165Z\n" +
	"---\n" +
	"\n" +
	"Body line.\n" +
	"\n" +
	"**Why:** reasons. See [[other-memory]].\n"

func TestDocumentRoundTrip(t *testing.T) {
	cases := []string{
		sample,
		"no frontmatter at all\n",
		"---\nname: x\n---\nbody right after\n",
		"---\nname: x\n---\n\n\n\nthree blank lines\n",
		"---\nname: x\n---\n",
		"---\nunterminated: yes\nbody\n",
		"",
	}
	for _, c := range cases {
		if got := parseDocument(c).render(); got != c {
			t.Errorf("round trip changed\n%q\nto\n%q", c, got)
		}
	}
	if got := parseDocument("---\r\nname: x\r\n---\r\n\r\nbody\r\n").render(); got != "---\nname: x\n---\n\nbody\n" {
		t.Errorf("CRLF: %q", got)
	}
	if d := parseDocument(bom + "---\nname: x\n---\nb\n"); !d.hasFM || d.fields().name != "x" {
		t.Errorf("BOM: %+v", d)
	}
	if d := parseDocument("---\nunterminated: yes\n"); d.hasFM {
		t.Error("an unterminated block is not frontmatter")
	}
}

func TestFields(t *testing.T) {
	f := parseDocument(sample).fields()
	if f.name != "no-auto-commits" || f.description != "Only commit when asked" || f.typ != "feedback" || f.modified != "2026-09-08T20:33:41.165Z" {
		t.Errorf("fields: %+v", f)
	}
	if !slices.Equal(f.extra, []MetaField{{"node_type", "memory"}, {"originSessionId", "53fc97d1"}}) {
		t.Errorf("extra: %+v", f.extra)
	}
	flat := parseDocument("---\nname: a\ndescription: b\ntype: user\n---\n").fields()
	if flat.typ != "user" {
		t.Errorf("flat type: %+v", flat)
	}
	bad := parseDocument("---\nname: a\ndescription: Status as of 2026-10-14: built\nmetadata:\n  type: project\n---\nbody\n").fields()
	if bad.invalid == "" || bad.description != "Status as of 2026-10-14: built" || bad.typ != "project" {
		t.Errorf("lenient: %+v", bad)
	}
}

func TestYAMLScalarRoundTrips(t *testing.T) {
	for _, s := range []string{
		"plain words", "has: colon space", "trailing colon:", "x #not comment", "#leading hash",
		"- dash", "? q", "'single'", "\"double\"", "true", "no", "null", "~", "123", "1.5", "0x1F",
		"2026-01-02", "em — dash", "back\\slash", "tab\there", "new\nline", " leading space", "trailing ",
		"[flow]", "{map}", "*alias", "&anchor", "!tag", "|pipe", ">fold", "%pct", "@at", "`tick`", "ünïcödé ✓",
		"a: b: c", "url https://x.y/z?a=b#c", "C:\\path", "",
	} {
		s = strings.ReplaceAll(s, "`", "`")
		line := "v: " + yamlScalar(s)
		var v struct{ V string }
		if err := yaml.Unmarshal([]byte(line), &v); err != nil || v.V != s {
			t.Errorf("%q -> %q -> %q (%v)", s, line, v.V, err)
		}
	}
	if yamlScalar("Only commit when asked") != "Only commit when asked" {
		t.Error("plain text should stay plain")
	}
}

func TestSetFieldsTouchOnlyTheirLines(t *testing.T) {
	d := parseDocument(sample)
	d.setTop("description", "New: description")
	d.setMeta("type", "project")
	d.setMeta("modified", stamp)
	want := strings.NewReplacer(
		"description: Only commit when asked", "description: \"New: description\"",
		"  type: feedback", "  type: project",
		"  modified: 2026-09-08T20:33:41.165Z", "  modified: "+stamp,
	).Replace(sample)
	if got := d.render(); got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}

	// Missing keys go in canonical places.
	d = parseDocument("---\nname: a\n---\nbody\n")
	d.setTop("description", "b")
	d.setMeta("type", "user")
	if got := d.render(); got != "---\nname: a\ndescription: b\nmetadata:\n  type: user\n---\n\nbody\n" && got != "---\nname: a\ndescription: b\nmetadata:\n  type: user\n---\nbody\n" {
		t.Errorf("insert: %q", got)
	}

	// A flat type stays flat; a four-space block keeps its indent.
	d = parseDocument("---\nname: a\ntype: user\n---\n")
	d.setMeta("type", "project")
	if !strings.Contains(d.render(), "\ntype: project\n") || strings.Contains(d.render(), "metadata") {
		t.Errorf("flat: %q", d.render())
	}
	d = parseDocument("---\nmetadata:\n    type: user\n    x: y\n---\n")
	d.setMeta("modified", stamp)
	if !strings.Contains(d.render(), "    x: y\n    modified: "+stamp+"\n") {
		t.Errorf("indent: %q", d.render())
	}

	// Multi-line values are replaced whole.
	d = parseDocument("---\nname: a\ndescription: >\n  folded\n  text\nmetadata:\n  type: user\n---\n")
	d.setTop("description", "one")
	if got := strings.Join(d.fm, "\n"); got != "name: a\ndescription: one\nmetadata:\n  type: user" {
		t.Errorf("multi-line: %q", got)
	}

	// A flow mapping becomes a block one.
	d = parseDocument("---\nname: a\nmetadata: {type: user, node_type: memory}\n---\n")
	d.setMeta("type", "project")
	if f := d.fields(); f.typ != "project" || f.invalid != "" || len(f.extra) != 1 {
		t.Errorf("flow: %+v %q", f, d.render())
	}
}

func TestIndexParsing(t *testing.T) {
	raw := "# Index\n" +
		"- [No auto commits](no-auto-commits.md) — only commit when asked\n" +
		"- [Colon style](colon.md): hook text\n" +
		"* [Dash](./dash.md) - dashed\n" +
		"- [Bare](bare.md)\n" +
		"- [Spaced](my%20file.md) — enc\n" +
		"- [Esc \\] bracket](esc.md) — e\n" +
		"- [Web](https://example.com) — external\n" +
		"not an entry\n"
	e := ParseIndex(raw)
	got := []string{}
	for _, x := range e {
		got = append(got, x.Title+"|"+x.File+"|"+x.Hook)
	}
	want := []string{
		"No auto commits|no-auto-commits.md|only commit when asked",
		"Colon style|colon.md|hook text",
		"Dash|dash.md|dashed",
		"Bare|bare.md|",
		"Spaced|my file.md|enc",
		"Esc ] bracket|esc.md|e",
		"Web||external",
	}
	if !slices.Equal(got, want) {
		t.Errorf("got %q", got)
	}
	if e[0].Line != 2 || !e[0].Loaded {
		t.Errorf("line: %+v", e[0])
	}
}

func TestIndexLimits(t *testing.T) {
	var b strings.Builder
	for i := range 205 {
		fmt.Fprintf(&b, "- [T](f%s.md) — h\n", strings.Repeat("x", i%3))
	}
	st := indexStats(b.String())
	if st.Lines != 205 || st.LoadedLines != 200 || !st.Truncated {
		t.Errorf("lines: %+v", st)
	}
	e := ParseIndex(b.String())
	if !e[199].Loaded || e[200].Loaded {
		t.Error("lines past 200 are not loaded")
	}
	line := "- [T](a.md) — "
	line += strings.Repeat("y", 199-len(line)) + "\n" // 200 bytes
	st = indexStats(strings.Repeat(line, 130))
	if st.LoadedLines != 125 || !st.Truncated {
		t.Errorf("bytes: %+v", st)
	}
}

func TestIndexEdits(t *testing.T) {
	raw := "- [A](a.md): first\n- [B](b.md): second\n"
	if got := indexUpsert(raw, "c.md", "C", "third"); got != raw+"- [C](c.md): third\n" {
		t.Errorf("append keeps the colon style: %q", got)
	}
	if got := indexUpsert(raw, "a.md", "A2", "changed"); got != "- [A2](a.md): changed\n- [B](b.md): second\n" {
		t.Errorf("replace: %q", got)
	}
	if got := indexUpsert("", "a.md", "A", "h"); got != "- [A](a.md) — h\n" {
		t.Errorf("empty: %q", got)
	}
	if got := indexUpsert("\n", "a.md", "A", ""); got != "- [A](a.md)\n" {
		t.Errorf("blank: %q", got)
	}
	if got := indexRemove(raw, "a.md"); got != "- [B](b.md): second\n" {
		t.Errorf("remove: %q", got)
	}
	if got := indexRetarget(raw, "b.md", "c.md"); got != "- [A](a.md): first\n- [B](c.md): second\n" {
		t.Errorf("retarget: %q", got)
	}
	if got := indexRetarget("- [B](./b.md) x\n", "b.md", "c.md"); got != "- [B](c.md) x\n" {
		t.Errorf("retarget ./: %q", got)
	}
}

func TestLinks(t *testing.T) {
	body := "See [[a]], [[b|the b]] and [[ a ]] again, not [[]] or [x](y)."
	if got := extractLinks(body); !slices.Equal(got, []string{"a", "b"}) {
		t.Errorf("links: %q", got)
	}
	out, n := replaceLinks(body, "b", "c")
	if n != 1 || !strings.Contains(out, "[[c|the b]]") {
		t.Errorf("replace: %d %q", n, out)
	}
}

func TestSaveMemory(t *testing.T) {
	s, id, mem := newTestStore(t)
	put(t, filepath.Join(mem, "no-auto-commits.md"), sample)
	put(t, filepath.Join(mem, IndexFile), "- [No auto commits](no-auto-commits.md) — old hook\n")
	m, err := s.Memory(id, "no-auto-commits.md")
	if err != nil {
		t.Fatal(err)
	}
	if m.Index == nil || m.Index.Hook != "old hook" {
		t.Fatalf("index: %+v", m.Index)
	}

	// Saving what was read changes nothing, not even modified.
	if _, err := s.SaveMemory(id, m.File, MemoryEdit{Description: m.Description, Type: m.Type, Body: m.Body}, m.Version, false); err != nil {
		t.Fatal(err)
	}
	if got := read(t, m.Path); got != sample {
		t.Errorf("a no-op save changed the file:\n%s", got)
	}

	saved, err := s.SaveMemory(id, m.File, MemoryEdit{
		Description: "Only commit when the user asks",
		Type:        "feedback",
		Body:        "New body.",
		Index:       &IndexEdit{Title: "No auto commits", Hook: "new hook"},
	}, m.Version, false)
	if err != nil {
		t.Fatal(err)
	}
	want := strings.NewReplacer(
		"description: Only commit when asked", "description: Only commit when the user asks",
		"  modified: 2026-09-08T20:33:41.165Z", "  modified: "+stamp,
	).Replace(sample)
	want = want[:strings.Index(want, "Body line.")] + "New body.\n"
	if got := read(t, m.Path); got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
	if got := read(t, filepath.Join(mem, IndexFile)); got != "- [No auto commits](no-auto-commits.md) — new hook\n" {
		t.Errorf("index: %q", got)
	}
	if saved.Version == m.Version || saved.Index.Hook != "new hook" {
		t.Errorf("saved: %+v", saved)
	}

	// A save based on the old version conflicts, unless forced.
	if _, err := s.SaveMemory(id, m.File, MemoryEdit{Body: "x"}, m.Version, false); !errors.Is(err, ErrConflict) {
		t.Errorf("want conflict, got %v", err)
	}
	if _, err := s.SaveMemory(id, m.File, MemoryEdit{Body: "x", Type: "feedback", Description: saved.Description}, m.Version, true); err != nil {
		t.Errorf("forced: %v", err)
	}
	// Deleted meanwhile: a conflict too.
	os.Remove(m.Path)
	if _, err := s.SaveMemory(id, m.File, MemoryEdit{Body: "x"}, saved.Version, false); !errors.Is(err, ErrConflict) {
		t.Errorf("deleted: %v", err)
	}
}

func TestSaveNormalizesInvalidFrontmatter(t *testing.T) {
	s, id, mem := newTestStore(t)
	put(t, filepath.Join(mem, "r.md"), "---\nname: r\ndescription: As of 2026-10-14: built\nmetadata:\n  type: project\n---\n\nbody\n")
	m, _ := s.Memory(id, "r.md")
	if m.Invalid == "" || m.Description != "As of 2026-10-14: built" {
		t.Fatalf("read: %+v", m)
	}
	m2, err := s.SaveMemory(id, "r.md", MemoryEdit{Description: m.Description, Type: m.Type, Body: "body changed"}, m.Version, false)
	if err != nil {
		t.Fatal(err)
	}
	if m2.Invalid != "" || m2.Description != "As of 2026-10-14: built" {
		t.Errorf("after save: %+v\n%s", m2, read(t, m.Path))
	}
}

func TestCreateMemory(t *testing.T) {
	s, id, mem := newTestStore(t)
	put(t, filepath.Join(mem, IndexFile), "- [A](a.md): first\n")
	m, err := s.CreateMemory(id, NewMemory{Name: "prefers-tabs", Description: "Uses tabs: always", Type: "user", Body: "Tabs."})
	if err != nil {
		t.Fatal(err)
	}
	want := "---\nname: prefers-tabs\ndescription: \"Uses tabs: always\"\nmetadata:\n  type: user\n  modified: " + stamp + "\n---\n\nTabs.\n"
	if got := read(t, m.Path); got != want {
		t.Errorf("got\n%q\nwant\n%q", got, want)
	}
	if got := read(t, filepath.Join(mem, IndexFile)); got != "- [A](a.md): first\n- [Prefers tabs](prefers-tabs.md): Uses tabs: always\n" {
		t.Errorf("index: %q", got)
	}
	if _, err := s.CreateMemory(id, NewMemory{Name: "prefers-tabs"}); !errors.Is(err, ErrExists) {
		t.Errorf("want exists, got %v", err)
	}
	for _, bad := range []string{"", "../x", "a/b", ".hidden", "MEMORY", "x.md", "has space"} {
		if _, err := s.CreateMemory(id, NewMemory{Name: bad}); err == nil {
			t.Errorf("name %q was accepted", bad)
		}
	}
	// A project without a memory directory gets one.
	os.MkdirAll(filepath.Join(s.ProjectsDir(), "-tmp-empty"), 0o755)
	if _, err := s.CreateMemory("-tmp-empty", NewMemory{Name: "first", Description: "d"}); err != nil {
		t.Errorf("new dir: %v", err)
	}
}

func TestRenameMemory(t *testing.T) {
	s, id, mem := newTestStore(t)
	put(t, filepath.Join(mem, "old.md"), "---\nname: old\ndescription: d\nmetadata:\n  type: user\n---\n\nSelf [[old]].\n")
	put(t, filepath.Join(mem, "other.md"), "---\nname: other\ndescription: d\nmetadata:\n  type: user\n  modified: 2020-01-01T00:00:00.000Z\n---\n\nSee [[old]] and [[old|alias]] and [[older]].\n")
	put(t, filepath.Join(mem, IndexFile), "- [Old](old.md) — hook\n- [Other](other.md) — o\n")
	res, err := s.RenameMemory(id, "old.md", "new-name")
	if err != nil {
		t.Fatal(err)
	}
	if res.LinksUpdated != 2 || res.Memory.File != "new-name.md" || res.Memory.Name != "new-name" {
		t.Errorf("result: %+v", res)
	}
	if _, err := os.Stat(filepath.Join(mem, "old.md")); !os.IsNotExist(err) {
		t.Error("old file still exists")
	}
	if got := read(t, filepath.Join(mem, "other.md")); !strings.Contains(got, "See [[new-name]] and [[new-name|alias]] and [[older]].") || !strings.Contains(got, "modified: 2020-01-01") {
		t.Errorf("links: %s", got)
	}
	if got := read(t, filepath.Join(mem, IndexFile)); got != "- [Old](new-name.md) — hook\n- [Other](other.md) — o\n" {
		t.Errorf("index: %q", got)
	}
	if got := read(t, filepath.Join(mem, "new-name.md")); !strings.Contains(got, "name: new-name\n") || !strings.Contains(got, "Self [[new-name]].") {
		t.Errorf("renamed: %s", got)
	}
	if _, err := s.RenameMemory(id, "new-name.md", "other"); !errors.Is(err, ErrExists) {
		t.Errorf("want exists, got %v", err)
	}
}

func TestDeleteMemory(t *testing.T) {
	s, id, mem := newTestStore(t)
	put(t, filepath.Join(mem, "a.md"), "---\nname: a\n---\n")
	put(t, filepath.Join(mem, IndexFile), "- [A](a.md) — x\n- [B](b.md) — y\n")
	if err := s.DeleteMemory(id, "a.md"); err == nil {
		t.Error("deleting without a trash should fail")
	}
	var trashed []string
	s.Trash = func(p string) error { trashed = append(trashed, p); return os.Remove(p) }
	if err := s.DeleteMemory(id, "a.md"); err != nil {
		t.Fatal(err)
	}
	if len(trashed) != 1 || filepath.Base(trashed[0]) != "a.md" {
		t.Errorf("trashed: %v", trashed)
	}
	if got := read(t, filepath.Join(mem, IndexFile)); got != "- [B](b.md) — y\n" {
		t.Errorf("index: %q", got)
	}
	if err := s.DeleteMemory(id, "../../x.md"); err == nil {
		t.Error("a path outside the directory was accepted")
	}
}

func TestDeleteAllMemories(t *testing.T) {
	s, id, mem := newTestStore(t)
	put(t, filepath.Join(mem, "a.md"), "---\nname: a\n---\n")
	put(t, filepath.Join(mem, "b.md"), "not even frontmatter\n")
	put(t, filepath.Join(mem, IndexFile), "- [A](a.md) — x\n")
	put(t, filepath.Join(mem, "notes.txt"), "keep me\n")
	put(t, filepath.Join(mem, "sub", "c.md"), "keep me too\n")
	if _, err := s.DeleteAllMemories(id); err == nil {
		t.Error("deleting without a trash should fail")
	}
	var trashed []string
	s.Trash = func(p string) error { trashed = append(trashed, filepath.Base(p)); return os.Remove(p) }
	n, err := s.DeleteAllMemories(id)
	if err != nil || n != 2 {
		t.Fatalf("DeleteAllMemories = %d, %v; want 2", n, err)
	}
	if !slices.Equal(trashed, []string{"a.md", "b.md", IndexFile}) {
		t.Errorf("trashed: %v", trashed)
	}
	left, _ := os.ReadDir(mem)
	var names []string
	for _, e := range left {
		names = append(names, e.Name())
	}
	if !slices.Equal(names, []string{"notes.txt", "sub"}) {
		t.Errorf("left: %v", names)
	}
	d, _ := s.Detail(id)
	if d.Project.MemoryCount != 0 || d.Project.HasIndex {
		t.Errorf("after: %d memories, index %v", d.Project.MemoryCount, d.Project.HasIndex)
	}
}

func TestTransferMemory(t *testing.T) {
	s, id, mem := newTestStore(t)
	put(t, filepath.Join(mem, "a.md"), "---\nname: a\ndescription: d\n---\nbody\n")
	put(t, filepath.Join(mem, IndexFile), "- [Alpha](a.md): hook a\n")
	other := "-tmp-other"
	os.MkdirAll(filepath.Join(s.ProjectsDir(), other), 0o755)
	if _, err := s.TransferMemory(id, "a.md", other, false); err != nil {
		t.Fatal(err)
	}
	otherMem := filepath.Join(s.ProjectsDir(), other, "memory")
	if read(t, filepath.Join(otherMem, "a.md")) != read(t, filepath.Join(mem, "a.md")) {
		t.Error("copy differs")
	}
	if got := read(t, filepath.Join(otherMem, IndexFile)); got != "- [Alpha](a.md) — hook a\n" {
		t.Errorf("index: %q", got)
	}
	if _, err := s.TransferMemory(id, "a.md", other, true); !errors.Is(err, ErrExists) {
		t.Errorf("want exists, got %v", err)
	}
	os.Remove(filepath.Join(otherMem, "a.md"))
	if _, err := s.TransferMemory(id, "a.md", other, true); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(mem, "a.md")); !os.IsNotExist(err) {
		t.Error("move left the source")
	}
	if got := read(t, filepath.Join(mem, IndexFile)); got != "" {
		t.Errorf("source index: %q", got)
	}
}

func TestIssuesAndFixes(t *testing.T) {
	s, id, mem := newTestStore(t)
	put(t, filepath.Join(mem, "good.md"), "---\nname: good\ndescription: d\nmetadata:\n  type: user\n---\nSee [[missing-one]] and [[bare]].\n")
	put(t, filepath.Join(mem, "unindexed.md"), "---\nname: unindexed\ndescription: hook from description\nmetadata:\n  type: project\n---\nb\n")
	put(t, filepath.Join(mem, "bare.md"), "# Just text\n\nNo frontmatter.\n")
	put(t, filepath.Join(mem, "invalid.md"), "---\nname: invalid\ndescription: as of x: y\nmetadata:\n  type: weird\n---\nb\n")
	put(t, filepath.Join(mem, "mismatch.md"), "---\nname: right-name\ndescription: d\nmetadata:\n  type: user\n---\nb\n")
	put(t, filepath.Join(mem, IndexFile), "- [Good](good.md) — g\n- [Gone](gone.md) — g\n- [Good again](good.md) — g\n- [Bare](bare.md) — b\n- [Invalid](invalid.md) — i\n- [M](mismatch.md) — m\n")
	d, err := s.Detail(id)
	if err != nil {
		t.Fatal(err)
	}
	kinds := map[IssueKind][]string{}
	for _, is := range d.Issues {
		kinds[is.Kind] = append(kinds[is.Kind], is.File)
	}
	for kind, file := range map[IssueKind]string{
		IssueMissingFile: "gone.md", IssueDuplicateEntry: "good.md", IssueNotIndexed: "unindexed.md",
		IssueBadFrontmatter: "bare.md", IssueUnknownType: "invalid.md", IssueNameMismatch: "mismatch.md",
	} {
		if !slices.Contains(kinds[kind], file) {
			t.Errorf("no %s for %s: %v", kind, file, kinds)
		}
	}
	if !slices.Contains(kinds[IssueBadFrontmatter], "invalid.md") {
		t.Errorf("invalid YAML not reported: %v", kinds)
	}
	if !slices.Equal(d.Unresolved, []string{"missing-one"}) {
		t.Errorf("unresolved: %v", d.Unresolved)
	}
	// Add All to Index fixes only the memories missing from the index.
	if n, err := s.FixAll(id, IssueNotIndexed); err != nil || n != 1 {
		t.Fatalf("FixAll(not-indexed) = %d, %v; want 1", n, err)
	}
	d, _ = s.Detail(id)
	for _, is := range d.Issues {
		if is.Kind == IssueNotIndexed {
			t.Errorf("left unindexed: %+v", is)
		}
	}
	if !slices.ContainsFunc(d.Issues, func(is Issue) bool { return is.Kind == IssueMissingFile }) {
		t.Errorf("FixAll(not-indexed) fixed other kinds too: %+v", d.Issues)
	}
	if n, err := s.FixAll(id, ""); err != nil || n == 0 {
		t.Fatalf("FixAll = %d, %v", n, err)
	}
	d, _ = s.Detail(id)
	for _, is := range d.Issues {
		if is.Fixable {
			t.Errorf("left fixable: %+v", is)
		}
	}
	idx := read(t, filepath.Join(mem, IndexFile))
	if strings.Contains(idx, "gone.md") || strings.Count(idx, "(good.md)") != 1 || !strings.Contains(idx, "- [Unindexed](unindexed.md) — hook from description") {
		t.Errorf("index after fixes:\n%s", idx)
	}
	if !strings.Contains(idx, "(right-name.md)") {
		t.Errorf("mismatch not renamed:\n%s", idx)
	}
	if got := read(t, filepath.Join(mem, "invalid.md")); !strings.Contains(got, "description: \"as of x: y\"") {
		t.Errorf("invalid not quoted:\n%s", got)
	}
	if got := read(t, filepath.Join(mem, "bare.md")); !strings.HasPrefix(got, "---\nname: bare\n---\n") || !strings.Contains(got, "# Just text") {
		t.Errorf("bare: %q", got)
	}
}

// Removing a duplicate line renumbers the next duplicate to the same line;
// Fix All must still fix it.
func TestFixAllAfterLinesMove(t *testing.T) {
	s, id, mem := newTestStore(t)
	put(t, filepath.Join(mem, "x.md"), "---\nname: x\ndescription: d\nmetadata:\n  type: user\n---\nb\n")
	put(t, filepath.Join(mem, IndexFile), "- [A](x.md) — a\n- [B](x.md) — b\n- [C](x.md) — c\n")
	n, err := s.FixAll(id, IssueDuplicateEntry)
	if err != nil || n != 2 {
		t.Fatalf("FixAll = %d, %v; want 2", n, err)
	}
	if got := read(t, filepath.Join(mem, IndexFile)); got != "- [A](x.md) — a\n" {
		t.Errorf("index after fixes: %q", got)
	}
}

// A project whose MEMORY.md is empty, or only blank lines, has no index;
// the sidebar lists it with the projects without memories.
func TestHasIndexNeedsText(t *testing.T) {
	s, id, mem := newTestStore(t)
	for raw, want := range map[string]bool{"": false, "\n \n": false, "- [A](a.md) — a\n": true} {
		put(t, filepath.Join(mem, IndexFile), raw)
		d, err := s.Detail(id)
		if err != nil {
			t.Fatal(err)
		}
		if d.Project.HasIndex != want {
			t.Errorf("MEMORY.md %q: HasIndex = %v, want %v", raw, d.Project.HasIndex, want)
		}
	}
}

func TestSaveIndexConflict(t *testing.T) {
	s, id, mem := newTestStore(t)
	put(t, filepath.Join(mem, IndexFile), "- [A](a.md)\n")
	ix, _ := s.Index(id)
	put(t, filepath.Join(mem, IndexFile), "- [A](a.md)\n- [B](b.md)\n") // Claude wrote meanwhile
	if _, err := s.SaveIndex(id, "mine", ix.Version, false); !errors.Is(err, ErrConflict) {
		t.Errorf("want conflict, got %v", err)
	}
	got, err := s.SaveIndex(id, "mine", ix.Version, true)
	if err != nil || got.Raw != "mine\n" {
		t.Errorf("forced: %+v %v", got, err)
	}
}

func TestSlugAndPaths(t *testing.T) {
	if got := Slug("/Users/me/.config/git"); got != "-Users-me--config-git" {
		t.Errorf("slug: %s", got)
	}
	if got := Slug("/a/b c_d.e"); got != "-a-b-c-d-e" {
		t.Errorf("slug: %s", got)
	}
	root := t.TempDir()
	root, _ = filepath.EvalSymlinks(root)
	real := filepath.Join(root, "my-app.v2", "sub-dir")
	os.MkdirAll(real, 0o755)
	if got := pathFromDisk(Slug(real)); got != real {
		t.Errorf("disk: %q want %q", got, real)
	}
	if got := guessPath(Slug(filepath.Join(root, "gone-project"))); got != filepath.Join(root, "gone-project") {
		t.Errorf("guess: %q", got)
	}

	// Sessions name the directory, also from a subdirectory of it.
	s, _, _ := newTestStore(t)
	id := Slug(real)
	dir := filepath.Join(s.ProjectsDir(), id)
	put(t, filepath.Join(dir, "s.jsonl"), "{\"type\":\"summary\"}\n{\"cwd\":\""+filepath.Join(real, "deeper")+"\",\"x\":1}\n")
	if got := pathFromSessions(dir, id); got != real {
		t.Errorf("sessions: %q", got)
	}
	p, err := s.Project(id)
	if err != nil || p.Path != real || !p.PathKnown || p.Sessions != 1 || p.Name != "sub-dir" {
		t.Errorf("project: %+v %v", p, err)
	}
	for _, bad := range []string{"..", ".", "a/b", "nope"} {
		if _, err := s.Project(bad); err == nil {
			t.Errorf("project %q accepted", bad)
		}
	}
}

func TestSearch(t *testing.T) {
	s, id, mem := newTestStore(t)
	put(t, filepath.Join(mem, "tabs.md"), "---\nname: tabs\ndescription: Indentation preference\nmetadata:\n  type: user\n---\nThe user wants tabs in Go files.\n")
	put(t, filepath.Join(mem, "other.md"), "---\nname: other\ndescription: Unrelated\n---\nNothing about indentation here except the word Go.\n")
	put(t, filepath.Join(mem, IndexFile), "- [Tabs please](tabs.md) — tabs\n")
	hits, err := s.Search("indentation go", "", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 2 || hits[0].File != "tabs.md" || hits[0].ProjectID != id || hits[0].Title != "Tabs please" {
		t.Errorf("hits: %+v", hits)
	}
	if hits, _ := s.Search("tabs absent-word", id, 0); len(hits) != 0 {
		t.Errorf("all terms must match: %+v", hits)
	}
	if h, _ := s.Search("wants", id, 0); len(h) != 1 || !strings.Contains(h[0].Snippet, "wants tabs") {
		t.Errorf("snippet: %+v", h)
	}
}

func TestInstructions(t *testing.T) {
	s, _, _ := newTestStore(t)
	root, _ := filepath.EvalSymlinks(t.TempDir())
	id := Slug(root)
	os.MkdirAll(filepath.Join(s.ProjectsDir(), id), 0o755)
	put(t, filepath.Join(root, "CLAUDE.local.md"), "local")
	put(t, filepath.Join(root, ".claude", "rules", "go", "style.md"), "rule")
	put(t, filepath.Join(s.ConfigDir, "CLAUDE.md"), "user")
	files, err := s.Instructions(id)
	if err != nil {
		t.Fatal(err)
	}
	var labels []string
	for _, f := range files {
		labels = append(labels, string(f.Scope)+":"+f.Label)
	}
	want := []string{"project:CLAUDE.md", "local:CLAUDE.local.md", "project-rules:.claude/rules/go/style.md", "user:CLAUDE.md"}
	if !slices.Equal(labels, want) {
		t.Errorf("labels: %q", labels)
	}
	tf, err := s.ReadInstruction(id, filepath.Join(root, "CLAUDE.md"))
	if err != nil || tf.Exists {
		t.Fatalf("missing CLAUDE.md: %+v %v", tf, err)
	}
	if _, err := s.SaveInstruction(id, filepath.Join(root, "CLAUDE.md"), "# Project\n", tf.Version, false); err != nil {
		t.Fatal(err)
	}
	if read(t, filepath.Join(root, "CLAUDE.md")) != "# Project\n" {
		t.Error("not written")
	}
	if _, err := s.SaveInstruction(id, filepath.Join(root, "CLAUDE.md"), "x", tf.Version, false); !errors.Is(err, ErrConflict) {
		t.Errorf("want conflict, got %v", err)
	}
	if _, err := s.ReadInstruction(id, "/etc/passwd"); err == nil {
		t.Error("read an arbitrary file")
	}
	if _, err := s.SaveInstruction(id, filepath.Join(root, "evil.md"), "x", "", true); err == nil {
		t.Error("wrote an arbitrary file")
	}
}

// A rules file deleted on disk while it was open can be saved again, but
// only inside a rules folder and not through a symbolic link.
func TestInstructionsMissingRule(t *testing.T) {
	s, _, _ := newTestStore(t)
	root, _ := filepath.EvalSymlinks(t.TempDir())
	id := Slug(root)
	os.MkdirAll(filepath.Join(s.ProjectsDir(), id), 0o755)
	rule := filepath.Join(root, ".claude", "rules", "go", "style.md")
	put(t, rule, "rule")
	tf, err := s.ReadInstruction(id, rule)
	if err != nil {
		t.Fatal(err)
	}
	os.RemoveAll(filepath.Join(root, ".claude", "rules"))

	if _, err := s.SaveInstruction(id, rule, "edited", tf.Version, false); !errors.Is(err, ErrConflict) {
		t.Errorf("save over a deleted rule: want conflict, got %v", err)
	}
	if _, err := s.SaveInstruction(id, rule, "edited", tf.Version, true); err != nil {
		t.Fatal(err)
	}
	if read(t, rule) != "edited" {
		t.Error("rule not written again")
	}
	userRule := filepath.Join(s.ConfigDir, "rules", "gone.md")
	if f, err := s.instruction(id, userRule); err != nil || f.Scope != ScopeUserRules || f.Label != "rules/gone.md" || f.Exists {
		t.Errorf("missing user rule: %+v %v", f, err)
	}

	outside := t.TempDir()
	os.Symlink(outside, filepath.Join(root, ".claude", "rules", "link"))
	for _, p := range []string{
		filepath.Join(root, ".claude", "rules", "link", "x.md"),
		filepath.Join(root, ".claude", "rules", "x.txt"),
		filepath.Join(root, ".claude", "rules"),
		filepath.Join(root, ".claude", "rules", "..", "x.md"),
		filepath.Join(root, ".claude", "x.md"),
		filepath.Join(root, ".claude", "rules-x", "x.md"),
	} {
		if _, err := s.SaveInstruction(id, p, "x", "", true); err == nil {
			t.Errorf("wrote %s", p)
		}
	}
	if entries, _ := os.ReadDir(outside); len(entries) > 0 {
		t.Error("wrote through the link")
	}
}

func TestCustomDirectory(t *testing.T) {
	s, _, _ := newTestStore(t)
	custom := t.TempDir()
	put(t, filepath.Join(s.ConfigDir, "settings.json"), "{\"autoMemoryDirectory\": \""+custom+"\"}")
	put(t, filepath.Join(custom, "x.md"), "---\nname: x\n---\n")
	ps, _ := s.Projects()
	found := false
	for _, p := range ps {
		if p.ID == CustomProjectID && p.Custom && p.MemoryCount == 1 {
			found = true
		}
	}
	if !found {
		t.Errorf("custom directory missing: %+v", ps)
	}
}
