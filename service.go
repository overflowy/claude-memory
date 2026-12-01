package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"

	"claude-memory/internal/memstore"

	"github.com/egoist/mygo"
)

// Memories is the service the page calls: it reads and edits the memories
// of every project, and reaches the desktop for what a page cannot do.
type Memories struct {
	store *memstore.Store

	mu       sync.Mutex
	edited   bool   // the page has unsaved changes
	editing  string // what has them, for the dialog
	closing  bool   // a close or quit the user confirmed is in progress
	quitting bool
}

// AppInfo describes where the app reads from.
type AppInfo struct {
	ConfigDir      string   `json:"configDir"`
	ProjectsDir    string   `json:"projectsDir"`
	Home           string   `json:"home"`
	Types          []string `json:"types"`
	IndexLineLimit int      `json:"indexLineLimit"`
	IndexByteLimit int      `json:"indexByteLimit"`
	Version        string   `json:"version"`
	Platform       string   `json:"platform"`
}

// Info returns where the app reads from and the limits it checks.
func (m *Memories) Info() AppInfo {
	return AppInfo{
		ConfigDir:      m.store.ConfigDir,
		ProjectsDir:    m.store.ProjectsDir(),
		Home:           m.store.Home,
		Types:          memstore.Types,
		IndexLineLimit: memstore.IndexLineLimit,
		IndexByteLimit: memstore.IndexByteLimit,
		Version:        mygo.App.Version(),
		Platform:       runtime.GOOS,
	}
}

// Projects lists every project Claude Code has a directory for.
func (m *Memories) Projects() ([]memstore.Project, error) { return m.store.Projects() }

// Project reads a project's memories, index and issues.
func (m *Memories) Project(id string) (memstore.ProjectDetail, error) { return m.store.Detail(id) }

// Memory reads one memory.
func (m *Memories) Memory(id, file string) (memstore.Memory, error) { return m.store.Memory(id, file) }

// Save writes a memory's description, type, body and index line. It fails
// with a "conflict:" error when the file changed since baseVersion, unless
// force is set.
func (m *Memories) Save(id, file string, edit memstore.MemoryEdit, baseVersion string, force bool) (memstore.Memory, error) {
	return m.store.SaveMemory(id, file, edit, baseVersion, force)
}

// Create writes a new memory and adds it to MEMORY.md.
func (m *Memories) Create(id string, memory memstore.NewMemory) (memstore.Memory, error) {
	return m.store.CreateMemory(id, memory)
}

// Rename renames a memory, and updates MEMORY.md and the [[links]] to it.
func (m *Memories) Rename(id, file, newName string) (memstore.RenameResult, error) {
	return m.store.RenameMemory(id, file, newName)
}

// Delete asks, then moves a memory to the Trash and drops its index line.
// It returns false when the user kept it.
func (m *Memories) Delete(ctx context.Context, id, file string) (bool, error) {
	res, err := mygo.Dialog.Message(mygo.MessageOptions{
		Parent:             mygo.CallerWindow(ctx),
		Type:               mygo.MessageWarning,
		Message:            fmt.Sprintf("Move “%s” to the Trash?", strings.TrimSuffix(file, ".md")),
		Detail:             "Its line in MEMORY.md is removed too. You can put the file back from the Trash.",
		Buttons:            []string{"Move to Trash", "Cancel"},
		DefaultButton:      0,
		CancelButton:       1,
		DestructiveButtons: []int{0},
	})
	if err != nil || res.Button != 0 {
		return false, err
	}
	if err := m.store.DeleteMemory(id, file); err != nil {
		return false, err
	}
	return true, nil
}

