import { useEffect, useState } from "react";

const LS = "claude-memory:";

export function loadPref<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(LS + key);
    return v == null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
}

export function savePref(key: string, value: unknown) {
  try {
    localStorage.setItem(LS + key, JSON.stringify(value));
  } catch {
    /* storage full or unavailable: the preference is not kept */
  }
}

/** State kept in a preference, so it comes back on the next launch. */
export function usePref<T>(key: string, fallback: T) {
  const [value, setValue] = useState<T>(() => loadPref(key, fallback));
  useEffect(() => savePref(key, value), [key, value]);
  return [value, setValue] as const;
}
