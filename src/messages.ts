// Type-only module shared by popup and content script. Import it with `import type`
// so nothing is emitted: content scripts cannot load shared ES module chunks.

export type ContentRequest =
  | { type: "GET_VIDEO_STATE" }
  | { type: "SEEK_FORWARD"; seconds: number }
  /** Side-effect-free snapshot of the transcript state. */
  | { type: "GET_TRANSCRIPT" }
  /** Manual extraction or retry. Joins an extraction already in flight. Replies at once
   *  with the resulting state (usually "loading"); the outcome arrives as a notification. */
  | { type: "EXTRACT_TRANSCRIPT" }
  /** Side-effect-free snapshot of the sponsorship analysis state. */
  | { type: "GET_ANALYSIS" }
  /** Explicit, user-initiated analysis. Sends the transcript to Gemini (paid API). */
  | { type: "ANALYZE_TRANSCRIPT" }
  /** Side-effect-free snapshot of this video's automatic-skip statistics. */
  | { type: "GET_SKIP_STATS" };

/** Sent by the content script to the popup, if open, whenever the transcript state
 *  changes. Carries no data: the popup fetches a snapshot, so large transcripts are not
 *  broadcast on every change. */
export type PopupNotification =
  | { type: "TRANSCRIPT_CHANGED" }
  | { type: "ANALYSIS_CHANGED" }
  | { type: "SKIP_STATS_CHANGED" };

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
  /** Segments were dropped as malformed: the transcript has gaps and is not analyzable. */
  incomplete?: boolean;
  /** Non-fatal problems, e.g. skipped malformed segments or a panel that would not close. */
  warnings: string[];
}

/** Automatic-skip statistics for one video; reset on navigation and reversed by Undo. */
export interface SkipStatsState {
  session: string;
  generation: number;
  revision: number;
  videoId: string | null;
  skipped: number;
  /** Seconds of playback actually jumped, not the full length of the sponsorships. */
  secondsSaved: number;
}

export type ContentError = "NOT_WATCH_PAGE" | "NO_VIDEO_ELEMENT";

export type ContentResponse =
  | { ok: true; state: VideoState }
  | { ok: false; error: ContentError };

export type TranscriptResponse =
  | { ok: true; state: TranscriptState }
  | { ok: false; error: ContentError };

// ---- Sponsorship analysis ------------------------------------------------------------

export interface SponsorSegment {
  /** Seconds from the start of the video. */
  start: number;
  end: number;
  sponsor: string;
  reason: string;
}

export interface SponsorAnalysis {
  segments: SponsorSegment[];
}

/**
 * Development only: exactly what was sent to Gemini and what it returned, before any
 * parsing or validation. Never contains the API key.
 */
export interface AnalysisDebug {
  promptVersion: string;
  systemPrompt: string;
  /** The user message as sent: header lines plus the serialized transcript. */
  userMessage: string;
  /** The model's text output, unparsed. Absent if the request failed before a reply. */
  rawResponse?: string;
}

/**
 * What happened to one candidate from Gemini, accepted or not. Identifiers are shown as the
 * model wrote them and as normalized; seconds are filled in only for identifiers that
 * resolved to a real row (or END_OF_VIDEO). Nothing is inferred for invalid values.
 * Development only.
 */
export interface CandidateDiagnostic {
  /** 1-based position in Gemini's list. */
  candidate: number;
  sponsor: string | null;
  /** Exactly as returned. */
  startRowId: string | null;
  endRowId: string | null;
  /** Canonical form (R0333), END_OF_VIDEO, or null if it is not a row identifier. */
  normalizedStartRowId: string | null;
  normalizedEndRowId: string | null;
  startSeconds: number | null;
  endSeconds: number | null;
  outcome: "accepted" | "rejected";
  /** Why it was rejected; null when accepted. */
  reason: string | null;
}

export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  /** Reasoning tokens, billed as output on models that think. */
  thoughtTokens?: number;
}

export type AnalysisStatus = "idle" | "analyzing" | "success" | "error";

/** Analysis state kept by the content script, tied to one video and navigation generation. */
export interface AnalysisState {
  session: string;
  generation: number;
  revision: number;
  videoId: string | null;
  status: AnalysisStatus;
  analysis?: SponsorAnalysis;
  model?: string;
  elapsedMs?: number;
  usage?: TokenUsage;
  message?: string;
  warnings: string[];
  /** Present only in development builds. */
  diagnostics?: CandidateDiagnostic[];
  debug?: AnalysisDebug;
}

export type SkipStatsResponse =
  | { ok: true; state: SkipStatsState }
  | { ok: false; error: ContentError };

export type AnalysisResponse =
  | { ok: true; state: AnalysisState }
  | { ok: false; error: ContentError };

// ---- Background service worker (settings and Gemini) ---------------------------------
// The API key lives only in the background worker and extension storage. No response
// below ever contains it.

export type BackgroundRequest =
  | { type: "GET_SETTINGS" }
  /** `apiKey` is optional so the model can be changed without re-entering the key. */
  | { type: "SAVE_SETTINGS"; model: string; apiKey?: string; persistKey: boolean }
  | { type: "REMOVE_API_KEY" }
  | { type: "TEST_CONNECTION" }
  | { type: "ANALYZE"; requestId: string; transcript: Transcript; duration: number | null }
  | { type: "CANCEL_ANALYSIS"; requestId: string };

export interface SettingsInfo {
  hasKey: boolean;
  /** "local" persists across restarts (unencrypted); "session" is cleared on browser exit. */
  keyStorage: "local" | "session" | null;
  /** Last 4 characters of the saved key, so the user can confirm which key is stored. */
  keyLast4: string | null;
  model: string;
}

export interface ConnectionInfo {
  model: string;
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  supportsGenerateContent: boolean;
}

export interface AnalyzeResult {
  analysis: SponsorAnalysis;
  model: string;
  elapsedMs: number;
  usage: TokenUsage;
  /** E.g. segments the validator rejected. */
  warnings: string[];
  /** Present only in development builds. */
  diagnostics?: CandidateDiagnostic[];
  debug?: AnalysisDebug;
}

export interface BackgroundError {
  code: string;
  message: string;
  /** Present only in development builds. */
  debug?: AnalysisDebug;
}

export type BackgroundResponse<T> = { ok: true; data: T } | { ok: false; error: BackgroundError };
