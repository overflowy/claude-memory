import DOMPurify from "dompurify";
import { Marked } from "marked";
import { useMemo } from "react";

const marked = new Marked({ gfm: true, breaks: false });
// For files where [[name]] means nothing, as CLAUDE.md.
const plain = new Marked({ gfm: true, breaks: false });

const escapeHTML = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// [[name]] and [[name|label]] become links the preview follows. Code spans
// and blocks keep them as text.
marked.use({
  extensions: [
    {
      name: "wikilink",
      level: "inline",
      start: (src: string) => src.indexOf("[["),
      tokenizer(src: string) {
        const m = /^\[\[([^\[\]|\n]+?)(?:\|([^\[\]\n]*))?\]\]/.exec(src);
        if (!m) return undefined;
        return { type: "wikilink", raw: m[0], name: m[1]!.trim(), label: (m[2] ?? m[1]!).trim() };
      },
      renderer(token) {
        const tok = token as unknown as { name: string; label: string };
        return '<a class="wikilink" href="#" data-link="' + escapeHTML(tok.name) + '">' + escapeHTML(tok.label) + "</a>";
      },
    },
  ],
});

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A" && !node.hasAttribute("data-link")) {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

export function renderMarkdown(src: string, wikilinks = true): string {
  const html = (wikilinks ? marked : plain).parse(src, { async: false }) as string;
  return DOMPurify.sanitize(html, { ADD_ATTR: ["data-link", "target"], FORBID_TAGS: ["style", "form", "input"] });
}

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
  className?: string;
}

// Links with a scheme (https:, mailto:), protocol-relative ones and anchors.
const absolute = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i;

export function Markdown({ source, knownLinks, onLink, resolveHref, className }: MarkdownProps) {
  const wikilinks = !!onLink;
  const html = useMemo(() => renderMarkdown(source, wikilinks), [source, wikilinks]);
  const relative = (a: HTMLAnchorElement) => {
    const href = a.getAttribute("href");
    return href && !absolute.test(href) ? resolveHref?.(href) ?? null : null;
  };
  return (
    <div
      className={"markdown " + (className ?? "")}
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
