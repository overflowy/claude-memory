// Commands from the menu bar and context menus, for whichever view is shown
// to act on.
type Listener = (arg?: string) => void;
const listeners = new Map<string, Set<Listener>>();

export const bus = {
  on(name: string, fn: Listener): () => void {
    let set = listeners.get(name);
    if (!set) listeners.set(name, (set = new Set()));
    set.add(fn);
    return () => set!.delete(fn);
  },
  emit(name: string, arg?: string): boolean {
    const set = listeners.get(name);
    if (!set?.size) return false;
    for (const fn of [...set]) fn(arg);
    return true;
  },
};

/** What the shown editor has unsaved, so that leaving it can ask first. */
export interface Guard {
  dirty(): boolean;
  label(): string;
  save(): Promise<boolean>;
  discard(): void;
}

let current: Guard | null = null;
export const guards = {
  set(g: Guard | null) {
    current = g;
  },
  clear(g: Guard) {
    if (current === g) current = null;
  },
  get: () => current,
};
