import { useMemo } from "react";
import type { Project, SearchHit } from "../mygo";
import { TYPE_LABEL, cx, linkName, plural, titleFromName } from "../lib/util";
import { Icon } from "./Icon";

export interface SearchResultsProps {
  hits: SearchHit[];
  query: string;
  projects: Project[];
  selected: string | null;
  onOpen: (h: SearchHit) => void;
  onClear: () => void;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");

/** Wraps what match finds in <mark>; match has one capturing group. */
function Highlight({ text, match }: { text: string; match: RegExp | null }) {
  if (!match || !text) return <>{text}</>;
  const parts = text.split(match);
  return <>{parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))}</>;
}

export function SearchResults({ hits, query, projects, selected, onOpen, onClear }: SearchResultsProps) {
  // The query's words, in any case.
  const match = useMemo(() => {
    const terms = query.split(/\s+/).filter(Boolean).map(escapeRegExp);
    return terms.length ? new RegExp("(" + terms.join("|") + ")", "gi") : null;
  }, [query]);
  const groups = useMemo(() => {
    const byProject = new Map<string, SearchHit[]>();
    for (const h of hits) {
      const list = byProject.get(h.projectId) ?? [];
      list.push(h);
      byProject.set(h.projectId, list);
    }
    return [...byProject.entries()];
  }, [hits]);
  const name = (id: string) => projects.find((p) => p.id === id)?.displayPath ?? id;

  return (
    <section className="list-pane" aria-label="Search results">
      <div className="list-controls search-head">
        <span>
          <span className="tabular">{hits.length}</span> {plural(hits.length, "memory", "memories")} for “{query.trim()}”
        </span>
        <button className="btn btn-small" onClick={onClear}>Done</button>
      </div>
      <ul className="memory-list" role="listbox" aria-label="Results">
        {groups.map(([pid, list]) => (
          <li key={pid} className="result-group">
            <h3 className="result-project">
              <Icon name="folder" size={12} /> {name(pid)}
            </h3>
            <ul>
              {list.map((h) => (
                <li
                  key={h.file}
                  role="option"
                  aria-selected={selected === pid + "/" + h.file}
                  className={cx("memory-row", selected === pid + "/" + h.file && "selected")}
                  onMouseDown={(e) => e.button === 0 && onOpen(h)}
                >
                  <div className="memory-row-top">
                    <span className={cx("type-dot", "type-" + (h.type || "none"))} title={TYPE_LABEL[h.type] ?? h.type} />
                    <span className="memory-title">
                      <Highlight text={h.title || titleFromName(linkName(h))} match={match} />
                    </span>
                  </div>
                  <div className="memory-desc">
                    <Highlight text={h.snippet || h.description} match={match} />
                  </div>
                </li>
              ))}
            </ul>
          </li>
        ))}
        {hits.length === 0 && <li className="list-note">No memory contains every word.</li>}
      </ul>
    </section>
  );
}
