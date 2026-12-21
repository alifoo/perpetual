import { invoke } from "@tauri-apps/api/core";
import { settings } from "./settings";

// Sync through git (sync.rs): every few minutes, at launch and on "Sync now", the vault commits
// what changed, merges what changed elsewhere and pushes. Off until a repository is set.

export type SyncInfo = { git: boolean; repo: boolean; remote: string | null; branch: string | null; pending: number; gh: boolean };
type SyncResult = { received: number; committed: boolean; pushed: boolean; conflicts: string[] };

export const syncState = { busy: false, last: 0, error: null as string | null, conflicts: [] as string[] };
const listeners = new Set<() => void>();
export const onSyncChange = (fn: () => void) => listeners.add(fn);
const emit = () => listeners.forEach((fn) => fn());

export const syncOn = () => settings.sync.enabled && !!settings.sync.remote;

export const syncInfo = (root: string) => invoke<SyncInfo>("sync_info", { root });
export const createGithubRepo = (name: string) => invoke<string>("sync_create_github", { name });

const pad = (n: number) => String(n).padStart(2, "0");
function stamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}`;
}

type Hooks = { root: () => string | null; before: () => Promise<void>; after: (changed: boolean) => Promise<void> };
let hooks: Hooks | null = null;

/** One sync now; returns a line for the person. */
export async function syncNow(): Promise<string> {
  const root = hooks?.root();
  if (!hooks || !root) return "Open a vault first.";
  if (!settings.sync.remote) return "Set a repository first.";
  if (syncState.busy) return "Already syncing.";
  syncState.busy = true;
  emit();
  try {
    await hooks.before();
    const r = await invoke<SyncResult>("sync_now", {
      root,
      remote: settings.sync.remote,
      message: `Perpetual sync ${stamp()}`,
      stamp: stamp(),
    });
    syncState.last = Date.now();
    syncState.error = null;
    syncState.conflicts = r.conflicts;
    await hooks.after(r.received > 0 || r.conflicts.length > 0);
    const parts = [r.committed ? "sent your changes" : "", r.received ? `received ${r.received} ${r.received === 1 ? "file" : "files"}` : ""].filter(Boolean);
    const conflicts = r.conflicts.length ? ` ${r.conflicts.length} conflict ${r.conflicts.length === 1 ? "copy" : "copies"} saved next to the notes.` : "";
    return `${parts.length ? `Synced: ${parts.join(", ")}.` : "Up to date."}${conflicts}`;
  } catch (e) {
    syncState.error = e instanceof Error ? e.message : String(e);
    return syncState.error;
  } finally {
    syncState.busy = false;
    emit();
  }
}

/** Starts the timer: at launch, then every `intervalMin` minutes while sync is on. */
export function startSync(h: Hooks) {
  hooks = h;
  const tick = () => {
    if (!syncOn() || syncState.busy || !settings.sync.intervalMin) return;
    if (Date.now() - syncState.last >= settings.sync.intervalMin * 60_000) void syncNow();
  };
  setTimeout(tick, 3000);
  setInterval(tick, 30_000);
}
