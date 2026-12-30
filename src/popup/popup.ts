import type {
  ContentRequest,
  ContentResponse,
  PopupNotification,
  TranscriptResponse,
  TranscriptState,
} from "../messages";
import { initAnalysis } from "./analysis";
import { initSettings } from "./settings";
import { initAutoSkip } from "./skip";
import { shouldAccept } from "./sync";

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

const transcriptEls = {
  status: document.getElementById("transcript-status")!,
  segments: document.getElementById("transcript-segments")!,
  range: document.getElementById("transcript-range")!,
  time: document.getElementById("transcript-time")!,
  size: document.getElementById("transcript-size")!,
  message: document.getElementById("transcript-message")!,
  preview: document.getElementById("transcript-preview")!,
};
const extractButton = document.getElementById("extract") as HTMLButtonElement;
const PREVIEW_SEGMENTS = 5;

const analysis = initAnalysis();
const autoSkip = initAutoSkip();

// The state currently shown, used to reject replies that belong to an older navigation.
let shown: TranscriptState | null = null;

function renderTranscript(response: TranscriptResponse | null) {
  if (response?.ok) {
    if (!shouldAccept(shown, response.state)) return;
    shown = response.state;
  } else {
    shown = null;
  }

  const state = shown;
  analysis.setTranscript(state);
  const { segments } = state?.transcript ?? {};
  const messages = [
    ...(state?.message ? [state.message] : []),
    ...(state?.warnings ?? []),
    ...(response && !response.ok ? [ERROR_MESSAGES[response.error]] : []),
    ...(response === null ? [ERROR_MESSAGES.UNREACHABLE] : []),
  ];

  extractButton.disabled = state?.status === "loading";
  transcriptEls.status.textContent = state?.status ?? "idle";
  transcriptEls.segments.textContent = segments ? String(segments.length) : "-";
  transcriptEls.range.textContent = segments?.length
    ? `${formatTime(segments[0].start)} / ${formatTime(segments[segments.length - 1].start)}`
    : "-";
  transcriptEls.time.textContent = state?.elapsedMs === undefined ? "-" : `${state.elapsedMs} ms`;
  transcriptEls.size.textContent = state?.jsonBytes === undefined ? "-" : `${state.jsonBytes} bytes`;
  transcriptEls.message.hidden = messages.length === 0;
  transcriptEls.message.textContent = messages.join(" ");

  // textContent only: transcript text is untrusted page content.
  transcriptEls.preview.replaceChildren(
    ...(segments ?? []).slice(0, PREVIEW_SEGMENTS).map((segment) => {
      const li = document.createElement("li");
      li.textContent = `[${formatTime(segment.start)}] ${segment.text}`;
      return li;
    }),
  );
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

async function activeTabId(): Promise<number | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.id;
}

/** Status reads never start an extraction; only the explicit button does. */
async function requestTranscript(type: "GET_TRANSCRIPT" | "EXTRACT_TRANSCRIPT") {
  try {
    const tabId = await activeTabId();
    if (tabId === undefined) return renderTranscript(null);
    renderTranscript(
      await chrome.tabs.sendMessage<ContentRequest, TranscriptResponse>(tabId, { type }),
    );
  } catch {
    renderTranscript(null);
  }
}

// The content script extracts on its own; while the popup is open it just tells us when
// something changed, and we fetch a fresh snapshot.
chrome.runtime.onMessage.addListener((message: PopupNotification, sender) => {
  const types = ["TRANSCRIPT_CHANGED", "ANALYSIS_CHANGED", "SKIP_STATS_CHANGED"];
  if (!types.includes(message?.type)) return;
  void activeTabId().then((tabId) => {
    if (sender.tab?.id !== tabId) return;
    send({ type: "GET_VIDEO_STATE" });
    requestTranscript("GET_TRANSCRIPT");
    analysis.refresh();
    autoSkip.refresh();
  });
});

document.getElementById("refresh")!.addEventListener("click", () => send({ type: "GET_VIDEO_STATE" }));
extractButton.addEventListener("click", () => requestTranscript("EXTRACT_TRANSCRIPT"));
skipButton.addEventListener("click", () => send({ type: "SEEK_FORWARD", seconds: 30 }));

send({ type: "GET_VIDEO_STATE" });
requestTranscript("GET_TRANSCRIPT");
analysis.refresh();
autoSkip.refresh();
void initSettings((info) => analysis.setSettings(info));
