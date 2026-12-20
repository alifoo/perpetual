import { getCurrentWindow } from "@tauri-apps/api/window";

export type Theme = "system" | "light" | "dark";

export type Settings = {
  theme: Theme;
  /** Modo com que as notas abrem: leitura ou edição. */
  defaultMode: "read" | "edit";
  fontSize: number;
  leftOpen: boolean;
  rightOpen: boolean;
  leftWidth: number;
  root: string | null;
};

const KEY = "folha.settings";
const DEFAULTS: Settings = {
  theme: "system",
  defaultMode: "edit",
  fontSize: 16,
  leftOpen: true,
  rightOpen: false,
  leftWidth: 300,
  root: null,
};

const stored = JSON.parse(localStorage.getItem(KEY) ?? "{}");
// Configuração antiga: "abrir já no modo de edição".
if (typeof stored.alwaysEdit === "boolean" && !stored.defaultMode) stored.defaultMode = stored.alwaysEdit ? "edit" : "read";
export const settings: Settings = { ...DEFAULTS, ...stored };

export function saveSettings() {
  localStorage.setItem(KEY, JSON.stringify(settings));
}

export function applyAppearance() {
  const html = document.documentElement;
  const dark = settings.theme === "dark" || (settings.theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  html.classList.toggle("theme-dark", dark);
  html.classList.toggle("theme-light", !dark);
  html.style.setProperty("--font-text-size", `${settings.fontSize}px`);
  getCurrentWindow().setTheme(settings.theme === "system" ? null : settings.theme);
}
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => settings.theme === "system" && applyAppearance());

const SHORTCUTS: [string, string][] = [
  ["⌘O", "Busca rápida (abrir arquivo)"],
  ["⌘N", "Nova nota"],
  ["⌘T", "Nova aba"],
  ["⌘W", "Fechar aba"],
  ["⌘E", "Alternar leitura e edição"],
  ["⌘S", "Salvar agora (o app já salva sozinho)"],
  ["⌘G", "Abrir o grafo"],
  ["⌘⇧F", "Buscar em todas as notas"],
  ["⌘⇧O", "Abrir pasta como cofre"],
  ["⌘⌥←  ⌘⌥→", "Voltar e avançar"],
  ["⌃Tab", "Próxima aba"],
  ["⌘,", "Configurações"],
];

type Section = "editor" | "aparencia" | "atalhos" | "sobre";

export function openSettings(onChange: () => void, start: Section = "editor") {
  const bg = document.createElement("div");
  bg.className = "modal-container";
  bg.innerHTML = `<div class="modal-bg"></div>
    <div class="modal mod-settings">
      <div class="modal-close-button" aria-label="Fechar"></div>
      <div class="vertical-tabs-container">
        <div class="vertical-tab-header">
          <div class="vertical-tab-header-group-title">Opções</div>
          <div class="vertical-tab-nav-item" data-s="editor">Editor</div>
          <div class="vertical-tab-nav-item" data-s="aparencia">Aparência</div>
          <div class="vertical-tab-nav-item" data-s="atalhos">Atalhos</div>
          <div class="vertical-tab-nav-item" data-s="sobre">Sobre</div>
        </div>
        <div class="vertical-tab-content"></div>
      </div>
    </div>`;
  const content = bg.querySelector(".vertical-tab-content") as HTMLElement;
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
  const dropdown = (options: [string, string][], value: string, set: (v: string) => void) => {
    const s = document.createElement("select");
    s.className = "dropdown";
    for (const [v, label] of options) s.append(new Option(label, v, false, v === value));
    s.onchange = () => {
      set(s.value);
      saveSettings();
      onChange();
    };
    return s;
  };

  function show(section: Section) {
    for (const el of bg.querySelectorAll<HTMLElement>(".vertical-tab-nav-item")) el.classList.toggle("is-active", el.dataset.s === section);
    const title = document.createElement("h2");
    content.replaceChildren(title);
    if (section === "editor") {
      title.textContent = "Editor";
      content.append(
        item(
          "Modo padrão das notas",
          "Como uma nota abre numa aba nova.",
          dropdown(
            [
              ["edit", "Edição"],
              ["read", "Leitura"],
            ],
            settings.defaultMode,
            (v) => (settings.defaultMode = v as Settings["defaultMode"]),
          ),
        ),
      );
    } else if (section === "aparencia") {
      title.textContent = "Aparência";
      content.append(
        item(
          "Esquema de cores",
          "Claro, escuro ou o do sistema.",
          dropdown(
            [
              ["system", "Igual ao sistema"],
              ["light", "Claro"],
              ["dark", "Escuro"],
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
      content.append(item("Tamanho da fonte", "Do texto das notas, na leitura e na edição.", slider));
    } else if (section === "atalhos") {
      title.textContent = "Atalhos";
      for (const [key, what] of SHORTCUTS) {
        const k = document.createElement("kbd");
        k.textContent = key;
        content.append(item(what, "", k));
      }
    } else {
      title.textContent = "Sobre";
      const p = document.createElement("p");
      p.className = "setting-item-description";
      p.textContent = "folha 0.1.0. Lê e edita cofres do Obsidian: notas, canvas, bases, imagens, áudio, vídeo e PDF.";
      content.append(p);
    }
  }

  for (const el of bg.querySelectorAll<HTMLElement>(".vertical-tab-nav-item")) el.onclick = () => show(el.dataset.s as Section);
  document.body.append(bg);
  show(start);
}
