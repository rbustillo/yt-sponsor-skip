import type { ContentRequest, ContentResponse, VideoState } from "../messages";

// Everything is derived from the live URL and DOM on each request. YouTube navigates
// without reloading the page, so caching the video ID or element would go stale, and
// reading on demand means there is nothing to poll and no per-navigation listeners.

function isWatchPage(): boolean {
  return location.pathname === "/watch";
}

function getVideoId(): string | null {
  if (!isWatchPage()) return null;
  return new URLSearchParams(location.search).get("v");
}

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

chrome.runtime.onMessage.addListener(
  (request: ContentRequest, _sender, sendResponse: (response: ContentResponse) => void) => {
    switch (request.type) {
      case "GET_VIDEO_STATE":
        sendResponse(readState());
        break;
      case "SEEK_FORWARD":
        sendResponse(skipForward(request.seconds));
        break;
    }
  },
);
