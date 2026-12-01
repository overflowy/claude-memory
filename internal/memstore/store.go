// Package memstore reads and edits Claude Code's auto memory: the memory
// directories under ~/.claude/projects, their MEMORY.md indexes and topic
// files, and the CLAUDE.md files that sit beside them.
package memstore

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

// IndexFile is the name of the index Claude Code loads at session start.
const IndexFile = "MEMORY.md"

// The memory types Claude Code documents.
var Types = []string{"user", "feedback", "project", "reference"}

// CustomProjectID names the directory of the autoMemoryDirectory setting.
const CustomProjectID = "~custom"

// ErrConflict is returned when a file changed on disk since it was read.
var ErrConflict = errors.New("conflict: the file changed on disk since it was opened")

// ErrExists is returned when creating or renaming onto a file that exists.
var ErrExists = errors.New("exists: a memory with that name already exists")

// Store reads and writes the memories of one Claude Code configuration
// directory. Its methods are safe for concurrent use.
type Store struct {
	// ConfigDir is Claude Code's directory, ~/.claude by default.
	ConfigDir string
	// Home is the user's home directory, shown as ~.
	Home string
	// Trash moves a file to the trash. Deleting fails without it.
	Trash func(path string) error
	// Now returns the time written to metadata.modified.
	Now func() time.Time

	mu    sync.Mutex // serializes writes
	paths sync.Map   // project ID -> resolvedPath
}

// New returns a store for the configuration directory configDir.
func New(configDir string) *Store {
	home, _ := os.UserHomeDir()
	return &Store{ConfigDir: configDir, Home: home, Now: time.Now}
}

// DefaultConfigDir is $CLAUDE_CONFIG_DIR, or ~/.claude.
func DefaultConfigDir() string {
	if d := os.Getenv("CLAUDE_CONFIG_DIR"); d != "" {
		return d
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".claude")
}

// ProjectsDir holds a directory per project.
func (s *Store) ProjectsDir() string { return filepath.Join(s.ConfigDir, "projects") }

// Project is a project Claude Code keeps a directory for.
type Project struct {
	ID string `json:"id"`
	// Path is the project's directory, recovered from its sessions or from
	// the directory's name.
	Path string `json:"path"`
	// DisplayPath is Path with the home directory as ~.
	DisplayPath string `json:"displayPath"`
	Name        string `json:"name"`
	// PathKnown is false when the directory's name could not be traced back
	// to an existing directory, so Path is a guess.
	PathKnown bool `json:"pathKnown"`
	// MemoryDir is the directory of the project's memories.
	MemoryDir   string `json:"memoryDir"`
	MemoryCount int    `json:"memoryCount"`
	// HasIndex is whether MEMORY.md has any text. An empty one counts as
	// none: it gives Claude nothing to read.
	HasIndex bool       `json:"hasIndex"`
	Index    IndexStats `json:"index"`
	// Modified is when a memory or the index last changed.
	Modified *time.Time `json:"modified"`
	// LastSession is when a session of the project last wrote its log.
	LastSession *time.Time `json:"lastSession"`
	Sessions    int        `json:"sessions"`
	Issues      int        `json:"issues"`
	Custom      bool       `json:"custom"`
}

