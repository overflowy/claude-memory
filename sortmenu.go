package main

import (
	"context"
	"sync"

	"github.com/egoist/mygo"
)

// The order of the memory list. The page keeps it; the menus show it and
// send the page "sort:<value>" commands.

var sortChoices = []struct{ Value, Label string }{
	{"recent", "Recently Changed"},
	{"index", "Index Order"},
	{"name", "Title"},
}

// sortMenu holds the View menu's sort items, to check the one the page
// says is in use.
var sortMenu struct {
	mu    sync.Mutex
	items map[string]*mygo.MenuItem
}

// sortItems are the radio items that pick the order, with current checked.
// With remember set they are the View menu's, which SyncSort keeps checked.
func sortItems(win func() *mygo.Window, current string, remember bool) []*mygo.MenuItem {
	var items []*mygo.MenuItem
	byValue := map[string]*mygo.MenuItem{}
	for _, c := range sortChoices {
		it := &mygo.MenuItem{
			Label:   c.Label,
			Type:    mygo.MenuItemRadio,
			Checked: c.Value == current,
			Click: func(*mygo.MenuItem, *mygo.Window) {
				_ = Command.Emit(win(), "sort:"+c.Value)
			},
		}
		items = append(items, it)
		byValue[c.Value] = it
	}
	if remember {
		sortMenu.mu.Lock()
		sortMenu.items = byValue
		sortMenu.mu.Unlock()
	}
	return items
}

// SyncSort shows the order the page uses as checked in the View menu.
func (m *Memories) SyncSort(sort string) {
	sortMenu.mu.Lock()
	defer sortMenu.mu.Unlock()
	for v, it := range sortMenu.items {
		it.SetChecked(v == sort)
	}
}

// ShowSortMenu shows the menu that picks the order of the memory list, at
// the anchor or at the mouse.
func (m *Memories) ShowSortMenu(ctx context.Context, current string, at *MenuAnchor) {
	win := mygo.CallerWindow(ctx)
	popup(mygo.NewMenu(sortItems(func() *mygo.Window { return win }, current, false)), win, at)
}
