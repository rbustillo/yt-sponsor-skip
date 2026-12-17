// Type-only module shared by popup and content script. Import it with `import type`
// so nothing is emitted: content scripts cannot load shared ES module chunks.

export type ContentRequest =
  | { type: "GET_VIDEO_STATE" }
  | { type: "SEEK_FORWARD"; seconds: number }
  /** Returns the current transcript state, waiting for an extraction already in flight.
   *  With `retry`, starts a fresh extraction unless one is already running. */
  | { type: "GET_TRANSCRIPT"; retry?: boolean };

export interface VideoState {
  videoId: string;
  currentTime: number;
  /** null while metadata is unavailable (not loaded yet, or a live stream). */
  duration: number | null;
  paused: boolean;
}

export interface TranscriptSegment {
  /** Start time in seconds. YouTube exposes no end time or language, so neither is invented. */
  start: number;
  text: string;
}

export interface Transcript {
  videoId: string;
  segments: TranscriptSegment[];
}

/** idle: nothing attempted yet, cancelled, or deferred (see `message`). */
export type TranscriptStatus = "idle" | "loading" | "success" | "unavailable" | "error";

export interface TranscriptState {
  videoId: string;
  status: TranscriptStatus;
  transcript?: Transcript;
  elapsedMs?: number;
  jsonBytes?: number;
  /** Explains idle (deferred), unavailable and error states. */
  message?: string;
  /** Non-fatal problems, e.g. skipped malformed segments or a panel that would not close. */
  warnings: string[];
}

export type ContentError = "NOT_WATCH_PAGE" | "NO_VIDEO_ELEMENT";

export type ContentResponse =
  | { ok: true; state: VideoState }
  | { ok: false; error: ContentError };

export type TranscriptResponse =
  | { ok: true; state: TranscriptState }
  | { ok: false; error: ContentError };
