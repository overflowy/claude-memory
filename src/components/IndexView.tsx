import { useMemo, useRef, useState } from "react";
import { Memories, type Index, type Memory, type ProjectDetail } from "../mygo";
import { usePreviewMode } from "../lib/preview";
import { toast, toastError } from "../lib/toast";
import { saveOrAsk, useUnsavedGuard } from "../lib/unsaved";
import { cx, formatBytes, linkName, memoryTitle, plural } from "../lib/util";
import { CodeEditor, type LineMark } from "./CodeEditor";
import { DiskBanner } from "./DiskBanner";
import { Icon } from "./Icon";
import { Markdown, MarkdownBody, type LinkTarget } from "./Markdown";
import { SaveButton } from "./SaveButton";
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

interface Entry {
  line: number;
  title: string;
  file: string;
  state: "ok" | "missing" | "cut" | "external";
}

/** The index's entries, with what is wrong with them as editor marks. */
function entries(text: string, files: Map<string, Memory>, loaded: number) {
  const marks: LineMark[] = [];
  const rows: Entry[] = [];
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
    let state: Entry["state"] = "ok";
    if (!files.has(file)) {
      state = "missing";
      marks.push({ line, kind: "error", message: file + " does not exist" });
    } else if (line > loaded) state = "cut";
    if (seen.has(file)) marks.push({ line, kind: "warning", message: file + " is listed twice" });
    seen.add(file);
    rows.push({ line, title: e[1]!.replace(/\\\]/g, "]"), file, state });
  });
  return { marks, rows };
}

export function IndexView({ detail, onOpen, onOpenLink, onSaved, reveal }: IndexViewProps) {
  const pid = detail.project.id;
  const disk = detail.index;
  const [base, setBase] = useState<Index>(disk);
  const [text, setText] = useState(disk.raw);
  const [docKey, setDocKey] = useState(0);
  const [onDisk, setOnDisk] = useState<Index | null>(null);
  const [saving, setSaving] = useState(false);
  const dirty = text !== base.raw;
  const bodyHost = useRef<HTMLDivElement>(null);
  // A line to reveal, as from Health, shows in the editor, since a hidden
  // one can't scroll to it. The view mounts with it: Health is another tab.
  const [preview, setPreview] = usePreviewMode("indexPreview", bodyHost, !!reveal);

  const load = (ix: Index) => {
    setBase(ix);
    setText(ix.raw);
    setDocKey((k) => k + 1);
    setOnDisk(null);
  };

  // What Claude, or another app, writes to MEMORY.md: taken in at once while
  // there are no edits, else offered, once. A version that differs while
  // saving waits for the save to finish, since it can be the save's own.
  // One older than the save, as a reload that started before it, was seen
  // already when it matched.
  const [seenVersion, setSeenVersion] = useState(disk.version);
  if (disk.version === base.version) {
    if (seenVersion !== disk.version) setSeenVersion(disk.version);
  } else if (!saving && disk.version !== seenVersion) {
    setSeenVersion(disk.version);
    if (dirty) setOnDisk(disk);
    else load(disk);
  }

  const m = useMemo(() => measure(text), [text]);
  const files = useMemo(() => new Map(detail.memories.map((x) => [x.file, x])), [detail.memories]);
  const { marks, rows } = useMemo(() => entries(text, files, m.loaded), [text, files, m.loaded]);
  const unindexed = detail.memories.filter((x) => !rows.some((r) => r.file === x.file));

  const known = useMemo(() => new Set(detail.memories.map(linkName)), [detail.memories]);
  const resolveHref = (href: string): LinkTarget | null => {
    const file = cleanTarget(href);
    if (!file) return null;
    return files.has(file) ? { title: "Open " + file, open: () => onOpen(file) } : { title: file + " does not exist", missing: true };
  };

  const save = async (): Promise<boolean> => {
    if (!dirty) return true;
    setSaving(true);
    try {
      return await saveOrAsk(
        "MEMORY.md",
        async (force) => {
          const ix = await Memories.saveIndex(pid, text, base.version, force);
          setBase(ix);
          if (ix.raw !== text) setText(ix.raw);
          setOnDisk(null);
          onSaved();
        },
        async () => load((await Memories.project(pid)).index),
      );
    } finally {
      setSaving(false);
    }
  };

  const saveAndReport = useUnsavedGuard({
    key: pid + ":MEMORY.md",
    label: "MEMORY.md",
    dirty,
    save,
    discard: () => {
      setText(base.raw);
      setDocKey((k) => k + 1);
    },
    savedMessage: "Saved MEMORY.md",
  });

  const [adding, setAdding] = useState(false);
  const addAll = async () => {
    setAdding(true);
    try {
      const n = await Memories.fixAll(pid, "not-indexed");
      toast(n ? "Added " + n + " " + plural(n, "line") + " to MEMORY.md" : "MEMORY.md already lists every memory");
    } catch (err) {
      toastError(err);
    } finally {
      setAdding(false);
      onSaved(); // the lines added before an error stay
    }
  };

  return (
    <div className="index-view">
      <section className="index-main">
        <div className="pane-header">
          <IndexMeters m={m} exists={base.exists || !!text} />
          <div className="editor-actions">
            <ModeToggle preview={preview} onChange={setPreview} />
            <button className="icon-btn" onClick={() => void Memories.reveal(pid, "MEMORY.md")} title="Reveal in Finder">
              <Icon name="folder" />
            </button>
            <SaveButton dirty={dirty} saving={saving} onSave={() => void saveAndReport()} />
          </div>
        </div>
        {onDisk && <DiskBanner message="MEMORY.md changed on disk while you were editing it." onLoad={() => load(onDisk)} onKeep={() => setOnDisk(null)} />}
        <MarkdownBody
          ref={bodyHost}
          className="body-wrap"
          preview={preview}
          editor={
            <CodeEditor
              docKey={pid + ":" + docKey}
              value={text}
              onChange={setText}
              cutAfterLine={m.truncated ? m.loaded : undefined}
              cutLabel={"Claude Code stops reading here (" + (m.lines > LINE_LIMIT ? LINE_LIMIT + " lines" : "25 KB") + ")"}
              lineMarks={marks}
              reveal={reveal}
              placeholder="- [Title](file.md) — one-line hook"
              ariaLabel="MEMORY.md"
            />
          }
        >
          <Markdown source={text} knownLinks={known} onLink={onOpenLink} resolveHref={resolveHref} empty="MEMORY.md is empty." />
        </MarkdownBody>
      </section>
      <IndexSide rows={rows} unindexed={unindexed} dirty={dirty} adding={adding} onOpen={onOpen} onAddAll={() => void addAll()} />
    </div>
  );
}

