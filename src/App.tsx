import { useEffect, useMemo, useRef, useState } from "react";
import { Memories, events, type MenuAction, type Memory, type Project } from "./mygo";
import { bus, useGoEvent } from "./lib/bus";
import { usePref } from "./lib/prefs";
import { firstProject, useAppInfo, useProjectDetail, useProjects, useSearch, useStoreChanges } from "./lib/store";
import { toast, toastError } from "./lib/toast";
import { confirmLeave, guards } from "./lib/unsaved";
import { linkName, orderMemories, plural, type ListSort, type Tab } from "./lib/util";
import { Sidebar } from "./components/Sidebar";
import { NewMemoryDialog, type NewMemoryPreset } from "./components/NewMemoryDialog";
import { RenameDialog } from "./components/RenameDialog";
import { ProjectView, type Navigation } from "./components/ProjectView";
import { LoadError, NoProject } from "./components/EmptyStates";
import { Toasts } from "./components/Toasts";

const NO_MEMORIES: Memory[] = [];
const NO_PROJECTS: Project[] = [];

export function App() {
  const { info, appearance } = useAppInfo();
  const { projects, loadError, loadProjects } = useProjects();
  const [projectId, setProjectId] = usePref<string | null>("project", null);
  const { detail, loadDetail } = useProjectDetail(projectId);
  const [file, setFile] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("memories");
  // A line of MEMORY.md for the Index tab to show, as Health asks.
  const [indexLine, setIndexLine] = useState<{ line: number; seq: number } | null>(null);
  const [showEmpty, setShowEmpty] = usePref("showEmpty", false);
  const [query, setQuery] = useState("");
  const { hits, hitCounts, rerun: searchAgain } = useSearch(query);
  const [typeFilter, setTypeFilter] = useState("all");
  const [sort, setSort] = usePref<ListSort>("sort", "recent");
  const [pins, setPins] = usePref<string[]>("pins", []);
  const [creating, setCreating] = useState<NewMemoryPreset | null>(null);
  const [renaming, setRenaming] = useState<Memory | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // The menu's Sort By items check the list's order.
  useEffect(() => void Memories.syncSort(sort).catch(() => {}), [sort]);

  // First load: pick up where the user left, or the most recently changed
  // project with memories.
  useEffect(() => {
    void loadProjects().then((ps) => ps && setProjectId((last) => firstProject(ps, last)));
  }, [loadProjects, setProjectId]);

  // Follow Claude's writes as they happen.
  useStoreChanges((c) => {
    void loadProjects();
    if (projectId && (c.structure || c.projects.has(projectId))) void loadDetail(projectId);
    if (query.trim()) searchAgain();
  });

  const projectList = projects ?? NO_PROJECTS;
  const project = projectList.find((p) => p.id === projectId) ?? detail?.project ?? null;
  const memories = detail?.memories ?? NO_MEMORIES;
  const current = memories.find((m) => m.file === file) ?? null;
  const knownNames = useMemo(() => new Set(memories.map(linkName)), [memories]);
  const totals = useMemo(() => {
    const withMem = projectList.filter((p) => p.memoryCount > 0);
    return { memories: withMem.reduce((n, p) => n + p.memoryCount, 0), projects: withMem.length };
  }, [projectList]);

  const refresh = async () => {
    await Promise.all([loadProjects(), loadDetail(projectId)]);
  };

  /** Shows tab t; on the Index tab, with line of MEMORY.md revealed. */
  const showTab = (t: Tab, line?: number) => {
    setTab(t);
    setIndexLine(t === "index" && line ? { line, seq: Date.now() } : null);
  };

  const selectProject = async (id: string, opts?: { file?: string | null; tab?: Tab }) => {
    if (id !== projectId || (opts?.file !== undefined && opts.file !== file) || (opts?.tab && opts.tab !== tab)) {
      if (!(await confirmLeave())) return false;
    }
    if (id !== projectId) {
      setProjectId(id);
      setTypeFilter("all");
      setIndexLine(null); // a line of the other project's MEMORY.md
    }
    setFile(opts?.file !== undefined ? opts.file : id === projectId ? file : null);
    if (opts?.tab) showTab(opts.tab);
    return true;
  };

  const selectFile = async (f: string | null) => {
    if (f === file && tab === "memories") return true;
    if (!(await confirmLeave())) return false;
    setFile(f);
    showTab("memories");
    return true;
  };

  const selectTab = async (t: Tab, line?: number) => {
    if (t === tab) return;
    if (!(await confirmLeave())) return;
    showTab(t, line);
  };

  // Search results take the place of the Index, Instructions and Health
  // tabs while there is a query, so starting or ending a search there leaves
  // the editor shown, and asks first.
  const changeQuery = (q: string) => {
    if (tab === "memories" || !q.trim() === !query.trim()) return setQuery(q);
    void confirmLeave().then((ok) => {
      if (!ok) return;
      setIndexLine(null);
      setQuery(q);
    });
  };

  const openLink = async (name: string) => {
    const m = memories.find((x) => x.name === name || x.file === name + ".md");
    if (m) await selectFile(m.file);
    else if (projectId) setCreating({ name, projectId });
  };

  const newMemory = (preset?: Partial<NewMemoryPreset>) => {
    const id = preset?.projectId ?? projectId;
    if (!id) return toast("Choose a project first.");
    setCreating({ projectId: id, ...preset });
  };

  const startRename = async (m: Memory | null) => {
    if (m && (await confirmLeave())) setRenaming(m);
  };

  const deleteMemory = async (pid: string | null, m: Memory | null) => {
    if (!m || !pid) return;
    try {
      if (!(await Memories.delete(pid, m.file))) return;
      guards.get()?.discard();
      // The next memory down the list takes its place, or the one above.
      const order = orderMemories(memories, typeFilter, sort);
      const i = order.findIndex((x) => x.file === m.file);
      const neighbor = order[i + 1] ?? order[i - 1] ?? null;
      setFile(neighbor && neighbor.file !== m.file ? neighbor.file : null);
      toast("Moved “" + (m.name || m.file) + "” to the Trash");
      await refresh();
    } catch (err) {
      toastError(err);
    }
  };

  // The menu bar's commands.
  useGoEvent(events.command, (c) => {
    if (c.startsWith("tab:")) return void selectTab(c.slice(4) as Tab);
    if (c.startsWith("sort:")) return setSort(c.slice(5) as ListSort);
    switch (c) {
      case "new-memory":
        return newMemory();
      case "search-all":
      case "go-to-project":
        return searchRef.current?.select();
      case "refresh":
        bus.emit("refresh"); // for views that load their own files
        return void refresh().then(() => toast("Refreshed"), toastError);
      case "toggle-empty":
        return setShowEmpty((v) => !v);
      case "rename":
        if (tab === "memories") void startRename(current);
        return;
      case "delete":
        if (tab === "memories") void deleteMemory(projectId, current);
        return;
      case "reveal":
        if (projectId) Memories.reveal(projectId, tab === "index" ? "MEMORY.md" : (tab === "memories" && file) || "").catch(toastError);
        return;
      case "open-external":
        if (projectId && (tab === "index" || file)) Memories.openExternal(projectId, tab === "index" ? "MEMORY.md" : file!).catch(toastError);
        return;
      default:
        bus.emit(c); // save, revert, toggle-preview: the shown editor's
    }
  });

  // What the context menus of memories and projects ask for.
  const menuAction = async (a: MenuAction) => {
    switch (a.action) {
      case "new":
        if (await selectProject(a.projectId)) newMemory({ projectId: a.projectId });
        return;
      case "rename":
      case "delete": {
        if (!(await selectProject(a.projectId, { file: a.file!, tab: "memories" }))) return;
        const d = a.projectId === detail?.project.id ? detail : await loadDetail(a.projectId);
        const m = d?.memories.find((x) => x.file === a.file) ?? null;
        if (a.action === "rename") return startRename(m);
        return deleteMemory(a.projectId, m);
      }
      case "delete-all": {
        const count = projectList.find((p) => p.id === a.projectId)?.memoryCount ?? 0;
        if (!(await Memories.deleteAll(a.projectId))) return;
        // The shown memory, or MEMORY.md, is in the Trash now, edits and all.
        if (a.projectId === projectId) {
          if (hits || tab !== "instructions") guards.get()?.discard();
          setFile(null);
        }
        toast(count ? "Moved " + count + " " + plural(count, "memory", "memories") + " to the Trash" : "Moved MEMORY.md to the Trash");
        return refresh();
      }
      case "pin":
        return setPins((ps) => (ps.includes(a.projectId) ? ps : [...ps, a.projectId]));
      case "unpin":
        return setPins((ps) => ps.filter((id) => id !== a.projectId));
      case "moved":
        if (file === a.file) setFile(null);
        toast("Moved " + a.file + " to " + (projectList.find((p) => p.id === a.projectId)?.name ?? "the project"), "info", {
          label: "Show",
          run: () => void selectProject(a.projectId, { file: a.file!, tab: "memories" }),
        });
    }
  };
  useGoEvent(events.menuAction, (a) => void menuAction(a).catch(toastError));

  // Closing the window or quitting with unsaved edits, once the user chose Save.
  const saveAndClose = async (quit: boolean) => {
    const g = guards.get();
    if (!g || (await g.save())) await Memories.finishClose(quit);
  };
  useGoEvent(events.saveAndClose, ({ quit }) => void saveAndClose(quit).catch(toastError));

  const nav: Navigation = { selectProject, selectFile, selectTab, newMemory, openLink, startRename, refresh };

  return (
    <div className="app">
      <Sidebar
        projects={projects}
        selectedId={projectId}
        onSelect={(id) => void selectProject(id)}
        showEmpty={showEmpty}
        onToggleEmpty={() => setShowEmpty((v) => !v)}
        query={query}
        onQuery={changeQuery}
        searchRef={searchRef}
        totals={totals}
        info={info}
        hitCounts={hitCounts}
        pins={pins}
        appearance={appearance}
      />
      <main className="content">
        {loadError ? (
          <LoadError message={loadError} onRetry={() => void refresh()} />
        ) : !project ? (
          <NoProject projects={projects} info={info} />
        ) : (
          <ProjectView
            project={project}
            detail={detail}
            projects={projectList}
            tab={tab}
            file={file}
            indexLine={indexLine}
            hits={hits}
            query={query}
            onClearQuery={() => changeQuery("")}
            typeFilter={typeFilter}
            onTypeFilter={setTypeFilter}
            sort={sort}
            nav={nav}
          />
        )}
      </main>
      {creating && (
        <NewMemoryDialog
          preset={creating}
          projects={projectList}
          taken={(pid, n) => pid === projectId && knownNames.has(n)}
          onClose={() => setCreating(null)}
          onCreated={async (pid, m) => {
            setCreating(null);
            toast("Created “" + m.name + "”");
            // Opening it leaves the shown editor, which can have edits.
            if (!(await confirmLeave())) return refresh();
            await loadProjects();
            if (pid !== projectId) setProjectId(pid);
            else await loadDetail(pid);
            setFile(m.file);
            showTab("memories");
          }}
        />
      )}
      {renaming && projectId && (
        <RenameDialog
          memory={renaming}
          backlinks={memories.filter((m) => m.file !== renaming.file && m.links.includes(linkName(renaming))).length}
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
}
