package memstore

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// writeFile replaces path atomically: readers see the old content or the
// new, never a part. The file keeps its permissions.
func writeFile(path string, content []byte) error {
	mode := fs.FileMode(0o644)
	if st, err := os.Stat(path); err == nil {
		mode = st.Mode().Perm()
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(content); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Chmod(mode); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

// timestamp is metadata.modified as Claude Code writes it.
func (s *Store) timestamp() string {
	return s.Now().UTC().Format("2006-01-02T15:04:05.000Z")
}

var nameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)

// CheckName checks a memory name, which is also its file's name.
func CheckName(name string) error {
	switch {
	case name == "":
		return errors.New("a memory needs a name")
	case len(name) > 120:
		return errors.New("the name is longer than 120 characters")
	case strings.EqualFold(name, "MEMORY"):
		return errors.New("MEMORY is the index's name")
	case strings.HasSuffix(name, ".md"):
		return errors.New("leave .md out of the name")
	case !nameRe.MatchString(name):
		return errors.New("use letters, digits, dots, - and _ in names, as in no-auto-commits")
	}
	return nil
}

// IndexEdit is a memory's line in MEMORY.md.
type IndexEdit struct {
	Title string `json:"title"`
	Hook  string `json:"hook"`
}

// MemoryEdit is what the app changes in a memory.
type MemoryEdit struct {
	Description string `json:"description"`
	Type        string `json:"type"`
	Body        string `json:"body"`
	// Index, when set, sets the memory's line in MEMORY.md, adding one if
	// it has none.
	Index *IndexEdit `json:"index"`
}

func normalizeBody(b string) string {
	b = strings.ReplaceAll(b, "\r\n", "\n")
	b = strings.TrimLeft(b, "\n")
	if b != "" && !strings.HasSuffix(b, "\n") {
		b += "\n"
	}
	return b
}

// SaveMemory writes a memory. It fails with ErrConflict when the file is no
// longer at baseVersion, unless force is set. Only the lines of the fields
// that changed are rewritten; metadata.modified is set to now.
func (s *Store) SaveMemory(id, file string, edit MemoryEdit, baseVersion string, force bool) (Memory, error) {
	dir, err := s.memoryDir(id)
	if err != nil {
		return Memory{}, err
	}
	if err := checkFile(file); err != nil {
		return Memory{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	path := filepath.Join(dir, file)
	cur, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) && !force {
			return Memory{}, fmt.Errorf("%w (it was deleted)", ErrConflict)
		}
		if !errors.Is(err, fs.ErrNotExist) {
			return Memory{}, err
		}
	}
	if !force && version(cur) != baseVersion {
		return Memory{}, ErrConflict
	}
	doc := parseDocument(string(cur))
	f := doc.fields()
	changed := false
	if f.invalid != "" {
		doc.normalize()
		changed = true
	}
	if !doc.hasFM || f.name == "" {
		doc.setTop("name", strings.TrimSuffix(file, ".md"))
		changed = true
	}
	if d := oneLine(edit.Description); d != f.description {
		doc.setTop("description", d)
		changed = true
	}
	if edit.Type != "" && edit.Type != f.typ {
		doc.setMeta("type", edit.Type)
		changed = true
	}
	if body := normalizeBody(edit.Body); body != doc.body {
		doc.body = body
		changed = true
	}
	if changed {
		doc.setMeta("modified", s.timestamp())
		if err := writeFile(path, []byte(doc.render())); err != nil {
			return Memory{}, err
		}
	}
	if edit.Index != nil {
		if err := s.updateIndex(dir, func(raw string) string {
			return indexUpsert(raw, file, edit.Index.Title, edit.Index.Hook)
		}); err != nil {
			return Memory{}, err
		}
	}
	return s.memoryLocked(dir, file)
}

func (s *Store) memoryLocked(dir, file string) (Memory, error) {
	m, err := readMemory(dir, file)
	if err != nil {
		return Memory{}, err
	}
	for _, e := range readIndex(dir).Entries {
		if e.File == file {
			m.Index = &e
			break
		}
	}
	return m, nil
}

// updateIndex rewrites MEMORY.md with fn, reading it just before so that
// lines Claude added meanwhile are kept.
func (s *Store) updateIndex(dir string, fn func(string) string) error {
	path := filepath.Join(dir, IndexFile)
	cur, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	next := fn(string(cur))
	if next == string(cur) {
		return nil
	}
	return writeFile(path, []byte(next))
}

// NewMemory is a memory to create.
type NewMemory struct {
	Name        string    `json:"name"`
	Description string    `json:"description"`
	Type        string    `json:"type"`
	Body        string    `json:"body"`
	Index       IndexEdit `json:"index"`
}

// CreateMemory writes a new memory and adds it to MEMORY.md.
func (s *Store) CreateMemory(id string, n NewMemory) (Memory, error) {
	dir, err := s.memoryDir(id)
	if err != nil {
		return Memory{}, err
	}
	if err := CheckName(n.Name); err != nil {
		return Memory{}, err
	}
	file := n.Name + ".md"
	s.mu.Lock()
	defer s.mu.Unlock()
	path := filepath.Join(dir, file)
	if _, err := os.Stat(path); err == nil {
		return Memory{}, ErrExists
	}
	doc := document{body: normalizeBody(n.Body)}
	doc.setTop("name", n.Name)
	doc.setTop("description", oneLine(n.Description))
	typ := n.Type
	if typ == "" {
		typ = "project"
	}
	doc.setMeta("type", typ)
	doc.setMeta("modified", s.timestamp())
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return Memory{}, err
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		if errors.Is(err, fs.ErrExist) {
			return Memory{}, ErrExists
		}
		return Memory{}, err
	}
	if _, err := f.WriteString(doc.render()); err != nil {
		f.Close()
		os.Remove(path)
		return Memory{}, err
	}
	if err := f.Close(); err != nil {
		return Memory{}, err
	}
	title, hook := n.Index.Title, n.Index.Hook
	if strings.TrimSpace(title) == "" {
		title = TitleFromName(n.Name)
	}
	if strings.TrimSpace(hook) == "" {
		hook = n.Description
	}
	if err := s.updateIndex(dir, func(raw string) string { return indexUpsert(raw, file, title, hook) }); err != nil {
		return Memory{}, err
	}
	return s.memoryLocked(dir, file)
}

