// Short notes at the bottom of the window. Toasts in components/Toasts.tsx
// shows them.

import { errorMessage } from "./util";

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

/** Says what went wrong, as an error toast. */
export const toastError = (err: unknown) => toast(errorMessage(err), "error");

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

export const toasts = {
  get: () => items,
  subscribe(f: (t: Toast[]) => void) {
    subs.add(f);
    return () => void subs.delete(f);
  },
};
