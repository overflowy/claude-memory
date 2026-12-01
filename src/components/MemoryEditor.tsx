import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Memories, type Memory } from "../mygo";
import { bus, guards, type Guard } from "../lib/bus";
import { toast } from "../lib/toast";
import {
  TYPES,
  TYPE_HINT,
  TYPE_LABEL,
  absoluteTime,
  cx,
  errorMessage,
  formatBytes,
  isConflict,
  linkName,
  loadPref,
  menuAnchor,
  memoryTitle,
  normalizeBody,
  oneLine,
  relativeTime,
  savePref,
  titleFromName,
} from "../lib/util";
import { CodeEditor } from "./CodeEditor";
import { Markdown } from "./Markdown";
import { Icon } from "./Icon";
import { Pending } from "./Pending";

interface Draft {
  description: string;
  type: string;
  body: string;
  indexOn: boolean;
  indexTitle: string;
  indexHook: string;
}

const draftOf = (m: Memory): Draft => ({
  description: m.description,
  type: m.type,
  body: m.body,
  indexOn: !!m.index,
  indexTitle: m.index?.title ?? "",
  indexHook: m.index?.hook ?? "",
});

function changes(base: Memory, d: Draft) {
  const fields = oneLine(d.description) !== base.description || (d.type !== base.type && d.type !== "") || normalizeBody(d.body) !== normalizeBody(base.body);
  const index = d.indexOn && (!base.index || oneLine(d.indexTitle) !== base.index.title || oneLine(d.indexHook) !== base.index.hook);
  return { fields, index, any: fields || index };
}

export interface MemoryEditorProps {
  projectId: string;
  file: string;
  /** The memory as on disk now; null once it is gone. */
  memory: Memory | null;
  /** Whether the project's memories have been read, so null means gone. */
  loaded: boolean;
  memories: Memory[];
  onSaved: (m: Memory) => void;
  onOpenLink: (name: string) => void;
  onRename: () => void;
  onDelete: () => void;
  onReload: () => void;
  /** Told when the editor gains or loses unsaved changes. */
  onDirty: (dirty: boolean) => void;
}

