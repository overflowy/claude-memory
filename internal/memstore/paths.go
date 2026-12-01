package memstore

import (
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// Slug is the directory name Claude Code gives a project path: every
// character other than an ASCII letter or digit becomes "-".
func Slug(path string) string {
	b := []byte(path)
	for i, c := range b {
		if !('a' <= c && c <= 'z' || 'A' <= c && c <= 'Z' || '0' <= c && c <= '9') {
			b[i] = '-'
		}
	}
	// Multi-byte runes become one "-" per byte in Claude Code too, so the
	// byte-wise mapping matches.
	return string(b)
}

type resolvedPath struct {
	path  string
	known bool
}

// resolvePath recovers the directory a project ID was made from. Session
// logs record their working directory, which names it exactly; without
// them, the ID is matched against the directories on disk.
func (s *Store) resolvePath(id string) resolvedPath {
	if v, ok := s.paths.Load(id); ok {
		return v.(resolvedPath)
	}
	rp := resolvedPath{}
	if p := pathFromSessions(filepath.Join(s.ProjectsDir(), id), id); p != "" {
		rp = resolvedPath{p, true}
	} else if p := pathFromDisk(id); p != "" {
		rp = resolvedPath{p, true}
	} else {
		rp = resolvedPath{guessPath(id), false}
	}
	s.paths.Store(id, rp)
	return rp
}

var cwdRe = regexp.MustCompile(`"cwd"\s*:\s*("(?:[^"\\]|\\.)*")`)

// pathFromSessions reads the working directories recorded in a project's
// newest session logs, and returns the one, or the ancestor of one, whose
// slug is the ID (a git repository's sessions share its root's ID).
func pathFromSessions(dir, id string) string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return ""
	}
	type log struct {
		path string
		mod  int64
	}
	var logs []log
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".jsonl") {
			continue
		}
		if info, err := e.Info(); err == nil {
			logs = append(logs, log{filepath.Join(dir, e.Name()), info.ModTime().UnixNano()})
		}
	}
	slices.SortFunc(logs, func(a, b log) int { return int(b.mod - a.mod) })
	seen := map[string]bool{}
	for i, l := range logs {
		if i == 8 {
			break
		}
		f, err := os.Open(l.path)
		if err != nil {
			continue
		}
		head, _ := io.ReadAll(io.LimitReader(f, 512<<10))
		f.Close()
		for _, m := range cwdRe.FindAllSubmatch(head, 64) {
			var cwd string
			if json.Unmarshal(m[1], &cwd) != nil || cwd == "" || seen[cwd] {
				continue
			}
			seen[cwd] = true
			for p := filepath.Clean(cwd); ; p = filepath.Dir(p) {
				if Slug(p) == id {
					return p
				}
				if p == filepath.Dir(p) {
					break
				}
			}
		}
	}
	return ""
}

// guessPath names the directory of an ID none exists for: the deepest
// existing directory its start names, then the rest of the ID as it is, as
// a removed project's name keeps its dashes.
func guessPath(id string) string {
	if !strings.HasPrefix(id, "-") {
		return id
	}
	cur, rest := "/", id[1:]
	for rest != "" {
		entries, err := os.ReadDir(cur)
		if err != nil {
			break
		}
		best := ""
		for _, e := range entries {
			if sl := Slug(e.Name()); e.IsDir() && strings.HasPrefix(rest, sl+"-") && len(sl) > len(Slug(best)) {
				best = e.Name()
			}
		}
		if best == "" {
			break
		}
		cur, rest = filepath.Join(cur, best), rest[len(Slug(best))+1:]
	}
	return filepath.Join(cur, rest)
}

// pathFromDisk finds an existing directory whose slug is id, walking down
// from / and following only the entries whose slugs prefix what is left.
func pathFromDisk(id string) string {
	if !strings.HasPrefix(id, "-") {
		return ""
	}
	budget := 4000 // directory reads, so a pathological ID cannot stall
	var walk func(dir, rest string) string
	walk = func(dir, rest string) string {
		if budget--; budget < 0 {
			return ""
		}
		entries, err := os.ReadDir(dir)
		if err != nil {
			return ""
		}
		for _, e := range entries {
			if !e.IsDir() && e.Type()&os.ModeSymlink == 0 {
				continue
			}
			sl := Slug(e.Name())
			next := filepath.Join(dir, e.Name())
			if rest == sl {
				if st, err := os.Stat(next); err == nil && st.IsDir() {
					return next
				}
				continue
			}
			if strings.HasPrefix(rest, sl+"-") {
				if p := walk(next, rest[len(sl)+1:]); p != "" {
					return p
				}
			}
		}
		return ""
	}
	if id == "-" {
		return "/"
	}
	return walk("/", id[1:])
}
