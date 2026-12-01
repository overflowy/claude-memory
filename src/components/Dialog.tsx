import { createContext, useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cx } from "../lib/util";

/** Closes the sheet around a form, with its closing animation. */
const DismissContext = createContext<() => void>(() => {});

const EXIT_MS = 140;

/**
 * A modal sheet over the window, closed with Escape, a click outside, or
 * its CancelButton. Those close it with a short fade; a form that finished
 * its work closes it at once by unmounting it. The native dialog keeps
 * focus inside it and leaves the window behind inert.
 */
export function Dialog({ title, children, onClose, width = 520 }: { title: string; children: ReactNode; onClose: () => void; width?: number }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [leaving, setLeaving] = useState(false);
  const close = useEffectEvent(onClose);

  useLayoutEffect(() => {
    const dialog = ref.current!;
    const prev = document.activeElement as HTMLElement | null;
    dialog.showModal();
    const first = dialog.querySelector<HTMLElement>("[autofocus], [data-autofocus]") ?? dialog.querySelector<HTMLElement>("input, textarea, select, button");
    first?.focus();
    return () => prev?.focus?.();
  }, []);

  useEffect(() => {
    if (!leaving) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = setTimeout(() => close(), reduce ? 0 : EXIT_MS);
    return () => clearTimeout(timer);
  }, [leaving]);

  const dismiss = useCallback(() => setLeaving(true), []);

  return (
    <DismissContext.Provider value={dismiss}>
      {/* The dialog covers the window and is the dimmed backdrop; a press on it, outside the sheet, closes.
          Keyboard users close it with Escape, the dialog's own cancel, or the Cancel button. */}
      {/* react-doctor-disable-next-line react-doctor/no-noninteractive-element-interactions */}
      <dialog
        ref={ref}
        className={cx("sheet-backdrop", leaving && "leaving")}
        aria-label={title}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) dismiss();
        }}
        onCancel={(e) => {
          // Escape: fade out first, then close.
          e.preventDefault();
          dismiss();
        }}
        // Only when the system closed it without a cancel to wait on.
        onClose={onClose}
      >
        <div className="sheet" style={{ width }}>
          <h2 className="sheet-title">{title}</h2>
          {children}
        </div>
      </dialog>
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
