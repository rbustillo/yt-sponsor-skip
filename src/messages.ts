// Type-only module shared by popup and content script. Import it with `import type`
// so nothing is emitted: content scripts cannot load shared ES module chunks.

export type ContentRequest =
  | { type: "GET_VIDEO_STATE" }
  | { type: "SEEK_FORWARD"; seconds: number }
  /** Side-effect-free snapshot of the transcript state. */
  | { type: "GET_TRANSCRIPT" }
  /** Manual extraction or retry. Joins an extraction already in flight. Replies at once
   *  with the resulting state (usually "loading"); the outcome arrives as a notification. */
  | { type: "EXTRACT_TRANSCRIPT" };

/** Sent by the content script to the popup, if open, whenever the transcript state
 *  changes. Carries no data: the popup fetches a snapshot, so large transcripts are not
 *  broadcast on every change. */
export type PopupNotification = { type: "TRANSCRIPT_CHANGED" };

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

/**
 * idle: nothing attempted yet, or between pages. deferred: another panel is open and
 * extraction resumes when it closes. unsupported: active livestream.
 */
export type TranscriptStatus =
  | "idle"
  | "loading"
  | "success"
  | "unavailable"
  | "unsupported"
  | "deferred"
  | "error";

export interface TranscriptState {
  /** Identifies this content-script instance; generations restart when the page reloads. */
  session: string;
  /** Navigation generation the state belongs to. */
  generation: number;
  /** Orders states within a session, so a late reply cannot overwrite a newer one. */
  revision: number;
  /** null while navigating, or off a video page. */
  videoId: string | null;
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
