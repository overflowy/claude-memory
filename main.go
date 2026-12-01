package main

import (
	"context"
	"errors"
	"io"
	"log"
	"os"
	"path"
	"slices"
	"strings"
	"time"

	"claude-memory/internal/memstore"

	"github.com/egoist/mygo"
)

// Change tells the page which projects and memories changed on disk.
type Change struct {
	// Projects are the IDs of the projects whose memory changed.
	Projects []string `json:"projects"`
	// Files are the memory files that changed, as "projectID/file".
	Files []string `json:"files"`
	// Structure is set when projects or memory directories came or went.
	Structure bool `json:"structure"`
}

// Changed is sent when memory files change on disk, as Claude writes them.
var Changed = mygo.NewEvent[Change]("store:changed")

func main() {
	store := memstore.New(memstore.DefaultConfigDir())
	store.Trash = mygo.Shell.TrashItem
	svc := &Memories{store: store}
	mygo.Bind(svc)

	if !mygo.App.RequestSingleInstanceLock() {
		return
	}

	var win *mygo.Window
	mygo.App.OnSecondInstance(func([]string, string) {
		if win != nil && !win.IsDestroyed() {
			win.Show()
			win.Focus()
		}
	})

	mygo.App.WhenReady(func() {
		mygo.Theme.SetSource(loadAppearance()) // before the window shows, so it does not flash
		win = mygo.NewWindow(mygo.WindowOptions{
			Title:          "Claude Memory",
			Width:          1320,
			Height:         820,
			MinWidth:       900,
			MinHeight:      560,
			TitleBarStyle:  mygo.TitleBarHidden,
			TitleBarHeight: 52,
			Transparent:    true,
			Vibrancy:       mygo.VibrancySidebar,
			// The page's --bg in src/style.css.
			BackgroundColor: "light-dark(#f5f5f4, #1c1c1e)",
			StateKey:        "main",
			URL:             "/",
		})
		svc.guardClose(win)
		mygo.App.SetMenu(appMenu(win))
		go watch(context.Background(), store)
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}

func appMenu(win *mygo.Window) *mygo.Menu {
	cmd := func(name string) func(*mygo.MenuItem, *mygo.Window) {
		return func(*mygo.MenuItem, *mygo.Window) { _ = Command.Emit(win, name) }
	}
	view := []*mygo.MenuItem{
		{Label: "Memories", Accelerator: "CmdOrCtrl+1", Click: cmd("tab:memories")},
		{Label: "Index", Accelerator: "CmdOrCtrl+2", Click: cmd("tab:index")},
		{Label: "Instructions", Accelerator: "CmdOrCtrl+3", Click: cmd("tab:instructions")},
		{Label: "Health", Accelerator: "CmdOrCtrl+4", Click: cmd("tab:health")},
		mygo.Separator(),
		{Label: "Toggle Preview", Accelerator: "CmdOrCtrl+Shift+P", Click: cmd("toggle-preview")},
		{Label: "Show Empty Projects", Accelerator: "CmdOrCtrl+Shift+E", Click: cmd("toggle-empty")},
		{Label: "Refresh", Accelerator: "CmdOrCtrl+R", Click: cmd("refresh")},
		mygo.Separator(),
		{Label: "Sort Memories By", Submenu: sortItems(func() *mygo.Window { return win }, "recent", true)},
		{Label: "Appearance", Submenu: appearanceItems(true)},
		mygo.Separator(),
		{Role: mygo.RoleResetZoom},
		{Role: mygo.RoleZoomIn},
		{Role: mygo.RoleZoomOut},
		mygo.Separator(),
		{Role: mygo.RoleToggleFullScreen},
	}
	if !mygo.App.IsPackaged() {
		view = append(view, mygo.Separator(), &mygo.MenuItem{Role: mygo.RoleToggleDevTools})
	}
	return mygo.NewMenu([]*mygo.MenuItem{
		{Role: mygo.RoleAppMenu},
		{Label: "File", Submenu: []*mygo.MenuItem{
			{Label: "New Memory…", Accelerator: "CmdOrCtrl+N", Click: cmd("new-memory")},
			{Label: "Save", Accelerator: "CmdOrCtrl+S", Click: cmd("save")},
			{Label: "Revert to Saved", Click: cmd("revert")},
			mygo.Separator(),
			{Label: "Rename…", Accelerator: "CmdOrCtrl+Shift+R", Click: cmd("rename")},
			{Label: "Open in Default App", Accelerator: "CmdOrCtrl+Shift+O", Click: cmd("open-external")},
			{Label: "Reveal in Finder", Accelerator: "CmdOrCtrl+Alt+R", Click: cmd("reveal")},
			mygo.Separator(),
			{Label: "Move to Trash…", Accelerator: "CmdOrCtrl+Backspace", Click: cmd("delete")},
			mygo.Separator(),
			{Role: mygo.RoleClose},
		}},
		{Role: mygo.RoleEditMenu},
		{Label: "Find", Submenu: []*mygo.MenuItem{
			{Label: "Search All Memories", Accelerator: "CmdOrCtrl+F", Click: cmd("search-all")},
			{Label: "Go to Project…", Accelerator: "CmdOrCtrl+P", Click: cmd("go-to-project")},
		}},
		{Label: "View", Submenu: view},
		{Role: mygo.RoleWindowMenu},
	})
}

// watchSource is a directory whose memory files the app follows.
type watchSource struct {
	root string
	// locate maps a path relative to root to a project ID and a memory
	// file ("" for a directory), or ok false for what is not memory.
	locate func(rel string, isDir bool) (id, file string, ok bool)
}

func sources(store *memstore.Store) []watchSource {
	out := []watchSource{{
		root: store.ProjectsDir(),
		locate: func(rel string, isDir bool) (string, string, bool) {
			parts := strings.Split(rel, "/")
			switch {
			case len(parts) == 1:
				return parts[0], "", isDir
			case len(parts) == 2:
				return parts[0], "", isDir && parts[1] == "memory"
			case len(parts) == 3 && parts[1] == "memory":
				return parts[0], parts[2], !isDir && strings.HasSuffix(parts[2], ".md")
			}
			return "", "", false
		},
	}}
	if dir := store.CustomDir(); dir != "" {
		out = append(out, watchSource{
			root: dir,
			locate: func(rel string, isDir bool) (string, string, bool) {
				return memstore.CustomProjectID, rel, !isDir && !strings.Contains(rel, "/") && strings.HasSuffix(rel, ".md")
			},
		})
	}
	return out
}

// watch reports changes to memory files until ctx ends, starting a watch
// again when it stops, as when its directory is replaced.
func watch(ctx context.Context, store *memstore.Store) {
	for _, src := range sources(store) {
		go func() {
			for ctx.Err() == nil {
				if err := src.follow(ctx); err != nil && !errors.Is(err, context.Canceled) && !errors.Is(err, io.EOF) {
					log.Printf("watching %s: %v", src.root, err)
				}
				select {
				case <-ctx.Done():
				case <-time.After(3 * time.Second):
				}
			}
		}()
	}
}

// follow watches the source's project and memory directories, and nothing
// else: session logs beside them change all the time.
func (src watchSource) follow(ctx context.Context) error {
	if _, err := os.Stat(src.root); err != nil {
		return err
	}
	w, err := mygo.WatchFiles(ctx, src.root, mygo.FileWatchOptions{
		Recursive: true,
		Debounce:  120 * time.Millisecond,
		Ignore: func(rel string, isDir bool) bool {
			if strings.HasPrefix(path.Base(rel), ".") {
				return true // atomic saves' temporary files
			}
			_, _, ok := src.locate(rel, isDir)
			return !ok
		},
	})
	if err != nil {
		return err
	}
	defer w.Close()
	_ = Changed.Broadcast(Change{Projects: []string{}, Files: []string{}, Structure: true}) // what changed while not watching
	for {
		events, err := w.Next(ctx)
		if err != nil {
			return err
		}
		c := Change{Projects: []string{}, Files: []string{}}
		for _, e := range events {
			if e.Path == "." {
				c.Structure = true
				continue
			}
			id, file, ok := src.locate(e.Path, e.IsDir)
			if !ok {
				continue
			}
			if !slices.Contains(c.Projects, id) {
				c.Projects = append(c.Projects, id)
			}
			if file == "" {
				c.Structure = true
			} else if f := id + "/" + file; !slices.Contains(c.Files, f) {
				c.Files = append(c.Files, f)
			}
		}
		if len(c.Projects) > 0 || c.Structure {
			_ = Changed.Broadcast(c)
		}
	}
}
