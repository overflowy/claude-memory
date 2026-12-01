import type { ReactNode } from "react";
import { TYPES, TYPE_HINT, TYPE_LABEL, cx, type MemoryType } from "../lib/util";

/** The four memory types as one row of choices; children follow them. */
export function TypePicker({ value, onChange, children }: { value: string; onChange: (t: MemoryType) => void; children?: ReactNode }) {
  return (
    <div className="type-picker" role="radiogroup" aria-label="Type">
      {TYPES.map((t) => (
        <button type="button" key={t} role="radio" aria-checked={value === t} className={cx("type-option", "type-" + t, value === t && "on")} onClick={() => onChange(t)} title={TYPE_HINT[t]}>
          <span className="type-dot" />
          {TYPE_LABEL[t]}
        </button>
      ))}
      {children}
    </div>
  );
}
