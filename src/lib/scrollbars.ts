// Thin scrollbars that show while a box scrolls, as macOS's overlay
// scrollbars do, whatever the system's scroll bar setting. CSS draws them
// (style.css, "Scrollbars"); this marks the box that is scrolling, and
// unmarks it a moment after it stops.

const HIDE_AFTER = 900;
const timers = new WeakMap<Element, number>();

export function trackScrolling() {
  document.addEventListener(
    "scroll",
    (e) => {
      const el = e.target instanceof Element ? e.target : document.scrollingElement;
      if (!el) return;
      el.classList.add("is-scrolling");
      clearTimeout(timers.get(el));
      timers.set(el, window.setTimeout(() => el.classList.remove("is-scrolling"), HIDE_AFTER));
    },
    { capture: true, passive: true },
  );
}