// TitleFromName makes an index title of a name: "no-auto-commits" is
// "No auto commits".
func TitleFromName(name string) string {
	t := strings.TrimSpace(strings.NewReplacer("-", " ", "_", " ").Replace(name))
	if t == "" {
		return name
	}
	r := []rune(t)
	r[0] = unicode.ToUpper(r[0])
	return string(r)
}

// RenameResult tells what a rename changed.
type RenameResult struct {
	Memory Memory `json:"memory"`
	// LinksUpdated counts the memories whose [[links]] now use the new name.
	LinksUpdated int `json:"linksUpdated"`
}

// RenameMemory gives a memory a new name: it renames the file, sets the
// frontmatter's name, and updates MEMORY.md and the [[links]] to it.
func (s *Store) RenameMemory(id, file, newName string) (RenameResult, error) {
	dir, err := s.memoryDir(id)
	if err != nil {
		return RenameResult{}, err
	}
	if err := checkFile(file); err != nil {
		return RenameResult{}, err
	}
	if err := CheckName(newName); err != nil {
		return RenameResult{}, err
	}
	newFile := newName + ".md"
	s.mu.Lock()
	defer s.mu.Unlock()
	oldPath, newPath := filepath.Join(dir, file), filepath.Join(dir, newFile)
	cur, err := os.ReadFile(oldPath)
	if err != nil {
		return RenameResult{}, err
	}
	if newFile != file {
		if _, err := os.Stat(newPath); err == nil && !strings.EqualFold(newFile, file) {
			return RenameResult{}, ErrExists
		}
	}
	doc := parseDocument(string(cur))
	oldName := doc.fields().name
	if oldName == "" {
		oldName = strings.TrimSuffix(file, ".md")
	}
	if newFile != file {
		if err := os.Rename(oldPath, newPath); err != nil {
			return RenameResult{}, err
		}
	}
	if oldName != newName {
		doc.setTop("name", newName)
		doc.setMeta("modified", s.timestamp())
		if err := writeFile(newPath, []byte(doc.render())); err != nil {
			return RenameResult{}, err
		}
	}
	if newFile != file {
		if err := s.updateIndex(dir, func(raw string) string { return indexRetarget(raw, file, newFile) }); err != nil {
			return RenameResult{}, err
		}
	}
	res := RenameResult{}
	if oldName != newName {
		entries, _ := os.ReadDir(dir)
		for _, e := range entries {
			if e.IsDir() || checkFile(e.Name()) != nil {
				continue
			}
			p := filepath.Join(dir, e.Name())
			b, err := os.ReadFile(p)
			if err != nil {
				continue
			}
			d := parseDocument(string(b))
			body, n := replaceLinks(d.body, oldName, newName)
			if n == 0 {
				continue
			}
			d.body = body
			if err := writeFile(p, []byte(d.render())); err != nil {
				return res, err
			}
			res.LinksUpdated++
		}
	}
	res.Memory, err = s.memoryLocked(dir, newFile)
	return res, err
}