/** The index's entries, and the memories it leaves out. */
function IndexSide({ rows, unindexed, dirty, adding, onOpen, onAddAll }: { rows: Entry[]; unindexed: Memory[]; dirty: boolean; adding: boolean; onOpen: (file: string) => void; onAddAll: () => void }) {
  return (
    <aside className="index-side">
      <h3 className="side-title">
        Entries <span className="section-count">{rows.length}</span>
      </h3>
      <ul className="entry-list">
        {rows.map((r) => (
          <li key={r.line + r.file}>
            <button
              className={cx("entry-row", "entry-" + r.state)}
              disabled={r.state === "missing" || r.state === "external"}
              onClick={() => onOpen(r.file)}
              title={r.state === "missing" ? r.file + " does not exist" : r.state === "cut" ? "Past what Claude Code loads" : r.file}
            >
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
          <h3 className="side-title warn">
            Not listed <span className="section-count">{unindexed.length}</span>
          </h3>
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
          <button className="btn btn-small" disabled={dirty || adding} title={dirty ? "Save or revert your edits first" : undefined} onClick={onAddAll}>
            {adding ? "Adding…" : "Add All to Index"}
          </button>
        </>
      )}
    </aside>
  );
}

/** How much of the load limits MEMORY.md takes, and whether Claude Code reads all of it. */
function IndexMeters({ m, exists }: { m: ReturnType<typeof measure>; exists: boolean }) {
  return (
    <div className="meters">
      <Meter label="Lines" value={m.lines} limit={LINE_LIMIT} format={(n) => String(n)} />
      <Meter label="Size" value={m.bytes} limit={BYTE_LIMIT} format={formatBytes} />
      <p className={cx("meter-note", m.truncated && "error")}>
        {m.truncated
          ? "Claude Code reads only the first " + m.loaded + " lines. The rest never reach Claude."
          : exists
            ? "Claude Code loads all of it at the start of every session."
            : "No MEMORY.md yet. Saving creates it."}
      </p>
    </div>
  );
}

function Meter({ label, value, limit, format }: { label: string; value: number; limit: number; format: (n: number) => string }) {
  const level = value > limit ? "over" : value / limit > 0.9 ? "near" : "ok";
  return (
    <div className={cx("meter", "meter-" + level)} title={format(value) + " of " + format(limit)}>
      <div className="meter-label">
        <span>{label}</span>
        <span className="tabular">
          {format(value)} <span className="faded">/ {format(limit)}</span>
        </span>
      </div>
      <meter className="meter-track" aria-label={label} min={0} max={limit} value={Math.min(value, limit)} />
    </div>
  );
}
