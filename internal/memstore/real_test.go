package memstore

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// TestRealDataEdits edits copies of the real memories: saving what was
// read must not change a byte, and changing the description must change
// only the description and modified lines.
func TestRealDataEdits(t *testing.T) {
	if os.Getenv("MEMSTORE_REAL") == "" {
		t.Skip("set MEMSTORE_REAL=1 to read the real ~/.claude")
	}
	real := New(DefaultConfigDir())
	ps, _ := real.Projects()
	cfg := t.TempDir()
	s := New(cfg)
	s.Now = func() time.Time { return fixedNow }
	n := 0
	for _, p := range ps {
		if p.MemoryCount == 0 || p.Custom {
			continue
		}
		src, _ := real.Detail(p.ID)
		dst := filepath.Join(s.ProjectsDir(), p.ID, "memory")
		for _, m := range src.Memories {
			b, _ := os.ReadFile(m.Path)
			put(t, filepath.Join(dst, m.File), string(b))
		}
		for _, m := range src.Memories {
			n++
			cp, err := s.Memory(p.ID, m.File)
			if err != nil {
				t.Fatal(err)
			}
			before := read(t, cp.Path)
			if _, err := s.SaveMemory(p.ID, m.File, MemoryEdit{Description: cp.Description, Type: cp.Type, Body: cp.Body}, cp.Version, false); err != nil {
				t.Fatal(err)
			}
			after := read(t, cp.Path)
			if cp.Invalid == "" && after != before {
				t.Errorf("%s/%s: a no-op save changed it", p.ID, m.File)
			}
			cp, _ = s.Memory(p.ID, m.File)
			if _, err := s.SaveMemory(p.ID, m.File, MemoryEdit{Description: cp.Description + " (edited)", Type: cp.Type, Body: cp.Body}, cp.Version, false); err != nil {
				t.Fatal(err)
			}
			edited := read(t, cp.Path)
			count := map[string]int{}
			for l := range strings.SplitSeq(after, "\n") {
				count[l]++
			}
			var added []string
			for l := range strings.SplitSeq(edited, "\n") {
				if count[l] > 0 {
					count[l]--
				} else {
					added = append(added, strings.TrimSpace(l))
				}
			}
			var removed []string
			for l, c := range count {
				for range c {
					removed = append(removed, strings.TrimSpace(l))
				}
			}
			for _, l := range removed {
				if !strings.HasPrefix(l, "description:") && !strings.HasPrefix(l, "modified:") {
					t.Errorf("%s/%s: description edit removed %q", p.ID, m.File, l)
				}
			}
			for _, l := range added {
				if !strings.HasPrefix(l, "description:") && l != "modified: "+stamp {
					t.Errorf("%s/%s: description edit added %q", p.ID, m.File, l)
				}
			}
			got, _ := s.Memory(p.ID, m.File)
			if got.Description != cp.Description+" (edited)" || got.Invalid != "" || got.Body != cp.Body || got.Type != cp.Type {
				t.Errorf("%s/%s: read back %+v", p.ID, m.File, got)
			}
		}
	}
	t.Logf("edited %d copies", n)
}

// TestRealData reads the user's own Claude Code directory, without writing
// to it. It runs only with MEMSTORE_REAL=1.
func TestRealData(t *testing.T) {
	if os.Getenv("MEMSTORE_REAL") == "" {
		t.Skip("set MEMSTORE_REAL=1 to read the real ~/.claude")
	}
	s := New(DefaultConfigDir())
	ps, err := s.Projects()
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range ps {
		t.Logf("%-55s known=%-5v n=%-3d idx=%d/%dB issues=%d sessions=%d %s", p.ID, p.PathKnown, p.MemoryCount, p.Index.Lines, p.Index.Bytes, p.Issues, p.Sessions, p.DisplayPath)
		d, err := s.Detail(p.ID)
		if err != nil {
			t.Fatal(err)
		}
		for _, is := range d.Issues {
			t.Logf("    [%s] %s %s", is.Severity, is.Kind, is.Message)
		}
		if len(d.Unresolved) > 0 {
			t.Logf("    unresolved: %v", d.Unresolved)
		}
		for _, m := range d.Memories {
			b, _ := os.ReadFile(filepath.Join(p.MemoryDir, m.File))
			if got := parseDocument(string(b)).render(); got != strings.ReplaceAll(string(b), "\r\n", "\n") {
				t.Errorf("%s/%s does not round-trip", p.ID, m.File)
			}
			if m.Index == nil {
				t.Logf("    not indexed: %s", m.File)
			}
		}
	}
}
