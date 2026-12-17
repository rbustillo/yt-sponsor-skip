// Derived from the live URL on every call: YouTube navigates without reloading the page,
// so a cached video ID would go stale.

export function getVideoId(): string | null {
  if (location.pathname !== "/watch") return null;
  return new URLSearchParams(location.search).get("v");
}