// DeleteAll moves every memory of a project, and its MEMORY.md, to the
// Trash, once the user confirms. It reports whether they did.
func (m *Memories) DeleteAll(ctx context.Context, id string) (bool, error) {
	p, err := m.store.Project(id)
	if err != nil {
		return false, err
	}
	detail := "MEMORY.md goes to the Trash, where you can put it back."
	if p.MemoryCount > 0 {
		detail = fmt.Sprintf("%d %s and MEMORY.md go to the Trash, where you can put them back.", p.MemoryCount, plural(p.MemoryCount, "memory", "memories"))
	}
	res, err := mygo.Dialog.Message(mygo.MessageOptions{
		Parent:             mygo.CallerWindow(ctx),
		Type:               mygo.MessageWarning,
		Message:            fmt.Sprintf("Move all memories of “%s” to the Trash?", p.Name),
		Detail:             detail,
		Buttons:            []string{"Move to Trash", "Cancel"},
		DefaultButton:      0,
		CancelButton:       1,
		DestructiveButtons: []int{0},
	})
	if err != nil || res.Button != 0 {
		return false, err
	}
	if _, err := m.store.DeleteAllMemories(id); err != nil {
		return false, err
	}
	return true, nil
}

func plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}

// Transfer copies a memory to another project, or moves it.
func (m *Memories) Transfer(id, file, toID string, move bool) (memstore.Memory, error) {
	return m.store.TransferMemory(id, file, toID, move)
}

// SaveIndex writes a project's MEMORY.md.
func (m *Memories) SaveIndex(id, raw, baseVersion string, force bool) (memstore.Index, error) {
	return m.store.SaveIndex(id, raw, baseVersion, force)
}

// Fix repairs one issue.
func (m *Memories) Fix(id string, issue memstore.Issue) error { return m.store.FixIssue(id, issue) }

// FixAll repairs every fixable issue of a project, or with kind set only
// the issues of that kind, and returns how many.
func (m *Memories) FixAll(id string, kind memstore.IssueKind) (int, error) {
	return m.store.FixAll(id, kind)
}

// Search finds memories containing every word of query, in one project or,
// with projectID empty, in all of them.
func (m *Memories) Search(query, projectID string) ([]memstore.SearchHit, error) {
	return m.store.Search(query, projectID, 300)
}

// Instructions lists the CLAUDE.md and rules files of a project and the
// user's.
func (m *Memories) Instructions(id string) ([]memstore.InstructionFile, error) {
	return m.store.Instructions(id)
}

// ReadInstruction reads an instructions file.
func (m *Memories) ReadInstruction(id, path string) (memstore.TextFile, error) {
	return m.store.ReadInstruction(id, path)
}

// SaveInstruction writes an instructions file.
func (m *Memories) SaveInstruction(id, path, content, baseVersion string, force bool) (memstore.TextFile, error) {
	return m.store.SaveInstruction(id, path, content, baseVersion, force)
}

// pathOf returns the path of a memory, of MEMORY.md (file "MEMORY.md"), or
// of the memory directory (file "").
func (m *Memories) pathOf(id, file string) (string, error) {
	p, err := m.store.Project(id)
	if err != nil {
		return "", err
	}
	switch file {
	case "":
		return p.MemoryDir, nil
	case memstore.IndexFile:
		return filepath.Join(p.MemoryDir, memstore.IndexFile), nil
	}
	mem, err := m.store.Memory(id, file)
	if err != nil {
		return "", err
	}
	return mem.Path, nil
}

// Reveal shows a memory, MEMORY.md or the memory directory in Finder.
func (m *Memories) Reveal(id, file string) error {
	path, err := m.pathOf(id, file)
	if err != nil {
		return err
	}
	if _, err := os.Stat(path); err != nil {
		path = filepath.Dir(path) // a project without memories yet
	}
	mygo.Shell.ShowItemInFolder(path)
	return nil
}

// OpenExternal opens a memory, or MEMORY.md, in the default app for it.
func (m *Memories) OpenExternal(id, file string) error {
	path, err := m.pathOf(id, file)
	if err != nil {
		return err
	}
	return mygo.Shell.OpenPath(path)
}

// QuickLook previews a memory with Quick Look.
func (m *Memories) QuickLook(id, file string) error {
	path, err := m.pathOf(id, file)
	if err != nil {
		return err
	}
	return mygo.Shell.PreviewItem(path)
}

// OpenProjectFolder opens the project's own directory in Finder.
func (m *Memories) OpenProjectFolder(id string) error {
	p, err := m.store.Project(id)
	if err != nil {
		return err
	}
	if st, err := os.Stat(p.Path); err != nil || !st.IsDir() {
		return fmt.Errorf("%s no longer exists", p.DisplayPath)
	}
	return mygo.Shell.OpenPath(p.Path)
}

