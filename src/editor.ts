import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { yaml, yamlFrontmatter } from "@codemirror/lang-yaml";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorState, RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, drawSelection, EditorView, keymap } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

export type Lang = "markdown" | "json" | "yaml";

/** Source mode: bold headings, faded markdown marks. */
const mdHighlight = HighlightStyle.define([
  { tag: t.heading1, fontSize: "1.9em", fontWeight: "bold", fontFamily: "var(--ui)" },
  { tag: t.heading2, fontSize: "1.45em", fontWeight: "bold", fontFamily: "var(--ui)" },
  { tag: t.heading3, fontSize: "1.2em", fontWeight: "bold", fontFamily: "var(--ui)" },
  { tag: [t.heading4, t.heading5, t.heading6], fontWeight: "600", fontFamily: "var(--ui)" },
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

/** A passage the AI talks about, underlined in the editor (`cls` picks the style). */
export type Mark = { from: number; to: number; cls: string };

const setMarks = StateEffect.define<Mark[]>();
const marksField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setMarks)) continue;
      const b = new RangeSetBuilder<Decoration>();
      for (const m of [...e.value].sort((x, y) => x.from - y.from)) if (m.to > m.from) b.add(m.from, m.to, Decoration.mark({ class: m.cls }));
      deco = b.finish();
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** A stretch of the note that came from handwriting; `id` is its segment on the ink page. */
export type InkRange = { id: string; from: number; to: number; own?: boolean };

const inkSet = StateEffect.define<InkRange>();
const inkDrop = StateEffect.define<string>();
const inkField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(inkSet)) {
        const r = e.value;
        deco = deco.update({
          filter: (_f, _t, v) => v.spec.inkId !== r.id,
          // `own`: the person edited it; still tracked, so later handwriting lands after it, but not underlined.
          add: r.to > r.from ? [Decoration.mark({ class: r.own ? "cm-ink-own" : "cm-ink", inkId: r.id, own: !!r.own }).range(r.from, r.to)] : [],
        });
      } else if (e.is(inkDrop)) {
        const id = e.value;
        deco = deco.update({ filter: (_f, _t, v) => v.spec.inkId !== id });
      }
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

export const inkEffects = { set: inkSet, drop: inkDrop };

/** Where each handwritten stretch is now, after every edit. */
export function inkRanges(state: EditorState): InkRange[] {
  const out: InkRange[] = [];
  state.field(inkField, false)?.between(0, state.doc.length, (from, to, v) => {
    out.push({ id: v.spec.inkId as string, from, to, own: !!v.spec.own });
  });
  return out;
}

export function createEditor(parent: HTMLElement, onChange: () => void) {
  const shared = [
    marksField,
    inkField,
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
    /** Each tab's own state: text, cursor and undo history. */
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
    /** Underlines the passages the docked windows talk about. */
    setMarks(marks: Mark[]) {
      view.dispatch({ effects: setMarks.of(marks) });
    },
  };
}

export type Editor = ReturnType<typeof createEditor>;
