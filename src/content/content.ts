import type {
  ContentRequest,
  ContentResponse,
  PopupNotification,
  TranscriptResponse,
  TranscriptState,
  VideoState,
} from "../messages";
import { createController } from "./controller";
import {
  beginNavigation,
  currentGeneration,
  getTranscript,
  syncNavigation,
  waitForPanelsClear,
} from "./transcript";
import { getVideoId } from "./video";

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
    const notification: PopupNotification = { type: "TRANSCRIPT_CHANGED" };
    chrome.runtime.sendMessage(notification).catch(() => {});
  },
});

function transcriptResponse(state: TranscriptState | null): TranscriptResponse {
  return state ? { ok: true, state } : { ok: false, error: "NOT_WATCH_PAGE" };
}

// Extraction runs from page events, independently of the popup. Navigation invalidates
// the previous page's state at once; the destination's readiness is awaited by the
// extraction itself, not by this event.
document.addEventListener("yt-navigate-start", () => transcript.navigationStarted());
document.addEventListener("yt-navigate-finish", () => transcript.navigationFinished());
transcript.navigationFinished();

chrome.runtime.onMessage.addListener(
  (
    request: ContentRequest,
    _sender,
    sendResponse: (response: ContentResponse | TranscriptResponse) => void,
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
    }
  },
);
