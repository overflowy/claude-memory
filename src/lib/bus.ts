import type { GoEvent } from "mygo-runtime";
import { useEffect, useEffectEvent } from "react";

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

/** Runs handler on each command named name while the component is shown. */
export function useBus(name: string, handler: Listener) {
  const onCommand = useEffectEvent(handler);
  useEffect(() => {
    const off = bus.on(name, (arg) => onCommand(arg));
    return () => off();
  }, [name]);
}

/** Runs handler on each event the Go side sends while the component is shown. */
export function useGoEvent<T>(event: GoEvent<T>, handler: (payload: T) => void) {
  const onEvent = useEffectEvent(handler);
  useEffect(() => {
    const off = event.on((payload) => onEvent(payload));
    return () => off();
  }, [event]);
}
