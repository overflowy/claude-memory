import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Memories, events, type AppInfo, type Memory, type Project, type ProjectDetail, type SearchHit } from "./mygo";
import { bus, guards } from "./lib/bus";
import { Toasts, toast } from "./lib/toast";
import { cx, errorMessage, loadPref, plural, savePref } from "./lib/util";
import { Sidebar } from "./components/Sidebar";
import { MemoryList, orderMemories, type ListSort } from "./components/MemoryList";
import { MemoryEditor } from "./components/MemoryEditor";
import { IndexView } from "./components/IndexView";
import { InstructionsView } from "./components/InstructionsView";
import { HealthView } from "./components/HealthView";
import { SearchResults } from "./components/SearchResults";
import { NewMemoryDialog, type NewMemoryPreset } from "./components/NewMemoryDialog";
import { RenameDialog } from "./components/RenameDialog";
import { Icon } from "./components/Icon";

export type Tab = "memories" | "index" | "instructions" | "health";
const TABS: { id: Tab; label: string }[] = [
  { id: "memories", label: "Memories" },
  { id: "index", label: "Index" },
  { id: "instructions", label: "Instructions" },
  { id: "health", label: "Health" },
];

/** Asks about unsaved changes before the shown editor goes away. */
async function confirmLeave(): Promise<boolean> {
  const g = guards.get();
  if (!g || !g.dirty()) return true;
  const choice = await Memories.askUnsaved(g.label());
  if (choice === "save") return g.save();
  if (choice === "discard") {
    g.discard();
    return true;
  }
  return false;
}

