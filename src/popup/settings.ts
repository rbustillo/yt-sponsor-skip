import type {
  BackgroundRequest,
  BackgroundResponse,
  ConnectionInfo,
  SettingsInfo,
} from "../messages";

// Key and model configuration. The popup only sends the key to the background worker when
// saving; it never reads it back, so the field is empty once saved.

const keyInput = document.getElementById("api-key") as HTMLInputElement;
const modelInput = document.getElementById("model") as HTMLInputElement;
const persistInput = document.getElementById("persist-key") as HTMLInputElement;
const statusEl = document.getElementById("settings-status")!;

async function ask<T>(request: BackgroundRequest): Promise<BackgroundResponse<T>> {
  try {
    return await chrome.runtime.sendMessage<BackgroundRequest, BackgroundResponse<T>>(request);
  } catch {
    return {
      ok: false,
      error: { code: "UNREACHABLE", message: "The background worker did not respond." },
    };
  }
}

export function initSettings(onSettings: (settings: SettingsInfo | null) => void) {
  function show(info: SettingsInfo) {
    modelInput.value = info.model;
    persistInput.checked = info.keyStorage === "local";
    statusEl.textContent = !info.hasKey
      ? "No API key saved."
      : info.keyStorage === "local"
        ? `API key ending in ...${info.keyLast4} saved (persistent, unencrypted).`
        : `API key ending in ...${info.keyLast4} saved for this browser session only.`;
    onSettings(info);
  }

  async function apply(request: BackgroundRequest) {
    const response = await ask<SettingsInfo>(request);
    if (response.ok) show(response.data);
    else {
      statusEl.textContent = response.error.message;
      onSettings(null);
    }
  }

  document.getElementById("settings")!.addEventListener("submit", async (event) => {
    event.preventDefault();
    const apiKey = keyInput.value.trim();
    await apply({
      type: "SAVE_SETTINGS",
      model: modelInput.value,
      apiKey: apiKey || undefined,
      persistKey: persistInput.checked,
    });
    keyInput.value = "";
  });

  document.getElementById("remove-key")!.addEventListener("click", () => {
    keyInput.value = "";
    return apply({ type: "REMOVE_API_KEY" });
  });

  document.getElementById("test-connection")!.addEventListener("click", async () => {
    statusEl.textContent = "Testing...";
    const response = await ask<ConnectionInfo>({ type: "TEST_CONNECTION" });
    if (!response.ok) {
      statusEl.textContent = response.error.message;
      return;
    }
    const { model, inputTokenLimit, supportsGenerateContent } = response.data;
    statusEl.textContent = supportsGenerateContent
      ? `Key and model "${model}" are valid` +
        (inputTokenLimit ? ` (input limit ${inputTokenLimit} tokens).` : ".")
      : `Model "${model}" exists but does not support generateContent.`;
  });

  return apply({ type: "GET_SETTINGS" });
}
