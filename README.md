# Perpetual

A desktop note editor (macOS, Windows, Linux) that maps what you are learning. Built with Tauri 2. It opens an Obsidian folder (vault) and reads the same file types.

Each note is a sheet of paper on a desk ruled like a notebook. The sheet fills the desk; drag either edge to narrow it (double-click an edge to fill it again). As you write, Perpetual reads the note, finds the **ecosystem** it belongs to (the field of knowledge, such as "Distributed systems") and the concepts it covers, and grows a skill tree of that field: what you have mastered, what you are writing about now, what you are approaching, what you are forgetting, and the rest of the field still in the fog.

The look is "Aqua today": the material of Mac OS X 2001 (glossy pill buttons, blue gradient selection, blue-grey source list, inset fields, glass dots) in a clean layout, with Lucida Grande.

## The learning layer

- **Windows docked to the sheet.** They float over the right side of the note, scroll with it and stop at the height of the passage that called them, which is underlined in the text (pointing at a window draws a line to it). Drag a window by its title bar to drop it on the desk; double-click the title bar to dock it again.
  - **Ecosystem map**: level, progress and the skill tree, from foundations at the bottom to what is ahead at the top. Click a concept to open its note, or to create it.
  - **Approaching**: the concepts you are closest to, with why ("you mentioned it in 3 notes, and you already know Consensus and Quorum").
  - **Link**: a passage that talks about another note without linking to it. "Link" turns it into `[[Note|passage]]`.
  - **Correction** and **Check yourself**: from "Review with AI" (⌘⇧R). Accept replaces the passage in the note.
- **The belt** floats over the desk: new note, quick open, ecosystem map, graph, review with AI. Drag it by its grip (or any spot between the buttons) to put it anywhere; double-click the grip to send it back to the bottom center.
- **The ecosystem pane** in the sidebar (sprout icon) lists the concepts by state, and the file tree shows a dot with the state of each note. The pill in the title bar shows the current ecosystem and level.

States: a concept is *mastered* when a note explains it (or it has a note of its own with substance), *forgetting* when the notes about it were last touched more than 21 days ago, *writing now* when the open note explains it, and *approaching* when you know most of what it requires or keep mentioning it.

### AI providers

Settings, AI:

- **Claude Code (this Mac)**, the default: runs the `claude` command already installed, with no tools, no settings, no MCP servers and no saved session (`ai_claude` in `src-tauri/src/lib.rs`). Haiku reads each note after you save it (about 5 s); Sonnet draws the ecosystem map and reviews notes.
- **Local model**: any OpenAI-compatible server, such as llama.cpp's `llama-server`, Ollama or LM Studio. For example `llama-server -m qwen3-4b-q4_k_m.gguf --port 8080`, then point Settings at `http://127.0.0.1:8080/v1`. Every call asks for JSON that matches a schema (`response_format: json_schema`).
- **Off**.

"Learn all" reads every note that changed since it was last read, one at a time, in the background. The index lives in the app's data folder (`~/Library/Application Support/app.tryperpetual.desktop/knowledge/` on macOS), never inside the vault.

## What it opens

| Type | Extensions | How it shows |
| --- | --- | --- |
| Notes | md | Reading and editing. Reading shows properties, `[[links]]`, `![[embeds]]`, callouts, tasks and tables |
| Canvas | canvas | Board with cards, groups and arrows. Drag to move, ⌘ + wheel to zoom, double-click to fit. ⌘E edits the JSON |
| Bases | base | Table, cards or list, with filters, formulas, sorting and grouping. ⌘E edits the YAML |
| Images | avif, bmp, gif, jpeg, jpg, png, svg, webp | Image |
| Audio | flac, m4a, mp3, ogg, wav, webm, 3gp | Player |
| Video | mkv, mov, mp4, ogv, webm | Player |
| PDF | pdf | Pages drawn by pdf.js, on demand |

There is also the note graph (⌘G) with Obsidian's options, full-text search (⌘⇧F) and the daily note (calendar icon above the file tree).

## Shortcuts

| Shortcut (Ctrl on Windows/Linux) | What it does |
| --- | --- |
| ⌘O | Quick open (open a file or create a note) |
| ⌘N | New note |
| ⌘T, ⌘W | New tab, close tab |
| ⌘E | Switch between reading and editing |
| ⌘S | Save now (the app saves by itself) |
| ⌘G | Graph |
| ⌘⇧M | Show or hide the ecosystem map |
| ⌘⇧R | Review the note with AI |
| ⌘⇧F | Search all notes |
| ⌘⇧O | Open a folder as vault |
| ⌘⌥← ⌘⌥→ | Back and forward |
| ⌃Tab | Next tab |
| ⌘, | Settings |

Drop files on the window, or open from the terminal: `perpetual notes.md`. Opening a file inside a vault (a folder with `.obsidian`) opens the whole vault.

## Run

```bash
pnpm install
pnpm tauri dev                      # development
pnpm tauri dev -- -- example.md     # opening a file
pnpm tauri build                    # installer for this system
```

Needs Rust and Node. On Linux, also the WebKitGTK dependencies ([list](https://tauri.app/start/prerequisites/)).

## How it is built

- `src-tauri/src/lib.rs`: file commands, `scan_vault` (reads the whole vault once: paths, dates and note text), `vault_root`, `initial_file`, `knowledge_load`/`knowledge_save` and `ai_claude`.
- `src/ai.ts`: the one door to a model (`askJson`), for Claude Code and local servers.
- `src/knowledge.ts`: the index (notes, ecosystems, reviews), the learning queue, the prompts and the model of what you know (states, closeness, level).
- `src/dock.ts`: windows docked to the sheet. `src/sheet.ts`: the sheet's width. `src/belt.ts`: moving the belt. `src/learnUi.ts`: their content, the map and the ecosystem pane.
- `src/vault.ts`: the vault index (properties, tags, links resolved as in Obsidian, backlinks).
- `src/main.ts`: tabs, history, autosave, the sheet, the belt and shortcuts. `src/tree.ts`: file tree. `src/switcher.ts`: quick open. `src/search.ts`: full-text search. `src/settings.ts`: settings.
- `src/markdown.ts`: reading with `marked`, HTML cleaned with `DOMPurify` (a `.md` can carry `<script>`).
- `src/views/`: `canvas.ts`, `base.ts` and `baseExpr.ts` (base formulas, interpreted without `eval`), `graph.ts` (d3-force), `media.ts`, `pdf.ts`.
- `src/styles.css`: tokens and materials, light and dark.

## Known limits

- The windows follow passages exactly in editing mode; in reading mode they look for the passage in the rendered text, which can miss when it carries markdown.
- Renaming a note drops what Perpetual learned from it until it reads the note again.
- Bases: no `summaries` row and no map views.
- Canvas is read-only; ⌘E edits the JSON.
- Renaming a file does not update the links that point to it.
- Which audio and video formats play depends on each system's WebView (on Linux, the GStreamer codecs).
