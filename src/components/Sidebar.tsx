import { useMemo, useState, type RefObject } from "react";
import { Memories, type AppInfo, type Project } from "../mygo";
import { cx, menuAnchor, relativeTime } from "../lib/util";
import { Icon, type IconName } from "./Icon";
import { Pending } from "./Pending";

export interface SidebarProps {
  projects: Project[] | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
  showEmpty: boolean;
  onToggleEmpty: () => void;
  query: string;
  onQuery: (q: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  totals: { memories: number; projects: number };
  info: AppInfo | null;
  /** While searching: how many hits each project has. */
  hitCounts: Map<string, number> | null;
  /** Project IDs pinned to the top, in the order they were pinned. */
  pins: string[];
  /** The appearance the user picked: "system", "light" or "dark". */
  appearance: string;
}

const APPEARANCE: Record<string, { icon: IconName; label: string }> = {
  system: { icon: "contrast", label: "Appearance: System" },
  light: { icon: "sun", label: "Appearance: Light" },
  dark: { icon: "moon", label: "Appearance: Dark" },
};

const byActivity = (a: Project, b: Project) =>
  (b.modified ?? b.lastSession ?? "").localeCompare(a.modified ?? a.lastSession ?? "") || a.displayPath.localeCompare(b.displayPath);

export function Sidebar(props: SidebarProps) {
  const { projects, selectedId, onSelect, showEmpty, query, hitCounts, pins } = props;
  const [focusIdx, setFocusIdx] = useState(-1);
  const q = query.trim().toLowerCase();

  const { pinned, withMemories, empty } = useMemo(() => {
    const match = (p: Project) => !q || p.displayPath.toLowerCase().includes(q) || p.name.toLowerCase().includes(q) || !!hitCounts?.has(p.id);
    const all = (projects ?? []).filter(match);
    const pinSet = new Set(pins);
    const rest = all.filter((p) => !pinSet.has(p.id));
    return {
      pinned: pins.map((id) => all.find((p) => p.id === id)).filter((p): p is Project => !!p),
      withMemories: rest.filter((p) => p.memoryCount > 0 || p.hasIndex).sort(byActivity),
      empty: rest.filter((p) => p.memoryCount === 0 && !p.hasIndex).sort(byActivity),
    };
  }, [projects, q, hitCounts, pins]);

  const emptyOpen = showEmpty || !!q;
  const look = APPEARANCE[props.appearance] ?? APPEARANCE.system!;
  const visible = [...pinned, ...withMemories, ...(emptyOpen ? empty : [])];

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    if ((e.target as HTMLElement).closest("input")) return; // the search field's own keys
    e.preventDefault();
    const cur = visible.findIndex((p) => p.id === selectedId);
    const next = Math.max(0, Math.min(visible.length - 1, cur + (e.key === "ArrowDown" ? 1 : -1)));
    if (visible[next]) {
      onSelect(visible[next].id);
      setFocusIdx(next);
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-project="' + CSS.escape(visible[next]!.id) + '"]')?.focus());
    }
  };

  const row = (p: Project) => (
    <li key={p.id}>
      <button
        data-project={p.id}
        className={cx("project-row", p.id === selectedId && "selected")}
        aria-current={p.id === selectedId ? "page" : undefined}
        onClick={() => onSelect(p.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          void Memories.showProjectMenu(p.id, pins.includes(p.id), null);
        }}
        title={p.path + (p.pathKnown ? "" : " (folder missing)") + (p.lastSession ? "\nLast session " + relativeTime(p.lastSession) : "")}
      >
        <span className="project-icon">
          <Icon name={p.custom ? "brain" : "folder"} />
        </span>
        <span className="project-text">
          <span className={cx("project-name", !p.pathKnown && "faded")}>{p.name}</span>
          <span className="project-path">{LRM + parentOf(p.displayPath) + LRM}</span>
        </span>
        {p.issues > 0 && <span className="issue-dot" title={p.issues + " issue" + (p.issues === 1 ? "" : "s")} />}
        {hitCounts?.has(p.id) ? (
          <span className="count hit-count" title={hitCounts.get(p.id) + " matching memories"}>
            {hitCounts.get(p.id)}
          </span>
        ) : (
          p.memoryCount > 0 && <span className="count">{p.memoryCount}</span>
        )}
      </button>
    </li>
  );

  return (
    <aside className="sidebar" onKeyDown={onKeyDown} data-focus={focusIdx}>
      <div className="sidebar-top drag">
        <label className="search-field no-drag">
          <Icon name="search" size={14} />
          <input
            ref={props.searchRef}
            type="search"
            placeholder="Search all memories"
            value={query}
            onChange={(e) => props.onQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") props.onQuery("");
            }}
            aria-label="Search all memories and projects"
            spellCheck={false}
          />
          <kbd>⌘F</kbd>
        </label>
      </div>
      <nav className="sidebar-scroll" aria-label="Projects">
        {projects === null ? (
          <Pending className="sidebar-loading" />
        ) : (
          <>
            {pinned.length > 0 && (
              <>
                <h2 className="section-title">Pinned</h2>
                <ul className="project-list">{pinned.map(row)}</ul>
              </>
            )}
            <h2 className="section-title">Projects</h2>
            <ul className="project-list">{withMemories.map(row)}</ul>
            {withMemories.length === 0 && <p className="sidebar-note">{q ? "No project matches." : pinned.length ? "Every project with memories is pinned." : "No project has memories yet."}</p>}
            {empty.length > 0 && (
              <>
                <button className="section-toggle" onClick={props.onToggleEmpty} aria-expanded={emptyOpen} disabled={!!q}>
                  <Icon name="chevronRight" size={12} className="disclosure" />
                  Without memories <span className="section-count">{empty.length}</span>
                </button>
                {emptyOpen && <ul className="project-list">{empty.map(row)}</ul>}
              </>
            )}
          </>
        )}
      </nav>
      <footer className="sidebar-footer">
        <span className="sidebar-totals" title={props.info?.projectsDir}>
          <span className="tabular">{props.totals.memories}</span> {props.totals.memories === 1 ? "memory" : "memories"} in <span className="tabular">{props.totals.projects}</span>{" "}
          {props.totals.projects === 1 ? "project" : "projects"}
        </span>
        <button className="icon-btn appearance-btn" onClick={(e) => void Memories.showAppearanceMenu(menuAnchor(e.currentTarget))} title={look.label} aria-label={look.label}>
          <Icon name={look.icon} />
        </button>
      </footer>
    </aside>
  );
}

// Keeps "~/a/b" in order inside the right-to-left box that puts the ellipsis
// at the start of long paths.
const LRM = String.fromCharCode(0x200e);

function parentOf(p: string): string {
  const i = p.lastIndexOf("/");
  if (i <= 0) return p === "~" ? "home" : "/";
  return p.slice(0, i);
}
