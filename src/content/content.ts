import type {
  AnalysisResponse,
  BackgroundRequest,
  BackgroundResponse,
  AnalyzeResult,
  ContentRequest,
  ContentResponse,
  PopupNotification,
  AnalysisState,
  SkipStatsResponse,
  TranscriptResponse,
  TranscriptState,
  VideoState,
} from "../messages";
import { createAnalyzer } from "./analysis";
import { createController } from "./controller";
import { createNotice } from "./notice";
import { createSkipper } from "./skipper";
import {
  beginNavigation,
  currentGeneration,
  getTranscript,
  syncNavigation,
  waitForPanelsClear,
} from "./transcript";
import { getVideoId, isAdPlaying, isLiveStream } from "./video";

// Video state is derived from the live URL and DOM on each request: YouTube navigates
// without reloading the page, so caching the video ID or element would go stale. The
// transcript is the one exception: it is kept in memory for the current video only.

function getVideoElement(): HTMLVideoElement | null {
  return document.querySelector<HTMLVideoElement>("#movie_player video.html5-main-video");
}

function readState(): ContentResponse {
  const videoId = getVideoId();
  if (!videoId) return { ok: false, error: "NOT_WATCH_PAGE" };

  const video = getVideoElement();
  if (!video) return { ok: false, error: "NO_VIDEO_ELEMENT" };

  const state: VideoState = {
    videoId,
    currentTime: video.currentTime,
    duration: Number.isFinite(video.duration) ? video.duration : null,
    paused: video.paused,
  };
  return { ok: true, state };
}

function seekTo(seconds: number): ContentResponse {
  const video = getVideoElement();
  if (!getVideoId() || !video) return readState();

  const max = Number.isFinite(video.duration) ? video.duration : Infinity;
  video.currentTime = Math.min(Math.max(0, seconds), max);
  return readState();
}

function skipForward(seconds: number): ContentResponse {
  const video = getVideoElement();
  if (!getVideoId() || !video) return readState();
  return seekTo(video.currentTime + seconds);
}

// ---- Transcript ----------------------------------------------------------------------

const transcript = createController({
  getVideoId,
  currentGeneration,
  beginNavigation,
  syncNavigation,
  getTranscript: () => getTranscript(),
  waitForPanelsClear: () => waitForPanelsClear(),
  onChange(state) {
    if (state.transcript) console.log("[Sponsor Skipper] transcript", state.transcript);
    else if (state.status === "error") console.warn("[Sponsor Skipper]", state.message);
    // Tell the popup, if it is open. Nobody listening is the normal case.
    notifyPopup({ type: "TRANSCRIPT_CHANGED" });
  },
});

function transcriptResponse(state: TranscriptState | null): TranscriptResponse {
  return state ? { ok: true, state } : { ok: false, error: "NOT_WATCH_PAGE" };
}

// ---- Sponsorship analysis -------------------------------------------------------------

function notifyPopup(notification: PopupNotification) {
  // Nobody listening (popup closed) is the normal case.
  chrome.runtime.sendMessage(notification).catch(() => {});
}

const analyzer = createAnalyzer({
  getVideoId,
  currentGeneration,
  getTranscriptState: () => transcript.getState(),
  getDuration() {
    const duration = getVideoElement()?.duration;
    return duration !== undefined && Number.isFinite(duration) ? duration : null;
  },
  // The transcript goes to the background worker, which holds the API key and talks to
  // Gemini. This script never sees the key.
  analyze: (request) =>
    chrome.runtime.sendMessage<BackgroundRequest, BackgroundResponse<AnalyzeResult>>({
      type: "ANALYZE",
      ...request,
    }),
  cancel(requestId) {
    chrome.runtime
      .sendMessage<BackgroundRequest>({ type: "CANCEL_ANALYSIS", requestId })
      .catch(() => {});
  },
  onChange() {
    notifyPopup({ type: "ANALYSIS_CHANGED" });
    skipper.analysisChanged();
  },
});

function analysisResponse(state: AnalysisState | null): AnalysisResponse {
  return state ? { ok: true, state } : { ok: false, error: "NOT_WATCH_PAGE" };
}

// ---- Automatic skipping ---------------------------------------------------------------
// Runs here, not in the popup, so it works with the popup closed. It only acts on analyses
// the user started manually; nothing in this phase triggers a Gemini request.

// Must match the key written by the popup (src/popup/skip.ts). The two entry points cannot
// share a module. storage.sync is used because storage.local is closed to content scripts.
const AUTO_SKIP_KEY = "autoSkip";

const skipper = createSkipper({
  getVideoId,
  currentGeneration,
  getVideo: getVideoElement,
  isAdPlaying,
  isLive: isLiveStream,
  getAnalysis: () => analyzer.getState(),
  notice: createNotice(() => document.querySelector("#movie_player")),
  onStatsChange: () => notifyPopup({ type: "SKIP_STATS_CHANGED" }),
});

// Off until the stored value has been read: fail closed.
chrome.storage.sync
  .get(AUTO_SKIP_KEY)
  .then((stored) => skipper.setEnabled(stored[AUTO_SKIP_KEY] === true))
  .catch(() => {});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" && AUTO_SKIP_KEY in changes) {
    skipper.setEnabled(changes[AUTO_SKIP_KEY].newValue === true);
  }
});
skipper.start();

// Extraction runs from page events, independently of the popup. Navigation invalidates
// the previous page's state at once; the destination's readiness is awaited by the
// extraction itself, not by this event.
document.addEventListener("yt-navigate-start", () => {
  transcript.navigationStarted();
  analyzer.navigationStarted();
  skipper.navigationStarted();
});
document.addEventListener("yt-navigate-finish", () => transcript.navigationFinished());
transcript.navigationFinished();

chrome.runtime.onMessage.addListener(
  (
    request: ContentRequest,
    _sender,
    sendResponse: (response: ContentResponse | TranscriptResponse | AnalysisResponse | SkipStatsResponse) => void,
  ) => {
    switch (request.type) {
      case "GET_VIDEO_STATE":
        sendResponse(readState());
        break;
      case "SEEK_FORWARD":
        sendResponse(skipForward(request.seconds));
        break;
      case "GET_TRANSCRIPT":
        sendResponse(transcriptResponse(getVideoId() ? transcript.getState() : null));
        break;
      case "EXTRACT_TRANSCRIPT":
        sendResponse(transcriptResponse(transcript.extract()));
        break;
      case "GET_ANALYSIS":
        sendResponse(analysisResponse(getVideoId() ? analyzer.getState() : null));
        break;
      case "ANALYZE_TRANSCRIPT":
        sendResponse(analysisResponse(getVideoId() ? analyzer.start() : null));
        break;
      case "GET_SKIP_STATS":
        sendResponse(
          getVideoId() ? { ok: true, state: skipper.getStats() } : { ok: false, error: "NOT_WATCH_PAGE" },
        );
        break;
    }
  },
);
