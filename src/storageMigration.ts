// Settings and layout were saved under "folha.*" before the app was called Perpetual. Imported first by
// main.ts, so the modules that read their keys at load time already find them under the new name.

const OLD = "folha.";
const NEW = "perpetual.";

for (const key of Object.keys(localStorage)) {
  if (!key.startsWith(OLD)) continue;
  const renamed = NEW + key.slice(OLD.length);
  const value = localStorage.getItem(key);
  if (localStorage.getItem(renamed) === null && value !== null) localStorage.setItem(renamed, value);
  localStorage.removeItem(key);
}
