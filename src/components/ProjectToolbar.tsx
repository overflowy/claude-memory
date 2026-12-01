import { Memories, type Project } from "../mygo";
import { toastError } from "../lib/toast";
import { TABS, cx, type Tab } from "../lib/util";
import { Icon } from "./Icon";

/** The shown project's name and folder, its views, and New Memory. */
export function ProjectToolbar({ project, tab, issueCount, onTab, onNew }: { project: Project; tab: Tab; issueCount: number; onTab: (t: Tab) => void; onNew: () => void }) {
  return (
    <header className="toolbar drag">
      <div className="toolbar-title">
        <h1 title={project.path}>{project.name}</h1>
        <button
          className={cx("path-button no-drag", !project.pathKnown && "path-unknown")}
          title={project.pathKnown ? "Open " + project.path + " in Finder" : "This project’s folder no longer exists; its path is a guess from the directory name"}
          onClick={() => Memories.openProjectFolder(project.id).catch(toastError)}
        >
          {project.displayPath}
          {!project.pathKnown && <span className="path-note">missing</span>}
        </button>
      </div>
      <nav className="tabs no-drag" role="tablist" aria-label="Project views">
        {TABS.map((t, i) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={cx("tab", tab === t.id && "tab-active")} onClick={() => onTab(t.id)} title={t.label + " (⌘" + (i + 1) + ")"}>
            {t.label}
            {t.id === "memories" && <span className="tab-count">{project.memoryCount}</span>}
            {t.id === "health" && issueCount > 0 && <span className="tab-badge">{issueCount}</span>}
          </button>
        ))}
      </nav>
      <div className="toolbar-actions no-drag">
        <button className="icon-btn" onClick={onNew} title="New Memory (⌘N)" aria-label="New Memory">
          <Icon name="plus" />
        </button>
      </div>
    </header>
  );
}
