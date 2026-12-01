import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
import { Memories } from "../mygo";
import { useBus } from "./bus";
import { toast, toastError } from "./toast";
import { isConflict } from "./util";

/** What the shown editor has unsaved, so that leaving it can ask first. */
export interface Guard {
  dirty(): boolean;
  label(): string;
  save(): Promise<boolean>;
  discard(): void;
}

let current: Guard | null = null;
export const guards = { get: () => current };

/** Asks about unsaved changes before the shown editor goes away; false keeps it. */
export async function confirmLeave(): Promise<boolean> {
  const g = current;
  if (!g || !g.dirty()) return true;
  const choice = await Memories.askUnsaved(g.label());
  if (choice === "save") return g.save();
  if (choice === "discard") {
    g.discard();
    return true;
  }
  return false;
}

/**
 * Runs write, a save of what. When the file changed on disk since it was
 * opened, asks whether to overwrite, which writes again with force, or to
 * reload. Returns whether it wrote.
 */
export async function saveOrAsk(what: string, write: (force: boolean) => Promise<void>, reload: () => Promise<void>, force = false): Promise<boolean> {
  try {
    await write(force);
    return true;
  } catch (err) {
    if (!isConflict(err)) {
      toastError(err);
      return false;
    }
    const choice = await Memories.askConflict(what);
    if (choice === "overwrite") return saveOrAsk(what, write, reload, true);
    if (choice === "reload") await reload();
    return false;
  }
}

// The document with unsaved changes, for the memory list to mark. The
// window's close button learns the same through Memories.setEdited.
let edited: string | null = null;
const subs = new Set<() => void>();
const setEdited = (key: string | null) => {
  edited = key;
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};

export interface UnsavedOptions {
  /** Names the document, as projectId + "/" + file for a memory. */
  key: string;
  /** What the unsaved and close prompts call it. */
  label: string;
  dirty: boolean;
  save: () => Promise<boolean>;
  discard: () => void;
  /** Shown once File > Save or the Save button saved; null shows nothing. */
  savedMessage: string | null;
}

/**
 * Hooks the shown editor's unsaved edits up to the app: leaving it asks
 * first, File > Save and Revert to Saved act on it, and the close button
 * and the memory list show the edits. Returns a save that reports how it
 * went, for the Save button.
 */
export function useUnsavedGuard(o: UnsavedOptions): () => Promise<void> {
  const isDirty = useEffectEvent(() => o.dirty);
  const label = useEffectEvent(() => o.label);
  const save = useEffectEvent(() => o.save());
  const discard = useEffectEvent(() => o.discard());
  useEffect(() => {
    const g: Guard = { dirty: () => isDirty(), label: () => label(), save: () => save(), discard: () => discard() };
    current = g;
    return () => {
      if (current === g) current = null;
      void Memories.setEdited(false, "").catch(() => {});
    };
  }, []);

  useEffect(() => {
    void Memories.setEdited(o.dirty, o.label).catch(() => {});
    if (!o.dirty) return;
    setEdited(o.key);
    return () => {
      if (edited === o.key) setEdited(null);
    };
  }, [o.dirty, o.label, o.key]);

  const saveAndReport = async () => {
    try {
      if ((await o.save()) && o.savedMessage) toast(o.savedMessage);
    } catch (err) {
      toastError(err);
    }
  };
  useBus("save", () => void saveAndReport());
  useBus("revert", () => o.discard());
  return saveAndReport;
}

/** The memory of project projectId that the shown editor has unsaved changes in. */
export function useEditedFile(projectId: string | null): string | null {
  const key = useSyncExternalStore(subscribe, () => edited);
  return key && projectId && key.startsWith(projectId + "/") ? key.slice(projectId.length + 1) : null;
}
