package memstore

import (
	"regexp"
	"strconv"
	"strings"

	yaml "go.yaml.in/yaml/v4"
)

// document is a memory file split into its frontmatter lines and its body.
// Rendering a parsed document gives back the original bytes (with LF line
// endings), so edits touch only the lines they change.
type document struct {
	hasFM bool
	fm    []string // frontmatter lines, without the --- fences
	sep   string   // the blank lines between the closing fence and the body
	body  string
}

const bom = "\xef\xbb\xbf"

func parseDocument(content string) document {
	s := strings.ReplaceAll(content, "\r\n", "\n")
	s = strings.TrimPrefix(s, bom)
	if !strings.HasPrefix(s, "---\n") {
		return document{body: s}
	}
	rest := s[4:]
	pos, fence := 0, -1
	for pos <= len(rest) {
		end := strings.IndexByte(rest[pos:], '\n')
		line := rest[pos:]
		if end >= 0 {
			line = rest[pos : pos+end]
		}
		if strings.TrimRight(line, " \t") == "---" {
			fence = pos
			break
		}
		if end < 0 {
			break
		}
		pos += end + 1
	}
	if fence < 0 {
		return document{body: s} // an unterminated block is not frontmatter
	}
	var lines []string
	if fence > 0 {
		lines = strings.Split(strings.TrimSuffix(rest[:fence], "\n"), "\n")
	}
	body := ""
	if nl := strings.IndexByte(rest[fence:], '\n'); nl >= 0 {
		body = rest[fence+nl+1:]
	}
	trimmed := strings.TrimLeft(body, "\n")
	return document{hasFM: true, fm: lines, sep: body[:len(body)-len(trimmed)], body: trimmed}
}

func (d document) render() string {
	var b strings.Builder
	if d.hasFM {
		b.WriteString("---\n")
		for _, l := range d.fm {
			b.WriteString(l)
			b.WriteByte('\n')
		}
		b.WriteString("---\n")
		b.WriteString(d.sep)
	}
	b.WriteString(d.body)
	out := b.String()
	if out != "" && !strings.HasSuffix(out, "\n") {
		out += "\n"
	}
	return out
}

// MetaField is a frontmatter value the app shows but does not edit, such as
// metadata.originSessionId.
type MetaField struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

// fields are the values read from a document's frontmatter.
type fields struct {
	name, description, typ, modified string
	extra                            []MetaField
	invalid                          string // the YAML error, when the frontmatter does not parse
}

func (d document) fields() fields {
	var f fields
	if !d.hasFM || len(d.fm) == 0 {
		return f
	}
	var root yaml.Node
	if err := yaml.Unmarshal([]byte(strings.Join(d.fm, "\n")), &root); err != nil {
		f = lenientFields(d.fm)
		f.invalid = strings.TrimPrefix(err.Error(), "yaml: ")
		return f
	}
	if len(root.Content) == 0 {
		return f
	}
	m := root.Content[0]
	if m.Kind != yaml.MappingNode {
		f.invalid = "the frontmatter is not a mapping"
		return f
	}
	for i := 0; i+1 < len(m.Content); i += 2 {
		k, v := m.Content[i].Value, m.Content[i+1]
		switch k {
		case "name":
			f.name = scalarText(v)
		case "description":
			f.description = scalarText(v)
		case "type":
			f.typ = scalarText(v) // the flat layout
		case "modified":
			f.modified = scalarText(v)
		case "metadata":
			if v.Kind != yaml.MappingNode {
				continue
			}
			for j := 0; j+1 < len(v.Content); j += 2 {
				mk, mv := v.Content[j].Value, v.Content[j+1]
				switch mk {
				case "type":
					f.typ = scalarText(mv)
				case "modified":
					f.modified = scalarText(mv)
				default:
					f.extra = append(f.extra, MetaField{Key: mk, Value: scalarText(mv)})
				}
			}
		default:
			f.extra = append(f.extra, MetaField{Key: k, Value: scalarText(v)})
		}
	}
	return f
}