// RevealInstruction shows an instructions file in Finder.
func (m *Memories) RevealInstruction(id, path string) error {
	files, err := m.store.Instructions(id)
	if err != nil {
		return err
	}
	for _, f := range files {
		if f.Path == path {
			if !f.Exists {
				path = filepath.Dir(path)
			}
			mygo.Shell.ShowItemInFolder(path)
			return nil
		}
	}
	return errors.New("not an instructions file of this project")
}

// CopyText puts text on the clipboard.
func (m *Memories) CopyText(text string) { mygo.Clipboard.WriteText(text) }

// MenuAction is what the user chose in a context menu, for the page to do.
type MenuAction struct {
	Action    string `json:"action"`
	ProjectID string `json:"projectId"`
	File      string `json:"file,omitzero"`
}

// Action is sent when a menu item asks the page to act, as Rename… does.
var Action = mygo.NewEvent[MenuAction]("menu:action")

// Command is sent when an item of the menu bar is chosen.
var Command = mygo.NewEvent[string]("command")

// MenuAnchor is where a menu opens, in the page's CSS pixels, as under
// the button that opened it.
type MenuAnchor struct {
	X int `json:"x"`
	Y int `json:"y"`
}

// popup shows menu at the anchor, or at the mouse when there is none.
func popup(menu *mygo.Menu, win *mygo.Window, at *MenuAnchor) {
	if at != nil && win != nil {
		// The page is never zoomed, so its CSS pixels are the window's
		// points that PopupAt takes.
		menu.PopupAt(win, at.X, at.Y)
		return
	}
	menu.Popup(win)
}

// ShowMemoryMenu shows the context menu of a memory, at the anchor or at
// the mouse.
func (m *Memories) ShowMemoryMenu(ctx context.Context, id, file string, at *MenuAnchor) error {
	win := mygo.CallerWindow(ctx)
	mem, err := m.store.Memory(id, file)
	if err != nil {
		return err
	}
	projects, err := m.store.Projects()
	if err != nil {
		return err
	}
	slices.SortFunc(projects, func(a, b memstore.Project) int {
		return strings.Compare(strings.ToLower(a.DisplayPath), strings.ToLower(b.DisplayPath))
	})
	act := func(action string) func(*mygo.MenuItem, *mygo.Window) {
		return func(*mygo.MenuItem, *mygo.Window) {
			_ = Action.Emit(win, MenuAction{Action: action, ProjectID: id, File: file})
		}
	}
	transfer := func(move bool) []*mygo.MenuItem {
		var items []*mygo.MenuItem
		for _, p := range projects {
			if p.ID == id {
				continue
			}
			badge := ""
			if p.MemoryCount > 0 {
				badge = fmt.Sprint(p.MemoryCount)
			}
			items = append(items, &mygo.MenuItem{
				Label: p.DisplayPath,
				Badge: badge,
				Click: func(*mygo.MenuItem, *mygo.Window) {
					go func() {
						if _, err := m.store.TransferMemory(id, file, p.ID, move); err != nil {
							mygo.Dialog.Error("Could not "+map[bool]string{false: "copy", true: "move"}[move]+" the memory", err.Error())
							return
						}
						if move {
							_ = Action.Emit(win, MenuAction{Action: "moved", ProjectID: p.ID, File: file})
						}
					}()
				},
			})
		}
		return items
	}
	menu := mygo.NewMenu([]*mygo.MenuItem{
		{Label: "Open in Default App", Click: func(*mygo.MenuItem, *mygo.Window) { go mygo.Shell.OpenPath(mem.Path) }},
		{Label: "Reveal in Finder", Click: func(*mygo.MenuItem, *mygo.Window) { mygo.Shell.ShowItemInFolder(mem.Path) }},
		{Label: "Quick Look", Click: func(*mygo.MenuItem, *mygo.Window) { go mygo.Shell.PreviewItem(mem.Path) }},
		mygo.Separator(),
		{Label: "Copy Path", Click: func(*mygo.MenuItem, *mygo.Window) { mygo.Clipboard.WriteText(mem.Path) }},
		{Label: "Copy Link", Subtitle: "[[" + linkName(mem) + "]]", Click: func(*mygo.MenuItem, *mygo.Window) {
			mygo.Clipboard.WriteText("[[" + linkName(mem) + "]]")
		}},
		mygo.Separator(),
		{Label: "Rename…", Click: act("rename")},
		{Label: "Copy to Project", Submenu: transfer(false)},
		{Label: "Move to Project", Submenu: transfer(true)},
		mygo.Separator(),
		{Label: "Move to Trash…", Click: act("delete")},
	})
	popup(menu, win, at)
	return nil
}

