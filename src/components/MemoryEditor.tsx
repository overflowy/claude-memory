import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Memories, type Memory } from "../mygo";
import { toast } from "../lib/toast";
import { usePreviewMode } from "../lib/preview";
import { saveOrAsk, useUnsavedGuard } from "../lib/unsaved";
import {
  TYPES,
  absoluteTime,
  formatBytes,
  linkName,
  menuAnchor,
  memoryTitle,
  normalizeBody,
  oneLine,
  relativeTime,
  titleFromName,
} from "../lib/util";
import { CodeEditor } from "./CodeEditor";
import { DiskBanner } from "./DiskBanner";
import { Markdown, MarkdownBody } from "./Markdown";
import { ModeToggle } from "./ModeToggle";
import { Icon } from "./Icon";
import { Pending } from "./Pending";
import { SaveButton } from "./SaveButton";
import { TypePicker } from "./TypePicker";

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

const NO_CHANGES = { fields: false, index: false, any: false };

function changes(base: Memory | null, d: Draft | null) {
  if (!base || !d) return NO_CHANGES;
  const fields = oneLine(d.description) !== base.description || (d.type !== base.type && d.type !== "") || normalizeBody(d.body) !== normalizeBody(base.body);
  const index = d.indexOn && (!base.index || oneLine(d.indexTitle) !== base.index.title || oneLine(d.indexHook) !== base.index.hook);
  return { fields, index, any: fields || index };
}

interface DraftState {
  /** The memory as last read or saved; null until it loads, or once it is gone. */
  base: Memory | null;
  draft: Draft | null;
  /** Changes when the body is replaced from outside, so its editor starts over. */
  docKey: number;
  /** What is on disk now, when it changed while there are edits. */
  onDisk: Memory | "gone" | null;
  /** Set when a change on disk replaced the shown memory, to say so. */
  reloaded: { title: string } | null;
}

const opened = (s: DraftState, m: Memory): DraftState => ({ ...s, base: m, draft: draftOf(m), docKey: s.docKey + 1, onDisk: null });

const indexMoved = (a: Memory, b: Memory) => a.index?.title !== b.index?.title || a.index?.hook !== b.index?.hook || a.index?.loaded !== b.index?.loaded;

/**
 * What a new read of the memory from disk, by Claude or another app, does
 * to the editor: taken in at once while there are no edits, else offered.
 */
function followDisk(s: DraftState, memory: Memory | null, loaded: boolean): DraftState {
  // The memory loads after the editor shows, as when it was just created.
  if (!s.base) return memory ? opened(s, memory) : s;
  const ch = changes(s.base, s.draft);
  if (!memory) {
    if (!loaded) return s;
    return ch.any ? { ...s, onDisk: "gone" } : { ...s, base: null, draft: null };
  }
  if (memory.version !== s.base.version) {
    return ch.any ? { ...s, onDisk: memory } : { ...opened(s, memory), reloaded: { title: memoryTitle(memory) } };
  }
  const next = s.onDisk ? { ...s, onDisk: null } : s;
  if (!indexMoved(memory, s.base)) return next;
  // Only MEMORY.md changed: refresh the index line, keep the text.
  const draft = ch.index || !next.draft ? next.draft : { ...next.draft, indexOn: !!memory.index, indexTitle: memory.index?.title ?? "", indexHook: memory.index?.hook ?? "" };
  return { ...next, base: memory, draft };
}

/** The memory being edited, what changed in it, and how it saves. */
function useMemoryDraft({ projectId, file, memory, loaded, onSaved }: Pick<MemoryEditorProps, "projectId" | "file" | "memory" | "loaded" | "onSaved">) {
  const [state, setState] = useState<DraftState>(() => ({ base: memory, draft: memory && draftOf(memory), docKey: 0, onDisk: null, reloaded: null }));
  const [saving, setSaving] = useState(false);
  const ch = changes(state.base, state.draft);

  // A new read from disk while saving is the save itself, which save takes in.
  const [seen, setSeen] = useState({ memory, loaded });
  if (seen.memory !== memory || seen.loaded !== loaded) {
    setSeen({ memory, loaded });
    const next = saving ? state : followDisk(state, memory, loaded);
    if (next !== state) setState(next);
  }
  useEffect(() => {
    if (state.reloaded) toast("“" + state.reloaded.title + "” changed on disk and was reloaded");
  }, [state.reloaded]);

  const adopt = (m: Memory) => setState((s) => opened(s, m));
  const set = (patch: Partial<Draft>) => setState((s) => (s.draft ? { ...s, draft: { ...s.draft, ...patch } } : s));
  const revert = () => setState((s) => (s.base ? { ...s, draft: draftOf(s.base), docKey: s.docKey + 1 } : s));
  const keepMine = () => setState((s) => ({ ...s, onDisk: null }));

  const save = async (): Promise<boolean> => {
    const { base, draft } = state;
    if (!base || !draft) return true;
    const c = changes(base, draft);
    if (!c.any) return true;
    setSaving(true);
    try {
      return await saveOrAsk(
        memoryTitle(base),
        async (force) => {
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
          // The draft stays as it is: what was typed while saving is still unsaved.
          setState((s) => ({
            ...s,
            base: m,
            draft: s.draft ? { ...s.draft, indexOn: s.draft.indexOn || !!m.index, indexTitle: s.draft.indexTitle.trim() ? s.draft.indexTitle : (m.index?.title ?? "") } : draftOf(m),
            onDisk: null,
          }));
          onSaved(m);
        },
        async () => {
          const fresh = await Memories.memory(projectId, file).catch(() => null);
          if (fresh) adopt(fresh);
          else toast("The memory no longer exists", "error");
        },
      );
    } finally {
      setSaving(false);
    }
  };

  // Leaving with edits asks first; the close button and the list show them.
  const saveAndReport = useUnsavedGuard({
    key: projectId + "/" + file,
    label: state.base ? memoryTitle(state.base) : file,
    dirty: ch.any,
    save,
    discard: revert,
    savedMessage: state.base ? "Saved" : null,
  });

  return { ...state, ch, saving, set, adopt, keepMine, save: saveAndReport };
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
}

