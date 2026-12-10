// Type-only module shared by popup and content script. Import it with `import type`
// so nothing is emitted: content scripts cannot load shared ES module chunks.

export type ContentRequest =
  | { type: "GET_VIDEO_STATE" }
  | { type: "SEEK_FORWARD"; seconds: number };

export interface VideoState {
  videoId: string;
  currentTime: number;
  /** null while metadata is unavailable (not loaded yet, or a live stream). */
  duration: number | null;
  paused: boolean;
}

export type ContentError = "NOT_WATCH_PAGE" | "NO_VIDEO_ELEMENT";

export type ContentResponse =
  | { ok: true; state: VideoState }
  | { ok: false; error: ContentError };
