import type { Memory, Project, ProjectDetail, SearchHit } from "../mygo";
import { useEditedFile } from "../lib/unsaved";
import type { ListSort, Tab } from "../lib/util";
import { NoMemorySelected } from "./EmptyStates";
import { HealthView } from "./HealthView";
import { IndexView } from "./IndexView";
import { InstructionsView } from "./InstructionsView";
import { MemoryEditor } from "./MemoryEditor";
import { MemoryList } from "./MemoryList";
import type { NewMemoryPreset } from "./NewMemoryDialog";
import { ProjectToolbar } from "./ProjectToolbar";
import { SearchResults } from "./SearchResults";

/** How the views move around the app. Each asks about unsaved edits first. */
export interface Navigation {
  selectProject: (id: string, opts?: { file?: string | null; tab?: Tab }) => Promise<boolean>;
  selectFile: (file: string | null) => Promise<boolean>;
  /** Shows tab t; on the Index tab, with line of MEMORY.md revealed. */
  selectTab: (t: Tab, line?: number) => Promise<void>;
  newMemory: (preset?: Partial<NewMemoryPreset>) => void;
  /** Opens the memory a [[link]] names, or offers to write it. */
  openLink: (name: string) => Promise<void>;
  startRename: (m: Memory | null) => Promise<void>;
  refresh: () => Promise<void>;
}

export interface ProjectViewProps {
  project: Project;
  /** The project's memories and index; null until they load. */
  detail: ProjectDetail | null;
  projects: Project[];
  tab: Tab;
  file: string | null;
  indexLine: { line: number; seq: number } | null;
  /** Search results replace the list while there is a query. */
  hits: SearchHit[] | null;
  query: string;
  onClearQuery: () => void;
  typeFilter: string;
  onTypeFilter: (t: string) => void;
  sort: ListSort;
  nav: Navigation;
}

const NO_MEMORIES: Memory[] = [];

/** A project's toolbar and the view its tab shows. */
export function ProjectView({ project, detail, projects, tab, file, indexLine, hits, query, onClearQuery, typeFilter, onTypeFilter, sort, nav }: ProjectViewProps) {
  const editedFile = useEditedFile(project.id);
  const memories = detail?.memories ?? NO_MEMORIES;
  const current = memories.find((m) => m.file === file) ?? null;
  const issueCount = detail?.issues.filter((i) => i.severity !== "info").length ?? 0;
  const refresh = () => void nav.refresh();
  const openLink = (name: string) => void nav.openLink(name);

  const editorPane = file ? (
    <MemoryEditor
      key={project.id + "/" + file}
      projectId={project.id}
      file={file}
      memory={current}
      loaded={!!detail}
      memories={memories}
      onSaved={refresh}
      onOpenLink={openLink}
      onRename={() => void nav.startRename(current)}
    />
  ) : (
    <NoMemorySelected hasMemories={memories.length > 0} />
  );

  // The memory list, or the search results instead of it, beside the editor.
  const list = hits ? (
    <SearchResults
      hits={hits}
      query={query}
      projects={projects}
      selected={file && project.id + "/" + file}
      onOpen={(h) => void nav.selectProject(h.projectId, { file: h.file, tab: "memories" })}
      onClear={onClearQuery}
    />
  ) : tab === "memories" ? (
    <MemoryList
      detail={detail}
      selected={file}
      onSelect={(f) => void nav.selectFile(f)}
      typeFilter={typeFilter}
      onTypeFilter={onTypeFilter}
      sort={sort}
      onCreate={(name) => nav.newMemory(name ? { name } : undefined)}
      dirtyFile={editedFile}
    />
  ) : null;

  return (
    <>
      <ProjectToolbar project={project} tab={tab} issueCount={issueCount} onTab={(t) => void nav.selectTab(t)} onNew={() => nav.newMemory()} />
      {list ? (
        <div className="split">
          {list}
          {editorPane}
        </div>
      ) : (
        <TabView tab={tab} project={project} detail={detail} indexLine={indexLine} nav={nav} />
      )}
    </>
  );
}

/** The tabs that fill the pane: Index, Instructions and Health. */
function TabView({ tab, project, detail, indexLine, nav }: Pick<ProjectViewProps, "tab" | "project" | "detail" | "indexLine" | "nav">) {
  const refresh = () => void nav.refresh();
  if (tab === "instructions") return <InstructionsView key={project.id} projectId={project.id} projectPath={project.pathKnown ? project.path : null} />;
  if (!detail) return null;
  if (tab === "index") {
    // A line to reveal comes with a new view, which opens in the editor to show it.
    return <IndexView key={project.id + ":" + indexLine?.seq} detail={detail} onOpen={(f) => void nav.selectFile(f)} onOpenLink={(n) => void nav.openLink(n)} onSaved={refresh} reveal={indexLine} />;
  }
  return (
    <HealthView
      detail={detail}
      onChanged={refresh}
      onOpen={(f, line) => void (f && f !== "MEMORY.md" ? nav.selectFile(f) : nav.selectTab("index", line))}
      onCreate={(name) => nav.newMemory({ name })}
    />
  );
}
