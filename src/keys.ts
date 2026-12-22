export const isMac = navigator.userAgent.includes("Mac");

const NAMES: Record<string, string> = { "⌘": "Ctrl+", "⇧": "Shift+", "⌥": "Alt+" };

/** Text with shortcuts written the way this system writes them: ⌘⇧O is Ctrl+Shift+O outside the Mac. */
export function keys(text: string): string {
  return isMac ? text : text.replace(/[⌘⇧⌥]/g, (k) => NAMES[k]);
}

/** A tablet or a phone: no folders to choose, no windows to drag, and fingers instead of a mouse. */
export const isMobile = /Android|iPhone|iPad/.test(navigator.userAgent);