// lenientFields reads frontmatter that is not valid YAML, as when a
// description holds an unquoted ": ", line by line: "key: value" at the top
// level and indented under metadata.
func lenientFields(lines []string) fields {
	var f fields
	inMeta := false
	for _, l := range lines {
		t := strings.TrimSpace(l)
		if t == "" || strings.HasPrefix(t, "#") {
			continue
		}
		k, v, ok := strings.Cut(t, ":")
		if !ok {
			continue
		}
		k, v = strings.TrimSpace(k), unquote(strings.TrimSpace(v))
		if indentOf(l) == 0 {
			inMeta = k == "metadata"
			switch k {
			case "name":
				f.name = v
			case "description":
				f.description = v
			case "type":
				f.typ = v
			case "modified":
				f.modified = v
			case "metadata":
			default:
				f.extra = append(f.extra, MetaField{Key: k, Value: v})
			}
			continue
		}
		if inMeta {
			switch k {
			case "type":
				f.typ = v
			case "modified":
				f.modified = v
			default:
				f.extra = append(f.extra, MetaField{Key: k, Value: v})
			}
		}
	}
	return f
}

func unquote(v string) string {
	if len(v) >= 2 && v[0] == '"' && v[len(v)-1] == '"' {
		if s, err := strconv.Unquote(v); err == nil {
			return s
		}
	}
	if len(v) >= 2 && v[0] == '\'' && v[len(v)-1] == '\'' {
		return strings.ReplaceAll(v[1:len(v)-1], "''", "'")
	}
	return v
}

// normalize rewrites the fields of frontmatter that is not valid YAML with
// proper quoting, keeping their values.
func (d *document) normalize() {
	f := d.fields()
	if f.invalid == "" {
		return
	}
	if _, _, ok := findTop(d.fm, "name"); ok {
		d.setTop("name", f.name)
	}
	if _, _, ok := findTop(d.fm, "description"); ok {
		d.setTop("description", f.description)
	}
	if f.typ != "" {
		d.setMeta("type", f.typ)
	}
	if f.modified != "" {
		d.setMeta("modified", f.modified)
	}
	for _, e := range f.extra {
		if _, _, ok := findTop(d.fm, e.Key); ok {
			d.setTop(e.Key, e.Value)
		} else {
			d.setMeta(e.Key, e.Value)
		}
	}
}

func scalarText(n *yaml.Node) string {
	if n.Kind == yaml.ScalarNode {
		return n.Value
	}
	out, err := yaml.Marshal(n)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

var timestampRe = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$`)

// yamlScalar writes s as a YAML scalar: plain when that reads back as the
// same string, double-quoted otherwise. Timestamps stay plain, as Claude
// Code writes metadata.modified.
func yamlScalar(s string) string {
	if timestampRe.MatchString(s) || plainSafe(s) {
		return s
	}
	return strconv.Quote(s) // Go's escapes are a subset of YAML's double-quoted ones
}

func plainSafe(s string) bool {
	if s == "" || s != strings.TrimSpace(s) || strings.ContainsAny(s, "\n\r\t") {
		return false
	}
	if strings.ContainsRune("-?:,[]{}#&*!|>'\"%@`", rune(s[0])) {
		return false
	}
	if strings.Contains(s, ": ") || strings.Contains(s, " #") || strings.HasSuffix(s, ":") {
		return false
	}
	for _, r := range s {
		if r < 0x20 || r == 0x7f || r == 0xfeff || r == 0x85 || r == 0x2028 || r == 0x2029 {
			return false
		}
	}
	// What YAML would read as another type, or as another string, is quoted.
	var v struct{ V any }
	if err := yaml.Unmarshal([]byte("v: "+s), &v); err != nil {
		return false
	}
	str, ok := v.V.(string)
	return ok && str == s
}

var canonicalOrder = []string{"name", "description", "metadata"}

func isTopKey(line, key string) bool {
	if !strings.HasPrefix(line, key) {
		return false
	}
	rest := strings.TrimLeft(line[len(key):], " ")
	return strings.HasPrefix(rest, ":") && (len(rest) == 1 || rest[1] == ' ' || rest[1] == '\t')
}

func indentOf(line string) int { return len(line) - len(strings.TrimLeft(line, " \t")) }

// extent returns where the entry starting at lines[start] ends: the lines
// after it that are indented deeper than indent, or blank, belong to it.
func extent(lines []string, start, indent int) int {
	end := start + 1
	for end < len(lines) && (strings.TrimSpace(lines[end]) == "" || indentOf(lines[end]) > indent) {
		end++
	}
	for end > start+1 && strings.TrimSpace(lines[end-1]) == "" {
		end--
	}
	return end
}

