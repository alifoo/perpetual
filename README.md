# Perpetual

A desktop notebook for handwritten notes. You write by hand on a page beside the note, with a mouse or a pen tablet, and each line becomes text in a plain Markdown file, so what you wrote can be searched, linked and edited.

It opens any folder of Markdown files and keeps everything on your computer. Runs on macOS, Windows, Linux and Android tablets (built with [Tauri](https://tauri.app)).

Download and install: [INSTALL.md](INSTALL.md) or [tryperpetual.app](https://tryperpetual.app).

## Features

Shortcuts are written for the Mac. On Windows and Linux, ⌘ is Ctrl, ⇧ is Shift and ⌥ is Alt.

- **Handwriting** (⌘⇧H): a page beside the note, or in its place. Each line becomes text in the note as you write, underlined in blue, and the rest of the note is drawn on the page in one of three handwriting fonts, with its equations. The text beside the page can be edited or read, with the drawings in it. A small model made for Perpetual reads the pen's strokes on your computer, offline, in Portuguese and English. It prefers words you already use in your notes. It also reads symbols: arrows, ticks, stars, Greek letters and the signs of math (x² + 3 ≥ 12). A dot or a box at the start of a line makes a list or a task.
- **Drawings** on the same page: boxes, arrows and sketches stay as drawings, which you can open and change again. Hold the pen still at the end of a line, arrow or shape to straighten it. A circle, an underline or an arrow drawn over text stays with its word when the text moves, and an arrow between two words is written in the note as →. If the page takes writing for a drawing, or the other way round, one click switches it.
- **Notes as plain files**: the folder you open is your vault. Notes stay there as `.md` files, and the only other files Perpetual puts in it are your drawings, as `.svg` beside the note they belong to.
- Markdown editing and reading, with `[[wikilinks]]`, embeds, callouts, tasks, tables and LaTeX equations (`$x^2$`, `$$...$$`). Renaming a note updates the links to it.
- Graph of the vault, full-text search and quick open (⌘O).
- Opens canvases (JSON Canvas), bases, images, audio, video and PDF.
- Sync between computers through git and a private GitHub repository (Settings, Sync).

### Learning, if you want it

Off until you turn it on in Settings, Learning. An AI reads your notes to show what you know and what you're close to knowing. It runs through the [Claude Code](https://claude.com/claude-code) command on your computer or any local model with an OpenAI-compatible server (llama.cpp, Ollama, LM Studio).

- **Ecosystem**: the field a note belongs to, such as "Distributed systems" or "Music theory", with a map of its concepts. Each one is *mastered* (a note explains it), *writing now*, *approaching* (you know most of what it needs), *forgetting* (untouched for three weeks) or still *in the fog*.
- **Windows beside the note**: the map, concepts you're approaching and links you could add. They float freely or stack in a column (⌘⇧L).
- **Review with AI** (⌘⇧R): checks a note for mistakes and asks you questions about it.

## Build from source

You need [Node.js](https://nodejs.org) 20+, [pnpm](https://pnpm.io) and [Rust](https://rustup.rs), plus the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system.

```sh
pnpm install
pnpm tauri dev      # run it
pnpm tauri build    # make the installer, in src-tauri/target/release/bundle
```

The app is TypeScript with no framework (`src/`, CodeMirror for the editor) and a small Rust side for files, the `claude` command, git and handwriting recognition (`src-tauri/src/`). `ml/` trains the handwriting model, and `site/` is the website.

## License

[MIT](LICENSE). The word lists the handwriting reader uses come from [Tatoeba](https://tatoeba.org) sentences ([CC BY 2.0 FR](https://creativecommons.org/licenses/by/2.0/fr/)). Its model learned from fonts and from four public collections of handwriting: [DIDI](https://github.com/google-research/google-research/tree/master/didi_dataset) by Google, [UJI Pen Characters](https://archive.ics.uci.edu/dataset/177) and [Pen-Based Digits](https://archive.ics.uci.edu/dataset/81) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), and [HWRT](https://zenodo.org/records/50022) ([ODbL](https://opendatacommons.org/licenses/odbl/1-0/)). See [CREDITS.txt](src-tauri/resources/CREDITS.txt).
