import type {
  AnalysisResponse,
  AnalysisState,
  ContentRequest,
  SettingsInfo,
  TranscriptState,
} from "../messages";
import { shouldAccept } from "./sync";

// Sponsorship analysis section. Status reads are side-effect-free; only the Analyze
// button starts a (paid) request.

const els = {
  status: document.getElementById("analysis-status")!,
  model: document.getElementById("analysis-model")!,
  time: document.getElementById("analysis-time")!,
  tokens: document.getElementById("analysis-tokens")!,
  count: document.getElementById("analysis-count")!,
  saved: document.getElementById("analysis-saved")!,
  message: document.getElementById("analysis-message")!,
  segments: document.getElementById("analysis-segments")!,
  debug: document.getElementById("analysis-debug")!,
  debugNote: document.getElementById("debug-note")!,
  debugVersion: document.getElementById("debug-version")!,
  debugRaw: document.getElementById("debug-raw")!,
  debugUser: document.getElementById("debug-user")!,
  debugSystem: document.getElementById("debug-system")!,
  diagnostics: document.getElementById("analysis-diagnostics")!,
  rejections: document.getElementById("analysis-rejections")!,
};
const analyzeButton = document.getElementById("analyze") as HTMLButtonElement;

function formatClock(seconds: number): string {
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export function initAnalysis() {
  let shown: AnalysisState | null = null;
  let transcript: TranscriptState | null = null;
  let settings: SettingsInfo | null = null;

  function updateButton() {
    const ready =
      transcript?.status === "success" &&
      transcript.incomplete !== true &&
      settings?.hasKey === true;
    analyzeButton.disabled = !ready || shown?.status === "analyzing";
  }

  function render(response: AnalysisResponse | null) {
    if (response?.ok) {
      if (!shouldAccept(shown, response.state)) return;
      shown = response.state;
    } else {
      shown = null;
    }
    const state = shown;
    const segments = state?.analysis?.segments;
    const saved = segments?.reduce((sum, s) => sum + (s.end - s.start), 0);
    const messages = [
      ...(state?.message ? [state.message] : []),
      ...(state?.warnings ?? []),
      ...(response && !response.ok ? ["Open a YouTube video to analyze it."] : []),
    ];

    els.status.textContent = state?.status ?? "idle";
    els.model.textContent = state?.model ?? "-";
    els.time.textContent = state?.elapsedMs === undefined ? "-" : `${state.elapsedMs} ms`;
    els.tokens.textContent = state?.usage
      ? [state.usage.inputTokens, state.usage.outputTokens, state.usage.thoughtTokens]
          .map((n) => n ?? "n/a")
          .join(" / ")
      : "-";
    els.count.textContent = segments ? String(segments.length) : "-";
    els.saved.textContent =
      saved === undefined ? "-" : `${formatClock(saved)} (${Math.round(saved)} s)`;
    els.message.hidden = messages.length === 0;
    els.message.textContent = messages.join(" ");
    // textContent only: sponsor names and reasons come from model output.
    els.segments.replaceChildren(
      ...(segments ?? []).map((s) => {
        const li = document.createElement("li");
        li.textContent =
          `${formatClock(s.start)}-${formatClock(s.end)} (${Math.round(s.end - s.start)} s) ` +
          `${s.sponsor}: ${s.reason}`;
        return li;
      }),
    );
    // Development builds only. All of it is shown as plain text.
    const isDevBuild = import.meta.env.MODE === "development";
    const debug = state?.debug;
    els.debug.hidden = !isDevBuild || state === null || state.status === "idle" || state.status === "analyzing";
    els.debugVersion.textContent = debug?.promptVersion ?? "-";
    els.debugRaw.textContent = debug?.rawResponse ?? "(none)";
    els.debugUser.textContent = debug?.userMessage ?? "(none)";
    els.debugSystem.textContent = debug?.systemPrompt ?? "(none)";
    // A reply without a debug payload in a development build means the background worker
    // is running older code than this popup: reload the extension.
    els.debugNote.hidden = !(isDevBuild && state?.status === "success" && !debug);
    els.debugNote.textContent =
      "No debug payload: the background worker is probably an older build than this popup. Reload the extension at chrome://extensions.";
    const candidates = state?.diagnostics ?? [];
    els.diagnostics.hidden = state?.diagnostics === undefined;
    els.rejections.replaceChildren(
      ...candidates.map((d) => {
        const li = document.createElement("li");
        const at = (n: number | null) => (n === null ? "?" : formatClock(n));
        li.textContent =
          `#${d.candidate} ${d.sponsor ?? "(no sponsor)"}: ${d.outcome.toUpperCase()}` +
          ` | start "${d.startRowId ?? "?"}" -> ${d.normalizedStartRowId ?? "invalid"} @ ${at(d.startSeconds)}` +
          ` | end "${d.endRowId ?? "?"}" -> ${d.normalizedEndRowId ?? "invalid"} @ ${at(d.endSeconds)}` +
          (d.reason ? ` | ${d.reason}` : "");
        return li;
      }),
    );
    updateButton();
  }

  async function request(type: "GET_ANALYSIS" | "ANALYZE_TRANSCRIPT") {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.id === undefined) return render(null);
      render(await chrome.tabs.sendMessage<ContentRequest, AnalysisResponse>(tab.id, { type }));
    } catch {
      render(null);
    }
  }

  analyzeButton.addEventListener("click", () => request("ANALYZE_TRANSCRIPT"));

  return {
    refresh: () => request("GET_ANALYSIS"),
    setTranscript(state: TranscriptState | null) {
      transcript = state;
      updateButton();
    },
    setSettings(info: SettingsInfo | null) {
      settings = info;
      updateButton();
    },
  };
}
