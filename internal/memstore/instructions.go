package memstore

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// InstructionScope says who an instructions file applies to.
type InstructionScope string

const (
	ScopeManaged      InstructionScope = "managed"
	ScopeUser         InstructionScope = "user"
	ScopeUserRules    InstructionScope = "user-rules"
	ScopeProject      InstructionScope = "project"
	ScopeProjectRules InstructionScope = "project-rules"
	ScopeLocal        InstructionScope = "local"
)

// InstructionFile is a CLAUDE.md or rules file Claude Code loads.
type InstructionFile struct {
	Scope InstructionScope `json:"scope"`
	Label string           `json:"label"`
	Path  string           `json:"path"`
	// DisplayPath is Path with the home directory as ~.
	DisplayPath string     `json:"displayPath"`
	Exists      bool       `json:"exists"`
	ReadOnly    bool       `json:"readOnly"`
	Size        int64      `json:"size"`
	Modified    *time.Time `json:"modified"`
}

// TextFile is the content of an instructions file.
type TextFile struct {
	Path    string `json:"path"`
	Exists  bool   `json:"exists"`
	Content string `json:"content"`
	Version string `json:"version"`
}

const managedPath = "/Library/Application Support/ClaudeCode/CLAUDE.md"

// Instructions lists the instructions files of a project, and the user's:
// the files Claude Code loads beside its memory. Missing CLAUDE.md files of
// the user and the project are listed too, so that they can be created.
func (s *Store) Instructions(id string) ([]InstructionFile, error) {
	var out []InstructionFile
	add := func(scope InstructionScope, label, path string, always, readOnly bool) {
		f := InstructionFile{Scope: scope, Label: label, Path: path, DisplayPath: s.tilde(path), ReadOnly: readOnly}
		if st, err := os.Stat(path); err == nil && st.Mode().IsRegular() {
			t := st.ModTime()
			f.Exists, f.Size, f.Modified = true, st.Size(), &t
		} else if !always {
			return
		}
		out = append(out, f)
	}
	if id != "" && id != CustomProjectID {
		p, err := s.Project(id)
		if err != nil {
			return nil, err
		}
		if p.PathKnown {
			root := p.Path
			add(ScopeProject, "CLAUDE.md", filepath.Join(root, "CLAUDE.md"), true, false)
			add(ScopeProject, ".claude/CLAUDE.md", filepath.Join(root, ".claude", "CLAUDE.md"), false, false)
			add(ScopeLocal, "CLAUDE.local.md", filepath.Join(root, "CLAUDE.local.md"), false, false)
			for _, r := range rules(filepath.Join(root, ".claude", "rules")) {
				rel, _ := filepath.Rel(root, r)
				add(ScopeProjectRules, rel, r, false, false)
			}
		}
	}
	user := filepath.Join(s.ConfigDir, "CLAUDE.md")
	add(ScopeUser, "CLAUDE.md", user, true, false)
	for _, r := range rules(filepath.Join(s.ConfigDir, "rules")) {
		rel, _ := filepath.Rel(s.ConfigDir, r)
		add(ScopeUserRules, rel, r, false, false)
	}
	add(ScopeManaged, "Managed policy", managedPath, false, true)
	return out, nil
}

func rules(dir string) []string {
	var out []string
	_ = filepath.WalkDir(dir, func(p string, e fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if !e.IsDir() && strings.HasSuffix(e.Name(), ".md") {
			out = append(out, p)
		}
		if len(out) > 500 {
			return filepath.SkipAll
		}
		return nil
	})
	slices.Sort(out)
	return out
}

// instruction finds path among a project's instructions files, which are
// the only files besides memories the store reads or writes.
func (s *Store) instruction(id, path string) (InstructionFile, error) {
	files, err := s.Instructions(id)
	if err != nil {
		return InstructionFile{}, err
	}
	for _, f := range files {
		if f.Path == path {
			return f, nil
		}
	}
	if f, ok := s.missingRule(id, path); ok {
		return f, nil
	}
	return InstructionFile{}, fmt.Errorf("not an instructions file of this project: %s", path)
}

// missingRule finds path among the rules files a project could have: a
// missing .md file in the project's or the user's rules folder, as one
// deleted on disk while the app had unsaved edits to it. Saving writes it
// again. Folders between the rules folder and the file can't be symbolic
// links, which listing the rules does not follow either.
func (s *Store) missingRule(id, path string) (InstructionFile, bool) {
	if !filepath.IsAbs(path) || filepath.Clean(path) != path || !strings.HasSuffix(path, ".md") {
		return InstructionFile{}, false
	}
	if _, err := os.Lstat(path); !errors.Is(err, fs.ErrNotExist) {
		return InstructionFile{}, false
	}
	type place struct {
		scope InstructionScope
		base  string // labels are relative to it
		dir   string
	}
	places := []place{{ScopeUserRules, s.ConfigDir, filepath.Join(s.ConfigDir, "rules")}}
	if id != "" && id != CustomProjectID {
		if p, err := s.Project(id); err == nil && p.PathKnown {
			places = append(places, place{ScopeProjectRules, p.Path, filepath.Join(p.Path, ".claude", "rules")})
		}
	}
	for _, pl := range places {
		rel, err := filepath.Rel(pl.dir, path)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			continue
		}
		linked := false
		for d := filepath.Dir(path); d != pl.dir; d = filepath.Dir(d) {
			if st, err := os.Lstat(d); err == nil && st.Mode()&fs.ModeSymlink != 0 {
				linked = true
				break
			}
		}
		if linked {
			continue
		}
		label, _ := filepath.Rel(pl.base, path)
		return InstructionFile{Scope: pl.scope, Label: label, Path: path, DisplayPath: s.tilde(path)}, true
	}
	return InstructionFile{}, false
}

// ReadInstruction reads an instructions file of a project.
func (s *Store) ReadInstruction(id, path string) (TextFile, error) {
	if _, err := s.instruction(id, path); err != nil {
		return TextFile{}, err
	}
	b, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return TextFile{Path: path, Version: version(nil)}, nil
	}
	if err != nil {
		return TextFile{}, err
	}
	return TextFile{Path: path, Exists: true, Content: string(b), Version: version(b)}, nil
}

// SaveInstruction writes an instructions file of a project, creating it if
// needed, and fails with ErrConflict when it is no longer at baseVersion,
// unless force is set.
func (s *Store) SaveInstruction(id, path, content, baseVersion string, force bool) (TextFile, error) {
	f, err := s.instruction(id, path)
	if err != nil {
		return TextFile{}, err
	}
	if f.ReadOnly {
		return TextFile{}, errors.New("managed instructions are read-only")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	cur, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return TextFile{}, err
	}
	if !force && version(cur) != baseVersion {
		return TextFile{}, ErrConflict
	}
	if err := writeFile(path, []byte(content)); err != nil {
		return TextFile{}, err
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return TextFile{}, err
	}
	return TextFile{Path: path, Exists: true, Content: string(b), Version: version(b)}, nil
}
