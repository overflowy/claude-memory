import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Memories, type Index, type ProjectDetail } from "../mygo";
import { bus, guards, type Guard } from "../lib/bus";
import { usePreviewMode } from "../lib/preview";
import { toast } from "../lib/toast";
import { cx, errorMessage, formatBytes, isConflict, linkName, memoryTitle } from "../lib/util";
import { CodeEditor, type LineMark } from "./CodeEditor";
import { Icon } from "./Icon";
import { Markdown, type LinkTarget } from "./Markdown";
import { ModeToggle } from "./ModeToggle";

export interface IndexViewProps {
  detail: ProjectDetail;
  onOpen: (file: string) => void;
  /** Opens the memory a [[link]] names, or offers to write it. */
  onOpenLink: (name: string) => void;
  onSaved: () => void;
  reveal?: { line: number; seq: number } | null;
}

const LINE_LIMIT = 200;
const BYTE_LIMIT = 25_000;

/** What Claude Code loads of a MEMORY.md, computed as the Go side does. */
function measure(raw: string) {
  const text = raw.replace(/\r\n/g, "\n");
  const lines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
  const enc = new TextEncoder();
  let bytes = 0;
  let loaded = 0;
  let truncated = false;
  for (let i = 0; i < lines.length; i++) {
    bytes += enc.encode(lines[i]!).length + 1;
    if (i >= LINE_LIMIT || bytes > BYTE_LIMIT) {
      truncated = true;
      break;
    }
    loaded = i + 1;
  }
  return { lines: lines.length, bytes: enc.encode(text).length, loaded, truncated };
}

const entryRe = /^\s*[-*+]\s+\[((?:[^\]\\]|\\.)*)\]\(\s*([^)\s]+)\s*\)/;

