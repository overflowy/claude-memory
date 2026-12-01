import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { bus } from "./bus";
import { loadPref, savePref } from "./util";

/**
 * Whether a Markdown body under host shows as rendered preview or in its
 * editor, kept in the pref and toggled by View > Toggle Preview. The body
 * scrolls in CodeMirror's scroller while editing and in .body-preview while
 * previewing. Switching keeps the same part in view: the two have about the
 * same proportions, though not the same height. Pass keepPlace false when
 * something else scrolls right after, as revealing a line does.
 */
export function usePreviewMode(pref: string, host: RefObject<HTMLElement | null>) {
  const [preview, setState] = useState<boolean>(() => loadPref(pref, false));
  const shown = useRef(preview);
  shown.current = preview;
  const scroller = () => host.current?.querySelector<HTMLElement>(shown.current ? ".body-preview" : ".cm-scroller") ?? null;

  const pendingRatio = useRef<number | null>(null);
  const setPreview = useCallback((next: boolean | ((p: boolean) => boolean), keepPlace = true) => {
    const el = keepPlace ? scroller() : null;
    if (el) {
      const room = el.scrollHeight - el.clientHeight;
      pendingRatio.current = room > 0 ? el.scrollTop / room : 0;
    } else pendingRatio.current = null;
    setState(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    const ratio = pendingRatio.current;
    pendingRatio.current = null;
    const el = scroller();
    if (ratio === null || !el) return;
    const apply = () => (el.scrollTop = ratio * (el.scrollHeight - el.clientHeight));
    apply();
    requestAnimationFrame(apply); // after CodeMirror measured its lines
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview]);

  useEffect(() => savePref(pref, preview), [pref, preview]);
  useEffect(() => bus.on("toggle-preview", () => setPreview((p) => !p)), [setPreview]);

  return [preview, setPreview] as const;
}
