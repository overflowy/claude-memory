import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Memories, type InstructionFile, type TextFile } from "../mygo";
import { useBus } from "../lib/bus";
import { usePreviewMode } from "../lib/preview";
import { toastError } from "../lib/toast";
import { confirmLeave, saveOrAsk, useUnsavedGuard } from "../lib/unsaved";
import { cx, formatBytes, relativeTime } from "../lib/util";
import { CodeEditor } from "./CodeEditor";
import { Icon } from "./Icon";
import { Markdown, MarkdownBody, type LinkTarget } from "./Markdown";
import { ModeToggle } from "./ModeToggle";
import { Pending } from "./Pending";
import { SaveButton } from "./SaveButton";

const SCOPE: Record<string, { label: string; hint: string }> = {
  project: { label: "Project", hint: "Shared with the team through the repository" },
  local: { label: "Local", hint: "Yours, for this project only; keep it out of git" },
  "project-rules": { label: "Project rules", hint: "Rules files of the project" },
  user: { label: "User", hint: "Yours, in every project" },
  "user-rules": { label: "User rules", hint: "Your rules files, in every project" },
  managed: { label: "Managed", hint: "Set by your organization; read-only" },
};

export function InstructionsView({ projectId, projectPath }: { projectId: string; projectPath: string | null }) {
  const [files, setFiles] = useState<InstructionFile[] | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const [doc, setDoc] = useState<TextFile | null>(null);
  const [text, setText] = useState("");
  const [docKey, setDocKey] = useState(0);
  const [saving, setSaving] = useState(false);
  // Bumped to read the list again: after a save, and on View > Refresh,
  // which reads the open file again too.
  const [listRead, setListRead] = useState(0);
  const rereadOpen = useRef(false);
  const dirty = !!doc && text !== doc.content;
  const bodyHost = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = usePreviewMode("instructionsPreview", bodyHost);

  const show = (d: TextFile) => {
    setDoc(d);
    setText(d.content);
    setDocKey((k) => k + 1);
  };
  const opened = useEffectEvent(show);

  // A new list keeps the open file, or opens the first one. A file deleted
  // on disk while it has unsaved edits stays open, as one that saving
  // creates again. After a refresh the open file is read again, unless it
  // has edits, which saving checks against the disk anyway.
  const listLoaded = useEffectEvent((fs: InstructionFile[]) => {
    const reread = rereadOpen.current;
    rereadOpen.current = false;
    const gone = !!path && !fs.some((f) => f.path === path);
    const keep = gone && dirty;
    setFiles((prev) => {
      const lost = keep ? prev?.find((f) => f.path === path) : undefined;
      return lost ? [...fs, { ...lost, exists: false, size: 0 }] : fs;
    });
    if (!path || (gone && !keep)) setPath(fs.find((f) => f.exists)?.path ?? fs[0]?.path ?? null);
    else if (reread && !gone && !dirty) {
      const p = path;
      Memories.readInstruction(projectId, p).then((d) => fileReread(p, d), toastError);
    }
  });
  const fileReread = useEffectEvent((p: string, d: TextFile) => {
    if (p === path && !dirty && d.version !== doc?.version) show(d);
  });
  useEffect(() => {
    let live = true;
    Memories.instructions(projectId).then(
      (fs) => live && listLoaded(fs),
      (err) => {
        if (!live) return;
        toastError(err);
        setFiles([]);
      },
    );
    return () => {
      live = false;
    };
  }, [projectId, listRead]);
  useBus("refresh", () => {
    rereadOpen.current = true;
    setListRead((n) => n + 1);
  });

  useEffect(() => {
    if (!path) return;
    let live = true;
    Memories.readInstruction(projectId, path).then(
      (d) => live && opened(d),
      toastError,
    );
    return () => {
      live = false;
    };
  }, [projectId, path]);

  const current = files?.find((f) => f.path === path) ?? null;

  const save = async (): Promise<boolean> => {
    if (!doc || !path || !dirty) return true;
    setSaving(true);
    try {
      return await saveOrAsk(
        current?.displayPath ?? "the file",
        async (force) => {
          setDoc(await Memories.saveInstruction(projectId, path, text, doc.version, force));
          setListRead((n) => n + 1);
        },
        async () => show(await Memories.readInstruction(projectId, path)),
      );
    } finally {
      setSaving(false);
    }
  };

  const saveAndReport = useUnsavedGuard({
    key: projectId + ":" + (path ?? ""),
    label: current?.displayPath ?? "",
    dirty,
    save,
    discard: () => {
      if (doc) {
        setText(doc.content);
        setDocKey((k) => k + 1);
      }
    },
    savedMessage: "Saved",
  });

  // A relative link opens the instructions file it points to, if it is one.
  const resolveHref = (href: string): LinkTarget | null => {
    if (!path) return null;
    let target: string;
    try {
      target = decodeURIComponent(new URL(href, "file://" + encodeURI(path)).pathname);
    } catch {
      return null;
    }
    const f = files?.find((x) => x.path === target);
    return f ? { title: "Open " + f.displayPath, open: () => void choose(f.path) } : { title: target };
  };

  const choose = (p: string) => {
    if (p !== path) void confirmLeave().then((ok) => ok && setPath(p), toastError);
  };

  return (
    <div className="instructions-view">
      <InstructionsSide files={files} path={path} projectPath={projectPath} onChoose={(p) => void choose(p)} />
      <section className="instructions-main">
        {current && doc ? (
          <>
            <div className="pane-header">
              <FileHeading file={current} />
              <div className="editor-actions">
                <ModeToggle preview={preview} onChange={setPreview} />
                <button className="icon-btn" onClick={() => void Memories.revealInstruction(projectId, current.path)} title="Reveal in Finder">
                  <Icon name="folder" />
                </button>
                {!current.readOnly && <SaveButton dirty={dirty} saving={saving} onSave={() => void saveAndReport()} label={current.exists ? "Save" : "Create"} />}
              </div>
            </div>
            <MarkdownBody
              ref={bodyHost}
              className="body-wrap"
              preview={preview}
              editor={<CodeEditor docKey={current.path + ":" + docKey} value={text} onChange={setText} readOnly={current.readOnly} placeholder={"# " + current.label + "\n\nInstructions Claude reads at the start of every session."} ariaLabel={current.label} />}
            >
              <Markdown source={text} resolveHref={resolveHref} empty={current.label + (current.exists ? " is empty." : " doesn’t exist yet.")} />
            </MarkdownBody>
          </>
        ) : files === null || (path && !doc) ? (
          <Pending className="empty-state" />
        ) : (
          <div className="empty-state">No instructions files.</div>
        )}
      </section>
    </div>
  );
}

