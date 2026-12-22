import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isIos, isMobile, keys } from "./keys";
import { resizableDialog } from "./resize";
import type { SyncInfo } from "./sync";

export type Theme = "system" | "light" | "dark";
export type AiProvider = "off" | "claude" | "local";

export type AiSettings = {
  provider: AiProvider;
  /** Claude model for the quick passes that run on every save (concepts, links). */
  claudeFast: string;
  /** Claude model for what must be right: the ecosystem map and "Review with AI". */
  claudeStrong: string;
  /** Path to the `claude` binary; empty means the usual install places. */
  claudeCli: string;
  /** OpenAI-compatible server (llama.cpp's llama-server, Ollama, LM Studio). */
  localUrl: string;
  localModel: string;
  /** Learn from a note by itself after it is saved. */
  auto: boolean;
};

export type Settings = {
  theme: Theme;
  /** How a note opens: reading or editing. */
  defaultMode: "read" | "edit";
  fontSize: number;
  leftOpen: boolean;
  leftWidth: number;
  root: string | null;
  /** The ecosystem map window next to the note (the belt turns it on and off). */
  showMap: boolean;
  /** How the note's windows are laid out: floating over the sheet, or stacked in a column beside it. */
  layout: "free" | "stack";
  /** The learning features: the ecosystem map, concepts, link ideas and reviews. All of them use the AI. */
  learning: boolean;
  ai: AiSettings;
  sync: SyncSettings;
  /** New versions are downloaded and installed by themselves. */
  updates: boolean;
};

export type SyncSettings = {
  enabled: boolean;
  /** A git remote: a GitHub repository URL, or any other. */
  remote: string;
  /** Minutes between automatic syncs; 0 syncs only on demand. */
  intervalMin: number;
};
const SYNC_DEFAULTS: SyncSettings = { enabled: false, remote: "", intervalMin: 5 };

const KEY = "perpetual.settings";
const AI_DEFAULTS: AiSettings = {
  provider: "claude",
  claudeFast: "haiku",
  claudeStrong: "sonnet",
  claudeCli: "",
  localUrl: "http://127.0.0.1:8080/v1",
  localModel: "",
  auto: true,
};
const DEFAULTS: Settings = {
  theme: "system",
  defaultMode: "edit",
  fontSize: 16,
  leftOpen: true,
  leftWidth: 280,
  root: null,
  showMap: true,
  layout: "free",
  learning: false,
  ai: AI_DEFAULTS,
  sync: SYNC_DEFAULTS,
  updates: true,
};

const stored = JSON.parse(localStorage.getItem(KEY) ?? "{}");
if (typeof stored.alwaysEdit === "boolean" && !stored.defaultMode) stored.defaultMode = stored.alwaysEdit ? "edit" : "read";
export const settings: Settings = { ...DEFAULTS, ...stored, ai: { ...AI_DEFAULTS, ...(stored.ai ?? {}) }, sync: { ...SYNC_DEFAULTS, ...(stored.sync ?? {}) } };

export function saveSettings() {
  localStorage.setItem(KEY, JSON.stringify(settings));
}

export function applyAppearance() {
  const html = document.documentElement;
  const dark = settings.theme === "dark" || (settings.theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  html.classList.toggle("theme-dark", dark);
  html.classList.toggle("theme-light", !dark);
  html.style.setProperty("--font-text-size", `${settings.fontSize}px`);
  if (!isMobile) void getCurrentWindow().setTheme(settings.theme === "system" ? null : settings.theme);
}
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => settings.theme === "system" && applyAppearance());

const SHORTCUTS: [string, string][] = [
  ["⌘⇧H", "Write by hand: beside the note, in its place, or not at all"],
  ["⌘O", "Quick open"],
  ["⌘N", "New note"],
  ["⌘T", "New tab"],
  ["⌘W", "Close tab"],
  ["⌘E", "Switch between reading and editing"],
  ["⌘S", "Save now (the app also saves by itself)"],
  ["⌘G", "Open the graph"],
  ["⌘⇧F", "Search all notes"],
  ["⌘⇧O", "Open a folder as a vault"],
  ["⌘⌥←  ⌘⌥→", "Back and forward"],
  ["⌃Tab", "Next tab"],
  ["⌘,", "Settings"],
];
const LEARNING_SHORTCUTS: [string, string][] = [
  ["⌘⇧M", "Show or hide the ecosystem map"],
  ["⌘⇧L", "Stack the note's windows, or let them float"],
  ["⌘⇧R", "Review the note with AI"],
];

