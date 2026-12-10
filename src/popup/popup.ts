import type { ContentRequest, ContentResponse } from "../messages";

const manifest = chrome.runtime.getManifest();
document.getElementById("name")!.textContent = manifest.name;
document.getElementById("version")!.textContent = `Version ${manifest.version}`;

const messageEl = document.getElementById("message")!;
const videoEl = document.getElementById("video")!;
const videoIdEl = document.getElementById("video-id")!;
const timeEl = document.getElementById("time")!;
const skipButton = document.getElementById("skip") as HTMLButtonElement;

const ERROR_MESSAGES = {
  NOT_WATCH_PAGE: "Open a YouTube video to use this extension.",
  NO_VIDEO_ELEMENT: "No video player found on this page yet. Try refreshing in a moment.",
  UNREACHABLE:
    "Can't reach this page. Open a YouTube video, or reload the tab if it was open before the extension was installed.",
} as const;

function formatTime(seconds: number): string {
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

function render(response: ContentResponse | null) {
  const ok = response?.ok === true;
  messageEl.hidden = ok;
  videoEl.hidden = !ok;
  skipButton.disabled = !ok;

  if (!ok) {
    messageEl.textContent = ERROR_MESSAGES[response ? response.error : "UNREACHABLE"];
    return;
  }
  const { videoId, currentTime, duration, paused } = response.state;
  videoIdEl.textContent = videoId;
  timeEl.textContent =
    `${formatTime(currentTime)} / ${duration === null ? "unknown" : formatTime(duration)}` +
    (paused ? " (paused)" : "");
}

async function send(request: ContentRequest) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) return render(null);
    render(await chrome.tabs.sendMessage<ContentRequest, ContentResponse>(tab.id, request));
  } catch {
    // No content script in the tab (non-YouTube page, or not reloaded since install).
    render(null);
  }
}

document.getElementById("refresh")!.addEventListener("click", () => send({ type: "GET_VIDEO_STATE" }));
skipButton.addEventListener("click", () => send({ type: "SEEK_FORWARD", seconds: 30 }));

send({ type: "GET_VIDEO_STATE" });