export function MemoryEditor(props: MemoryEditorProps) {
  const { projectId, file, memories, onOpenLink } = props;
  const editor = useMemoryDraft(props);
  const { base, draft, onDisk } = editor;
  // The body scrolls on its own, under the fixed fields.
  const bodyHost = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = usePreviewMode("preview", bodyHost);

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

  const title = memoryTitle({ ...base, index: draft.indexOn && draft.indexTitle ? { ...(base.index ?? ({} as never)), title: draft.indexTitle } : base.index });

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
          <ModeToggle preview={preview} onChange={setPreview} />
          <button className="icon-btn" onClick={(e) => void Memories.showMemoryMenu(projectId, file, menuAnchor(e.currentTarget))} title="More" aria-label="More actions">
            <Icon name="more" />
          </button>
          <SaveButton dirty={editor.ch.any} saving={editor.saving} onSave={() => void editor.save()} />
        </div>
      </header>

      {onDisk === "gone" && <DiskBanner message="This memory was deleted or renamed on disk. Saving writes it again." onKeep={editor.keepMine} />}
      {onDisk && onDisk !== "gone" && <DiskBanner message="This memory changed on disk while you were editing it." onLoad={() => editor.adopt(onDisk)} onKeep={editor.keepMine} />}

      <MemoryFields base={base} draft={draft} set={editor.set} />

      <MarkdownBody
        ref={bodyHost}
        className="memory-body"
        preview={preview}
        editor={
          <CodeEditor
            docKey={file + ":" + editor.docKey}
            value={draft.body}
            onChange={(v) => editor.set({ body: v })}
            linkTargets={names}
            onFollowLink={onOpenLink}
            placeholder="Write the memory. For feedback and project memories, follow the fact with **Why:** and **How to apply:** lines."
            ariaLabel="Memory body"
            scrollKey={projectId + "/" + file}
          />
        }
      >
        <Markdown source={draft.body} knownLinks={known} onLink={onOpenLink} />
      </MarkdownBody>

      <MemoryFooter projectId={projectId} file={file} base={base} backlinks={backlinks} onOpenLink={onOpenLink} />
    </section>
  );
}

/** The type, description and index line, above the body. */
function MemoryFields({ base, draft, set }: { base: Memory; draft: Draft; set: (patch: Partial<Draft>) => void }) {
  const descriptionId = useId();
  return (
    <div className="props">
      <div className="prop-row">
        <span className="prop-label">Type</span>
        <TypePicker value={draft.type} onChange={(t) => set({ type: t })}>
          {draft.type && !TYPES.includes(draft.type as never) && (
            <span className="type-unknown" title="Not a type Claude Code documents">
              {draft.type}
            </span>
          )}
        </TypePicker>
      </div>
      <label className="prop-row" htmlFor={descriptionId}>
        <span className="prop-label">Description</span>
        <AutoText
          id={descriptionId}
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
  );
}

/** The memories that link here, and the file's facts. */
function MemoryFooter({ projectId, file, base, backlinks, onOpenLink }: { projectId: string; file: string; base: Memory; backlinks: Memory[]; onOpenLink: (name: string) => void }) {
  const session = base.meta.find((x) => x.key === "originSessionId")?.value;
  const otherMeta = base.meta.filter((x) => x.key !== "originSessionId" && x.key !== "node_type");
  return (
    <footer className="editor-footer">
      {backlinks.length > 0 && (
        <div className="backlinks">
          <span className="prop-label">
            <Icon name="link" size={12} /> Linked from
          </span>
          {backlinks.map((m) => (
            <button key={m.file} className="link-chip" onClick={() => onOpenLink(linkName(m))}>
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
              <button
                className="mono link-like"
                title={"Written in session " + session + ". Click to copy its ID."}
                onClick={() => {
                  void Memories.copyText(session);
                  toast("Copied the session ID");
                }}
              >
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
  );
}

/** A text field that grows with its text, for one-line values that can run long. */
function AutoText({ id, value, onChange, placeholder, ariaLabel }: { id?: string; value: string; onChange: (v: string) => void; placeholder?: string; ariaLabel: string }) {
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
      id={id}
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
