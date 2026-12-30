import type { ContentRequest, SkipStatsResponse, SkipStatsState } from "../messages";
import { shouldAccept } from "./sync";

// Auto-skip toggle and session statistics. The toggle is stored in storage.sync, which the
// content script can read (storage.local is closed to it), and it applies live through
// storage.onChanged. It is off by default.

// Must match the key read by the content script (src/content/content.ts).
const AUTO_SKIP_KEY = "autoSkip";

const toggle = document.getElementById("auto-skip") as HTMLInputElement;
const skippedEl = document.getElementById("skip-count")!;
const savedEl = document.getElementById("skip-saved")!;

function formatDuration(seconds: number): string {
  const s = Math.round(seconds);
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
}

export function initAutoSkip() {
  let shown: SkipStatsState | null = null;

  function render(response: SkipStatsResponse | null) {
    if (response?.ok) {
      if (!shouldAccept(shown, response.state)) return;
      shown = response.state;
    } else {
      shown = null;
    }
    skippedEl.textContent = shown ? String(shown.skipped) : "-";
    savedEl.textContent = shown ? formatDuration(shown.secondsSaved) : "-";
  }

  async function refresh() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.id === undefined) return render(null);
      render(
        await chrome.tabs.sendMessage<ContentRequest, SkipStatsResponse>(tab.id, { type: "GET_SKIP_STATS" }),
      );
    } catch {
      render(null);
    }
  }

  toggle.addEventListener("change", () => {
    void chrome.storage.sync.set({ [AUTO_SKIP_KEY]: toggle.checked });
  });
  void chrome.storage.sync
    .get(AUTO_SKIP_KEY)
    .then((stored) => (toggle.checked = stored[AUTO_SKIP_KEY] === true))
    .catch(() => {});

  return { refresh };
}
