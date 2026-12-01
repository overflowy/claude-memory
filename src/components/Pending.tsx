import { useEffect, useState } from "react";
import { cx } from "../lib/util";

/**
 * What shows while something loads. Reading from disk is usually quicker
 * than a frame or two, so nothing shows for the first quarter second, and
 * a quick load does not flash.
 */
export function Pending({ label = "Loading…", className, delay = 250 }: { label?: string; className?: string; delay?: number }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShown(true), delay);
    return () => clearTimeout(t);
  }, [delay]);
  return (
    <div className={cx("pending", shown && "pending-shown", className)} role="status" aria-live="polite">
      {shown && (
        <>
          <span className="spinner" aria-hidden="true" />
          <span>{label}</span>
        </>
      )}
    </div>
  );
}
