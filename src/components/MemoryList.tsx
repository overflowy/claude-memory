import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Memories, type Memory, type ProjectDetail } from "../mygo";
import { TYPES, TYPE_LABEL, cx, memoryTime, memoryTitle, menuAnchor, relativeTime, absoluteTime } from "../lib/util";
import { Icon } from "./Icon";
import { Pending } from "./Pending";

export type ListSort = "recent" | "index" | "name";

const SORT_LABEL: Record<ListSort, string> = { recent: "Recently Changed", index: "Index Order", name: "Title" };

/** The memories the list shows, in its order. */
export function orderMemories(memories: Memory[], typeFilter: string, sort: ListSort): Memory[] {
  const list = memories.filter((m) => typeFilter === "all" || (m.type || "none") === typeFilter);
  if (sort === "recent") list.sort((a, b) => memoryTime(b).getTime() - memoryTime(a).getTime());
  else if (sort === "name") list.sort((a, b) => memoryTitle(a).localeCompare(memoryTitle(b)));
  else list.sort((a, b) => (a.index?.line ?? 1e9) - (b.index?.line ?? 1e9) || a.file.localeCompare(b.file));
  return list;
}

export interface MemoryListProps {
  detail: ProjectDetail | null;
  selected: string | null;
  onSelect: (file: string) => void;
  typeFilter: string;
  onTypeFilter: (t: string) => void;
  sort: ListSort;
  onCreate: (name?: string) => void;
  /** The memory the editor has unsaved changes in. */
  dirtyFile: string | null;
}

