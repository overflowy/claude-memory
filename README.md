<div align="center">

<img src="resources/icon.png" alt="" width="112">

# Claude Memory

A Mac app for reading and editing Claude Code's auto memory across all your projects.

<br>

<img src="docs/screenshot.png" alt="Claude Memory showing a project's memories in a list, with one memory open in the editor" width="880">

</div>

<br>

---

Claude Code keeps a memory directory per project in `~/.claude/projects/<project>/memory/`. Each memory is a Markdown file with YAML frontmatter, and `MEMORY.md` indexes them. Claude reads the index at the start of every session and opens a memory file when its index line looks relevant. This app shows all of it in one window and lets you fix what Claude got wrong.

It is a [MyGo](https://github.com/egoist/mygo) app. The backend is Go, the window is the system WebKit view, and the frontend is React.

## What it does

- Lists every project Claude Code has a directory for. It recovers each project's real path from the session logs, so `-Users-me-my-app` shows as `~/my-app` even when the folder name has dashes in it. You can pin the projects you open most to the top of the sidebar.
- Shows a project's memories with their type, description, index line and last change. You can filter by type and sort.
- Edits a memory's description, type, index title and hook, and body. The body editor is CodeMirror with Markdown highlighting. Typing `[[` offers the project's other memories, and Cmd-click on a link opens it. Preview mode renders the Markdown, and the footer lists the memories that link here.
- Follows the system's light or dark appearance, or keeps the one you pick in View > Appearance or with the button at the bottom of the sidebar.
- Edits `MEMORY.md` directly. Meters show lines and bytes against the limit Claude Code loads, which is 200 lines or 25 KB. Lines past the cut are dimmed under a marker, and lines that point to missing files get a red underline. In preview mode, a line's link opens its memory.
- Edits the instruction files Claude Code loads beside memory: the project's `CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md` and `.claude/rules/`, plus your own `~/.claude/CLAUDE.md` and rules. The managed policy file shows read-only. Preview mode renders the Markdown, and a relative link to another of these files opens it.
- Checks each project and fixes what it can in one click. It catches index lines that point to missing files, memories missing from the index, duplicate lines, an index past the load limit, frontmatter that is not valid YAML, missing fields, unknown types and names that differ from file names. `[[links]]` to memories that don't exist yet are listed so you can write them.
- Searches every memory in every project. The sidebar shows how many hits each project has.
- Renames a memory. The file, its frontmatter name, its index line and every `[[link]]` to it change together.
- Creates, copies and moves memories between projects. Deleting moves the file to the Trash and removes its index line. A project's context menu can move all its memories, and its MEMORY.md, to the Trash at once.
- Follows changes on disk. When a running Claude session writes a memory, the list updates within a second. If you are editing that memory, a banner offers the disk version, and saving over it asks first.

## How it treats your files

The app changes only the lines you edit. Saving a new description rewrites the `description:` line and `metadata.modified`, and keeps every other key, such as `originSessionId`, byte for byte. I checked this against copies of 120 real memories. Saving one unchanged leaves the file identical, and changing a description changes exactly two lines.

Every write goes to a temporary file that is then renamed over the original, so Claude never reads a half-written memory. Each save compares the file with the version you opened. If Claude changed it in between, the app asks whether to overwrite or reload. Edits to `MEMORY.md` that the app makes for you, such as adding a line, read the file just before writing, so lines Claude added a moment earlier survive.

Claude sometimes writes a description with an unquoted `: ` in it, which strict YAML parsers reject. The app still reads those files, flags them in Health, and quotes the values when you save or fix them.

The app reads `$CLAUDE_CONFIG_DIR` when it is set, and `~/.claude` otherwise. If your settings set `autoMemoryDirectory`, that directory shows as its own entry.

## Keyboard

| Keys | Action |
|---|---|
| Cmd-N | New memory |
| Cmd-S | Save |
| Cmd-F, Cmd-P | Search all memories and projects |
| Cmd-1 to Cmd-4 | Memories, Index, Instructions, Health |
| Shift-Cmd-P | Toggle preview |
| Shift-Cmd-R | Rename |
| Cmd-Delete | Move to Trash |
| Option-Cmd-R | Reveal in Finder |
| Shift-Cmd-E | Show projects without memories |
| Cmd-R | Reread everything from disk |

Right-click a memory or a project for more, such as pinning a project, copying a memory to another project or copying its `[[link]]`.

## Development

You need Go 1.27.3 or later and Bun.

```sh
bun install
bun run dev      # the app with live reload
bun run build    # build/darwin-arm64/Claude Memory.app and a .dmg
```

The code is split in three parts:

- `internal/memstore` reads and writes memories, indexes and instruction files. It has no UI code and most of the logic lives here.
- `main.go` and `service.go` hold the MyGo app. That covers the window, the menus, the service the page calls, and the file watcher.
- `src/` is the React frontend. `src/mygo.ts` is generated from the Go service by `mygo generate`, so don't edit it.

### Tests

```sh
go test -race ./...
MEMSTORE_REAL=1 go test ./internal/memstore -run Real -v
bun run typecheck
bun run doctor
```

The second command reads your real `~/.claude` without writing to it. It edits copies of every memory in a temporary directory and checks that edits stay surgical.

`bun run doctor` runs [React Doctor](https://react.doctor) on all of `src/` and fails on any finding, warnings included. Its settings are in `doctor.config.json`. Where a finding is wrong, a `react-doctor-disable-next-line` comment turns it off for that line, with the reason next to it.

To drive the running app from a script, build with the `e2e` tag, which links MyGo's automation plugin. Release builds leave it out. Point the app at a copy of your data first:

```sh
cp -R ~/.claude/projects /tmp/sandbox/projects   # the app writes where it points
GOFLAGS=-tags=e2e CLAUDE_CONFIG_DIR=/tmp/sandbox MYGO_AUTOMATION=/tmp/sandbox/app.sock bun run dev
mygo-automation open --socket /tmp/sandbox/app.sock
mygo-automation eval 'document.title'
mygo-automation menu File Save
```

Pages don't take synthetic key presses in this version of the plugin, so scripts change the page with `eval`. Native alerts, such as the save or discard sheet, can be answered with System Events once your terminal has Accessibility access.

### Signing

macOS remembers the access you give an app, such as to your Documents folder, by the app's signature. An ad hoc signature names the exact build, so macOS asks again after every rebuild. Run this once per Mac to stop that:

```sh
scripts/make-signing-cert.sh
```

It creates a self-signed certificate named "Claude Memory Signing" in your login keychain. When the keychain has the certificate whose SHA-1 is `SIGNING_CERT` in `signing.ts`, `bun run build` and `bun run dev` sign with it. The signature then names the bundle identifier and the certificate, and every build matches it. Without the certificate, the build signs ad hoc and prints a warning. After you switch, macOS asks for access one more time and then remembers it.

The release workflow signs with the same certificate, so people who download a new release keep their permissions too. A certificate made on another Mac has a different SHA-1. To sign your own builds with yours, put its SHA-1 in `signing.ts`. `scripts/make-signing-cert.sh --github` also stores the certificate and its key as the repository secrets that the workflow reads.

### Releasing

`.github/workflows/checks.yml` runs the checks from Tests on every push to `main` and every pull request. To release, let `bun pm version` bump the version in `package.json`, commit it and tag the commit, then push both:

```sh
bun pm version patch    # or minor, or major
git push origin main v0.1.1
```

The tag starts `.github/workflows/release.yml`. It checks that the tag matches `package.json`, runs the checks, builds the app for Apple silicon and signs it. It fails if the app isn't signed with `SIGNING_CERT`. Then it publishes a GitHub release with the `.dmg`. The release notes start with `.github/release-notes.md`, which tells people how to open an app that Apple hasn't notarized.

## License

MIT. See [LICENSE](LICENSE).
