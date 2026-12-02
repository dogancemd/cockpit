const DB_NAME = "wterm-local-display";
const DB_VERSION = 1;
const STORE_NAME = "background";
const RECORD_KEY = "current";
const FALLBACK_KEY = "wterm.localBackground";

export const DEFAULT_BG_OPACITY = 0.78;
export const DEFAULT_BG_BLUR = 0;

function normalizeRecord(record) {
  if (!record || typeof record !== "object" || typeof record.dataUrl !== "string" || !record.dataUrl) {
    return null;
  }
  const opacity = Number(record.opacity);
  const blur = Number(record.blur);
  return {
    dataUrl: record.dataUrl,
    name: typeof record.name === "string" && record.name.trim() ? record.name.trim() : "Background image",
    opacity: Number.isFinite(opacity) ? Math.max(0.15, Math.min(1, opacity)) : DEFAULT_BG_OPACITY,
    blur: Number.isFinite(blur) ? Math.max(0, Math.min(20, Math.round(blur))) : DEFAULT_BG_BLUR,
  };
}

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Failed to open IndexedDB"));
  });
}

export async function loadLocalBackground() {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(RECORD_KEY);
      req.onsuccess = () => resolve(normalizeRecord(req.result));
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
      tx.onabort = () => db.close();
    });
  } catch {
    try {
      const raw = localStorage.getItem(FALLBACK_KEY);
      return raw ? normalizeRecord(JSON.parse(raw)) : null;
    } catch {
      return null;
    }
  }
}

export async function saveLocalBackground(record) {
  const normalized = normalizeRecord(record);
  if (!normalized) {
    await clearLocalBackground();
    return null;
  }

  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(normalized, RECORD_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error || new Error("Transaction aborted"));
      };
    });
    return normalized;
  } catch {
    try {
      localStorage.setItem(FALLBACK_KEY, JSON.stringify(normalized));
      return normalized;
    } catch {
      throw new Error("Could not save background image locally (storage quota exceeded)");
    }
  }
}

export async function clearLocalBackground() {
  try {
    const db = await openDb();
    await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(RECORD_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    });
  } catch {
    // Ignore IDB errors on clear.
  }

  try {
    localStorage.removeItem(FALLBACK_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export function readImageFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("Failed to read image file"));
      }
    };
    reader.onerror = () => reject(reader.error || new Error("Failed to read image file"));
    reader.readAsDataURL(file);
  });
}
