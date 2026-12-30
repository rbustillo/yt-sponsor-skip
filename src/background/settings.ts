import type { SettingsInfo } from "../messages";
import { DEFAULT_MODEL } from "./gemini";

// The API key is stored in one of two areas, never both:
//  - storage.session: held in memory, cleared when the browser closes (the default).
//  - storage.local: persists on disk, NOT encrypted. Anyone with access to the browser
//    profile can read it.
// Both areas are restricted to trusted extension contexts, so the content script that
// runs inside YouTube pages cannot read them. Only this worker ever reads the key.

const KEY = "geminiApiKey";
const MODEL = "geminiModel";

/** Call at worker startup: storage.local is exposed to content scripts by default. */
export async function restrictStorageAccess(): Promise<void> {
  const accessLevel = "TRUSTED_CONTEXTS" as chrome.storage.AccessLevel;
  await Promise.all([
    chrome.storage.local.setAccessLevel({ accessLevel }),
    chrome.storage.session.setAccessLevel({ accessLevel }),
  ]);
}

export async function getApiKey(): Promise<{ key: string; storage: "local" | "session" } | null> {
  for (const storage of ["session", "local"] as const) {
    const found = await chrome.storage[storage].get(KEY);
    if (typeof found[KEY] === "string" && found[KEY]) return { key: found[KEY], storage };
  }
  return null;
}

export async function getModel(): Promise<string> {
  const found = await chrome.storage.local.get(MODEL);
  return typeof found[MODEL] === "string" && found[MODEL].trim() ? found[MODEL].trim() : DEFAULT_MODEL;
}

export async function getSettings(): Promise<SettingsInfo> {
  const key = await getApiKey();
  return {
    hasKey: key !== null,
    keyStorage: key?.storage ?? null,
    // Only the tail of the key ever leaves this worker, and only to the popup.
    keyLast4: key ? key.key.slice(-4) : null,
    model: await getModel(),
  };
}

export async function saveSettings(model: string, apiKey: string | undefined, persistKey: boolean) {
  await chrome.storage.local.set({ [MODEL]: model.trim() || DEFAULT_MODEL });
  if (apiKey !== undefined && apiKey.trim() !== "") {
    await removeApiKey();
    await chrome.storage[persistKey ? "local" : "session"].set({ [KEY]: apiKey.trim() });
  } else {
    // No new key typed: keep the stored one, but honour a changed storage preference.
    const existing = await getApiKey();
    if (existing && existing.storage !== (persistKey ? "local" : "session")) {
      await removeApiKey();
      await chrome.storage[persistKey ? "local" : "session"].set({ [KEY]: existing.key });
    }
  }
}

export async function removeApiKey(): Promise<void> {
  await Promise.all([chrome.storage.local.remove(KEY), chrome.storage.session.remove(KEY)]);
}
