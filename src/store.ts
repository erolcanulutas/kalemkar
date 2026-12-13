// Settings in localStorage, the image in IndexedDB (too big for localStorage).

import { withDefaults, withLayerDefaults, type Layer, type Settings } from "./core/settings";

const KEY = "kalemkar.settings";

export function loadSettings(): Settings {
  try {
    return withDefaults(JSON.parse(localStorage.getItem(KEY) ?? "null"));
  } catch {
    return withDefaults(null);
  }
}

export function saveSettings(s: Settings) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage full or blocked */ }
}

function db(): Promise<IDBDatabase> {
  return new Promise((ok, fail) => {
    const r = indexedDB.open("kalemkar", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("files");
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error);
  });
}

export async function saveImage(b: Blob | null) {
  try {
    const d = await db();
    const tx = d.transaction("files", "readwrite");
    if (b) tx.objectStore("files").put(b, "image");
    else tx.objectStore("files").delete("image");
  } catch { /* private mode etc. */ }
}

export async function loadImage(): Promise<Blob | null> {
  try {
    const d = await db();
    return await new Promise((ok) => {
      const r = d.transaction("files").objectStore("files").get("image");
      r.onsuccess = () => ok((r.result as Blob) ?? null);
      r.onerror = () => ok(null);
    });
  } catch {
    return null;
  }
}

// ---------- user presets: named layer stacks ----------

const PKEY = "kalemkar.presets";

export function loadPresets(): { name: string; layers: Layer[] }[] {
  try {
    const list = JSON.parse(localStorage.getItem(PKEY) ?? "[]");
    return Array.isArray(list) ? list.map((p: any) => ({ name: String(p.name), layers: (p.layers ?? []).map(withLayerDefaults) })) : [];
  } catch {
    return [];
  }
}

export function savePresets(list: { name: string; layers: Layer[] }[]) {
  try { localStorage.setItem(PKEY, JSON.stringify(list)); } catch { /* storage full */ }
}