const CLAUDE_MODELS: [string, string][] = [
  ["haiku", "Haiku (fast)"],
  ["sonnet", "Sonnet"],
  ["opus", "Opus (best)"],
];

export type SettingsActions = {
  /** Sends a tiny prompt through the chosen provider and says how it went. */
  testAi: () => Promise<string>;
  /** Queues every note that changed since it was last read; returns how many. */
  learnVault: () => number;
  syncNow: () => Promise<string>;
  syncInfo: () => Promise<SyncInfo | null>;
  createGithubRepo: () => Promise<string>;
  /** Looks for a newer version now and says what it found. */
  checkForUpdate: () => Promise<string>;
  updatesChanged: () => void;
};

export type Section = "editor" | "appearance" | "ai" | "sync" | "shortcuts" | "about";

export function openSettings(onChange: () => void, actions: SettingsActions, start: Section = "editor") {
  const bg = document.createElement("div");
  bg.className = "modal-container";
  bg.innerHTML = `<div class="modal-bg"></div>
    <div class="modal mod-settings">
      <div class="modal-close-button" aria-label="Close"></div>
      <div class="vertical-tabs-container">
        <div class="vertical-tab-header">
          <div class="vertical-tab-header-group-title">Options</div>
          <div class="vertical-tab-nav-item" data-s="editor">Editor</div>
          <div class="vertical-tab-nav-item" data-s="appearance">Appearance</div>
          <div class="vertical-tab-nav-item" data-s="ai">Learning</div>
          <div class="vertical-tab-nav-item" data-s="sync">Sync</div>
          <div class="vertical-tab-nav-item" data-s="shortcuts">Shortcuts</div>
          <div class="vertical-tab-nav-item" data-s="about">About</div>
        </div>
        <div class="vertical-tab-content"></div>
      </div>
    </div>`;
  // These need a program a tablet can't run: git, and a model on the same computer.
  if (isMobile) for (const s of ["ai", "sync"]) bg.querySelector(`[data-s="${s}"]`)?.remove();
  const content = bg.querySelector(".vertical-tab-content") as HTMLElement;
  resizableDialog(bg.querySelector(".modal") as HTMLElement, "settings", { w: 560, h: 360 });
  const close = () => {
    bg.remove();
    document.removeEventListener("keydown", onKey, true);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
    }
  };
  document.addEventListener("keydown", onKey, true);
  (bg.querySelector(".modal-bg") as HTMLElement).onclick = close;
  (bg.querySelector(".modal-close-button") as HTMLElement).onclick = close;

  const item = (name: string, desc: string, control: HTMLElement) => {
    const row = document.createElement("div");
    row.className = "setting-item";
    row.innerHTML = '<div class="setting-item-info"><div class="setting-item-name"></div><div class="setting-item-description"></div></div><div class="setting-item-control"></div>';
    (row.querySelector(".setting-item-name") as HTMLElement).textContent = name;
    (row.querySelector(".setting-item-description") as HTMLElement).textContent = desc;
    row.querySelector(".setting-item-control")?.append(control);
    return row;
  };
  const changed = () => {
    saveSettings();
    onChange();
  };
  const dropdown = (options: [string, string][], value: string, set: (v: string) => void) => {
    const s = document.createElement("select");
    s.className = "dropdown";
    for (const [v, label] of options) s.append(new Option(label, v, false, v === value));
    s.onchange = () => {
      set(s.value);
      changed();
    };
    return s;
  };
  const text = (value: string, placeholder: string, set: (v: string) => void) => {
    const i = document.createElement("input");
    i.type = "text";
    i.className = "setting-text";
    i.spellcheck = false;
    i.value = value;
    i.placeholder = placeholder;
    i.onchange = () => {
      set(i.value.trim());
      changed();
    };
    i.addEventListener("keydown", (e) => e.stopPropagation());
    return i;
  };
  const toggle = (value: boolean, set: (v: boolean) => void) => {
    const i = document.createElement("input");
    i.type = "checkbox";
    i.className = "toggle";
    i.checked = value;
    i.onchange = () => {
      set(i.checked);
      changed();
    };
    return i;
  };
  const inline = (label: string, run: (b: HTMLButtonElement, out: HTMLElement) => void) => {
    const wrap = document.createElement("div");
    wrap.className = "setting-inline";
    const out = document.createElement("span");
    out.className = "setting-test-result";
    const b = document.createElement("button");
    b.textContent = label;
    b.onclick = () => run(b, out);
    wrap.append(out, b);
    return wrap;
  };

  function show(section: Section) {
    for (const el of bg.querySelectorAll<HTMLElement>(".vertical-tab-nav-item")) el.classList.toggle("is-active", el.dataset.s === section);
    // On a phone the sections are a row that slides: the open one is never cut.
    bg.querySelector(".vertical-tab-nav-item.is-active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    const title = document.createElement("h2");
    content.replaceChildren(title);
    if (section === "editor") {
      title.textContent = "Editor";
      content.append(
        item(
          "Default mode",
          "How a note opens in a new tab.",
          dropdown(
            [
              ["edit", "Editing"],
              ["read", "Reading"],
            ],
            settings.defaultMode,
            (v) => (settings.defaultMode = v as Settings["defaultMode"]),
          ),
        ),
      );
      if (settings.learning) content.append(
        item(
          "Window layout",
          keys("Free: the windows float over the note. Auto stack: they stack in a column beside it (⌘⇧L)."),
          dropdown(
            [
              ["free", "Free"],
              ["stack", "Auto stack"],
            ],
            settings.layout,
            (v) => (settings.layout = v as Settings["layout"]),
          ),
        ),
      );
    } else if (section === "appearance") {
      title.textContent = "Appearance";
      content.append(
        item(
          "Color scheme",
          "Light, dark or the system's.",
          dropdown(
            [
              ["system", "Same as the system"],
              ["light", "Light"],
              ["dark", "Dark"],
            ],
            settings.theme,
            (v) => {
              settings.theme = v as Theme;
              applyAppearance();
            },
          ),
        ),
      );
      const slider = document.createElement("div");
      slider.className = "slider-wrap";
      slider.innerHTML = '<input type="range" class="slider" min="12" max="24" step="1"><span class="slider-value"></span>';
      const range = slider.querySelector("input") as HTMLInputElement;
      const val = slider.querySelector(".slider-value") as HTMLElement;
      range.value = String(settings.fontSize);
      val.textContent = `${settings.fontSize}`;
      range.oninput = () => {
        settings.fontSize = Number(range.value);
        val.textContent = range.value;
        saveSettings();
        applyAppearance();
      };
      content.append(item("Font size", "For the text of notes, when reading and editing.", slider));
    } else if (section === "ai") {
      title.textContent = "Learning";
      const ai = settings.ai;
      content.append(
        item(
          "Learning features",
          "A map of what you know in each field, ideas for links between notes, and reviews. For this, an AI you choose reads your notes.",
          toggle(settings.learning, (v) => {
            settings.learning = v;
            if (v && ai.provider === "off") ai.provider = "claude";
            queueMicrotask(() => show("ai"));
          }),
        ),
      );
      if (!settings.learning) return;
      content.append(
        item(
          "Provider",
          "Claude Code runs the claude command installed on this computer. A local model runs on an OpenAI-compatible server, such as llama-server or Ollama.",
          dropdown(
            [
              ["claude", "Claude Code (this computer)"],
              ["local", "Local model"],
            ],
            ai.provider,
            (v) => {
              ai.provider = v as AiProvider;
              queueMicrotask(() => show("ai"));
            },
          ),
        ),
      );
      if (ai.provider === "claude") {
        content.append(
          item("Model for every save", "Finds the concepts and links of a note.", dropdown(CLAUDE_MODELS, ai.claudeFast, (v) => (ai.claudeFast = v))),
          item("Model for maps and reviews", "Builds the ecosystem map and reviews a note.", dropdown(CLAUDE_MODELS, ai.claudeStrong, (v) => (ai.claudeStrong = v))),
          item("Path to claude", "Leave empty to find it by itself.", text(ai.claudeCli, "~/.local/bin/claude", (v) => (ai.claudeCli = v))),
        );
      } else if (ai.provider === "local") {
        content.append(
          item("Server", "The address that ends in /v1.", text(ai.localUrl, "http://127.0.0.1:8080/v1", (v) => (ai.localUrl = v))),
          item("Model", "Leave empty for the server's default.", text(ai.localModel, "qwen3-4b", (v) => (ai.localModel = v))),
        );
      }
      if (ai.provider !== "off") {
        content.append(
          item(
            "Connection",
            "",
            inline("Test", (b, out) => {
              b.disabled = true;
              out.textContent = "Testing...";
              void actions.testAi().then((msg) => {
                out.textContent = msg;
                b.disabled = false;
              });
            }),
          ),
          item("Learn while writing", "Reads a note after you save it and updates its ecosystem.", toggle(ai.auto, (v) => (ai.auto = v))),
          item(
            "Learn the whole vault",
            "Reads every note that changed since it was last read, one at a time, in the background.",
            inline("Learn all", (b, out) => {
              const n = actions.learnVault();
              b.disabled = true;
              out.textContent = n ? `${n} ${n === 1 ? "note" : "notes"} queued.` : "Every note is up to date.";
            }),
          ),
        );
      }
    } else if (section === "sync") {
      title.textContent = "Sync";
      const sync = settings.sync;
      const note = document.createElement("p");
      note.className = "setting-item-description sync-note";
      note.textContent = "Your vault becomes a git repository and a private GitHub repository keeps your computers in step. When the same note changes on two computers, yours stays and the other version is saved next to it.";
      content.append(note);
      const status = document.createElement("p");
      status.className = "setting-item-description";
      void actions.syncInfo().then((info) => {
        if (!info) status.textContent = "Open a vault first.";
        else if (!info.git) status.textContent = "Git is not installed. On a Mac, run xcode-select --install.";
        else if (info.repo) status.textContent = `This vault is a git repository${info.branch ? ` on ${info.branch}` : ""}${info.pending ? `, with ${info.pending} unsynced ${info.pending === 1 ? "change" : "changes"}` : ""}.`;
        else status.textContent = "This vault is not a git repository yet. The first sync makes it one.";
        if (info?.gh && !sync.remote) {
          content.append(
            item(
              "New private repository",
              "Creates one on your GitHub account with the gh command, and uses it.",
              inline("Create", (b, out) => {
                b.disabled = true;
                out.textContent = "Creating...";
                void actions.createGithubRepo().then(
                  (url) => {
                    sync.remote = url;
                    sync.enabled = true;
                    changed();
                    show("sync");
                  },
                  (e) => {
                    out.textContent = String(e);
                    b.disabled = false;
                  },
                );
              }),
            ),
          );
        }
      });
      content.append(
        status,
        item("Sync", "Keep this vault in step with the repository.", toggle(sync.enabled, (v) => (sync.enabled = v))),
        item(
          "Repository",
          "A GitHub repository (https or ssh), or any git remote. Git uses the sign-in you already have: gh, the keychain or an SSH key.",
          text(sync.remote, "https://github.com/you/notes.git", (v) => (sync.remote = v)),
        ),
        item(
          "Sync every",
          "Also when the app opens.",
          dropdown(
            [
              ["5", "5 minutes"],
              ["15", "15 minutes"],
              ["60", "Hour"],
              ["0", "Only when I ask"],
            ],
            String(sync.intervalMin),
            (v) => (sync.intervalMin = Number(v)),
          ),
        ),
        item(
          "Sync now",
          "",
          inline("Sync now", (b, out) => {
            b.disabled = true;
            out.textContent = "Syncing...";
            void actions.syncNow().then((msg) => {
              out.textContent = msg;
              b.disabled = false;
            });
          }),
        ),
      );
    } else if (section === "shortcuts") {
      title.textContent = "Shortcuts";
      for (const [mac, what] of settings.learning ? [...SHORTCUTS, ...LEARNING_SHORTCUTS] : SHORTCUTS) {
        const key = keys(mac);
        const k = document.createElement("kbd");
        k.textContent = key;
        content.append(item(what, "", k));
      }
    } else {
      title.textContent = "About";
      const p = document.createElement("p");
      p.className = "setting-item-description";
      p.textContent = "Perpetual. A notebook for a lifetime of learning. Opens notes, canvases, bases, images, audio, video and PDF.";
      void getVersion().then((v) => (p.textContent = `Perpetual ${v}. A notebook for a lifetime of learning. Opens notes, canvases, bases, images, audio, video and PDF.`));
      content.append(p);
      // On an iPhone the App Store updates the app.
      if (isIos) return;
      content.append(
        item("Update automatically", `A new version is downloaded in the background and goes in when you ${isMobile ? "leave the app. Android asks you to allow it once" : "quit"}.`, toggle(settings.updates, (v) => {
          settings.updates = v;
          actions.updatesChanged();
        })),
        item(
          "Check for updates",
          "",
          inline("Check now", (b, out) => {
            b.disabled = true;
            out.textContent = "Checking...";
            void actions.checkForUpdate().then((msg) => {
              out.textContent = msg;
              b.disabled = false;
            });
          }),
        ),
      );
    }
  }

  for (const el of bg.querySelectorAll<HTMLElement>(".vertical-tab-nav-item")) el.onclick = () => show(el.dataset.s as Section);
  document.body.append(bg);
  show(start);
}
