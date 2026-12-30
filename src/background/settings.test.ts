import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MODEL } from "./gemini";
import { getApiKey, getModel, getSettings, removeApiKey, restrictStorageAccess, saveSettings } from "./settings";

function fakeArea() {
  const data: Record<string, unknown> = {};
  return {
    data,
    get: vi.fn(async (key: string) => (key in data ? { [key]: data[key] } : {})),
    set: vi.fn(async (items: Record<string, unknown>) => void Object.assign(data, items)),
    remove: vi.fn(async (key: string) => void delete data[key]),
    setAccessLevel: vi.fn(async () => undefined),
  };
}

let local: ReturnType<typeof fakeArea>;
let session: ReturnType<typeof fakeArea>;

beforeEach(() => {
  local = fakeArea();
  session = fakeArea();
  vi.stubGlobal("chrome", { storage: { local, session } });
});

describe("settings storage", () => {
  it("keeps the key in session storage by default, never in local", async () => {
    await saveSettings("m", "KEY", false);
    expect(session.data.geminiApiKey).toBe("KEY");
    expect(local.data.geminiApiKey).toBeUndefined();
    expect(await getSettings()).toEqual({
      hasKey: true,
      keyStorage: "session",
      keyLast4: "KEY".slice(-4),
      model: "m",
    });
  });

  it("persists the key in local storage only when asked, and removes it from session", async () => {
    await saveSettings("m", "KEY", false);
    await saveSettings("m", "KEY2", true);
    expect(local.data.geminiApiKey).toBe("KEY2");
    expect(session.data.geminiApiKey).toBeUndefined();
    expect((await getApiKey())?.storage).toBe("local");
  });

  it("changes the model without touching the saved key", async () => {
    await saveSettings("m1", "KEY", false);
    await saveSettings("m2", undefined, false);
    expect((await getApiKey())?.key).toBe("KEY");
    expect(await getModel()).toBe("m2");
  });

  it("moves an existing key when only the storage preference changes", async () => {
    await saveSettings("m", "KEY", false);
    await saveSettings("m", undefined, true);
    expect(local.data.geminiApiKey).toBe("KEY");
    expect(session.data.geminiApiKey).toBeUndefined();
  });

  it("removes the key from both areas", async () => {
    await saveSettings("m", "KEY", true);
    await removeApiKey();
    expect(await getApiKey()).toBeNull();
    expect((await getSettings()).hasKey).toBe(false);
  });

  it("falls back to the default model", async () => {
    expect(await getModel()).toBe(DEFAULT_MODEL);
    await saveSettings("   ", undefined, false);
    expect(await getModel()).toBe(DEFAULT_MODEL);
  });

  it("restricts both areas to trusted contexts", async () => {
    await restrictStorageAccess();
    expect(local.setAccessLevel).toHaveBeenCalledWith({ accessLevel: "TRUSTED_CONTEXTS" });
    expect(session.setAccessLevel).toHaveBeenCalledWith({ accessLevel: "TRUSTED_CONTEXTS" });
  });

  it("returns only the last 4 characters of the key to the popup", async () => {
    await saveSettings("m", "SECRET-abcd", true);
    const info = await getSettings();
    expect(info.keyLast4).toBe("abcd");
    expect(JSON.stringify(info)).not.toContain("SECRET");
  });
});
