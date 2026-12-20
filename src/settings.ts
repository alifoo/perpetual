import { getCurrentWindow } from "@tauri-apps/api/window";

export type Theme = "system" | "light" | "dark";

export type Settings = {
  theme: Theme;
  alwaysEdit: boolean;
  sidebarOpen: boolean;
  root: string | null;
};

const KEY = "folha.settings";
const DEFAULTS: Settings = { theme: "system", alwaysEdit: false, sidebarOpen: false, root: null };

export const settings: Settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };

export function saveSettings() {
  localStorage.setItem(KEY, JSON.stringify(settings));
}

export function applyTheme() {
  const html = document.documentElement;
  if (settings.theme === "system") html.removeAttribute("data-theme");
  else html.dataset.theme = settings.theme;
  // Barra de título da janela acompanha o tema escolhido.
  getCurrentWindow().setTheme(settings.theme === "system" ? null : settings.theme);
}

export function setupSettingsDialog() {
  const dialog = document.getElementById("settings") as HTMLDialogElement;
  const theme = document.getElementById("theme") as HTMLDivElement;
  const alwaysEdit = document.getElementById("always-edit") as HTMLInputElement;

  const sync = () => {
    for (const b of theme.querySelectorAll("button")) {
      b.classList.toggle("on", b.dataset.value === settings.theme);
    }
    alwaysEdit.checked = settings.alwaysEdit;
  };

  theme.addEventListener("click", (e) => {
    const value = (e.target as HTMLElement).closest("button")?.dataset.value as Theme | undefined;
    if (!value) return;
    settings.theme = value;
    saveSettings();
    applyTheme();
    sync();
  });

  alwaysEdit.addEventListener("change", () => {
    settings.alwaysEdit = alwaysEdit.checked;
    saveSettings();
  });

  document.getElementById("open-settings")!.addEventListener("click", () => {
    sync();
    dialog.showModal();
    // Foco na caixa, não no primeiro botão, para não acender o anel de foco ao abrir.
    dialog.focus();
  });
  document.getElementById("close-settings")!.addEventListener("click", () => dialog.close());
  // Clique fora da caixa fecha.
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) dialog.close();
  });
}
