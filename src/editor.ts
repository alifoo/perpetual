import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { yaml, yamlFrontmatter } from "@codemirror/lang-yaml";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

export type Lang = "markdown" | "json" | "yaml";

/** Modo de origem: títulos em serif, marcas do markdown apagadas. */
const mdHighlight = HighlightStyle.define([
  { tag: t.heading1, fontFamily: "var(--serif)", fontSize: "2.2em", fontWeight: "400" },
  { tag: t.heading2, fontFamily: "var(--serif)", fontSize: "1.8em", fontWeight: "400" },
  { tag: t.heading3, fontFamily: "var(--serif)", fontSize: "1.45em", fontWeight: "400" },
  { tag: [t.heading4, t.heading5, t.heading6], fontWeight: "600" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: t.link, textDecoration: "underline" },
  { tag: t.url, color: "var(--text-faint)" },
  { tag: t.monospace, fontFamily: "var(--font-monospace)", fontSize: "0.9em", color: "var(--code-normal)" },
  { tag: t.quote, color: "var(--text-muted)" },
  { tag: [t.processingInstruction, t.meta, t.contentSeparator], color: "var(--text-faint)" },
]);

const codeHighlight = HighlightStyle.define([
  { tag: [t.propertyName, t.definition(t.propertyName)], color: "var(--code-property)" },
  { tag: t.string, color: "var(--code-string)" },
  { tag: [t.number, t.bool, t.null], color: "var(--code-value)" },
  { tag: [t.comment, t.meta], color: "var(--text-faint)" },
  { tag: [t.punctuation, t.separator, t.bracket], color: "var(--text-muted)" },
]);

export function createEditor(parent: HTMLElement, onChange: () => void) {
  const shared = [
    history(),
    drawSelection(),
    EditorView.lineWrapping,
    keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) onChange();
    }),
  ];
  const langExt = (lang: Lang) =>
    lang === "json"
      ? [json(), syntaxHighlighting(codeHighlight)]
      : lang === "yaml"
        ? [yaml(), syntaxHighlighting(codeHighlight)]
        : [yamlFrontmatter({ content: markdown() }), syntaxHighlighting(mdHighlight), syntaxHighlighting(codeHighlight)];

  const view = new EditorView({ parent });

  return {
    view,
    /** Estado próprio de cada aba: texto, cursor e desfazer. */
    makeState(text: string, lang: Lang) {
      return EditorState.create({ doc: text, extensions: [...shared, ...langExt(lang)] });
    },
    setState(state: EditorState) {
      view.setState(state);
    },
    get state() {
      return view.state;
    },
    get value() {
      return view.state.doc.toString();
    },
    focus() {
      view.focus();
    },
    /** Leva o cursor ao começo de uma linha (Estrutura no modo de edição). */
    goToLine(line: number) {
      const l = view.state.doc.line(Math.min(Math.max(line + 1, 1), view.state.doc.lines));
      view.dispatch({ selection: EditorSelection.cursor(l.from), scrollIntoView: true });
      view.focus();
    },
  };
}

export type Editor = ReturnType<typeof createEditor>;
