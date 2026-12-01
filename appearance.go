package main

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"sync"

	"github.com/egoist/mygo"
)

// The app's light or dark appearance, which can differ from the system's
// and is kept between launches in settings.json in the app's data folder.

type appearanceChoice struct {
	Source mygo.ThemeSource
	Label  string
}

// appearanceChoices are the appearances the user can pick, in menu order.
var appearanceChoices = []appearanceChoice{
	{mygo.ThemeSystem, "Use System Setting"},
	{mygo.ThemeLight, "Light"},
	{mygo.ThemeDark, "Dark"},
}

// AppearanceChanged tells the page the appearance the user picked:
// "system", "light" or "dark".
var AppearanceChanged = mygo.NewEvent[string]("appearance")

// appearanceMenu holds the View menu's appearance items, to check the one
// picked elsewhere, as in the sidebar's menu.
var appearanceMenu struct {
	mu    sync.Mutex
	items map[mygo.ThemeSource]*mygo.MenuItem
}

type settings struct {
	Appearance mygo.ThemeSource `json:"appearance,omitzero"`
}

func settingsPath() (string, error) {
	dir, err := mygo.App.Path(mygo.PathUserData)
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "settings.json"), nil
}

func validAppearance(s mygo.ThemeSource) bool {
	return slices.ContainsFunc(appearanceChoices, func(c appearanceChoice) bool { return c.Source == s })
}

// loadAppearance reads the saved appearance, the system's when there is
// none or it cannot be read.
func loadAppearance() mygo.ThemeSource {
	path, err := settingsPath()
	if err != nil {
		return mygo.ThemeSystem
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return mygo.ThemeSystem
	}
	var s settings
	if json.Unmarshal(b, &s) != nil || !validAppearance(s.Appearance) {
		return mygo.ThemeSystem
	}
	return s.Appearance
}

// saveAppearance writes the appearance to the settings file, keeping any
// other settings in it, through a temporary file renamed over it.
func saveAppearance(src mygo.ThemeSource) error {
	path, err := settingsPath()
	if err != nil {
		return err
	}
	all := map[string]any{}
	if b, err := os.ReadFile(path); err == nil {
		_ = json.Unmarshal(b, &all)
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	all["appearance"] = src
	b, err := json.MarshalIndent(all, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".settings-*.json")
	if err != nil {
		return err
	}
	if _, err := tmp.Write(append(b, '\n')); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	return os.Rename(tmp.Name(), path)
}

// setAppearance applies an appearance, saves it, and shows it as picked in
// the View menu and the page.
func setAppearance(src mygo.ThemeSource) error {
	if !validAppearance(src) {
		return errors.New("unknown appearance: " + string(src))
	}
	mygo.Theme.SetSource(src)
	appearanceMenu.mu.Lock()
	for s, it := range appearanceMenu.items {
		it.SetChecked(s == src)
	}
	appearanceMenu.mu.Unlock()
	_ = AppearanceChanged.Broadcast(string(src))
	return saveAppearance(src)
}

// appearanceItems are the radio items that pick the appearance. With
// remember set they are the View menu's, which setAppearance keeps checked.
func appearanceItems(remember bool) []*mygo.MenuItem {
	cur := mygo.Theme.Source()
	var items []*mygo.MenuItem
	byName := map[mygo.ThemeSource]*mygo.MenuItem{}
	for _, c := range appearanceChoices {
		it := &mygo.MenuItem{
			Label:   c.Label,
			Type:    mygo.MenuItemRadio,
			Checked: c.Source == cur,
			Click: func(*mygo.MenuItem, *mygo.Window) {
				go func() {
					if err := setAppearance(c.Source); err != nil {
						mygo.Dialog.Error("Could not save the appearance", err.Error())
					}
				}()
			},
		}
		items = append(items, it)
		byName[c.Source] = it
	}
	if remember {
		appearanceMenu.mu.Lock()
		appearanceMenu.items = byName
		appearanceMenu.mu.Unlock()
	}
	return items
}
