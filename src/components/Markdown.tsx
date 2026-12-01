import DOMPurify from "dompurify";
import { Marked } from "marked";
import { useMemo } from "react";

const marked = new Marked({ gfm: true, breaks: false });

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

export function renderMarkdown(src: string): string {
  const html = marked.parse(src, { async: false }) as string;
  return DOMPurify.sanitize(html, { ADD_ATTR: ["data-link", "target"], FORBID_TAGS: ["style", "form", "input"] });
}

export interface MarkdownProps {
  source: string;
  knownLinks: Set<string>;
  onLink: (name: string) => void;
  className?: string;
}

export function Markdown({ source, knownLinks, onLink, className }: MarkdownProps) {
  const html = useMemo(() => renderMarkdown(source), [source]);
  return (
    <div
      className={"markdown " + (className ?? "")}
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest<HTMLAnchorElement>("a[data-link]");
        if (a) {
          e.preventDefault();
          onLink(a.dataset.link!);
        }
      }}
      ref={(el) => {
        el?.querySelectorAll<HTMLAnchorElement>("a[data-link]").forEach((a) => {
          const known = knownLinks.has(a.dataset.link!);
          a.classList.toggle("missing", !known);
          a.title = known ? "Open " + a.dataset.link : "No memory has this name yet: click to write it";
        });
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
