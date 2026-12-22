export const isMac = navigator.userAgent.includes("Mac");

const NAMES: Record<string, string> = { "⌘": "Ctrl+", "⇧": "Shift+", "⌥": "Alt+" };

/** Text with shortcuts written the way this system writes them: ⌘⇧O is Ctrl+Shift+O outside the Mac. */
export function keys(text: string): string {
  return isMac ? text : text.replace(/[⌘⇧⌥]/g, (k) => NAMES[k]);
}
