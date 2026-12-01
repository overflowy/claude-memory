/** An editor's Save button; it reads Saved while there is nothing to save. */
export function SaveButton({ dirty, saving, onSave, label = "Save" }: { dirty: boolean; saving: boolean; onSave: () => void; label?: string }) {
  return (
    <button className="btn btn-primary" disabled={!dirty || saving} onClick={onSave} title="Save (⌘S)">
      {saving ? "Saving…" : dirty ? label : "Saved"}
    </button>
  );
}
