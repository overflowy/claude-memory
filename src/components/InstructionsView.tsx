import { useCallback, useEffect, useRef, useState } from "react";
import { Memories, type InstructionFile, type TextFile } from "../mygo";
import { bus, guards, type Guard } from "../lib/bus";
import { usePreviewMode } from "../lib/preview";
import { toast } from "../lib/toast";
import { cx, errorMessage, formatBytes, isConflict, relativeTime } from "../lib/util";
import { CodeEditor } from "./CodeEditor";
import { Icon } from "./Icon";
import { Markdown, type LinkTarget } from "./Markdown";
import { ModeToggle } from "./ModeToggle";
import { Pending } from "./Pending";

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
  const dirty = !!doc && text !== doc.content;
  const shown = useRef({ path, version: doc?.version, dirty });
  shown.current = { path, version: doc?.version, dirty };
  const bodyHost = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = usePreviewMode("instructionsPreview", bodyHost);

  const loadList = useCallback(async () => {
    try {
      const fs = await Memories.instructions(projectId);
      const open = shown.current.path;
      const gone = !!open && !fs.some((f) => f.path === open);
      // A file deleted on disk while it has unsaved edits stays open, as
      // one that saving creates again. Otherwise the first file opens.
      const keep = gone && shown.current.dirty;
      setFiles((prev) => {
        const lost = keep ? prev?.find((f) => f.path === open) : undefined;
        return lost ? [...fs, { ...lost, exists: false, size: 0 }] : fs;
      });
      const first = fs.find((f) => f.exists)?.path ?? fs[0]?.path ?? null;
      setPath((p) => (!p || (p === open && gone && !keep) ? first : p));
      return fs;
    } catch (err) {
      toast(errorMessage(err), "error");
      setFiles([]);
      return null;
    }
  }, [projectId]);
  useEffect(() => void loadList(), [loadList]);

  useEffect(() => {
    if (!path) return;
    let live = true;
    Memories.readInstruction(projectId, path).then(
      (d) => {
        if (!live) return;
        setDoc(d);
        setText(d.content);
        setDocKey((k) => k + 1);
      },
      (err) => toast(errorMessage(err), "error"),
    );
    return () => {
      live = false;
    };
  }, [projectId, path]);

  const current = files?.find((f) => f.path === path) ?? null;

  const save = useCallback(
    async (force = false): Promise<boolean> => {
      if (!doc || !path || (!dirty && !force)) return true;
      setSaving(true);
      try {
        const d = await Memories.saveInstruction(projectId, path, text, doc.version, force);
        setDoc(d);
        void loadList();
        return true;
      } catch (err) {
        if (isConflict(err)) {
          const choice = await Memories.askConflict(current?.displayPath ?? "the file");
          if (choice === "overwrite") return save(true);
          if (choice === "reload") {
            const d = await Memories.readInstruction(projectId, path);
            setDoc(d);
            setText(d.content);
            setDocKey((k) => k + 1);
          }
          return false;
        }
        toast(errorMessage(err), "error");
        return false;
      } finally {
        setSaving(false);
      }
    },
    [doc, path, dirty, projectId, text, current, loadList],
  );

  const revert = useCallback(() => {
    if (doc) {
      setText(doc.content);
      setDocKey((k) => k + 1);
    }
  }, [doc]);

  const st = useRef({ dirty, save, revert, label: current?.displayPath ?? "" });
  st.current = { dirty, save, revert, label: current?.displayPath ?? "" };
  useEffect(() => {
    const g: Guard = { dirty: () => st.current.dirty, label: () => st.current.label, save: () => st.current.save(), discard: () => st.current.revert() };
    guards.set(g);
    return () => {
      guards.clear(g);
      void Memories.setEdited(false, "").catch(() => {});
    };
  }, []);
  useEffect(() => void Memories.setEdited(dirty, current?.displayPath ?? "").catch(() => {}), [dirty, current?.displayPath]);
  useEffect(() => {
    const offs = [bus.on("save", () => void save().then((ok) => ok && toast("Saved"))), bus.on("revert", revert)];
    return () => offs.forEach((o) => o());
  }, [save, revert]);

  // Refresh rereads the list, and the open file unless it has unsaved
  // edits, which saving checks against the disk anyway.
  useEffect(
    () =>
      bus.on("refresh", async () => {
        const p = shown.current.path;
        const fs = await loadList();
        // A file that is gone opens another one through the path instead.
        if (!p || !fs?.some((f) => f.path === p) || shown.current.path !== p || shown.current.dirty) return;
        try {
          const d = await Memories.readInstruction(projectId, p);
          if (shown.current.path !== p || shown.current.dirty || d.version === shown.current.version) return;
          setDoc(d);
          setText(d.content);
          setDocKey((k) => k + 1);
        } catch (err) {
          toast(errorMessage(err), "error");
        }
      }),
    [loadList, projectId],
  );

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

  const choose = async (p: string) => {
    if (p === path) return;
    const g = guards.get();
    if (g?.dirty()) {
      const choice = await Memories.askUnsaved(g.label());
      if (choice === "cancel") return;
      if (choice === "save" && !(await g.save())) return;
    }
    setPath(p);
  };

  const groups = (files ?? []).reduce<Record<string, InstructionFile[]>>((acc, f) => {
    (acc[f.scope] ??= []).push(f);
    return acc;
  }, {});

  return (
    <div className="instructions-view">
      <aside className="instructions-side">
        {!projectPath && <p className="side-note">This project’s folder is missing, so only your own instructions show.</p>}
        {Object.entries(groups).map(([scope, list]) => (
          <div key={scope} className="scope-group">
            <h3 className="side-title" title={SCOPE[scope]?.hint}>{SCOPE[scope]?.label ?? scope}</h3>
            <ul className="entry-list">
              {list.map((f) => (
                <li key={f.path}>
                  <button className={cx("file-row", f.path === path && "selected", !f.exists && "missing")} onClick={() => void choose(f.path)} title={f.path}>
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
      <section className="instructions-main">
        {current && doc ? (
          <>
            <div className="pane-header">
              <div className="file-heading">
                <h3>
                  {current.label}
                  <span className="scope-tag" title={SCOPE[current.scope]?.hint}>
                    {SCOPE[current.scope]?.label ?? current.scope}
                  </span>
                </h3>
                <p className="faded">
                  {current.exists ? current.displayPath + " · " + relativeTime(current.modified) : "Doesn’t exist yet. Saving creates " + current.displayPath + "."}
                </p>
              </div>
              <div className="editor-actions">
                <ModeToggle preview={preview} onChange={setPreview} />
                <button className="icon-btn" onClick={() => void Memories.revealInstruction(projectId, current.path)} title="Reveal in Finder">
                  <Icon name="folder" />
                </button>
                {!current.readOnly && (
                  <button className="btn btn-primary" disabled={!dirty || saving} onClick={() => void save().then((ok) => ok && toast("Saved"))} title="Save (⌘S)">
                    {saving ? "Saving…" : dirty ? (current.exists ? "Save" : "Create") : "Saved"}
                  </button>
                )}
              </div>
            </div>
            <div className="body-wrap" ref={bodyHost}>
              {/* The editor stays while the preview shows, keeping its cursor and undo history. */}
              <div className="body-layer" hidden={preview}>
                <CodeEditor docKey={current.path + ":" + docKey} value={text} onChange={setText} readOnly={current.readOnly} placeholder={"# " + current.label + "\n\nInstructions Claude reads at the start of every session."} ariaLabel={current.label} />
              </div>
              {preview && (
                <div className="body-preview">
                  {text.trim() ? <Markdown source={text} resolveHref={resolveHref} /> : <p className="preview-empty">{current.exists ? current.label + " is empty." : current.label + " doesn’t exist yet."}</p>}
                </div>
              )}
            </div>
          </>
        ) : (
          files === null || (path && !doc) ? (
            <Pending className="empty-state" />
          ) : (
            <div className="empty-state">No instructions files.</div>
          )
        )}
      </section>
    </div>
  );
}