export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [projectId, setProjectId] = useState<string | null>(() => loadPref("project", null));
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [file, setFile] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("memories");
  const [showEmpty, setShowEmpty] = useState(() => loadPref("showEmpty", false));
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [sort, setSort] = useState<ListSort>(() => loadPref("sort", "recent"));
  const [creating, setCreating] = useState<NewMemoryPreset | null>(null);
  const [renaming, setRenaming] = useState<Memory | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [indexLine, setIndexLine] = useState<{ line: number; seq: number } | null>(null);
  const [pins, setPins] = useState<string[]>(() => loadPref("pins", []));
  // The memory the editor has unsaved changes in, as "projectId/file".
  const [dirtyKey, setDirtyKey] = useState<string | null>(null);
  const [appearance, setAppearance] = useState("system");
  const searchRef = useRef<HTMLInputElement>(null);
  const detailReq = useRef(0);

  useEffect(() => savePref("showEmpty", showEmpty), [showEmpty]);
  useEffect(() => {
    savePref("sort", sort);
    void Memories.syncSort(sort).catch(() => {});
  }, [sort]);
  useEffect(() => savePref("project", projectId), [projectId]);
  useEffect(() => savePref("pins", pins), [pins]);
  useEffect(() => {
    if (tab !== "index") setIndexLine(null);
  }, [tab]);

  const loadProjects = useCallback(async () => {
    try {
      const ps = await Memories.projects();
      setProjects(ps);
      setLoadError(null);
      return ps;
    } catch (err) {
      setLoadError(errorMessage(err));
      return null;
    }
  }, []);

  const loadDetail = useCallback(async (id: string | null) => {
    const req = ++detailReq.current;
    if (!id) {
      setDetail(null);
      return null;
    }
    try {
      const d = await Memories.project(id);
      if (req === detailReq.current) setDetail(d);
      return d;
    } catch (err) {
      if (req === detailReq.current) {
        setDetail(null);
        toast(errorMessage(err), "error");
      }
      return null;
    }
  }, []);

  const refresh = useCallback(async () => {
    await Promise.all([loadProjects(), loadDetail(projectId)]);
  }, [loadProjects, loadDetail, projectId]);

  // First load: pick up where the user left, or the most recently changed
  // project with memories.
  useEffect(() => {
    Memories.info().then(setInfo, () => {});
    Memories.appearance().then(setAppearance, () => {});
    loadProjects().then((ps) => {
      if (!ps) return;
      setProjectId((cur) => {
        if (cur && ps.some((p) => p.id === cur)) return cur;
        const withMem = ps.filter((p) => p.memoryCount > 0).sort((a, b) => (b.modified ?? "").localeCompare(a.modified ?? ""));
        return withMem[0]?.id ?? ps[0]?.id ?? null;
      });
    });
  }, [loadProjects]);

  useEffect(() => {
    setDetail(null);
    loadDetail(projectId);
  }, [projectId, loadDetail]);

  // Search all projects as the user types.
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setHits(null);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      Memories.search(q, "").then((h) => live && setHits(h), (err) => live && toast(errorMessage(err), "error"));
    }, 120);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query]);

  // Follow Claude's writes as they happen.
  const pending = useRef<{ timer: number; projects: Set<string>; structure: boolean } | null>(null);
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  const queryRef = useRef(query);
  queryRef.current = query;
  useEffect(
    () =>
      events.storeChanged.on((c) => {
        const p = (pending.current ??= { timer: 0, projects: new Set(), structure: false });
        c.projects.forEach((id) => p.projects.add(id));
        p.structure ||= c.structure;
        clearTimeout(p.timer);
        p.timer = window.setTimeout(() => {
          const batch = pending.current!;
          pending.current = null;
          loadProjects();
          const cur = projectIdRef.current;
          if (cur && (batch.structure || batch.projects.has(cur))) loadDetail(cur);
          const q = queryRef.current.trim();
          if (q) Memories.search(q, "").then(setHits, () => {});
        }, 80);
      }),
    [loadProjects, loadDetail],
  );

  const selectProject = useCallback(
    async (id: string, opts?: { file?: string | null; tab?: Tab }) => {
      if (id !== projectId || (opts?.file !== undefined && opts.file !== file) || (opts?.tab && opts.tab !== tab)) {
        if (!(await confirmLeave())) return false;
      }
      if (id !== projectId) {
        setProjectId(id);
        setTypeFilter("all");
      }
      setFile(opts?.file !== undefined ? opts.file : id === projectId ? file : null);
      if (opts?.tab) setTab(opts.tab);
      return true;
    },
    [projectId, file, tab],
  );

  const selectFile = useCallback(
    async (f: string | null) => {
      if (f === file && tab === "memories") return true;
      if (!(await confirmLeave())) return false;
      setFile(f);
      setTab("memories");
      return true;
    },
    [file, tab],
  );

  const selectTab = useCallback(
    async (t: Tab) => {
      if (t === tab) return;
      if (!(await confirmLeave())) return;
      setTab(t);
    },
    [tab],
  );

  const memories = detail?.project.id === projectId ? detail.memories : [];
  const current = memories.find((m) => m.file === file) ?? null;
  const knownNames = useMemo(() => new Set(memories.map((m) => m.name || m.file.replace(/\.md$/, ""))), [memories]);

  const openLink = useCallback(
    async (name: string) => {
      const m = memories.find((x) => x.name === name || x.file === name + ".md");
      if (m) await selectFile(m.file);
      else if (projectId) setCreating({ name, projectId });
    },
    [memories, projectId, selectFile],
  );

  const newMemory = useCallback(
    (preset?: Partial<NewMemoryPreset>) => {
      const id = preset?.projectId ?? projectId;
      if (!id) {
        toast("Choose a project first.");
        return;
      }
      setCreating({ projectId: id, ...preset });
    },
    [projectId],
  );

  const startRename = useCallback(
    async (m: Memory | null) => {
      if (!m) return;
      if (!(await confirmLeave())) return;
      setRenaming(m);
    },
    [],
  );

  const deleteMemory = useCallback(
    async (m: Memory | null) => {
      if (!m || !projectId) return;
      try {
        if (!(await Memories.delete(projectId, m.file))) return;
        guards.get()?.discard();
        const order = orderMemories(memories, typeFilter, sort);
        const i = order.findIndex((x) => x.file === m.file);
        const neighbor = order[i + 1] ?? order[i - 1] ?? null;
        setFile(neighbor && neighbor.file !== m.file ? neighbor.file : null);
        toast("Moved “" + (m.name || m.file) + "” to the Trash");
        await refresh();
      } catch (err) {
        toast(errorMessage(err), "error");
      }
    },
    [projectId, memories, refresh, typeFilter, sort],
  );

  // The menu bar's commands.
  useEffect(() => {
    const offs = [
      events.command.on((c) => {
        if (c.startsWith("tab:")) return void selectTab(c.slice(4) as Tab);
        if (c.startsWith("sort:")) return void setSort(c.slice(5) as ListSort);
        switch (c) {
          case "new-memory":
            return newMemory();
          case "search-all":
          case "go-to-project":
            searchRef.current?.select();
            return;
          case "refresh":
            bus.emit("refresh"); // for views that load their own files
            void refresh().then(() => toast("Refreshed"));
            return;
          case "toggle-empty":
            setShowEmpty((v) => !v);
            return;
          case "rename":
            if (tab === "memories") void startRename(current);
            return;
          case "delete":
            if (tab === "memories") void deleteMemory(current);
            return;
          case "reveal":
            if (projectId) Memories.reveal(projectId, tab === "index" ? "MEMORY.md" : (tab === "memories" && file) || "").catch((e) => toast(errorMessage(e), "error"));
            return;
          case "open-external":
            if (projectId && (tab === "index" || file)) Memories.openExternal(projectId, tab === "index" ? "MEMORY.md" : file!).catch((e) => toast(errorMessage(e), "error"));
            return;
          default:
            bus.emit(c); // save, revert, toggle-preview: the shown editor's
        }
      }),
      events.menuAction.on(async (a) => {
        switch (a.action) {
          case "new":
            if (await selectProject(a.projectId)) newMemory({ projectId: a.projectId });
            return;
          case "rename":
          case "delete": {
            if (!(await selectProject(a.projectId, { file: a.file!, tab: "memories" }))) return;
            const d = a.projectId === detail?.project.id ? detail : await loadDetail(a.projectId);
            const m = d?.memories.find((x) => x.file === a.file) ?? null;
            if (a.action === "rename") void startRename(m);
            else void deleteMemory(m);
            return;
          }
          case "pin":
            setPins((ps) => (ps.includes(a.projectId) ? ps : [...ps, a.projectId]));
            return;
          case "unpin":
            setPins((ps) => ps.filter((id) => id !== a.projectId));
            return;
          case "moved":
            if (file === a.file) setFile(null);
            toast("Moved " + a.file + " to " + (projects?.find((p) => p.id === a.projectId)?.name ?? "the project"), "info", {
              label: "Show",
              run: () => void selectProject(a.projectId, { file: a.file!, tab: "memories" }),
            });
            return;
        }
      }),
      events.appearance.on(setAppearance),
      events.saveAndClose.on(async ({ quit }) => {
        const g = guards.get();
        if (!g || (await g.save())) await Memories.finishClose(quit);
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [tab, file, current, projectId, projects, detail, selectTab, newMemory, refresh, startRename, deleteMemory, selectProject, loadDetail]);

  const hitCounts = useMemo(() => {
    if (!hits) return null;
    const m = new Map<string, number>();
    for (const h of hits) m.set(h.projectId, (m.get(h.projectId) ?? 0) + 1);
    return m;
  }, [hits]);
  const project = projects?.find((p) => p.id === projectId) ?? detail?.project ?? null;
  const issueCount = detail?.project.id === projectId ? detail.issues.filter((i) => i.severity !== "info").length : 0;
  const totals = useMemo(() => {
    const withMem = (projects ?? []).filter((p) => p.memoryCount > 0);
    return { memories: withMem.reduce((n, p) => n + p.memoryCount, 0), projects: withMem.length };
  }, [projects]);

  return (
    <div className="app">
      <Sidebar
        projects={projects}
        selectedId={projectId}
        onSelect={(id) => void selectProject(id)}
        showEmpty={showEmpty}
        onToggleEmpty={() => setShowEmpty((v) => !v)}
        query={query}
        onQuery={setQuery}
        searchRef={searchRef}
        totals={totals}
        info={info}
        hitCounts={hitCounts}
        pins={pins}
        appearance={appearance}
      />
      <main className="content">
        {loadError ? (
          <div className="empty-state">
            <Icon name="error" size={28} />
            <h2>Can’t read Claude Code’s projects</h2>
            <p>{loadError}</p>
            <button className="btn" onClick={() => void refresh()}>Try Again</button>
          </div>
        ) : !project ? (
          <div className="empty-state drag">
            <Icon name="brain" size={32} />
            <h2>{projects?.length === 0 ? "No projects yet" : "Choose a project"}</h2>
            <p>{projects?.length === 0 ? "Claude Code keeps a directory per project in " + (info?.projectsDir ?? "~/.claude/projects") + " once you use it there." : "Its memories show here."}</p>
          </div>
        ) : (
          <>
            <header className="toolbar drag">
              <div className="toolbar-title">
                <h1 title={project.path}>{project.name}</h1>
                <button
                  className={cx("path-button no-drag", !project.pathKnown && "path-unknown")}
                  title={project.pathKnown ? "Open " + project.path + " in Finder" : "This project’s folder no longer exists; its path is a guess from the directory name"}
                  onClick={() => Memories.openProjectFolder(project.id).catch((e) => toast(errorMessage(e), "error"))}
                >
                  {project.displayPath}
                  {!project.pathKnown && <span className="path-note">missing</span>}
                </button>
              </div>
              <nav className="tabs no-drag" role="tablist" aria-label="Project views">
                {TABS.map((t, i) => (
                  <button
                    key={t.id}
                    role="tab"
                    aria-selected={tab === t.id}
                    className={cx("tab", tab === t.id && "tab-active")}
                    onClick={() => void selectTab(t.id)}
                    title={t.label + " (⌘" + (i + 1) + ")"}
                  >
                    {t.label}
                    {t.id === "memories" && <span className="tab-count">{project.memoryCount}</span>}
                    {t.id === "health" && issueCount > 0 && <span className="tab-badge">{issueCount}</span>}
                  </button>
                ))}
              </nav>
              <div className="toolbar-actions no-drag">
                <button className="icon-btn" onClick={() => newMemory()} title="New Memory (⌘N)" aria-label="New Memory">
                  <Icon name="plus" />
                </button>
              </div>
            </header>
            {hits ? (
              <div className="split">
                <SearchResults
                  hits={hits}
                  query={query}
                  projects={projects ?? []}
                  selected={projectId && file ? projectId + "/" + file : null}
                  onOpen={(h) => void selectProject(h.projectId, { file: h.file, tab: "memories" })}
                  onClear={() => setQuery("")}
                />
                {editorPane()}
              </div>
            ) : tab === "memories" ? (
              <div className="split">
                <MemoryList
                  detail={detail?.project.id === projectId ? detail : null}
                  selected={file}
                  onSelect={(f) => void selectFile(f)}
                  typeFilter={typeFilter}
                  onTypeFilter={setTypeFilter}
                  sort={sort}
                  onCreate={(name) => newMemory(name ? { name } : undefined)}
                  dirtyFile={dirtyKey && projectId && dirtyKey.startsWith(projectId + "/") ? dirtyKey.slice(projectId.length + 1) : null}
                />
                {editorPane()}
              </div>
            ) : tab === "index" ? (
              detail && <IndexView key={projectId} detail={detail} onOpen={(f) => void selectFile(f)} onOpenLink={(n) => void openLink(n)} onSaved={refresh} reveal={indexLine} />
            ) : tab === "instructions" ? (
              <InstructionsView key={projectId} projectId={project.id} projectPath={project.pathKnown ? project.path : null} />
            ) : (
              detail && (
                <HealthView
                  detail={detail}
                  onChanged={refresh}
                  onOpen={(f, line) => {
                    if (f && f !== "MEMORY.md") return void selectFile(f);
                    void selectTab("index");
                    if (line) setIndexLine({ line, seq: Date.now() });
                  }}
                  onCreate={(name) => newMemory({ name })}
                />
              )
            )}
          </>
        )}
      </main>
      {creating && (
        <NewMemoryDialog
          preset={creating}
          projects={projects ?? []}
          taken={(pid, n) => pid === projectId && knownNames.has(n)}
          onClose={() => setCreating(null)}
          onCreated={async (pid, m) => {
            setCreating(null);
            toast("Created “" + m.name + "”");
            await loadProjects();
            if (pid !== projectId) setProjectId(pid);
            else await loadDetail(pid);
            setFile(m.file);
            setTab("memories");
          }}
        />
      )}
      {renaming && projectId && (
        <RenameDialog
          memory={renaming}
          backlinks={memories.filter((m) => m.file !== renaming.file && m.links.includes(renaming.name || renaming.file.replace(/\.md$/, ""))).length}
          taken={(n) => knownNames.has(n)}
          onClose={() => setRenaming(null)}
          onRename={async (name) => {
            const res = await Memories.rename(projectId, renaming.file, name);
            setRenaming(null);
            await loadDetail(projectId);
            setFile(res.memory.file);
            toast(res.linksUpdated ? "Renamed, and updated links in " + res.linksUpdated + " " + plural(res.linksUpdated, "memory", "memories") : "Renamed to “" + name + "”");
          }}
        />
      )}
      <Toasts />
    </div>
  );

  function editorPane() {
    if (!projectId) return null;
    if (!file) {
      // With no memories at all, the list says so and offers to write one.
      return (
        <section className="editor-pane editor-empty">
          {memories.length > 0 && (
            <div className="empty-state">
              <Icon name="doc" size={28} />
              <p>Select a memory</p>
              <p className="empty-hint">
                <kbd>↑</kbd> <kbd>↓</kbd> move through the list · <kbd>⌘N</kbd> writes a new one
              </p>
            </div>
          )}
        </section>
      );
    }
    return (
      <MemoryEditor
        key={projectId + "/" + file}
        projectId={projectId}
        file={file}
        memory={current}
        loaded={detail?.project.id === projectId}
        memories={memories}
        onSaved={() => void refresh()}
        onOpenLink={(n) => void openLink(n)}
        onRename={() => void startRename(current)}
        onDelete={() => void deleteMemory(current)}
        onReload={() => void loadDetail(projectId)}
        onDirty={(d) => setDirtyKey((k) => (d ? projectId + "/" + file : k === projectId + "/" + file ? null : k))}
      />
    );
  }
}