// DeleteMemory moves a memory to the trash and drops its MEMORY.md line.
func (s *Store) DeleteMemory(id, file string) error {
	dir, err := s.memoryDir(id)
	if err != nil {
		return err
	}
	if err := checkFile(file); err != nil {
		return err
	}
	if s.Trash == nil {
		return errors.New("no trash to delete to")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	path := filepath.Join(dir, file)
	if _, err := os.Stat(path); err != nil {
		return err
	}
	if err := s.Trash(path); err != nil {
		return err
	}
	return s.updateIndex(dir, func(raw string) string { return indexRemove(raw, file) })
}

// DeleteAllMemories moves every memory of a project to the trash, and
// MEMORY.md after them, and returns how many memories went. Other files in
// the directory stay.
func (s *Store) DeleteAllMemories(id string) (int, error) {
	dir, err := s.memoryDir(id)
	if err != nil {
		return 0, err
	}
	if s.Trash == nil {
		return 0, errors.New("no trash to delete to")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	entries, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	n := 0
	for _, e := range entries {
		if e.IsDir() || checkFile(e.Name()) != nil {
			continue
		}
		if err := s.Trash(filepath.Join(dir, e.Name())); err != nil {
			return n, err
		}
		n++
	}
	index := filepath.Join(dir, IndexFile)
	if _, err := os.Stat(index); err == nil {
		if err := s.Trash(index); err != nil {
			return n, err
		}
	}
	return n, nil
}

// TransferMemory copies a memory to another project, or moves it when move
// is set, along with its MEMORY.md line.
func (s *Store) TransferMemory(id, file, toID string, move bool) (Memory, error) {
	dir, err := s.memoryDir(id)
	if err != nil {
		return Memory{}, err
	}
	toDir, err := s.memoryDir(toID)
	if err != nil {
		return Memory{}, err
	}
	if err := checkFile(file); err != nil {
		return Memory{}, err
	}
	if dir == toDir {
		return Memory{}, errors.New("the memory is already in that project")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	src := filepath.Join(dir, file)
	b, err := os.ReadFile(src)
	if err != nil {
		return Memory{}, err
	}
	if err := os.MkdirAll(toDir, 0o755); err != nil {
		return Memory{}, err
	}
	dst := filepath.Join(toDir, file)
	f, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		if errors.Is(err, fs.ErrExist) {
			return Memory{}, fmt.Errorf("%w in that project", ErrExists)
		}
		return Memory{}, err
	}
	if _, err := f.Write(b); err != nil {
		f.Close()
		os.Remove(dst)
		return Memory{}, err
	}
	if err := f.Close(); err != nil {
		return Memory{}, err
	}
	title, hook := TitleFromName(strings.TrimSuffix(file, ".md")), ""
	f2 := parseDocument(string(b)).fields()
	hook = f2.description
	for _, e := range readIndex(dir).Entries {
		if e.File == file {
			title, hook = e.Title, e.Hook
			break
		}
	}
	if err := s.updateIndex(toDir, func(raw string) string { return indexUpsert(raw, file, title, hook) }); err != nil {
		return Memory{}, err
	}
	if move {
		if err := os.Remove(src); err != nil {
			return Memory{}, err
		}
		if err := s.updateIndex(dir, func(raw string) string { return indexRemove(raw, file) }); err != nil {
			return Memory{}, err
		}
	}
	return s.memoryLocked(toDir, file)
}

// SaveIndex writes MEMORY.md, failing with ErrConflict when it is no longer
// at baseVersion, unless force is set.
func (s *Store) SaveIndex(id, raw, baseVersion string, force bool) (Index, error) {
	dir, err := s.memoryDir(id)
	if err != nil {
		return Index{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if cur := readIndex(dir); !force && cur.Version != baseVersion {
		return Index{}, ErrConflict
	}
	raw = strings.ReplaceAll(raw, "\r\n", "\n")
	if raw != "" && !strings.HasSuffix(raw, "\n") {
		raw += "\n"
	}
	if err := writeFile(filepath.Join(dir, IndexFile), []byte(raw)); err != nil {
		return Index{}, err
	}
	return readIndex(dir), nil
}

// FixAll repairs every fixable issue of a project, or with kind set only
// the issues of that kind, and returns how many. It rescans after each fix,
// since one fix can settle or move others, and tries each issue once.
func (s *Store) FixAll(id string, kind IssueKind) (int, error) {
	fixed := 0
	// Fixes that settled nothing, so they are not tried again. A fix that
	// settles its issue can move the others: removing a line of MEMORY.md
	// renumbers the lines after it.
	tried := map[string]bool{}
	last, lastLeft := "", 0
	for range 500 {
		d, err := s.Detail(id)
		if err != nil {
			return fixed, err
		}
		var left []*Issue
		for i, is := range d.Issues {
			if is.Fixable && (kind == "" || is.Kind == kind) {
				left = append(left, &d.Issues[i])
			}
		}
		if last != "" && len(left) >= lastLeft {
			tried[last] = true
		}
		var next *Issue
		for _, is := range left {
			if !tried[issueKey(*is)] {
				next = is
				break
			}
		}
		if next == nil {
			return fixed, nil
		}
		if err := s.FixIssue(id, *next); err != nil {
			return fixed, fmt.Errorf("%s: %w", next.Message, err)
		}
		fixed++
		last, lastLeft = issueKey(*next), len(left)
	}
	return fixed, nil
}

func issueKey(is Issue) string {
	return string(is.Kind) + "\x00" + is.File + "\x00" + strconv.Itoa(is.Line)
}

// FixIssue repairs an issue that Check found fixable.
func (s *Store) FixIssue(id string, is Issue) error {
	dir, err := s.memoryDir(id)
	if err != nil {
		return err
	}
	switch is.Kind {
	case IssueMissingFile, IssueDuplicateEntry:
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.updateIndex(dir, func(raw string) string { return dropLine(raw, is.Line, is.File) })
	case IssueNotIndexed:
		if err := checkFile(is.File); err != nil {
			return err
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		m, err := readMemory(dir, is.File)
		if err != nil {
			return err
		}
		name := m.Name
		if name == "" {
			name = strings.TrimSuffix(m.File, ".md")
		}
		hook := m.Description
		if hook == "" {
			hook = firstLine(m.Body)
		}
		return s.updateIndex(dir, func(raw string) string { return indexUpsert(raw, m.File, TitleFromName(name), hook) })
	case IssueBadFrontmatter, IssueMissingField:
		if err := checkFile(is.File); err != nil {
			return err
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		path := filepath.Join(dir, is.File)
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		doc := parseDocument(string(b))
		if f := doc.fields(); f.invalid != "" {
			doc.normalize()
			if f := doc.fields(); f.invalid != "" {
				return fmt.Errorf("the frontmatter still does not parse: %s", f.invalid)
			}
		} else if f.name != "" {
			return nil
		}
		if doc.fields().name == "" {
			doc.setTop("name", strings.TrimSuffix(is.File, ".md"))
		}
		return writeFile(path, []byte(doc.render()))
	case IssueNameMismatch:
		m, err := s.Memory(id, is.File)
		if err != nil {
			return err
		}
		if err := CheckName(m.Name); err != nil {
			return fmt.Errorf("cannot rename the file to its name: %w", err)
		}
		_, err = s.RenameMemory(id, is.File, m.Name)
		return err
	}
	return fmt.Errorf("no fix for %s", is.Kind)
}

// dropLine removes line n (1-based) of MEMORY.md if it still links to file.
func dropLine(raw string, n int, file string) string {
	for _, e := range parseIndexLines(raw) {
		if e.Line == n && e.File == file {
			lines := splitLines(raw)
			return joinLines(append(lines[:n-1:n-1], lines[n:]...))
		}
	}
	return raw
}

func firstLine(s string) string {
	for l := range strings.SplitSeq(s, "\n") {
		if l = strings.TrimSpace(strings.TrimLeft(l, "#>-* ")); l != "" {
			if r := []rune(l); len(r) > 120 {
				return string(r[:117]) + "..."
			}
			return l
		}
	}
	return ""
}

// ModifiedTime parses metadata.modified.
func ModifiedTime(s string) (time.Time, bool) {
	t, err := time.Parse(time.RFC3339Nano, s)
	return t, err == nil
}
