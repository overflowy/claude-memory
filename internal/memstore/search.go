package memstore

import (
	"slices"
	"strings"
	"unicode/utf8"
)

// SearchHit is a memory that matches a search.
type SearchHit struct {
	ProjectID   string `json:"projectId"`
	ProjectName string `json:"projectName"`
	File        string `json:"file"`
	Name        string `json:"name"`
	Title       string `json:"title"`
	Description string `json:"description"`
	Type        string `json:"type"`
	// Field is where the first term matched: name, title, description, body.
	Field   string `json:"field"`
	Snippet string `json:"snippet"`
	Score   int    `json:"score"`
}

// Search finds the memories of every project, or of one, that contain all
// the words of query, ignoring case.
func (s *Store) Search(query, projectID string, limit int) ([]SearchHit, error) {
	terms := strings.Fields(strings.ToLower(query))
	if len(terms) == 0 {
		return []SearchHit{}, nil
	}
	var projects []Project
	if projectID != "" {
		p, err := s.Project(projectID)
		if err != nil {
			return nil, err
		}
		projects = []Project{p}
	} else {
		var err error
		if projects, err = s.Projects(); err != nil {
			return nil, err
		}
	}
	hits := []SearchHit{}
	for _, p := range projects {
		if p.MemoryCount == 0 {
			continue
		}
		d, err := s.scan(p)
		if err != nil {
			continue
		}
		for _, m := range d.Memories {
			title := ""
			if m.Index != nil {
				title = m.Index.Title
			}
			if h, ok := match(m, title, terms); ok {
				h.ProjectID, h.ProjectName = p.ID, p.Name
				hits = append(hits, h)
			}
		}
	}
	slices.SortStableFunc(hits, func(a, b SearchHit) int { return b.Score - a.Score })
	if limit > 0 && len(hits) > limit {
		hits = hits[:limit]
	}
	return hits, nil
}

func match(m Memory, title string, terms []string) (SearchHit, bool) {
	fields := []struct {
		name, text string
		weight     int
	}{
		{"name", m.Name + " " + m.File, 8},
		{"title", title, 6},
		{"description", m.Description, 4},
		{"body", m.Body, 1},
	}
	h := SearchHit{File: m.File, Name: m.Name, Title: title, Description: m.Description, Type: m.Type}
	lower := make([]string, len(fields))
	for i, f := range fields {
		lower[i] = strings.ToLower(f.text)
	}
	for _, t := range terms {
		found := false
		for i, f := range fields {
			if n := strings.Count(lower[i], t); n > 0 {
				found = true
				h.Score += f.weight * min(n, 5)
				if h.Field == "" {
					h.Field = f.name
				}
			}
		}
		if !found {
			return SearchHit{}, false
		}
	}
	if i := strings.Index(lower[3], terms[0]); i >= 0 {
		h.Snippet = snippet(m.Body, i, len(terms[0]))
	} else if m.Description != "" {
		h.Snippet = m.Description
	}
	return h, true
}

// snippet cuts about 160 bytes of text around the match at i, on rune
// boundaries, as one line.
func snippet(text string, i, n int) string {
	start, end := max(0, i-60), min(len(text), i+n+100)
	for start > 0 && !utf8.RuneStart(text[start]) {
		start--
	}
	for end < len(text) && !utf8.RuneStart(text[end]) {
		end++
	}
	out := oneLine(text[start:end])
	if start > 0 {
		out = "…" + out
	}
	if end < len(text) {
		out += "…"
	}
	return out
}