export function MemoryList(props: MemoryListProps) {
  const { detail, selected, typeFilter, sort } = props;
  const memories = detail?.memories ?? [];

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: memories.length };
    for (const m of memories) c[m.type || "none"] = (c[m.type || "none"] ?? 0) + 1;
    return c;
  }, [memories]);

  const shown = useMemo(() => orderMemories(memories, typeFilter, sort), [memories, typeFilter, sort]);

  const move = (delta: number) => {
    const i = shown.findIndex((m) => m.file === selected);
    const next = shown[Math.max(0, Math.min(shown.length - 1, (i < 0 ? -1 : i) + delta))];
    if (next) {
      props.onSelect(next.file);
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-file="' + CSS.escape(next.file) + '"]')?.scrollIntoView({ block: "nearest" }));
    }
  };

  const types = ["all", ...TYPES.filter((t) => counts[t]), ...(counts.none ? ["none"] : []), ...Object.keys(counts).filter((t) => t !== "all" && t !== "none" && !TYPES.includes(t as never))];
  const label = (t: string) => (t === "all" ? "All" : t === "none" ? "No type" : TYPE_LABEL[t] ?? t);

  // The chips show their labels when they all fit on one line. Else only
  // the chosen chip keeps its label, the others show their dots and counts,
  // with the label in the tooltip; and when even that is too wide, the
  // chosen chip drops its label too.
  const chipsRef = useRef<HTMLDivElement>(null);
  const fullRef = useRef<HTMLDivElement>(null);
  const compactRef = useRef<HTMLDivElement>(null);
  const [tier, setTier] = useState<"full" | "compact" | "tiny">("full");
  const chipKey = types.map((t) => t + counts[t]).join() + "|" + typeFilter;
  useLayoutEffect(() => {
    const row = chipsRef.current;
    if (!row || !fullRef.current || !compactRef.current) return;
    const fit = () => {
      const room = row.clientWidth + 0.5;
      setTier(fullRef.current!.scrollWidth <= room ? "full" : compactRef.current!.scrollWidth <= room ? "compact" : "tiny");
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(row);
  return () => ro.disconnect();
  }, [chipKey]);

  const chip = (t: string, short: boolean) => (
    <>
      {t !== "all" && <span className="type-dot" />}
      {!short && label(t)}
      <span className="chip-count">{counts[t]}</span>
    </>
  );
  const isShort = (t: string, mode: typeof tier) => t !== "all" && (mode === "tiny" || (mode === "compact" && t !== typeFilter));

  return (
    <section className="list-pane" aria-label="Memories">
      <div className="list-controls">
        <div className="type-chips" role="radiogroup" aria-label="Type" ref={chipsRef}>
          {types.map((t) => {
            const on = typeFilter === t;
            const short = isShort(t, tier);
            return (
              <button
                key={t}
                role="radio"
                aria-checked={on}
                aria-label={label(t) + ", " + counts[t]}
                className={cx("chip", "type-" + t, on && "chip-active", short && "chip-short")}
                onClick={() => props.onTypeFilter(on ? "all" : t)}
                title={short ? label(t) : undefined}
              >
                {chip(t, short)}
              </button>
            );
          })}
          {/* The row as it would be with every label, and with the chosen one's only, for measuring. */}
          {(["full", "compact"] as const).map((mode) => (
            <div key={mode} className="type-chips-measure" aria-hidden="true" ref={mode === "full" ? fullRef : compactRef}>
              {types.map((t) => (
                <span key={t} className={cx("chip", isShort(t, mode) && "chip-short")}>
                  {chip(t, isShort(t, mode))}
                </span>
              ))}
            </div>
          ))}
        </div>
        <button
          className="icon-btn sort-btn"
          onClick={(e) => void Memories.showSortMenu(sort, menuAnchor(e.currentTarget))}
          title={"Sort by " + SORT_LABEL[sort]}
          aria-label={"Sort by " + SORT_LABEL[sort]}
        >
          <Icon name="sort" />
        </button>
      </div>
      <ul
        className="memory-list"
        role="listbox"
        aria-label="Memories"
        tabIndex={0}
        aria-activedescendant={selected ? "mem-" + selected : undefined}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            move(e.key === "ArrowDown" ? 1 : -1);
          } else if (e.key === "Enter" && selected) {
            e.preventDefault();
            document.querySelector<HTMLElement>(".editor-pane .cm-content")?.focus();
          }
        }}
      >
        {!detail && (
          <li>
            <Pending className="list-note" />
          </li>
        )}
        {shown.map((m) => (
          <Row key={m.file} m={m} projectId={detail!.project.id} selected={m.file === selected} dirty={m.file === props.dirtyFile} onSelect={props.onSelect} />
        ))}
        {detail && memories.length === 0 && (
          <li className="list-empty">
            <Icon name="doc" size={24} />
            <h3>No memories yet</h3>
            <p>Claude saves what it learns about this project here. You can write one yourself too.</p>
            <button className="btn" onClick={() => props.onCreate()}>
              New Memory
            </button>
          </li>
        )}
        {detail && memories.length > 0 && shown.length === 0 && (
          <li className="list-empty">
            <p>No {label(typeFilter).toLowerCase()} memories left.</p>
            <button className="btn btn-small" onClick={() => props.onTypeFilter("all")}>
              Show All
            </button>
          </li>
        )}
        {detail && detail.unresolved.length > 0 && typeFilter === "all" && (
          <li className="unresolved">
            <h3 title="[[links]] in these memories that name no memory yet">Linked, not written yet</h3>
            {detail.unresolved.map((n) => (
              <button key={n} className="ghost-row" onClick={() => props.onCreate(n)} title={"Write [[" + n + "]]"}>
                <Icon name="plus" size={12} />
                {n}
              </button>
            ))}
          </li>
        )}
      </ul>
    </section>
  );
}

function Row({ m, projectId, selected, dirty, onSelect }: { m: Memory; projectId: string; selected: boolean; dirty: boolean; onSelect: (f: string) => void }) {
  const when = memoryTime(m);
  return (
    <li
      id={"mem-" + m.file}
      data-file={m.file}
      role="option"
      aria-selected={selected}
      className={cx("memory-row", selected && "selected")}
      onMouseDown={(e) => {
        if (e.button === 0) onSelect(m.file);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onSelect(m.file);
        void Memories.showMemoryMenu(projectId, m.file, null);
      }}
    >
      <div className="memory-row-top">
        <span className={cx("type-dot", "type-" + (m.type || "none"))} title={TYPE_LABEL[m.type] ?? (m.type || "No type")} />
        <span className="memory-title">{memoryTitle(m)}</span>
        {dirty && <span className="dirty-dot" title="Unsaved changes" role="img" aria-label="Unsaved changes" />}
        {!m.index && <Icon name="warn" size={13} className="row-flag warn" title="Not in MEMORY.md" />}
        {m.index && !m.index.loaded && <Icon name="error" size={13} className="row-flag error" title="Past what Claude Code loads of MEMORY.md" />}
        <time className="memory-time" dateTime={when.toISOString()} title={absoluteTime(when)}>
          {relativeTime(when)}
        </time>
      </div>
      <div className="memory-desc">{m.description || m.index?.hook || <span className="faded">No description</span>}</div>
    </li>
  );
}
