// Derived from the live URL on every call: YouTube navigates without reloading the page,
// so a cached video ID would go stale.

export function getVideoId(): string | null {
  if (location.pathname !== "/watch") return null;
  return new URLSearchParams(location.search).get("v");
}

/**
 * True for an active livestream. The content script cannot call the page's player API,
 * so this reads DOM signals: the player's live class, and an infinite media duration.
 * Completed livestream recordings carry neither.
 */
export function isLiveStream(): boolean {
  const player = document.querySelector("#movie_player");
  if (player?.classList.contains("ytp-live")) return true;
  const video = player?.querySelector<HTMLVideoElement>("video.html5-main-video");
  return video?.duration === Infinity;
}

/** True while YouTube is playing an advertisement in the player. */
export function isAdPlaying(): boolean {
  const player = document.querySelector("#movie_player");
  return player?.classList.contains("ad-showing") === true || player?.classList.contains("ad-interrupting") === true;
}
