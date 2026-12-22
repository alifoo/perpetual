# Installing Perpetual

## macOS

1. Download the file for your Mac: [Apple silicon](https://github.com/alifoo/perpetual/releases/download/v0.2.1/Perpetual_0.2.1_aarch64.dmg) (M1 or later) or [Intel](https://github.com/alifoo/perpetual/releases/download/v0.2.1/Perpetual_0.2.1_x64.dmg). The Apple menu, About This Mac, says which one you have.
2. Open the file and drag Perpetual to Applications.
3. The app isn't signed by Apple yet, so the first time you open it macOS says it can't check it for malicious software. Click Done, then open System Settings, Privacy & Security, scroll down to the message about Perpetual and click Open Anyway.

   Or, in Terminal:

   ```sh
   xattr -dr com.apple.quarantine /Applications/Perpetual.app
   ```

4. Open Perpetual and choose a folder of notes. Any folder of Markdown files works as it is.

## Windows

1. Download [the installer](https://github.com/alifoo/perpetual/releases/download/v0.2.1/Perpetual_0.2.1_x64-setup.exe) (Windows 10 or 11, 64-bit) and open it.
2. The app isn't signed yet, so Windows may show "Windows protected your PC". Click More info, then Run anyway.
3. Open Perpetual from the Start menu and choose a folder of notes.

## Linux

On Ubuntu 22.04, Debian 12 or later, download [the .deb](https://github.com/alifoo/perpetual/releases/download/v0.2.1/Perpetual_0.2.1_amd64.deb) and install it:

```sh
sudo apt install ./Perpetual_0.2.1_amd64.deb
```

On other systems, download [the AppImage](https://github.com/alifoo/perpetual/releases/download/v0.2.1/Perpetual_0.2.1_amd64.AppImage), make it executable and run it. It needs FUSE 2 (`libfuse2` on most distributions).

```sh
chmod +x Perpetual_0.2.1_amd64.AppImage
./Perpetual_0.2.1_amd64.AppImage
```

## Android tablet

1. On the tablet, download [the app](https://github.com/alifoo/perpetual/releases/download/v0.2.1/Perpetual_0.2.1_android.apk) and open the file.
2. Android asks before it installs an app from outside the Play Store. Open the settings it offers, allow your browser and go back.
3. Open Perpetual, tap New note and write. Until the app sees a pen, your finger writes and two fingers scroll. After that the pen writes and a finger scrolls. The hand in the page's bar changes this.

It needs a 64-bit tablet. It was tested on emulated tablets with Android 14 and 16. This first version has no sync and no learning features. Uninstalling the app deletes its notes, unless you choose to keep its data when Android asks.

## Updating

From 0.2.1 on, Perpetual updates itself. It looks for a new version when it opens and every six hours, downloads it in the background and installs it when you quit. "Restart to update" at the bottom of the window installs it right away. The `.deb` waits for that click, because the system asks for your password.

Turn this off in Settings, About. The same place has a button to check now.

On a tablet, tap "Update to" at the bottom the first time. Android asks once if Perpetual may install its updates. After that, on Android 12 or later, a new version goes in by itself when you leave the app. It downloads by itself only on Wi-Fi.

From 0.2.0 or 0.1.0, install the new version over the old one once. Your notes and settings stay.

## From source

```sh
git clone https://github.com/alifoo/perpetual.git
cd perpetual
pnpm install
pnpm tauri build
```

The installer ends up in `src-tauri/target/release/bundle`. You need Node.js 20+, pnpm, Rust and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system.

## Learning features

The ecosystem map, link ideas and reviews are off until you turn them on in Settings, Learning. They use one of these:

- **Claude Code**: install it from [claude.com/claude-code](https://claude.com/claude-code) and sign in once in a terminal (`claude`). Perpetual runs the same command, so it uses your Claude plan.
- **A local model**: run any OpenAI-compatible server, for example `llama-server -m qwen3-4b-q4_k_m.gguf --port 8080`, and point Settings at `http://127.0.0.1:8080/v1`. Nothing leaves your computer.

## Sync

Settings, Sync. You need git (on a Mac, `xcode-select --install`) and a GitHub account. If the [GitHub CLI](https://cli.github.com) is installed and signed in (`gh auth login`), Perpetual can create the private repository for you; otherwise create an empty private repository on GitHub and paste its address. Do the same on each computer, pointing at the same repository.

## Uninstall

Delete the app on a Mac, or uninstall it in Settings, Apps on Windows and with `sudo apt remove perpetual` on Ubuntu and Debian. Your notes are untouched, except on a tablet, where they go with the app unless you keep its data. The app's data (settings and what the AI learned from your notes) stays in one folder, which you can delete too:

- macOS: `~/Library/Application Support/app.tryperpetual.desktop`
- Windows: `%APPDATA%\app.tryperpetual.desktop`
- Linux: `~/.local/share/app.tryperpetual.desktop`