// Memory is a topic file of a project's memory directory.
type Memory struct {
	File        string `json:"file"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Type        string `json:"type"`
	Body        string `json:"body"`
	// Modified is metadata.modified, as Claude Code writes it.
	Modified string      `json:"modified"`
	Meta     []MetaField `json:"meta"`
	MTime    time.Time   `json:"mtime"`
	Size     int         `json:"size"`
	// Version identifies the content read, for detecting concurrent edits.
	Version        string      `json:"version"`
	HasFrontmatter bool        `json:"hasFrontmatter"`
	Invalid        string      `json:"invalid,omitzero"`
	Index          *IndexEntry `json:"index"`
	Links          []string    `json:"links"`
	Path           string      `json:"path"`
}

// Index is a project's MEMORY.md.
type Index struct {
	Exists  bool         `json:"exists"`
	Raw     string       `json:"raw"`
	Version string       `json:"version"`
	Entries []IndexEntry `json:"entries"`
	Stats   IndexStats   `json:"stats"`
	Path    string       `json:"path"`
}

// ProjectDetail is everything the app shows of a project.
type ProjectDetail struct {
	Project  Project  `json:"project"`
	Memories []Memory `json:"memories"`
	Index    Index    `json:"index"`
	Issues   []Issue  `json:"issues"`
	// Unresolved are the [[links]] that name no memory: memories to write.
	Unresolved []string `json:"unresolved"`
}

func version(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:8])
}

var idRe = regexp.MustCompile(`^[^/\\]+$`)

// memoryDir returns the memory directory of a project ID, checking that the
// ID names a project.
func (s *Store) memoryDir(id string) (string, error) {
	if id == CustomProjectID {
		if dir := s.customDir(); dir != "" {
			return dir, nil
		}
		return "", errors.New("autoMemoryDirectory is not set")
	}
	if !idRe.MatchString(id) || id == "." || id == ".." {
		return "", fmt.Errorf("not a project: %q", id)
	}
	dir := filepath.Join(s.ProjectsDir(), id)
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		return "", fmt.Errorf("no project %q", id)
	}
	return filepath.Join(dir, "memory"), nil
}

// checkFile checks that file names a topic file of a memory directory.
func checkFile(file string) error {
	if file == "" || file != filepath.Base(file) || strings.HasPrefix(file, ".") || !strings.HasSuffix(file, ".md") {
		return fmt.Errorf("not a memory file: %q", file)
	}
	if file == IndexFile {
		return errors.New("MEMORY.md is the index, not a memory")
	}
	return nil
}

// CustomDir is the autoMemoryDirectory of the user's settings, if any.
func (s *Store) CustomDir() string { return s.customDir() }

// customDir is the autoMemoryDirectory of the user's settings, if any.
func (s *Store) customDir() string {
	b, err := os.ReadFile(filepath.Join(s.ConfigDir, "settings.json"))
	if err != nil {
		return ""
	}
	var settings struct {
		AutoMemoryDirectory string `json:"autoMemoryDirectory"`
	}
	if json.Unmarshal(b, &settings) != nil || settings.AutoMemoryDirectory == "" {
		return ""
	}
	dir := settings.AutoMemoryDirectory
	if dir == "~" || strings.HasPrefix(dir, "~/") {
		dir = filepath.Join(s.Home, dir[1:])
	}
	if !filepath.IsAbs(dir) {
		return ""
	}
	return filepath.Clean(dir)
}

// Projects lists the projects, with their memory counts.
func (s *Store) Projects() ([]Project, error) {
	entries, err := os.ReadDir(s.ProjectsDir())
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	out := make([]Project, 0, len(entries)+1)
	var wg sync.WaitGroup
	var mu sync.Mutex
	for _, e := range entries {
		if !e.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		wg.Go(func() {
			p := s.project(e.Name())
			mu.Lock()
			out = append(out, p)
			mu.Unlock()
		})
	}
	wg.Wait()
	if dir := s.customDir(); dir != "" {
		out = append(out, s.project(CustomProjectID))
	}
	slices.SortFunc(out, func(a, b Project) int { return strings.Compare(a.ID, b.ID) })
	return out, nil
}

// Project returns one project's summary.
func (s *Store) Project(id string) (Project, error) {
	if _, err := s.memoryDir(id); err != nil {
		return Project{}, err
	}
	return s.project(id), nil
}

func (s *Store) project(id string) Project {
	p := Project{ID: id}
	if id == CustomProjectID {
		p.Custom = true
		p.MemoryDir = s.customDir()
		p.Path, p.PathKnown = p.MemoryDir, true
		p.Name = "autoMemoryDirectory"
	} else {
		dir := filepath.Join(s.ProjectsDir(), id)
		p.MemoryDir = filepath.Join(dir, "memory")
		rp := s.resolvePath(id)
		p.Path, p.PathKnown = rp.path, rp.known
		p.Sessions, p.LastSession = sessionStats(dir)
		p.Name = filepath.Base(p.Path)
		if p.Path == s.Home {
			p.Name = "~"
		}
	}
	p.DisplayPath = s.tilde(p.Path)
	detail, _ := s.scan(p)
	return detail.Project
}

func (s *Store) tilde(p string) string {
	if s.Home != "" && (p == s.Home || strings.HasPrefix(p, s.Home+"/")) {
		return "~" + p[len(s.Home):]
	}
	return p
}

func sessionStats(dir string) (int, *time.Time) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0, nil
	}
	n := 0
	var last time.Time
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".jsonl") {
			continue
		}
		n++
		if info, err := e.Info(); err == nil && info.ModTime().After(last) {
			last = info.ModTime()
		}
	}
	if n == 0 {
		return 0, nil
	}
	return n, &last
}

// Detail reads a project's memories and index, and checks them.
func (s *Store) Detail(id string) (ProjectDetail, error) {
	p, err := s.Project(id)
	if err != nil {
		return ProjectDetail{}, err
	}
	return s.scan(p)
}

func (s *Store) scan(p Project) (ProjectDetail, error) {
	d := ProjectDetail{Project: p, Memories: []Memory{}, Issues: []Issue{}, Unresolved: []string{}}
	d.Index = readIndex(p.MemoryDir)
	entries, err := os.ReadDir(p.MemoryDir)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return d, err
	}
	var latest time.Time
	byFile := map[string]*IndexEntry{}
	for i := range d.Index.Entries {
		e := &d.Index.Entries[i]
		if _, dup := byFile[e.File]; !dup {
			byFile[e.File] = e
		}
	}
	for _, e := range entries {
		info, err := e.Info()
		if err != nil {
			continue
		}
		if info.ModTime().After(latest) && !strings.HasPrefix(e.Name(), ".") {
			latest = info.ModTime()
		}
		if e.IsDir() || checkFile(e.Name()) != nil {
			continue
		}
		m, err := readMemory(p.MemoryDir, e.Name())
		if err != nil {
			continue
		}
		m.Index = byFile[m.File]
		d.Memories = append(d.Memories, m)
	}
	slices.SortFunc(d.Memories, func(a, b Memory) int { return strings.Compare(a.File, b.File) })
	d.Project.MemoryCount = len(d.Memories)
	d.Project.HasIndex = strings.TrimSpace(d.Index.Raw) != ""
	d.Project.Index = d.Index.Stats
	if !latest.IsZero() {
		d.Project.Modified = &latest
	}
	d.Issues, d.Unresolved = check(d)
	d.Project.Issues = 0
	for _, is := range d.Issues {
		if is.Severity != SeverityInfo {
			d.Project.Issues++
		}
	}
	return d, nil
}

func readIndex(dir string) Index {
	path := filepath.Join(dir, IndexFile)
	ix := Index{Path: path, Entries: []IndexEntry{}}
	b, err := os.ReadFile(path)
	if err != nil {
		ix.Version = version(nil)
		return ix
	}
	ix.Exists = true
	ix.Raw = string(b)
	ix.Version = version(b)
	ix.Entries = ParseIndex(ix.Raw)
	ix.Stats = indexStats(ix.Raw)
	return ix
}

func readMemory(dir, file string) (Memory, error) {
	path := filepath.Join(dir, file)
	b, err := os.ReadFile(path)
	if err != nil {
		return Memory{}, err
	}
	info, err := os.Stat(path)
	if err != nil {
		return Memory{}, err
	}
	doc := parseDocument(string(b))
	f := doc.fields()
	m := Memory{
		File:           file,
		Path:           path,
		Name:           f.name,
		Description:    f.description,
		Type:           f.typ,
		Modified:       f.modified,
		Meta:           f.extra,
		Body:           doc.body,
		MTime:          info.ModTime(),
		Size:           len(b),
		Version:        version(b),
		HasFrontmatter: doc.hasFM,
		Invalid:        f.invalid,
		Links:          extractLinks(doc.body),
	}
	if m.Meta == nil {
		m.Meta = []MetaField{}
	}
	if m.Links == nil {
		m.Links = []string{}
	}
	return m, nil
}

// Memory reads one memory, with its index entry.
func (s *Store) Memory(id, file string) (Memory, error) {
	dir, err := s.memoryDir(id)
	if err != nil {
		return Memory{}, err
	}
	if err := checkFile(file); err != nil {
		return Memory{}, err
	}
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

// Index reads a project's MEMORY.md.
func (s *Store) Index(id string) (Index, error) {
	dir, err := s.memoryDir(id)
	if err != nil {
		return Index{}, err
	}
	return readIndex(dir), nil
}