func linkName(m memstore.Memory) string {
	if m.Name != "" {
		return m.Name
	}
	return strings.TrimSuffix(m.File, ".md")
}

// ShowProjectMenu shows the context menu of a project. The page keeps the
// pins, so it says whether the project is pinned.
func (m *Memories) ShowProjectMenu(ctx context.Context, id string, pinned bool, at *MenuAnchor) error {
	win := mygo.CallerWindow(ctx)
	p, err := m.store.Project(id)
	if err != nil {
		return err
	}
	_, statErr := os.Stat(p.Path)
	pin := MenuAction{Action: "pin", ProjectID: id}
	pinLabel := "Pin Project"
	if pinned {
		pin.Action, pinLabel = "unpin", "Unpin Project"
	}
	menu := mygo.NewMenu([]*mygo.MenuItem{
		{Label: "New Memory…", Click: func(*mygo.MenuItem, *mygo.Window) {
			_ = Action.Emit(win, MenuAction{Action: "new", ProjectID: id})
		}},
		{Label: pinLabel, Click: func(*mygo.MenuItem, *mygo.Window) { _ = Action.Emit(win, pin) }},
		mygo.Separator(),
		{Label: "Open Project Folder", Disabled: statErr != nil || p.Custom, Click: func(*mygo.MenuItem, *mygo.Window) { go mygo.Shell.OpenPath(p.Path) }},
		{Label: "Reveal Memory Folder in Finder", Click: func(*mygo.MenuItem, *mygo.Window) { _ = m.Reveal(id, "") }},
		mygo.Separator(),
		{Label: "Copy Project Path", Click: func(*mygo.MenuItem, *mygo.Window) { mygo.Clipboard.WriteText(p.Path) }},
		{Label: "Copy Memory Folder Path", Click: func(*mygo.MenuItem, *mygo.Window) { mygo.Clipboard.WriteText(p.MemoryDir) }},
		mygo.Separator(),
		{Label: "Move All Memories to Trash…", Disabled: p.MemoryCount == 0 && !p.HasIndex, Click: func(*mygo.MenuItem, *mygo.Window) {
			_ = Action.Emit(win, MenuAction{Action: "delete-all", ProjectID: id})
		}},
	})
	popup(menu, win, at)
	return nil
}

// Appearance returns the appearance the user picked: "system", "light"
// or "dark".
func (m *Memories) Appearance() string { return string(mygo.Theme.Source()) }

// ShowAppearanceMenu shows the menu that picks the appearance, at the
// anchor or at the mouse.
func (m *Memories) ShowAppearanceMenu(ctx context.Context, at *MenuAnchor) {
	popup(mygo.NewMenu(appearanceItems(false)), mygo.CallerWindow(ctx), at)
}

// Choice is the user's answer about unsaved changes.
type Choice string

const (
	ChoiceSave    Choice = "save"
	ChoiceDiscard Choice = "discard"
	ChoiceCancel  Choice = "cancel"
)

// AskUnsaved asks what to do with the unsaved changes of what, before the
// page leaves it.
func (m *Memories) AskUnsaved(ctx context.Context, what string) (Choice, error) {
	return askUnsaved(mygo.CallerWindow(ctx), what)
}

