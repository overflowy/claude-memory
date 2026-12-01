import { useMemo, type ReactNode, type Ref } from "react";
import { renderMarkdown } from "../lib/markdown";

/** What a relative link, such as file.md, does: open opens it, and a link without one shows as missing or as plain text. */
export interface LinkTarget {
  title: string;
  open?: () => void;
  missing?: boolean;
}

export interface MarkdownProps {
  source: string;
  /** Names that [[links]] open; without onLink, [[name]] stays text. */
  knownLinks?: Set<string>;
  onLink?: (name: string) => void;
  /** Resolves relative links. Without it they keep the default, which opens nothing. */
  resolveHref?: (href: string) => LinkTarget | null;
  /** Shown instead when source is blank. */
  empty?: string;
}

// Links with a scheme (https:, mailto:), protocol-relative ones and anchors.
const absolute = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i;

export function Markdown({ source, knownLinks, onLink, resolveHref, empty }: MarkdownProps) {
  const wikilinks = !!onLink;
  const html = useMemo(() => renderMarkdown(source, wikilinks), [source, wikilinks]);
  const relative = (a: HTMLAnchorElement) => {
    const href = a.getAttribute("href");
    return href && !absolute.test(href) ? resolveHref?.(href) ?? null : null;
  };
  if (empty && !source.trim()) return <p className="preview-empty">{empty}</p>;
  return (
    // Only the links inside are interactive. Their clicks bubble up to this
    // handler, and so does Enter on a focused link, which arrives as a click.
    <div
      className="markdown"
      role="presentation"
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest<HTMLAnchorElement>("a");
        if (!a) return;
        if (a.dataset.link && onLink) {
          e.preventDefault();
          onLink(a.dataset.link);
          return;
        }
        const t = relative(a);
        if (t) {
          e.preventDefault();
          t.open?.();
        }
      }}
      ref={(el) => {
        el?.querySelectorAll<HTMLAnchorElement>("a").forEach((a) => {
          if (a.dataset.link) {
            const known = !!knownLinks?.has(a.dataset.link);
            a.classList.toggle("missing", !known);
            a.title = known ? "Open " + a.dataset.link : "No memory has this name yet: click to write it";
            return;
          }
          const t = relative(a);
          if (!t) return;
          a.title = t.title;
          a.classList.toggle("missing", !t.open && !!t.missing);
          a.classList.toggle("inert", !t.open && !t.missing);
        });
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

/**
 * A Markdown file's body: its editor, or the rendered preview. The editor
 * stays while the preview shows, keeping its cursor and undo history. The
 * preview box scrolls across the whole pane, so its scrollbar sits at the
 * pane's edge, and the text inside keeps its reading width.
 */
export function MarkdownBody({ ref, className, preview, editor, children }: { ref: Ref<HTMLDivElement>; className: string; preview: boolean; editor: ReactNode; children: ReactNode }) {
  return (
    <div className={className} ref={ref}>
      <div className="body-layer" hidden={preview}>
        {editor}
      </div>
      {preview && <div className="body-preview">{children}</div>}
    </div>
  );
}