export function MemoryEditor(props: MemoryEditorProps) {
  const { projectId, file, memory, memories } = props;
  const [base, setBase] = useState<Memory | null>(memory);
  const [draft, setDraft] = useState<Draft | null>(memory ? draftOf(memory) : null);
  const [docKey, setDocKey] = useState(0);
  const [preview, setPreviewState] = useState<boolean>(() => loadPref("preview", false));
  const previewRef = useRef(preview);
  previewRef.current = preview;
  const scrollKey = projectId + "/" + file;
  // The body scrolls on its own, under the fixed fields: in CodeMirror's
  // scroller while editing, in the preview's box while previewing.
  const bodyScroller = () => bodyHost.current?.querySelector<HTMLElement>(previewRef.current ? ".body-preview" : ".cm-scroller") ?? null;
  // Switching between editing and preview keeps the same part in view: the
  // two have about the same proportions, though not the same height.
  const pendingRatio = useRef<number | null>(null);
  const setPreview = useCallback((next: boolean | ((p: boolean) => boolean)) => {
    const el = bodyScroller();
    if (el) {
      const room = el.scrollHeight - el.clientHeight;
      pendingRatio.current = room > 0 ? el.scrollTop / room : 0;
    }
    setPreviewState(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useLayoutEffect(() => {
    const ratio = pendingRatio.current;
    pendingRatio.current = null;
    const el = bodyScroller();
    if (ratio === null || !el) return;
    const apply = () => (el.scrollTop = ratio * (el.scrollHeight - el.clientHeight));
    apply();
    requestAnimationFrame(apply); // after CodeMirror measured its lines
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview]);
  const [onDisk, setOnDisk] = useState<Memory | "gone" | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const bodyHost = useRef<HTMLDivElement>(null);

  useEffect(() => savePref("preview", preview), [preview]);

  // The memory loads after the editor shows, as when it was just created.
  useEffect(() => {
    if (!base && memory) {
      setBase(memory);
      setDraft(draftOf(memory));
      setDocKey((k) => k + 1);
    }
  }, [base, memory]);

  const ch = base && draft ? changes(base, draft) : { fields: false, index: false, any: false };
  const dirty = ch.any;

  const adopt = useCallback((m: Memory) => {
    setBase(m);
    setDraft(draftOf(m));
    setOnDisk(null);
    setDocKey((k) => k + 1);
  }, []);

  // What Claude, or another app, changes on disk: taken in at once while
  // there are no edits, else offered.
  useEffect(() => {
    if (!base || savingRef.current) return;
    if (!memory) {
      if (!props.loaded) return;
      if (dirty) setOnDisk("gone");
      else {
        setBase(null);
        setDraft(null);
      }
      return;
    }
    if (memory.version === base.version) {
      if (onDisk) setOnDisk(null);
      if (memory.index?.title !== base.index?.title || memory.index?.hook !== base.index?.hook || memory.index?.loaded !== base.index?.loaded) {
        // Only MEMORY.md changed: refresh the index line, keep the text.
        setBase(memory);
        if (!ch.index) setDraft((d) => d && { ...d, indexOn: !!memory.index, indexTitle: memory.index?.title ?? "", indexHook: memory.index?.hook ?? "" });
      }
      return;
    }
    if (!dirty) {
      adopt(memory);
      toast("“" + memoryTitle(memory) + "” changed on disk and was reloaded");
    } else setOnDisk(memory);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memory, props.loaded]);

  const save = useCallback(
    async (force = false): Promise<boolean> => {
      if (!base || !draft) return true;
      const c = changes(base, draft);
      if (!c.any && !force) return true;
      savingRef.current = true;
      setSaving(true);
      try {
        const m = await Memories.save(
          projectId,
          file,
          {
            description: draft.description,
            type: draft.type,
            body: draft.body,
            index: c.index ? { title: oneLine(draft.indexTitle) || titleFromName(linkName(base)), hook: oneLine(draft.indexHook) } : null,
          },
          base.version,
          force,
        );
        setBase(m);
        // The draft stays as it is: what was typed while saving is still unsaved.
        setDraft((d) => (d ? { ...d, indexOn: d.indexOn || !!m.index, indexTitle: d.indexTitle.trim() ? d.indexTitle : (m.index?.title ?? "") } : draftOf(m)));
        setOnDisk(null);
        props.onSaved(m);
        return true;
      } catch (err) {
        if (isConflict(err)) {
          const choice = await Memories.askConflict(memoryTitle(base));
          if (choice === "overwrite") {
            savingRef.current = false;
            return save(true);
          }
          if (choice === "reload") {
            const fresh = await Memories.memory(projectId, file).catch(() => null);
            if (fresh) adopt(fresh);
            else toast("The memory no longer exists", "error");
          }
          return false;
        }
        toast(errorMessage(err), "error");
        return false;
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    [base, draft, projectId, file, adopt, props],
  );

  const revert = useCallback(() => {
    if (base) {
      setDraft(draftOf(base));
      setDocKey((k) => k + 1);
    }
  }, [base]);

  // Leaving with edits asks first; the close button shows them.
  const guardState = useRef({ dirty, save, revert, title: base ? memoryTitle(base) : file });
  guardState.current = { dirty, save, revert, title: base ? memoryTitle(base) : file };
  useEffect(() => {
    const g: Guard = {
      dirty: () => guardState.current.dirty,
      label: () => guardState.current.title,
      save: () => guardState.current.save(),
      discard: () => guardState.current.revert(),
    };
    guards.set(g);
    return () => {
      guards.clear(g);
      void Memories.setEdited(false, "").catch(() => {});
    };
  }, []);
  useEffect(() => {
    void Memories.setEdited(dirty, base ? memoryTitle(base) : file).catch(() => {});
  }, [dirty, base, file]);
  const onDirty = useRef(props.onDirty);
  onDirty.current = props.onDirty;
  useEffect(() => onDirty.current(dirty), [dirty]);
  useEffect(() => () => onDirty.current(false), []);

  useEffect(() => {
    const offs = [
      bus.on("save", () => void save().then((ok) => ok && base && toast("Saved"))),
      bus.on("revert", revert),
      bus.on("toggle-preview", () => setPreview((p) => !p)),
    ];
    return () => offs.forEach((o) => o());
  }, [save, revert, base]);

  const names = useMemo(() => memories.map(linkName).filter((n) => n !== (base ? linkName(base) : "")), [memories, base]);
  const known = useMemo(() => new Set(memories.map(linkName)), [memories]);
  const backlinks = useMemo(() => (base ? memories.filter((m) => m.file !== base.file && m.links.includes(linkName(base))) : []), [memories, base]);

  if (!base || !draft) {
    return (
      <section className="editor-pane editor-empty">
        {props.loaded ? (
          <div className="empty-state">
            <Icon name="doc" size={28} />
            <p>This memory no longer exists.</p>
          </div>
        ) : (
          <Pending className="empty-state" />
        )}
      </section>
    );
  }

  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const title = memoryTitle({ ...base, index: draft.indexOn && draft.indexTitle ? { ...(base.index ?? ({} as never)), title: draft.indexTitle } : base.index });
  const knownType = TYPES.includes(draft.type as never);
  const session = base.meta.find((x) => x.key === "originSessionId")?.value;
  const otherMeta = base.meta.filter((x) => x.key !== "originSessionId" && x.key !== "node_type");

  return (
    <section className="editor-pane" aria-label={"Memory " + title}>
      <header className="editor-header drag">
        <div className="editor-heading">
          <h2 className="editor-title">{title}</h2>
          <button className="name-button no-drag" onClick={props.onRename} title="Rename (⇧⌘R): changes the file name and the [[links]] to it">
            <span className="mono">{linkName(base)}</span>
            <Icon name="pencil" size={12} />
          </button>
        </div>
        <div className="editor-actions no-drag">
          <div className="segmented" role="radiogroup" aria-label="Mode">
            <button role="radio" aria-checked={!preview} className={cx(!preview && "on")} onClick={() => setPreview(false)} title="Edit (⇧⌘P)">
              <Icon name="pencil" size={13} />
            </button>
            <button role="radio" aria-checked={preview} className={cx(preview && "on")} onClick={() => setPreview(true)} title="Preview (⇧⌘P)">
              <Icon name="eye" size={13} />
            </button>
          </div>
          <button className="icon-btn" onClick={(e) => void Memories.showMemoryMenu(projectId, file, menuAnchor(e.currentTarget))} title="More" aria-label="More actions">
            <Icon name="more" />
          </button>
          <button className={cx("btn btn-primary", saving && "busy")} disabled={!dirty || saving} onClick={() => void save().then((ok) => ok && toast("Saved"))} title="Save (⌘S)">
            {saving ? "Saving…" : dirty ? "Save" : "Saved"}
          </button>
        </div>
      </header>

      {onDisk && (
        <div className="banner banner-warn" role="alert">
          <Icon name="warn" size={14} />
          <span>{onDisk === "gone" ? "This memory was deleted or renamed on disk. Saving writes it again." : "This memory changed on disk while you were editing it."}</span>
          {onDisk !== "gone" && (
            <button className="btn btn-small" onClick={() => adopt(onDisk)}>
              Load Disk Version
            </button>
          )}
          <button className="btn btn-small" onClick={() => setOnDisk(null)}>
            Keep Mine
          </button>
        </div>
      )}

      <div className="props">
        <div className="prop-row">
          <span className="prop-label">Type</span>
          <div className="type-picker" role="radiogroup" aria-label="Type">
            {TYPES.map((t) => (
              <button key={t} role="radio" aria-checked={draft.type === t} className={cx("type-option", "type-" + t, draft.type === t && "on")} onClick={() => set({ type: t })} title={TYPE_HINT[t]}>
                <span className="type-dot" />
                {TYPE_LABEL[t]}
              </button>
            ))}
            {!knownType && draft.type && <span className="type-unknown" title="Not a type Claude Code documents">{draft.type}</span>}
          </div>
        </div>
        <label className="prop-row">
          <span className="prop-label">Description</span>
          <AutoText
            value={draft.description}
            onChange={(v) => set({ description: v })}
            placeholder="One line: what this memory is, used to decide when it matters"
            ariaLabel="Description"
          />
        </label>
        <div className="prop-row">
          <span className="prop-label" title="The line in MEMORY.md that Claude reads at the start of every session">
            Index
          </span>
          {draft.indexOn ? (
            <div className="index-fields">
              <input className="text-input" value={draft.indexTitle} onChange={(e) => set({ indexTitle: e.target.value })} placeholder="Title" aria-label="Index title" />
              <AutoText value={draft.indexHook} onChange={(v) => set({ indexHook: v })} placeholder="Hook: the gist, in a few words" ariaLabel="Index hook" />
              {base.index && !base.index.loaded && (
                <p className="field-note error">
                  <Icon name="error" size={12} /> Line {base.index.line} of MEMORY.md is past what Claude Code loads, so Claude never sees it.
                </p>
              )}
            </div>
          ) : (
            <div className="index-missing">
              <span className="field-note warn">
                <Icon name="warn" size={12} /> Not in MEMORY.md: Claude doesn’t know this memory exists.
              </span>
              <button className="btn btn-small" onClick={() => set({ indexOn: true, indexTitle: titleFromName(linkName(base)), indexHook: draft.description })}>
                Add to Index
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="memory-body" ref={bodyHost}>
        {/* The editor stays while the preview shows, keeping its cursor and undo history. */}
        <div className="body-layer" hidden={preview}>
          <CodeEditor
            docKey={file + ":" + docKey}
            value={draft.body}
            onChange={(v) => set({ body: v })}
            linkTargets={names}
            onFollowLink={props.onOpenLink}
            placeholder="Write the memory. For feedback and project memories, follow the fact with **Why:** and **How to apply:** lines."
            ariaLabel="Memory body"
            scrollKey={scrollKey}
          />
        </div>
        {preview && (
          // The box scrolls across the whole pane, so its scrollbar sits at the
          // pane's edge; the text inside keeps its reading width.
          <div className="body-preview">
            <Markdown source={draft.body} knownLinks={known} onLink={props.onOpenLink} />
          </div>
        )}
      </div>

      <footer className="editor-footer">
        {backlinks.length > 0 && (
          <div className="backlinks">
            <span className="prop-label">
              <Icon name="link" size={12} /> Linked from
            </span>
            {backlinks.map((m) => (
              <button key={m.file} className="link-chip" onClick={() => props.onOpenLink(linkName(m))}>
                {memoryTitle(m)}
              </button>
            ))}
          </div>
        )}
        <dl className="meta">
          <div>
            <dt>Modified</dt>
            <dd title={absoluteTime(base.modified || base.mtime)}>{relativeTime(base.modified || base.mtime)}</dd>
          </div>
          <div>
            <dt>Size</dt>
            <dd className="tabular">{formatBytes(base.size)}</dd>
          </div>
          {session && (
            <div>
              <dt>Session</dt>
              <dd>
                <button className="mono link-like" title={"Written in session " + session + ". Click to copy its ID."} onClick={() => { void Memories.copyText(session); toast("Copied the session ID"); }}>
                  {session.slice(0, 8)}
                </button>
              </dd>
            </div>
          )}
          {otherMeta.map((x) => (
            <div key={x.key}>
              <dt>{x.key}</dt>
              <dd className="mono">{x.value}</dd>
            </div>
          ))}
          <div className="meta-path">
            <dt>File</dt>
            <dd>
              <button className="mono link-like" onClick={() => void Memories.reveal(projectId, file)} title="Reveal in Finder (⌥⌘R)">
                {file}
              </button>
            </dd>
          </div>
        </dl>
      </footer>
    </section>
  );
}

/** A text field that grows with its text, for one-line values that can run long. */
function AutoText({ value, onChange, placeholder, ariaLabel }: { value: string; onChange: (v: string) => void; placeholder?: string; ariaLabel: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = el.scrollHeight + "px";
  }, [value]);
  return (
    <textarea
      ref={ref}
      className="text-input auto-text"
      rows={1}
      value={value}
      placeholder={placeholder}
      aria-label={ariaLabel}
      onChange={(e) => onChange(e.target.value.replace(/\n/g, " "))}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.preventDefault(); // one line in the file
      }}
    />
  );
}
