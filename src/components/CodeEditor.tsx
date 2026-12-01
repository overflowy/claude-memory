import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type CompletionContext } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { HighlightStyle, bracketMatching, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
// CodeMirror loads with the app on purpose. Measured in this app's WebKit,
// it adds about 25 ms to launch, read from the app bundle on disk. Loading
// it lazily would move that wait to the first memory opened, behind a
// Suspense fallback that React throttles, so the editor would flash empty.
// react-doctor-disable-next-line react-doctor/prefer-dynamic-import
import { Compartment, EditorState, RangeSetBuilder, type Extension, type StateEffect } from "@codemirror/state";
// react-doctor-disable-next-line react-doctor/prefer-dynamic-import
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
  drawSelection,
  dropCursor,
  keymap,
  placeholder as placeholderExt,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { useEffect, useEffectEvent, useMemo, useRef } from "react";

export interface LineMark {
  line: number;
  kind: "error" | "warning";
  message: string;
}

export interface CodeEditorProps {
  /** Replaces the editor's content, and its undo history, when it changes. */
  docKey: string;
  value: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  placeholder?: string;
  /** Memory names offered after [[, and followed with Cmd-click. */
  linkTargets?: string[];
  onFollowLink?: (name: string) => void;
  /** Lines after this one are dimmed: what Claude Code does not load. */
  cutAfterLine?: number;
  cutLabel?: string;
  lineMarks?: LineMark[];
  autoFocus?: boolean;
  /** Scrolls to a line and puts the cursor there, each time seq changes. */
  reveal?: { line: number; seq: number } | null;
  className?: string;
  ariaLabel?: string;
  /** Remembers where the editor was scrolled to under this key, and goes back there when it shows the key again. */
  scrollKey?: string;
}

// Where each editor with a scrollKey was scrolled to, for this session.
const scrollSnapshots = new Map<string, StateEffect<unknown>>();

const highlight = HighlightStyle.define([
  { tag: t.heading1, fontWeight: "700", fontSize: "1.25em" },
  { tag: t.heading2, fontWeight: "700", fontSize: "1.12em" },
  { tag: [t.heading3, t.heading4, t.heading5, t.heading6], fontWeight: "650" },
  { tag: t.strong, fontWeight: "650", color: "var(--fg-strong)" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: t.monospace, fontFamily: "var(--font-mono)", fontSize: "0.92em", color: "var(--code-fg)" },
  { tag: t.link, color: "var(--link)" },
  { tag: t.url, color: "var(--link)", textDecoration: "underline", textDecorationColor: "var(--link-underline)" },
  { tag: [t.processingInstruction, t.meta, t.contentSeparator], color: "var(--fg-faint)" },
  { tag: t.quote, color: "var(--fg-muted)", fontStyle: "italic" },
  { tag: t.keyword, color: "var(--syn-keyword)" },
  { tag: [t.string, t.special(t.string)], color: "var(--syn-string)" },
  { tag: [t.number, t.bool, t.null], color: "var(--syn-number)" },
  { tag: t.comment, color: "var(--fg-faint)", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "var(--syn-fn)" },
  { tag: [t.typeName, t.className], color: "var(--syn-type)" },
  { tag: t.propertyName, color: "var(--syn-prop)" },
]);

const theme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "transparent", color: "var(--fg)", fontSize: "var(--editor-size)" },
  "&.cm-focused": { outline: "none" },
  // The page's default arrow is for the app's chrome; text takes the I-beam.
  ".cm-scroller": { fontFamily: "var(--font-text)", lineHeight: "1.62", overflow: "auto", cursor: "text" },
  ".cm-content": { padding: "14px 0 48px", caretColor: "var(--accent)", maxWidth: "var(--measure)" },
  ".cm-line": { padding: "0 24px" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)", borderLeftWidth: "2px" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "var(--selection) !important",
  },
  ".cm-activeLine": { backgroundColor: "var(--active-line)" },
  ".cm-placeholder": { color: "var(--fg-faint)" },
  ".cm-searchMatch": { backgroundColor: "var(--search-match)", borderRadius: "2px" },
  ".cm-searchMatch-selected": { backgroundColor: "var(--search-match-strong)" },
  ".cm-selectionMatch": { backgroundColor: "var(--selection-faint)" },
  ".cm-panels": { backgroundColor: "var(--bg-raised)", color: "var(--fg)", borderColor: "var(--hairline)" },
  ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--hairline)" },
  ".cm-panel.cm-search": { padding: "8px 12px", fontFamily: "var(--font-ui)", fontSize: "12px" },
  ".cm-panel.cm-search input, .cm-panel.cm-search button": { fontFamily: "var(--font-ui)", fontSize: "12px" },
  ".cm-tooltip": { backgroundColor: "var(--bg-popover)", border: "1px solid var(--hairline)", borderRadius: "8px", boxShadow: "var(--shadow-popover)", overflow: "hidden" },
  ".cm-tooltip-autocomplete > ul": { fontFamily: "var(--font-ui)", fontSize: "12.5px", maxHeight: "16em" },
  ".cm-tooltip-autocomplete > ul > li": { padding: "4px 10px !important", lineHeight: "1.5" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--accent)", color: "white" },
  ".cm-completionDetail": { fontStyle: "normal", opacity: "0.65", marginLeft: "8px" },
  ".cm-wikilink": { color: "var(--link)", backgroundColor: "var(--link-bg)", borderRadius: "3px", padding: "0 1px" },
  ".cm-wikilink-missing": { color: "var(--warning)", backgroundColor: "var(--warning-bg)" },
  ".cm-cut-line": { opacity: "0.38" },
  ".cm-cut-widget": {
    display: "flex", alignItems: "center", gap: "8px", margin: "6px 24px", fontFamily: "var(--font-ui)", fontSize: "11px",
    fontWeight: "600", letterSpacing: "0.02em", color: "var(--danger)",
  },
  ".cm-cut-widget::before, .cm-cut-widget::after": { content: '""', flex: "1", borderTop: "1px dashed var(--danger)", opacity: "0.6" },
  ".cm-mark-error": { textDecoration: "underline wavy var(--danger)", textDecorationSkipInk: "none", textUnderlineOffset: "3px" },
  ".cm-mark-warning": { textDecoration: "underline wavy var(--warning)", textDecorationSkipInk: "none", textUnderlineOffset: "3px" },
});

