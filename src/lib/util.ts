import { isCallError } from "mygo-runtime";
import type { Memory } from "../mygo";

export type MemoryType = "user" | "feedback" | "project" | "reference";
export const TYPES: MemoryType[] = ["user", "feedback", "project", "reference"];

export const TYPE_LABEL: Record<string, string> = {
  user: "User",
  feedback: "Feedback",
  project: "Project",
  reference: "Reference",
};

export const TYPE_HINT: Record<string, string> = {
  user: "Who the user is: role, expertise, preferences",
  feedback: "How Claude should work: corrections and confirmed approaches",
  project: "Ongoing work, goals and constraints the code does not show",
  reference: "Pointers to outside resources: URLs, dashboards, tickets",
};

export function errorMessage(err: unknown): string {
  if (isCallError(err)) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

export const isConflict = (err: unknown) => errorMessage(err).startsWith("conflict");

/** "no-auto-commits" → "No auto commits", as the index titles read. */
export function titleFromName(name: string): string {
  const t = name.replace(/[-_]+/g, " ").trim();
  return t ? t[0]!.toUpperCase() + t.slice(1) : name;
}

/** A name for a memory from what the user typed: kebab-case, safe as a file name. */
export function slugify(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-._]+|[-]+$/g, "")
    .slice(0, 80);
}

export function nameError(name: string, taken: (n: string) => boolean): string | null {
  if (!name) return "A memory needs a name.";
  if (name.toLowerCase() === "memory") return "MEMORY is the index's name.";
  if (name.endsWith(".md")) return "Leave .md out of the name.";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return "Use letters, digits, dots, - and _.";
  if (name.length > 120) return "Keep it under 120 characters.";
  if (taken(name)) return "A memory with this name exists.";
  return null;
}

export function memoryTitle(m: Pick<Memory, "index" | "name" | "file">): string {
  return m.index?.title || titleFromName(m.name || m.file.replace(/\.md$/, ""));
}

export function linkName(m: Pick<Memory, "name" | "file">): string {
  return m.name || m.file.replace(/\.md$/, "");
}

/** When a memory last changed: metadata.modified, else the file's time. */
export function memoryTime(m: Pick<Memory, "modified" | "mtime">): Date {
  const t = m.modified ? Date.parse(m.modified) : NaN;
  return new Date(Number.isNaN(t) ? Date.parse(m.mtime) : t);
}

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto", style: "short" });

export function relativeTime(d: Date | string | null | undefined): string {
  if (!d) return "";
  const date = typeof d === "string" ? new Date(d) : d;
  const s = (date.getTime() - Date.now()) / 1000;
  const a = Math.abs(s);
  if (a < 45) return "just now";
  if (a < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (a < 86400) return rtf.format(Math.round(s / 3600), "hour");
  if (a < 86400 * 7) return rtf.format(Math.round(s / 86400), "day");
  if (a < 86400 * 60) return rtf.format(Math.round(s / (86400 * 7)), "week");
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

export function absoluteTime(d: Date | string | null | undefined): string {
  if (!d) return "";
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function formatBytes(n: number): string {
  if (n < 1000) return n + " B";
  return (n / 1000).toFixed(n < 10_000 ? 1 : 0) + " KB";
}

/** Where a native menu opens under a button: at its leading edge, just below it. */
export function menuAnchor(el: Element): { x: number; y: number } {
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left), y: Math.round(r.bottom + 4) };
}

export const plural = (n: number, one: string, many = one + "s") => (n === 1 ? one : many);

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

/** The body as saved: no leading blank lines, one trailing newline. */
export function normalizeBody(b: string): string {
  b = b.replace(/\r\n/g, "\n").replace(/^\n+/, "");
  return b && !b.endsWith("\n") ? b + "\n" : b;
}

export const oneLine = (s: string) => s.split(/\s+/).filter(Boolean).join(" ");

export type ListSort = "recent" | "index" | "name";

/** The memories the list shows, in its order. */
export function orderMemories(memories: Memory[], typeFilter: string, sort: ListSort): Memory[] {
  const list = memories.filter((m) => typeFilter === "all" || (m.type || "none") === typeFilter);
  if (sort === "recent") list.sort((a, b) => memoryTime(b).getTime() - memoryTime(a).getTime());
  else if (sort === "name") list.sort((a, b) => memoryTitle(a).localeCompare(memoryTitle(b)));
  else list.sort((a, b) => (a.index?.line ?? 1e9) - (b.index?.line ?? 1e9) || a.file.localeCompare(b.file));
  return list;
}

export type Tab = "memories" | "index" | "instructions" | "health";
export const TABS: { id: Tab; label: string }[] = [
  { id: "memories", label: "Memories" },
  { id: "index", label: "Index" },
  { id: "instructions", label: "Instructions" },
  { id: "health", label: "Health" },
];
