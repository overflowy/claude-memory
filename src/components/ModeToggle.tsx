import { cx } from "../lib/util";
import { Icon } from "./Icon";

/** The Edit and Preview switch of a Markdown editor's header. */
export function ModeToggle({ preview, onChange }: { preview: boolean; onChange: (preview: boolean) => void }) {
  return (
    <div className="segmented" role="radiogroup" aria-label="Mode">
      <button role="radio" aria-checked={!preview} className={cx(!preview && "on")} onClick={() => onChange(false)} title="Edit (⇧⌘P)">
        <Icon name="pencil" size={13} />
      </button>
      <button role="radio" aria-checked={preview} className={cx(preview && "on")} onClick={() => onChange(true)} title="Preview (⇧⌘P)">
        <Icon name="eye" size={13} />
      </button>
    </div>
  );
}
