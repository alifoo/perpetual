# Installing Perpetual

## macOS (Apple silicon)

1. Download `Perpetual_0.1.0_aarch64.dmg` from [tryperpetual.app](https://tryperpetual.app).
2. Open the file and drag Perpetual to Applications.
3. The app isn't signed by Apple yet, so the first time you open it macOS says it can't check it for malicious software. Click Done, then open System Settings, Privacy & Security, scroll down to the message about Perpetual and click Open Anyway.

   Or, in Terminal:

   ```sh
   xattr -dr com.apple.quarantine /Applications/Perpetual.app
   ```

4. Open Perpetual and choose a folder of notes. Any folder of Markdown files works as it is.

On an Intel Mac, build it from source for now (see below).

## Windows and Linux

There's no installer yet. Build from source:

```sh
git clone https://github.com/alifoo/perpetual.git
cd perpetual
pnpm install
pnpm tauri build
```

The installer ends up in `src-tauri/target/release/bundle`. You need Node.js 20+, pnpm, Rust and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system.

## AI

The AI features use one of these, chosen in Settings, AI:

- **Claude Code**: install it from [claude.com/claude-code](https://claude.com/claude-code) and sign in once in a terminal (`claude`). Perpetual runs the same command, so it uses your Claude plan.
- **A local model**: run any OpenAI-compatible server, for example `llama-server -m qwen3-4b-q4_k_m.gguf --port 8080`, and point Settings at `http://127.0.0.1:8080/v1`. Nothing leaves your computer.

## Sync

Settings, Sync. You need git (on a Mac, `xcode-select --install`) and a GitHub account. If the [GitHub CLI](https://cli.github.com) is installed and signed in (`gh auth login`), Perpetual can create the private repository for you; otherwise create an empty private repository on GitHub and paste its address. Do the same on each computer, pointing at the same repository.

## Uninstall

Delete the app. Its data (settings and what the AI learned from your notes) is in `~/Library/Application Support/app.tryperpetual.desktop` on macOS; delete that folder too. Your notes are untouched.