func findTop(lines []string, key string) (start, end int, ok bool) {
	for i, l := range lines {
		if isTopKey(l, key) {
			return i, extent(lines, i, 0), true
		}
	}
	return 0, 0, false
}

func splice(lines []string, start, end int, repl ...string) []string {
	out := make([]string, 0, len(lines)-(end-start)+len(repl))
	out = append(out, lines[:start]...)
	out = append(out, repl...)
	return append(out, lines[end:]...)
}

// insertPos is where a missing top-level key goes: after the canonical keys
// that precede it, else before those that follow it, else at the end.
func insertPos(lines []string, key string) int {
	idx := -1
	for i, k := range canonicalOrder {
		if k == key {
			idx = i
		}
	}
	if idx >= 0 {
		for i := idx - 1; i >= 0; i-- {
			if _, end, ok := findTop(lines, canonicalOrder[i]); ok {
				return end
			}
		}
		for i := idx + 1; i < len(canonicalOrder); i++ {
			if start, _, ok := findTop(lines, canonicalOrder[i]); ok {
				return start
			}
		}
	}
	return len(lines)
}

// addFrontmatter starts a frontmatter block, separated from the body by a
// blank line as Claude Code writes it.
func (d *document) addFrontmatter() {
	if !d.hasFM {
		d.hasFM, d.sep = true, "\n"
	}
}

// setTop sets a top-level scalar, replacing only its own lines.
func (d *document) setTop(key, value string) {
	d.addFrontmatter()
	line := key + ": " + yamlScalar(value)
	if start, end, ok := findTop(d.fm, key); ok {
		d.fm = splice(d.fm, start, end, line)
		return
	}
	at := insertPos(d.fm, key)
	d.fm = splice(d.fm, at, at, line)
}

// setMeta sets metadata.<key>, replacing only that child's lines and keeping
// every other key, comment and the block's indentation as they are.
func (d *document) setMeta(key, value string) {
	d.addFrontmatter()
	start, end, ok := findTop(d.fm, "metadata")
	if !ok {
		if _, _, flat := findTop(d.fm, key); flat {
			d.setTop(key, value) // keep a flat layout flat
			return
		}
		at := insertPos(d.fm, "metadata")
		d.fm = splice(d.fm, at, at, "metadata:", "  "+key+": "+yamlScalar(value))
		return
	}
	if inline := strings.TrimSpace(d.fm[start][strings.Index(d.fm[start], ":")+1:]); inline != "" {
		d.rewriteMetadata(start, end, key, value)
		return
	}
	indent := "  "
	for i := start + 1; i < end; i++ {
		if strings.TrimSpace(d.fm[i]) != "" {
			indent = d.fm[i][:indentOf(d.fm[i])]
			break
		}
	}
	line := indent + key + ": " + yamlScalar(value)
	for i := start + 1; i < end; i++ {
		l := d.fm[i]
		if indentOf(l) == len(indent) && isTopKey(l[len(indent):], key) {
			d.fm = splice(d.fm, i, extent(d.fm, i, len(indent)), line)
			return
		}
	}
	d.fm = splice(d.fm, end, end, line)
}

// rewriteMetadata replaces a flow-style metadata mapping ("metadata: {a: b}")
// with a block one, the only case where setMeta rewrites the whole block.
func (d *document) rewriteMetadata(start, end int, key, value string) {
	var node yaml.Node
	_ = yaml.Unmarshal([]byte(strings.Join(d.fm[start:end], "\n")), &node)
	block := []string{"metadata:"}
	found := false
	if len(node.Content) == 1 && len(node.Content[0].Content) == 2 {
		m := node.Content[0].Content[1]
		for i := 0; i+1 < len(m.Content); i += 2 {
			k, v := m.Content[i].Value, scalarText(m.Content[i+1])
			if k == key {
				v, found = value, true
			}
			block = append(block, "  "+k+": "+yamlScalar(v))
		}
	}
	if !found {
		block = append(block, "  "+key+": "+yamlScalar(value))
	}
	d.fm = splice(d.fm, start, end, block...)
}