function cleanTarget(t: string): string {
  if (/:\/\/|^#|^mailto:/.test(t)) return "";
  t = t.replace(/[#?].*$/, "");
  try {
    t = decodeURIComponent(t);
  } catch {
    /* keep as written */
  }
  return t.replace(/^\.\//, "");
}

export function IndexView({ detail, onOpen, onOpenLink, onSaved, reveal }: IndexViewProps) {
  const pid = detail.project.id;
  const [base, setBase] = useState<Index>(detail.index);
  const [text, setText] = useState(detail.index.raw);
  const [docKey, setDocKey] = useState(0);
  const [onDisk, setOnDisk] = useState<Index | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const dirty = text !== base.raw;
  const bodyHost = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = usePreviewMode("indexPreview", bodyHost);

  // A line to reveal, as from Health, shows in the editor. It reaches the
  // editor once the editor shows, since a hidden one can't scroll to it.
  const [shownReveal, setShownReveal] = useState<IndexViewProps["reveal"]>(null);
  useEffect(() => {
    if (!reveal) return;
    setPreview(false, false);
    setShownReveal(reveal);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal?.seq]);

  useEffect(() => {
    if (savingRef.current || detail.index.version === base.version) return;
    if (!dirty) {
      setBase(detail.index);
      setText(detail.index.raw);
      setDocKey((k) => k + 1);
    } else setOnDisk(detail.index);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.index.version]);

  const m = useMemo(() => measure(text), [text]);
  const files = useMemo(() => new Map(detail.memories.map((x) => [x.file, x])), [detail.memories]);

  const { marks, rows } = useMemo(() => {
    const marks: LineMark[] = [];
    const rows: { line: number; title: string; file: string; state: "ok" | "missing" | "cut" | "external" }[] = [];
    const seen = new Set<string>();
    text.split("\n").forEach((l, i) => {
      const e = entryRe.exec(l);
      if (!e) return;
      const file = cleanTarget(e[2]!);
      const line = i + 1;
      if (!file) {
        rows.push({ line, title: e[1]!, file: e[2]!, state: "external" });
        return;
      }
      let state: "ok" | "missing" | "cut" = "ok";
      if (!files.has(file)) {
        state = "missing";
        marks.push({ line, kind: "error", message: file + " does not exist" });
      } else if (line > m.loaded) state = "cut";
      if (seen.has(file)) marks.push({ line, kind: "warning", message: file + " is listed twice" });
      seen.add(file);
      rows.push({ line, title: e[1]!.replace(/\\\]/g, "]"), file, state });
    });
    return { marks, rows };
  }, [text, files, m.loaded]);

  const unindexed = detail.memories.filter((x) => !rows.some((r) => r.file === x.file));

  const known = useMemo(() => new Set(detail.memories.map(linkName)), [detail.memories]);
  const resolveHref = (href: string): LinkTarget | null => {
    const file = cleanTarget(href);
    if (!file) return null;
    return files.has(file) ? { title: "Open " + file, open: () => onOpen(file) } : { title: file + " does not exist", missing: true };
  };

  const save = useCallback(
    async (force = false): Promise<boolean> => {
      if (!dirty && !force) return true;
      savingRef.current = true;
      setSaving(true);
      try {
        const ix = await Memories.saveIndex(pid, text, base.version, force);
        setBase(ix);
        if (ix.raw !== text) setText(ix.raw);
        setOnDisk(null);
        onSaved();
        return true;
      } catch (err) {
        if (isConflict(err)) {
          const choice = await Memories.askConflict("MEMORY.md");
          if (choice === "overwrite") {
            savingRef.current = false;
            return save(true);
          }
          if (choice === "reload") {
            const fresh = await Memories.project(pid);
            setBase(fresh.index);
            setText(fresh.index.raw);
            setDocKey((k) => k + 1);
            setOnDisk(null);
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
    [dirty, pid, text, base.version, onSaved],
  );

  const revert = useCallback(() => {
    setText(base.raw);
    setDocKey((k) => k + 1);
  }, [base.raw]);

  const st = useRef({ dirty, save, revert });
  st.current = { dirty, save, revert };
  useEffect(() => {
    const g: Guard = { dirty: () => st.current.dirty, label: () => "MEMORY.md", save: () => st.current.save(), discard: () => st.current.revert() };
    guards.set(g);
    return () => {
      guards.clear(g);
      void Memories.setEdited(false, "").catch(() => {});
    };
  }, []);
  useEffect(() => void Memories.setEdited(dirty, "MEMORY.md").catch(() => {}), [dirty]);
  useEffect(() => {
    const offs = [
      bus.on("save", () => void save().then((ok) => ok && toast("Saved MEMORY.md"))),
      bus.on("revert", revert),
    ];
    return () => offs.forEach((o) => o());
  }, [save, revert]);

  return (
    <div className="index-view">
      <section className="index-main">
        <div className="pane-header">
          <div className="meters">
            <Meter label="Lines" value={m.lines} limit={LINE_LIMIT} format={(n) => String(n)} />
            <Meter label="Size" value={m.bytes} limit={BYTE_LIMIT} format={formatBytes} />
            <p className={cx("meter-note", m.truncated && "error")}>
              {m.truncated
                ? "Claude Code reads only the first " + m.loaded + " lines. The rest never reach Claude."
                : base.exists || text
                  ? "Claude Code loads all of it at the start of every session."
                  : "No MEMORY.md yet. Saving creates it."}
            </p>
          </div>
          <div className="editor-actions">
            <ModeToggle preview={preview} onChange={setPreview} />
            <button className="icon-btn" onClick={() => void Memories.reveal(pid, "MEMORY.md")} title="Reveal in Finder">
              <Icon name="folder" />
            </button>
            <button className="btn btn-primary" disabled={!dirty || saving} onClick={() => void save().then((ok) => ok && toast("Saved MEMORY.md"))} title="Save (⌘S)">
              {saving ? "Saving…" : dirty ? "Save" : "Saved"}
            </button>
          </div>
        </div>
        {onDisk && (
          <div className="banner banner-warn" role="alert">
            <Icon name="warn" size={14} />
            <span>MEMORY.md changed on disk while you were editing it.</span>
            <button className="btn btn-small" onClick={() => { setBase(onDisk); setText(onDisk.raw); setDocKey((k) => k + 1); setOnDisk(null); }}>
              Load Disk Version
            </button>
            <button className="btn btn-small" onClick={() => setOnDisk(null)}>Keep Mine</button>
          </div>
        )}
        <div className="body-wrap" ref={bodyHost}>
          {/* The editor stays while the preview shows, keeping its cursor and undo history. */}
          <div className="body-layer" hidden={preview}>
            <CodeEditor
              docKey={pid + ":" + docKey}
              value={text}
              onChange={setText}
              cutAfterLine={m.truncated ? m.loaded : undefined}
              cutLabel={"Claude Code stops reading here (" + (m.lines > LINE_LIMIT ? LINE_LIMIT + " lines" : "25 KB") + ")"}
              lineMarks={marks}
              reveal={shownReveal}
              placeholder="- [Title](file.md) — one-line hook"
              ariaLabel="MEMORY.md"
            />
          </div>
          {preview && (
            <div className="body-preview">
              {text.trim() ? <Markdown source={text} knownLinks={known} onLink={onOpenLink} resolveHref={resolveHref} /> : <p className="preview-empty">MEMORY.md is empty.</p>}
            </div>
          )}
        </div>
      </section>
      <aside className="index-side">
        <h3 className="side-title">Entries <span className="section-count">{rows.length}</span></h3>
        <ul className="entry-list">
          {rows.map((r) => (
            <li key={r.line + r.file}>
              <button className={cx("entry-row", "entry-" + r.state)} disabled={r.state === "missing" || r.state === "external"} onClick={() => onOpen(r.file)} title={r.state === "missing" ? r.file + " does not exist" : r.state === "cut" ? "Past what Claude Code loads" : r.file}>
                <span className="entry-line tabular">{r.line}</span>
                <span className="entry-title">{r.title}</span>
                {r.state === "missing" && <Icon name="error" size={12} className="error" />}
                {r.state === "cut" && <Icon name="warn" size={12} className="error" />}
              </button>
            </li>
          ))}
        </ul>
        {unindexed.length > 0 && (
          <>
            <h3 className="side-title warn">Not listed <span className="section-count">{unindexed.length}</span></h3>
            <p className="side-note">Claude does not know these exist. Add a line for each, or open one to write its line.</p>
            <ul className="entry-list">
              {unindexed.map((x) => (
                <li key={x.file}>
                  <button className="entry-row" onClick={() => onOpen(x.file)}>
                    <span className="entry-title">{memoryTitle(x)}</span>
                  </button>
                </li>
              ))}
            </ul>
            <button
              className="btn btn-small"
              disabled={dirty}
              title={dirty ? "Save or revert your edits first" : undefined}
              onClick={async () => {
                try {
                  for (const is of detail.issues.filter((i) => i.kind === "not-indexed")) await Memories.fix(pid, is);
                  onSaved();
                  toast("Added " + unindexed.length + " " + (unindexed.length === 1 ? "line" : "lines") + " to MEMORY.md");
                } catch (err) {
                  toast(errorMessage(err), "error");
                }
              }}
            >
              Add All to Index
            </button>
          </>
        )}
      </aside>
    </div>
  );
}

function Meter({ label, value, limit, format }: { label: string; value: number; limit: number; format: (n: number) => string }) {
  const ratio = Math.min(1, value / limit);
  const level = value > limit ? "over" : ratio > 0.9 ? "near" : "ok";
  return (
    <div className={cx("meter", "meter-" + level)} title={format(value) + " of " + format(limit)}>
      <div className="meter-label">
        <span>{label}</span>
        <span className="tabular">
          {format(value)} <span className="faded">/ {format(limit)}</span>
        </span>
      </div>
      <div className="meter-track" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={value}>
        <div className="meter-fill" style={{ width: ratio * 100 + "%" }} />
      </div>
    </div>
  );
}