const wikiRe = /\[\[([^\[\]|\n]+?)(\|[^\[\]\n]*)?\]\]/g;

/** Highlights [[links]]; those naming no memory look different. */
function wikiLinks(targets: () => Set<string>): Extension {
  const build = (view: EditorView): DecorationSet => {
    const b = new RangeSetBuilder<Decoration>();
    const known = targets();
    for (const { from, to } of view.visibleRanges) {
      const text = view.state.doc.sliceString(from, to);
      for (const m of text.matchAll(wikiRe)) {
        const name = m[1]!.trim();
        const cls = known.has(name) ? "cm-wikilink" : "cm-wikilink cm-wikilink-missing";
        b.add(from + m.index!, from + m.index! + m[0].length, Decoration.mark({ class: cls, attributes: { "data-link": name, title: known.has(name) ? "⌘-click to open" : "No memory has this name yet" } }));
      }
    }
    return b.finish();
  };
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = build(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged || u.transactions.some((tr) => tr.reconfigured)) this.decorations = build(u.view);
      }
    },
    { decorations: (v) => v.decorations },
  );
}

class CutWidget extends WidgetType {
  constructor(readonly label: string) {
    super();
  }
  eq(o: CutWidget) {
    return o.label === this.label;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = "cm-cut-widget";
    el.textContent = this.label;
    return el;
  }
}

function cutDecorations(line: number | undefined, label: string, marks: LineMark[]): Extension {
  return EditorView.decorations.compute(["doc"], (state) => {
    const b = new RangeSetBuilder<Decoration>();
    const doc = state.doc;
    const markByLine = new Map(marks.map((m) => [m.line, m]));
    for (let i = 1; i <= doc.lines; i++) {
      const l = doc.line(i);
      if (line !== undefined && i === line + 1) {
        b.add(l.from, l.from, Decoration.widget({ widget: new CutWidget(label), side: -1, block: true }));
      }
      if (line !== undefined && i > line) b.add(l.from, l.from, Decoration.line({ class: "cm-cut-line" }));
      const m = markByLine.get(i);
      if (m && l.length > 0) b.add(l.from, l.to, Decoration.mark({ class: "cm-mark-" + m.kind, attributes: { title: m.message } }));
    }
    return b.finish();
  });
}

