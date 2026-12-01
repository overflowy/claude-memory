import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { cx } from "../lib/util";

/** Closes the sheet around a form, with its closing animation. */
const DismissContext = createContext<() => void>(() => {});

const EXIT_MS = 140;

/**
 * A sheet over the window, closed with Escape, a click outside, or its
 * CancelButton. Those close it with a short fade; a form that
 * finished its work closes it at once by unmounting it.
 */
export function Dialog({ title, children, onClose, width = 520 }: { title: string; children: ReactNode; onClose: () => void; width?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [leaving, setLeaving] = useState(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const auto = ref.current?.querySelector<HTMLElement>("[autofocus], [data-autofocus]") ?? ref.current?.querySelector<HTMLElement>("input, textarea, select, button");
    auto?.focus();
    return () => prev?.focus?.();
  }, []);

  const dismiss = useCallback(() => {
    setLeaving((was) => {
      if (!was) {
        const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        setTimeout(() => onCloseRef.current(), reduce ? 0 : EXIT_MS);
      }
      return true;
    });
  }, []);

  return (
    <DismissContext.Provider value={dismiss}>
      <div
        className={cx("sheet-backdrop", leaving && "leaving")}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) dismiss();
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            dismiss();
          }
        }}
      >
        <div className="sheet" role="dialog" aria-modal="true" aria-label={title} ref={ref} style={{ width }}>
          <h2 className="sheet-title">{title}</h2>
          {children}
        </div>
      </div>
    </DismissContext.Provider>
  );
}

/** A sheet's Cancel button: closes it as Escape does. */
export function CancelButton({ label = "Cancel" }: { label?: string }) {
  const dismiss = useContext(DismissContext);
  return (
    <button type="button" className="btn" onClick={dismiss}>
      {label}
    </button>
  );
}
