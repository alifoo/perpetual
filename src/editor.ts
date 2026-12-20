import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

/** Destaque discreto: títulos em serifa, ênfases visíveis, marcas do markdown apagadas. */
const highlight = HighlightStyle.define([
  { tag: t.heading1, fontFamily: "var(--serif)", fontSize: "2em", fontWeight: "400" },
  { tag: t.heading2, fontFamily: "var(--serif)", fontSize: "1.65em", fontWeight: "400" },
  { tag: [t.heading3, t.heading4], fontFamily: "var(--serif)", fontSize: "1.35em", fontWeight: "400" },
  { tag: [t.heading5, t.heading6], fontWeight: "600" },
  { tag: t.strong, fontWeight: "650" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: t.link, textDecoration: "underline" },
  { tag: t.url, color: "var(--faint)" },
  { tag: t.monospace, background: "var(--paper-2)" },
  { tag: t.quote, color: "var(--muted)" },
  { tag: [t.processingInstruction, t.meta, t.contentSeparator], color: "var(--faint)" },
]);

export function createEditor(parent: HTMLElement, onChange: () => void) {
  const extensions = [
    history(),
    drawSelection(),
    EditorView.lineWrapping,
    markdown(),
    syntaxHighlighting(highlight),
    keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) onChange();
    }),
  ];
  const view = new EditorView({ parent, state: EditorState.create({ extensions }) });

  return {
    get value() {
      return view.state.doc.toString();
    },
    /** Troca o documento inteiro e zera o desfazer. */
    set(text: string) {
      view.setState(EditorState.create({ doc: text, extensions }));
    },
    focus() {
      view.focus();
    },
  };
}
