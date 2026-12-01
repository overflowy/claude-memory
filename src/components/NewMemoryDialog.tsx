import { useMemo, useState } from "react";
import { Memories, type Memory, type Project } from "../mygo";
import { TYPE_HINT, cx, errorMessage, nameError, slugify, titleFromName } from "../lib/util";
import { CancelButton, Dialog } from "./Dialog";
import { TypePicker } from "./TypePicker";

export interface NewMemoryPreset {
  projectId: string;
  name?: string;
}

const TEMPLATE: Record<string, string> = {
  user: "",
  reference: "",
  feedback: "\n\n**Why:** \n\n**How to apply:** \n",
  project: "\n\n**Why:** \n\n**How to apply:** \n",
};

export function NewMemoryDialog({
  preset,
  projects,
  taken,
  onClose,
  onCreated,
}: {
  preset: NewMemoryPreset;
  projects: Project[];
  taken: (projectId: string, name: string) => boolean;
  onClose: () => void;
  onCreated: (projectId: string, m: Memory) => void;
}) {
  const [projectId, setProjectId] = useState(preset.projectId);
  const [name, setName] = useState(preset.name ?? "");
  const [nameTouched, setNameTouched] = useState(!!preset.name);
  const [title, setTitle] = useState(preset.name ? titleFromName(preset.name) : "");
  const [type, setType] = useState("feedback");
  const [description, setDescription] = useState("");
  const [hook, setHook] = useState("");
  const [body, setBody] = useState(TEMPLATE.feedback!);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const slug = nameTouched ? name : slugify(title);
  const problem = useMemo(() => nameError(slug, (n) => taken(projectId, n)), [slug, projectId, taken]);
  // An empty name is a problem too, but not one to point out while typing.
  const shownProblem = slug ? problem : null;
  const sorted = useMemo(() => [...projects].sort((a, b) => a.displayPath.localeCompare(b.displayPath)), [projects]);

  const submit = async (e: { preventDefault(): void }) => {
    e.preventDefault();
    if (problem || !description.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const m = await Memories.create(projectId, {
        name: slug,
        description,
        type,
        body,
        index: { title: title.trim() || titleFromName(slug), hook: hook.trim() || description },
      });
      onCreated(projectId, m);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title="New Memory" onClose={onClose} width={560}>
      <form className="form" onSubmit={submit}>
        <label className="field">
          <span className="field-label">Project</span>
          <select className="text-input" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            {sorted.map((p) => (
              <option key={p.id} value={p.id}>
                {p.displayPath}
                {p.memoryCount ? " (" + p.memoryCount + ")" : ""}
              </option>
            ))}
          </select>
        </label>
        <div className="field">
          <span className="field-label">Type</span>
          <TypePicker
            value={type}
            onChange={(t) => {
              if (body.trim() === "" || body === TEMPLATE[type]) setBody(TEMPLATE[t]!);
              setType(t);
            }}
          />
          <span className="field-hint">{TYPE_HINT[type]}</span>
        </div>
        <div className="field-pair">
          <label className="field">
            <span className="field-label">Title</span>
            <input className="text-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Prefers tabs" data-autofocus={preset.name ? undefined : true} />
          </label>
          <label className="field">
            <span className="field-label">Name</span>
            <input
              className={cx("text-input mono", shownProblem && "invalid")}
              value={slug}
              onChange={(e) => {
                setNameTouched(true);
                setName(e.target.value);
              }}
              placeholder="prefers-tabs"
              spellCheck={false}
              aria-invalid={!!shownProblem}
            />
          </label>
        </div>
        {shownProblem && <p className="field-error">{shownProblem}</p>}
        <label className="field">
          <span className="field-label">Description</span>
          <input className="text-input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="One line Claude uses to decide whether this memory matters" data-autofocus={preset.name ? true : undefined} />
        </label>
        <label className="field">
          <span className="field-label">Index hook</span>
          <input className="text-input" value={hook} onChange={(e) => setHook(e.target.value)} placeholder={description || "Shown after the title in MEMORY.md; defaults to the description"} />
        </label>
        <label className="field">
          <span className="field-label">Memory</span>
          <textarea className="text-input body-input" value={body} onChange={(e) => setBody(e.target.value)} rows={7} placeholder="The fact itself." />
        </label>
        {error && <p className="field-error">{error}</p>}
        <div className="form-actions">
          <CancelButton />
          <button type="submit" className="btn btn-primary" disabled={busy || !!problem || !description.trim()}>
            {busy ? "Creating…" : "Create"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