/** The instruction files Claude Code loads for the project, by scope. */
function InstructionsSide({ files, path, projectPath, onChoose }: { files: InstructionFile[] | null; path: string | null; projectPath: string | null; onChoose: (path: string) => void }) {
  const groups = new Map<string, InstructionFile[]>();
  for (const f of files ?? []) groups.set(f.scope, [...(groups.get(f.scope) ?? []), f]);
  return (
    <aside className="instructions-side">
      {!projectPath && <p className="side-note">This project’s folder is missing, so only your own instructions show.</p>}
      {[...groups].map(([scope, list]) => (
        <div key={scope} className="scope-group">
          <h3 className="side-title" title={SCOPE[scope]?.hint}>
            {SCOPE[scope]?.label ?? scope}
          </h3>
          <ul className="entry-list">
            {list.map((f) => (
              <li key={f.path}>
                <button className={cx("file-row", f.path === path && "selected", !f.exists && "missing")} onClick={() => onChoose(f.path)} title={f.path}>
                  <Icon name="doc" size={14} />
                  <span className="file-label">{f.label}</span>
                  <span className="file-meta tabular">{f.exists ? formatBytes(f.size) : "not created"}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </aside>
  );
}

/** The open file's name, scope and where it is. */
function FileHeading({ file }: { file: InstructionFile }) {
  return (
    <div className="file-heading">
      <h3>
        {file.label}
        <span className="scope-tag" title={SCOPE[file.scope]?.hint}>
          {SCOPE[file.scope]?.label ?? file.scope}
        </span>
      </h3>
      <p className="faded">{file.exists ? file.displayPath + " · " + relativeTime(file.modified) : "Doesn’t exist yet. Saving creates " + file.displayPath + "."}</p>
    </div>
  );
}
