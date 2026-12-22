// What the app writes to disk a moment after it changes, and can write at once before it closes.

const all = new Set<() => Promise<unknown>>();

/** A save that waits `ms` after the last change. */
export function lateSave(ms: number, save: () => Promise<unknown>) {
  let timer = 0;
  let waiting = false;
  const now = async () => {
    if (!waiting) return;
    clearTimeout(timer);
    waiting = false;
    await save().catch(() => {});
  };
  all.add(now);
  return {
    soon() {
      clearTimeout(timer);
      waiting = true;
      timer = window.setTimeout(() => void now(), ms);
    },
    now,
  };
}

/** Adds something `saveAll` waits for; returns how to take it out. */
export function onSaveAll(save: () => Promise<unknown>): () => void {
  all.add(save);
  return () => all.delete(save);
}

export const saveAll = () => Promise.all([...all].map((save) => save().catch(() => {})));
