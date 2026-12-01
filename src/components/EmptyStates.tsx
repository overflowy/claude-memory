import type { AppInfo, Project } from "../mygo";
import { Icon } from "./Icon";

/** Shown when the projects can't be read at all. */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="empty-state">
      <Icon name="error" size={28} />
      <h2>Can’t read Claude Code’s projects</h2>
      <p>{message}</p>
      <button className="btn" onClick={onRetry}>
        Try Again
      </button>
    </div>
  );
}

/** Shown while no project is chosen, or none exists yet. */
export function NoProject({ projects, info }: { projects: Project[] | null; info: AppInfo | null }) {
  const none = projects?.length === 0;
  return (
    <div className="empty-state drag">
      <Icon name="brain" size={32} />
      <h2>{none ? "No projects yet" : "Choose a project"}</h2>
      <p>{none ? "Claude Code keeps a directory per project in " + (info?.projectsDir ?? "~/.claude/projects") + " once you use it there." : "Its memories show here."}</p>
    </div>
  );
}

/** The editor pane while no memory is selected. With no memories at all, the list says so and offers to write one. */
export function NoMemorySelected({ hasMemories }: { hasMemories: boolean }) {
  return (
    <section className="editor-pane editor-empty">
      {hasMemories && (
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
