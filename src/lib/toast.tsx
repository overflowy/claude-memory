import { useEffect, useState } from "react";
import { cx } from "./util";

export interface Toast {
  id: number;
  text: string;
  kind: "info" | "error";
  action?: { label: string; run: () => void };
  leaving?: boolean;
}

let next = 1;
let items: Toast[] = [];
const subs = new Set<(t: Toast[]) => void>();
const publish = () => subs.forEach((f) => f(items));

export function toast(text: string, kind: Toast["kind"] = "info", action?: Toast["action"]) {
  const t: Toast = { id: next++, text, kind, action };
  items = [...items.slice(-3), t];
  publish();
  setTimeout(() => dismiss(t.id), kind === "error" ? 7000 : action ? 5000 : 2600);
}

/** Fades a toast out, then drops it. */
export function dismiss(id: number) {
  if (!items.some((t) => t.id === id && !t.leaving)) return;
  items = items.map((t) => (t.id === id ? { ...t, leaving: true } : t));
  publish();
  setTimeout(() => {
    items = items.filter((t) => t.id !== id);
    publish();
  }, 160);
}

export function Toasts() {
  const [list, setList] = useState(items);
  useEffect(() => {
    subs.add(setList);
    return () => void subs.delete(setList);
  }, []);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={cx("toast", t.kind === "error" && "toast-error", t.leaving && "toast-leaving")}>
          <span>{t.text}</span>
          {t.action && (
            <button
              className="toast-action"
              onClick={() => {
                t.action!.run();
                dismiss(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
