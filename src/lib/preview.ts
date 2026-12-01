import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useBus } from "./bus";
import { loadPref, savePref } from "./prefs";

/** The element the body scrolls in: CodeMirror's scroller, or the preview box. */
const scroller = (host: HTMLElement | null, preview: boolean) => host?.querySelector<HTMLElement>(preview ? ".body-preview" : ".cm-scroller") ?? null;

/**
 * Whether a Markdown body under host shows as rendered preview or in its
 * editor, kept in the pref and toggled by View > Toggle Preview. The body
 * scrolls in CodeMirror's scroller while editing and in .body-preview while
 * previewing. Switching keeps the same part in view: the two have about the
 * same proportions, though not the same height. With startInEditor, it
 * opens in the editor whatever the pref says, as for revealing a line, and
 * leaves the pref as it is.
 */
export function usePreviewMode(pref: string, host: RefObject<HTMLElement | null>, startInEditor = false) {
  const [preview, setState] = useState<boolean>(() => !startInEditor && loadPref(pref, false));

  const pendingRatio = useRef<number | null>(null);
  const setPreview = useCallback(
    (next: boolean) => {
      const el = scroller(host.current, preview);
      if (el) {
        const room = el.scrollHeight - el.clientHeight;
        pendingRatio.current = room > 0 ? el.scrollTop / room : 0;
      } else pendingRatio.current = null;
      setState(next);
      savePref(pref, next);
    },
    [host, pref, preview],
  );

  useLayoutEffect(() => {
    const ratio = pendingRatio.current;
    pendingRatio.current = null;
    const el = scroller(host.current, preview);
    if (ratio === null || !el) return;
    const apply = () => (el.scrollTop = ratio * (el.scrollHeight - el.clientHeight));
    apply();
    const frame = requestAnimationFrame(apply); // after CodeMirror measured its lines
    return () => cancelAnimationFrame(frame);
  }, [host, preview]);

  useBus("toggle-preview", () => setPreview(!preview));

  return [preview, setPreview] as const;
}