export function CodeEditor(props: CodeEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const comps = useRef({ readOnly: new Compartment(), deco: new Compartment(), placeholder: new Compartment() });
  // What the editor reported through onChange lately. A render can bring
  // one of them back after the user typed on: that is not a change from
  // outside, and must not replace what they typed since.
  const emitted = useRef<string[]>([]);

  // The same names in a new array are the same targets.
  const targetKey = (props.linkTargets ?? []).join("\n");
  const targets = useMemo(() => new Set(targetKey ? targetKey.split("\n") : []), [targetKey]);

  // CodeMirror calls back into these whenever it needs them, and they
  // read the props of the last render.
  const linkTargets = useEffectEvent(() => targets);
  const changed = useEffectEvent((text: string) => props.onChange?.(text));
  const followLink = useEffectEvent((name: string) => props.onFollowLink?.(name));
  const rememberScroll = useEffectEvent((v: EditorView) => {
    if (props.scrollKey) scrollSnapshots.set(props.scrollKey, v.scrollSnapshot());
  });

  // The editor is made once and its state replaced per document.
  useEffect(() => {
    const v = new EditorView({ parent: host.current! });
    view.current = v;
    const remember = () => rememberScroll(v);
    v.scrollDOM.addEventListener("scroll", remember, { passive: true });
    return () => {
      v.scrollDOM.removeEventListener("scroll", remember);
      v.destroy();
      view.current = null;
    };
  }, []);

  const open = useEffectEvent((v: EditorView) => {
    const complete = (ctx: CompletionContext) => {
      const m = ctx.matchBefore(/\[\[[^\[\]|\n]*/);
      if (!m) return null;
      const names = [...linkTargets()].sort();
      return {
        from: m.from + 2,
        options: names.map((n) => ({ label: n, apply: (view: EditorView, _c: unknown, from: number, to: number) => {
          const after = view.state.sliceDoc(to, to + 2);
          const insert = after === "]]" ? n : n + "]]";
          view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + n.length + 2 } });
        }, type: "text" })),
        validFor: /^[^\[\]|\n]*$/,
      };
    };
    const state = EditorState.create({
      doc: props.value,
      extensions: [
        history(),
        drawSelection(),
        dropCursor(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        highlightSelectionMatches(),
        search({ top: false }),
        autocompletion({ override: [complete], icons: false, activateOnTyping: true }),
        keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...completionKeymap, indentWithTab]),
        markdown({ base: markdownLanguage, codeLanguages: languages }),
        syntaxHighlighting(highlight),
        EditorView.lineWrapping,
        theme,
        wikiLinks(linkTargets),
        comps.current.readOnly.of([EditorState.readOnly.of(!!props.readOnly), EditorView.editable.of(!props.readOnly)]),
        comps.current.placeholder.of(props.placeholder ? placeholderExt(props.placeholder) : []),
        comps.current.deco.of(cutDecorations(props.cutAfterLine, props.cutLabel ?? "", props.lineMarks ?? [])),
        EditorView.contentAttributes.of({ "aria-label": props.ariaLabel ?? "Editor", spellcheck: "true", autocorrect: "off", autocapitalize: "sentences" }),
        EditorView.updateListener.of((u) => {
          if (!u.docChanged) return;
          const text = u.state.doc.toString();
          emitted.current = [...emitted.current.slice(-31), text];
          changed(text);
        }),
        EditorView.domEventHandlers({
          mousedown: (e) => {
            const el = (e.target as HTMLElement).closest<HTMLElement>("[data-link]");
            if (el && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              followLink(el.dataset.link!);
              return true;
            }
            return false;
          },
        }),
      ],
    });
    emitted.current = [];
    v.setState(state);
    // CodeMirror applies a snapshot once it has measured its lines.
    const snap = props.scrollKey ? scrollSnapshots.get(props.scrollKey) : undefined;
    if (snap) v.dispatch({ effects: snap });
    if (props.autoFocus) requestAnimationFrame(() => v.focus());
  });
  useEffect(() => open(view.current!), [props.docKey]);

  // A value from outside replaces the part of the document that differs,
  // so the scroll position and the cursor stay where they can.
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const cur = v.state.doc.toString();
    const next = props.value;
    if (cur === next || emitted.current.includes(next)) return;
    emitted.current = [];
    let start = 0;
    while (start < cur.length && start < next.length && cur[start] === next[start]) start++;
    let end = 0;
    while (end < cur.length - start && end < next.length - start && cur[cur.length - 1 - end] === next[next.length - 1 - end]) end++;
    const sel = v.state.selection.main;
    v.dispatch({
      changes: { from: start, to: cur.length - end, insert: next.slice(start, next.length - end) },
      selection: { anchor: Math.min(sel.anchor, next.length) },
    });
  }, [props.value]);

  // Props that change apply to the open document. New link targets restyle
  // the links too, as rebuilding the decorations makes them rebuild.
  useEffect(() => {
    view.current?.dispatch({
      effects: [
        comps.current.readOnly.reconfigure([EditorState.readOnly.of(!!props.readOnly), EditorView.editable.of(!props.readOnly)]),
        comps.current.placeholder.reconfigure(props.placeholder ? placeholderExt(props.placeholder) : []),
        comps.current.deco.reconfigure(cutDecorations(props.cutAfterLine, props.cutLabel ?? "", props.lineMarks ?? [])),
      ],
    });
  }, [props.readOnly, props.placeholder, props.cutAfterLine, props.cutLabel, props.lineMarks, targets]);

  const revealLine = useEffectEvent(() => {
    const v = view.current;
    if (!v || !props.reveal) return;
    const line = v.state.doc.line(Math.max(1, Math.min(v.state.doc.lines, props.reveal.line)));
    v.dispatch({ selection: { anchor: line.from, head: line.to }, effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
    v.focus();
  });
  const revealSeq = props.reveal?.seq;
  useEffect(() => {
    if (revealSeq !== undefined) revealLine();
  }, [revealSeq]);

  return <div ref={host} className={"code-editor " + (props.className ?? "")} />;
}
