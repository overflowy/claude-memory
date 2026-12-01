import { useState } from "react";
import type { Memory } from "../mygo";
import { cx, errorMessage, linkName, nameError, plural } from "../lib/util";
import { CancelButton, Dialog } from "./Dialog";

export function RenameDialog({
  memory,
  backlinks,
  taken,
  onClose,
  onRename,
}: {
  memory: Memory;
  backlinks: number;
  taken: (name: string) => boolean;
  onClose: () => void;
  onRename: (name: string) => Promise<void>;
}) {
  const current = linkName(memory);
  const [name, setName] = useState(current);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const problem = name === current ? null : nameError(name, (n) => n !== current && taken(n));

  return (
    <Dialog title={"Rename “" + current + "”"} onClose={onClose} width={440}>
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (problem || name === current) return;
          setBusy(true);
          try {
            await onRename(name);
          } catch (err) {
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="field">
          <span className="field-label">Name</span>
          <input className={cx("text-input mono", problem && "invalid")} value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} onFocus={(e) => e.target.select()} />
        </label>
        {problem && <p className="field-error">{problem}</p>}
        <p className="field-hint">
          Renames {memory.file} to {name || "…"}.md and updates its line in MEMORY.md
          {backlinks > 0 ? ", and the [[links]] in " + backlinks + " " + plural(backlinks, "memory", "memories") : ""}.
        </p>
        {error && <p className="field-error">{error}</p>}
        <div className="form-actions">
          <CancelButton />
          <button type="submit" className="btn btn-primary" disabled={busy || !!problem || name === current}>
            {busy ? "Renaming…" : "Rename"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
