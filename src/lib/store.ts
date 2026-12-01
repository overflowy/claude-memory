import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { Memories, events, type AppInfo, type Project, type ProjectDetail, type SearchHit } from "../mygo";
import { useGoEvent } from "./bus";
import { toastError } from "./toast";
import { errorMessage } from "./util";

/** Where the app reads from, and the appearance the user picked. */
export function useAppInfo() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [appearance, setAppearance] = useState("system");
  useEffect(() => {
    Memories.info().then(setInfo, () => {});
    Memories.appearance().then(setAppearance, () => {});
  }, []);
  useGoEvent(events.appearance, setAppearance);
  return { info, appearance };
}

/** Every project Claude Code has a directory for. */
export function useProjects() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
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
  return { projects, loadError, loadProjects };
}

/** The project to show at launch: the last one shown, else the one whose memories changed last. */
export function firstProject(ps: Project[], last: string | null): string | null {
  if (last && ps.some((p) => p.id === last)) return last;
  const withMem = ps.filter((p) => p.memoryCount > 0).sort((a, b) => (b.modified ?? "").localeCompare(a.modified ?? ""));
  return withMem[0]?.id ?? ps[0]?.id ?? null;
}

/**
 * The memories, index and issues of the project projectId names; null
 * until they load. A load that a later one overtook is dropped.
 */
export function useProjectDetail(projectId: string | null) {
  const [loaded, setLoaded] = useState<ProjectDetail | null>(null);
  const latest = useRef(0);
  const loadDetail = useCallback(async (id: string | null) => {
    const req = ++latest.current;
    if (!id) return null;
    try {
      const d = await Memories.project(id);
      if (req === latest.current) setLoaded(d);
      return d;
    } catch (err) {
      if (req === latest.current) {
        setLoaded(null);
        toastError(err);
      }
      return null;
    }
  }, []);
  useEffect(() => {
    void loadDetail(projectId);
  }, [projectId, loadDetail]);
  // Until the project's own detail loads, there is none.
  const detail = loaded?.project.id === projectId ? loaded : null;
  return { detail, loadDetail };
}

export interface StoreChange {
  /** The projects whose memories changed. */
  projects: Set<string>;
  /** Whether projects came or went. */
  structure: boolean;
}

/**
 * Calls handler as Claude writes memories, with the changes of the last
 * moment in one batch, since one save can touch several files.
 */
export function useStoreChanges(handler: (c: StoreChange) => void) {
  const onBatch = useEffectEvent(handler);
  // The cleanup below clears the batch timer the listener sets; the rule
  // only looks for timers set by the effect itself.
  // react-doctor-disable-next-line react-doctor/effect-needs-cleanup
  useEffect(() => {
    let batch: StoreChange | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = events.storeChanged.on((c) => {
      batch ??= { projects: new Set(), structure: false };
      c.projects.forEach((id) => batch!.projects.add(id));
      batch.structure ||= c.structure;
      clearTimeout(timer);
      timer = setTimeout(() => {
        const done = batch!;
        batch = null;
        onBatch(done);
      }, 80);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, []);
}

/**
 * Searches every project for query as the user types. Hits stay until the
 * next ones arrive, so the list does not flicker; rerun searches again, as
 * when memories changed.
 */
export function useSearch(query: string) {
  const q = query.trim();
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [round, setRound] = useState(0);
  if (!q && hits) setHits(null);
  useEffect(() => {
    if (!q) return;
    let live = true;
    const timer = setTimeout(() => {
      Memories.search(q, "").then(
        (h) => live && setHits(h),
        (err) => live && toastError(err),
      );
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q, round]);
  const hitCounts = useMemo(() => {
    if (!hits) return null;
    const m = new Map<string, number>();
    for (const h of hits) m.set(h.projectId, (m.get(h.projectId) ?? 0) + 1);
    return m;
  }, [hits]);
  const rerun = useCallback(() => setRound((r) => r + 1), []);
  return { hits, hitCounts, rerun };
}