func askUnsaved(win *mygo.Window, what string) (Choice, error) {
	res, err := mygo.Dialog.Message(mygo.MessageOptions{
		Parent:             win,
		Type:               mygo.MessageWarning,
		Message:            fmt.Sprintf("Do you want to save the changes you made to “%s”?", what),
		Detail:             "Your changes will be lost if you don’t save them.",
		Buttons:            []string{"Save", "Cancel", "Don’t Save"},
		DefaultButton:      0,
		CancelButton:       1,
		DestructiveButtons: []int{2},
	})
	if err != nil {
		return ChoiceCancel, err
	}
	switch res.Button {
	case 0:
		return ChoiceSave, nil
	case 2:
		return ChoiceDiscard, nil
	}
	return ChoiceCancel, nil
}

// ConflictChoice is the user's answer when a file changed on disk.
type ConflictChoice string

const (
	ConflictOverwrite ConflictChoice = "overwrite"
	ConflictReload    ConflictChoice = "reload"
	ConflictCancel    ConflictChoice = "cancel"
)

// AskConflict asks what to do when saving would overwrite changes made on
// disk since the page read what.
func (m *Memories) AskConflict(ctx context.Context, what string) (ConflictChoice, error) {
	res, err := mygo.Dialog.Message(mygo.MessageOptions{
		Parent:             mygo.CallerWindow(ctx),
		Type:               mygo.MessageWarning,
		Message:            fmt.Sprintf("“%s” changed on disk", what),
		Detail:             "Claude or another app changed it after you opened it. Overwrite those changes with yours, or reload and lose your edits?",
		Buttons:            []string{"Overwrite", "Cancel", "Reload"},
		DefaultButton:      1,
		CancelButton:       1,
		DestructiveButtons: []int{0, 2},
	})
	if err != nil {
		return ConflictCancel, err
	}
	switch res.Button {
	case 0:
		return ConflictOverwrite, nil
	case 2:
		return ConflictReload, nil
	}
	return ConflictCancel, nil
}

// SetEdited tells whether the page has unsaved changes, and in what: the
// close button shows it, and closing the window asks first.
func (m *Memories) SetEdited(ctx context.Context, edited bool, what string) {
	m.mu.Lock()
	m.edited, m.editing = edited, what
	m.mu.Unlock()
	if win := mygo.CallerWindow(ctx); win != nil {
		win.SetDocumentEdited(edited)
	}
}

// FinishClose closes the window, or quits, once the page saved what a
// close was waiting for.
func (m *Memories) FinishClose(ctx context.Context, quit bool) {
	m.mu.Lock()
	m.closing = true
	m.mu.Unlock()
	if quit {
		mygo.App.Quit()
		return
	}
	if win := mygo.CallerWindow(ctx); win != nil {
		win.Close()
	}
}

// CloseRequest tells the page to save before the window closes.
type CloseRequest struct {
	Quit bool `json:"quit"`
}

// SaveAndClose is sent when the user chose Save while closing.
var SaveAndClose = mygo.NewEvent[CloseRequest]("save-and-close")

// guardClose keeps a window with unsaved changes open until the user says
// what to do with them.
func (m *Memories) guardClose(win *mygo.Window) {
	mygo.App.OnBeforeQuit(func(*mygo.QuitEvent) {
		m.mu.Lock()
		m.quitting = true
		m.mu.Unlock()
	})
	mygo.App.OnQuitCanceled(func() {
		m.mu.Lock()
		m.quitting = false
		m.mu.Unlock()
	})
	win.OnClose(func(e *mygo.CloseEvent) {
		m.mu.Lock()
		edited, closing, quitting, what := m.edited, m.closing, m.quitting, m.editing
		m.mu.Unlock()
		if !edited || closing {
			return
		}
		e.PreventDefault()
		go func() {
			choice, _ := askUnsaved(win, what)
			switch choice {
			case ChoiceSave:
				_ = SaveAndClose.Emit(win, CloseRequest{Quit: quitting})
			case ChoiceDiscard:
				m.mu.Lock()
				m.closing = true
				m.mu.Unlock()
				if quitting {
					mygo.App.Quit()
				} else {
					win.Close()
				}
			default:
				m.mu.Lock()
				m.quitting = false
				m.mu.Unlock()
			}
		}()
	})
}
