import { invoke } from "@tauri-apps/api/core";
import { isIos, isMobile } from "./keys";
import { settings } from "./settings";

// The app updates itself (update.rs): a newer version is downloaded while the person works and goes
// in when the app quits. The status bar only offers to restart sooner. On a tablet it goes in when
// the person leaves the app, once they have let Android install its updates. On an iPhone only the
// App Store updates apps, so there is nothing here for it.

export type Ready = { version: string; on_quit: boolean; allowed: boolean };

export const updateState = { ready: null as Ready | null, checking: false };
const listeners = new Set<() => void>();
export const onUpdateChange = (fn: () => void) => listeners.add(fn);

const FIRST = 5_000;
const EVERY = 6 * 60 * 60_000;

/** Looks for a newer version and downloads it; returns a line for the person. */
export async function checkForUpdate(asked = true): Promise<string> {
  if (updateState.checking) return "Already checking.";
  updateState.checking = true;
  try {
    updateState.ready = await invoke<Ready | null>("update_check", { asked });
    listeners.forEach((fn) => fn());
    const r = updateState.ready;
    if (!r) return "You have the latest version.";
    if (!r.on_quit) return `Perpetual ${r.version} is ready to install.`;
    return `Perpetual ${r.version} is ready. It goes in when you ${isMobile ? "leave the app" : "quit"}.`;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  } finally {
    updateState.checking = false;
  }
}

/** Updates were turned off: a version already downloaded stays out. */
export async function forgetUpdate() {
  await invoke("update_forget");
  updateState.ready = null;
  listeners.forEach((fn) => fn());
}

/** Puts the downloaded version in place and reopens the app. */
export const restartToUpdate = () => invoke("update_restart");

export function startUpdates() {
  if (isIos) return;
  const tick = () => {
    if (settings.updates) void checkForUpdate(false);
  };
  setTimeout(tick, FIRST);
  setInterval(tick, EVERY);
}
