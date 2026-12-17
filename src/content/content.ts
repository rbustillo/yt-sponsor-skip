import type {
  ContentRequest,
  ContentResponse,
  TranscriptResponse,
  TranscriptState,
  VideoState,
} from "../messages";
import { cancelTranscript, getTranscript, TranscriptError } from "./transcript";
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

let transcriptState: TranscriptState | null = null;
let inflight: { videoId: string; promise: Promise<TranscriptState> } | null = null;

function newState(videoId: string, status: TranscriptState["status"]): TranscriptState {
  return { videoId, status, warnings: [] };
}

async function runExtraction(videoId: string): Promise<TranscriptState> {
  const startedAt = performance.now();
  try {
    const { transcript, warnings } = await getTranscript();
    return {
      videoId,
      status: "success",
      transcript,
      warnings,
      elapsedMs: Math.round(performance.now() - startedAt),
      jsonBytes: new TextEncoder().encode(JSON.stringify(transcript)).length,
    };
  } catch (error) {
    const state = newState(videoId, "error");
    state.elapsedMs = Math.round(performance.now() - startedAt);
    state.message = error instanceof Error ? error.message : String(error);
    if (error instanceof TranscriptError) {
      switch (error.code) {
        case "UNAVAILABLE":
        case "EMPTY":
          state.status = "unavailable";
          break;
        case "BLOCKED_BY_OTHER_PANEL":
        case "CANCELLED":
        case "NAVIGATED":
          state.status = "idle";
          break;
      }
    }
    return state;
  }
}

/** Starts (or joins) the extraction for the current video and tracks its result. */
function extractTranscript(videoId: string): Promise<TranscriptState> {
  if (inflight?.videoId === videoId) return inflight.promise;

  transcriptState = newState(videoId, "loading");
  const promise = runExtraction(videoId).then((state) => {
    // A result for a video we have since left is dropped, never attached to the new one.
    if (getVideoId() === videoId && transcriptState?.videoId === videoId) {
      transcriptState = state;
      if (state.transcript) console.log("[Sponsor Skipper] transcript", state.transcript);
      else if (state.status !== "idle") console.warn("[Sponsor Skipper]", state.message);
    }
    if (inflight?.promise === promise) inflight = null;
    return state;
  });
  inflight = { videoId, promise };
  return promise;
}

function readTranscript(retry: boolean): Promise<TranscriptResponse> | TranscriptResponse {
  const videoId = getVideoId();
  if (!videoId) return { ok: false, error: "NOT_WATCH_PAGE" };

  if (inflight?.videoId === videoId) {
    return inflight.promise.then((state) => ({ ok: true, state }));
  }
  if (transcriptState?.videoId !== videoId) transcriptState = null;
  if (retry || !transcriptState) {
    return extractTranscript(videoId).then((state) => ({ ok: true, state }));
  }
  return { ok: true, state: transcriptState };
}

// Retrieve automatically once per video. Failures are not retried automatically; the
// popup's button retries. Navigation cancels the extraction of the video being left.
function autoExtract() {
  const videoId = getVideoId();
  if (videoId && transcriptState?.videoId !== videoId) void extractTranscript(videoId);
}

document.addEventListener("yt-navigate-start", () => {
  cancelTranscript();
  transcriptState = null;
});
document.addEventListener("yt-navigate-finish", autoExtract);
autoExtract();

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
        // Answered asynchronously, once any extraction in flight has finished.
        void Promise.resolve(readTranscript(request.retry === true)).then(sendResponse);
        return true;
    }
  },
);
