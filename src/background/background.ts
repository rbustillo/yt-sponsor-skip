import type {
  AnalyzeResult,
  BackgroundRequest,
  BackgroundResponse,
  ConnectionInfo,
  SettingsInfo,
} from "../messages";
import { analyzeTranscript, GeminiError, testConnection } from "./gemini";
import { getApiKey, getModel, getSettings, removeApiKey, restrictStorageAccess, saveSettings } from "./settings";

// Handles settings and every Gemini request. The API key never leaves this worker: no
// response carries it, and it is not logged. If Chrome stops the worker mid-request, the
// caller's message channel closes and it reports a retryable error.

chrome.runtime.onInstalled.addListener(() => {
  console.log("[YouTube Sponsor Skipper] background service worker installed");
});
void restrictStorageAccess().catch(() => {
  // Older Chrome without setAccessLevel: the key is still never sent to content scripts.
});

const analyses = new Map<string, AbortController>();

type Handled = BackgroundResponse<SettingsInfo | ConnectionInfo | AnalyzeResult | null>;

function failure(error: unknown): Handled {
  if (error instanceof GeminiError) {
    return { ok: false, error: { code: error.code, message: error.message, debug: error.debug } };
  }
  return { ok: false, error: { code: "INTERNAL", message: "Unexpected error in the background worker." } };
}

async function handle(request: BackgroundRequest): Promise<Handled> {
  try {
    switch (request.type) {
      case "GET_SETTINGS":
        return { ok: true, data: await getSettings() };

      case "SAVE_SETTINGS":
        await saveSettings(request.model, request.apiKey, request.persistKey);
        return { ok: true, data: await getSettings() };

      case "REMOVE_API_KEY":
        await removeApiKey();
        return { ok: true, data: await getSettings() };

      case "TEST_CONNECTION": {
        const key = await getApiKey();
        const data = await testConnection({ apiKey: key?.key ?? "", model: await getModel() });
        return { ok: true, data };
      }

      case "ANALYZE": {
        const key = await getApiKey();
        const controller = new AbortController();
        analyses.set(request.requestId, controller);
        try {
          const data = await analyzeTranscript({
            apiKey: key?.key ?? "",
            model: await getModel(),
            transcript: request.transcript,
            duration: request.duration,
            signal: controller.signal,
          });
          return { ok: true, data };
        } finally {
          analyses.delete(request.requestId);
        }
      }

      case "CANCEL_ANALYSIS":
        analyses.get(request.requestId)?.abort();
        return { ok: true, data: null };
    }
  } catch (error) {
    return failure(error);
  }
}

// Settings and connection tests only from extension pages (the popup); analysis only from
// content scripts. A message from anywhere else is ignored.
const FROM_CONTENT_SCRIPT: BackgroundRequest["type"][] = ["ANALYZE", "CANCEL_ANALYSIS"];
const FROM_POPUP: BackgroundRequest["type"][] = [
  "GET_SETTINGS",
  "SAVE_SETTINGS",
  "REMOVE_API_KEY",
  "TEST_CONNECTION",
];

chrome.runtime.onMessage.addListener((request: BackgroundRequest, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return;
  const allowed = sender.tab !== undefined ? FROM_CONTENT_SCRIPT : FROM_POPUP;
  if (!allowed.includes(request?.type)) return;

  void handle(request).then(sendResponse);
  return true;
});
