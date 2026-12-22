import { invoke } from "@tauri-apps/api/core";
import { isMobile } from "./keys";
import { settings } from "./settings";

// The app updates itself (update.rs): a newer version is downloaded while the person works and goes
// in when the app quits. The status bar only offers to restart sooner.

export type Ready = { version: string; on_quit: boolean };

export const updateState = { ready: null as Ready | null, checking: false };
const listeners = new Set<() => void>();
export const onUpdateChange = (fn: () => void) => listeners.add(fn);

const FIRST = 5_000;
const EVERY = 6 * 60 * 60_000;

/** Looks for a newer version and downloads it; returns a line for the person. */
export async function checkForUpdate(): Promise<string> {
  if (updateState.checking) return "Already checking.";
  updateState.checking = true;
  try {
    updateState.ready = await invoke<Ready | null>("update_check");
    listeners.forEach((fn) => fn());
    const r = updateState.ready;
    if (!r) return "You have the latest version.";
    return r.on_quit ? `Perpetual ${r.version} is ready. It goes in when you quit.` : `Perpetual ${r.version} is ready to install.`;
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
  if (isMobile) return;
  const tick = () => {
    if (settings.updates) void checkForUpdate();
  };
  setTimeout(tick, FIRST);
  setInterval(tick, EVERY);
}
