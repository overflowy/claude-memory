import { useState } from "react";
import { Memories, type Issue, type ProjectDetail } from "../mygo";
import { toast } from "../lib/toast";
import { cx, errorMessage, plural } from "../lib/util";
import { Icon } from "./Icon";

const FIX_LABEL: Record<string, string> = {
  "missing-file": "Remove Line",
  "duplicate-entry": "Remove Line",
  "not-indexed": "Add to Index",
  "bad-frontmatter": "Repair",
  "missing-field": "Add Name",
  "name-mismatch": "Rename File",
};

const INDEX_KINDS = new Set(["missing-file", "duplicate-entry", "entry-not-loaded", "index-truncated", "index-near-limit"]);

/** Where an issue is: a line of MEMORY.md, or a memory. */
function target(is: Issue): { file: string; line?: number; label: string } | null {
  if (INDEX_KINDS.has(is.kind)) return { file: "MEMORY.md", line: is.line, label: "MEMORY.md" + (is.line ? ":" + is.line : "") };
  if (is.file) return { file: is.file, label: is.file };
  return null;
}

export interface HealthViewProps {
  detail: ProjectDetail;
  onChanged: () => void;
  onOpen: (file: string | undefined, line?: number) => void;
  onCreate: (name: string) => void;
}

export function HealthView({ detail, onChanged, onOpen, onCreate }: HealthViewProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const pid = detail.project.id;
  const fixable = detail.issues.filter((i) => i.fixable);
  const serious = detail.issues.filter((i) => i.severity !== "info");

  const fix = async (is: Issue) => {
    const key = is.kind + is.file + is.line;
    setBusy(key);
    try {
      await Memories.fix(pid, is);
      onChanged();
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      setBusy(null);
    }
  };

  const fixAll = async () => {
    setBusy("all");
    try {
      const n = await Memories.fixAll(pid);
      toast("Fixed " + n + " " + plural(n, "issue"));
      onChanged();
    } catch (err) {
      toast(errorMessage(err), "error");
      onChanged();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="health-view">
      <div className="health-inner">
        <header className="health-header">
          <div className={cx("health-status", serious.length ? (detail.issues.some((i) => i.severity === "error") ? "error" : "warn") : "ok")}>
            <Icon name={serious.length ? "warn" : "checkCircle"} size={30} />
            <div>
              <h2>{serious.length ? serious.length + " " + plural(serious.length, "issue") : "All clear"}</h2>
              <p>
                {serious.length
                  ? "Problems that keep Claude from finding or loading these memories."
                  : "Every memory is listed in MEMORY.md, and Claude Code loads all of it."}
              </p>
            </div>
          </div>
          {fixable.length > 1 && (
            <button className="btn btn-primary" disabled={busy !== null} onClick={() => void fixAll()}>
              <Icon name="wand" size={14} /> Fix All ({fixable.length})
            </button>
          )}
        </header>

        {detail.issues.length > 0 && (
          <ul className="issue-list">
            {detail.issues.map((is) => {
              const key = is.kind + is.file + is.line;
              return (
                <li key={key} className={cx("issue", "issue-" + is.severity)}>
                  <Icon name={is.severity === "error" ? "error" : is.severity === "warning" ? "warn" : "info"} size={16} className="issue-icon" />
                  <div className="issue-text">
                    <p>{is.message}</p>
                    {target(is) && (
                      <button className="link-like mono" onClick={() => onOpen(target(is)!.file, target(is)!.line)}>
                        {target(is)!.label}
                      </button>
                    )}
                  </div>
                  {is.fixable && (
                    <button className="btn btn-small" disabled={busy !== null} onClick={() => void fix(is)}>
                      {busy === key ? "Fixing…" : FIX_LABEL[is.kind] ?? "Fix"}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {detail.unresolved.length > 0 && (
          <section className="health-section">
            <h3>Links to memories not written yet</h3>
            <p className="faded">These [[links]] name no memory. That is fine: they mark what is worth writing later.</p>
            <div className="chip-row">
              {detail.unresolved.map((n) => (
                <button key={n} className="link-chip missing" onClick={() => onCreate(n)} title={"Write [[" + n + "]]"}>
                  <Icon name="plus" size={11} /> {n}
                </button>
              ))}
            </div>
          </section>
        )}

        <section className="health-section">
          <h3>What Claude Code loads</h3>
          <p className="faded">
            MEMORY.md is read at the start of every session, up to 200 lines or 25 KB. Each line points to a memory file, which Claude opens when the line looks relevant.
            Memories missing from MEMORY.md, or listed past the limit, are never found.
          </p>
        </section>
      </div>
    </div>
  );
}
