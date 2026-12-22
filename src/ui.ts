/** Small UI pieces: context menu and a text prompt in a modal. */

export type MenuItem = { label: string; run: () => void; danger?: boolean } | "separator";

let openMenu: HTMLElement | null = null;

/** Closes the menu; says whether one was open. */
export function closeMenu(): boolean {
  const was = !!openMenu;
  openMenu?.remove();
  openMenu = null;
  return was;
}

export function showMenu(x: number, y: number, items: MenuItem[]) {
  closeMenu();
  const menu = document.createElement("div");
  menu.className = "menu";
  for (const item of items) {
    if (item === "separator") {
      menu.append(Object.assign(document.createElement("div"), { className: "menu-separator" }));
      continue;
    }
    const b = document.createElement("div");
    b.className = `menu-item${item.danger ? " is-warning" : ""}`;
    b.textContent = item.label;
    b.onclick = () => {
      closeMenu();
      item.run();
    };
    menu.append(b);
  }
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, window.innerWidth - r.width - 8)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - r.height - 8)}px`;
  openMenu = menu;
  setTimeout(() => {
    document.addEventListener("pointerdown", (e) => !menu.contains(e.target as Node) && closeMenu(), { once: true });
  });
}

window.addEventListener("keydown", (e) => e.key === "Escape" && closeMenu());

/** Modal with a text field; returns the text, or null if cancelled. */
export function promptText(title: string, initial = "", placeholder = ""): Promise<string | null> {
  return new Promise((resolve) => {
    const bg = document.createElement("div");
    bg.className = "modal-container";
    bg.innerHTML = `<div class="modal-bg"></div><div class="modal modal-prompt"><div class="modal-title"></div><input class="prompt-field" type="text"><div class="modal-button-container"><button class="mod-cancel">Cancel</button><button class="mod-cta">OK</button></div></div>`;
    const input = bg.querySelector("input") as HTMLInputElement;
    (bg.querySelector(".modal-title") as HTMLElement).textContent = title;
    input.value = initial;
    input.placeholder = placeholder;
    const done = (v: string | null) => {
      bg.remove();
      resolve(v);
    };
    (bg.querySelector(".mod-cancel") as HTMLElement).onclick = () => done(null);
    (bg.querySelector(".mod-cta") as HTMLElement).onclick = () => done(input.value.trim() || null);
    (bg.querySelector(".modal-bg") as HTMLElement).onclick = () => done(null);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") done(input.value.trim() || null);
      if (e.key === "Escape") done(null);
      e.stopPropagation();
    });
    document.body.append(bg);
    input.focus();
    input.select();
  });
}
