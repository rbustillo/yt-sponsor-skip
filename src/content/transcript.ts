import type { Transcript, TranscriptSegment } from "../messages";
import { getVideoId } from "./video";

// YouTube lazy-loads transcripts: a fresh video has none in the DOM until the transcript
// panel is opened. We open it programmatically while hiding it with temporary CSS, read
// the segments, close it, and remove the CSS. None of these selectors are a public
// interface, so every YouTube-specific string lives here.

const SELECTORS = {
  openButton: "ytd-video-description-transcript-section-renderer #primary-button button",
  panel: "ytd-engagement-panel-section-list-renderer:has(transcript-segment-view-model)",
  anyPanel: "ytd-engagement-panel-section-list-renderer",
  closeButton: "#visibility-button button",
  segment: "transcript-segment-view-model",
  timestamp: ".ytwTranscriptSegmentViewModelTimestamp",
  text: 'span[role="text"]',
} as const;

const VISIBILITY_ATTRIBUTE = "visibility";
const EXPANDED = "ENGAGEMENT_PANEL_VISIBILITY_EXPANDED";
const HIDDEN = "ENGAGEMENT_PANEL_VISIBILITY_HIDDEN";

// Verified on a cold load: hides the loading spinner (which appears before any segment
// exists) and the transcript panel, without touching other engagement panels.
const HIDE_PANEL_CSS = `
ytd-engagement-panel-section-list-renderer:not([target-id]),
ytd-engagement-panel-section-list-renderer[is-sync-scroll-panel],
ytd-engagement-panel-section-list-renderer:has(transcript-segment-view-model) {
  display: none !important;
}`;

export interface TranscriptConfig {
  /** How long the transcript button may take to appear before we call it unavailable. */
  buttonTimeoutMs: number;
  /** How long segments may take to appear and settle after opening the panel. */
  segmentsTimeoutMs: number;
  /** Segment count must stay unchanged this long to count as fully loaded. A heuristic. */
  stabilityMs: number;
  /** How long the panel may take to report hidden after we ask it to close. */
  closeTimeoutMs: number;
}

export const DEFAULT_CONFIG: TranscriptConfig = {
  buttonTimeoutMs: 8000,
  segmentsTimeoutMs: 10000,
  stabilityMs: 150,
  closeTimeoutMs: 3000,
};

export type TranscriptErrorCode =
  | "NOT_WATCH_PAGE"
  | "UNAVAILABLE" // no transcript button appeared (no transcript, or unsupported layout)
  | "EMPTY" // transcript present but contains no usable segments
  | "MALFORMED"
  | "TIMEOUT"
  | "BLOCKED_BY_OTHER_PANEL" // another engagement panel is open; retrieval deferred
  | "CANCELLED"
  | "NAVIGATED";

export class TranscriptError extends Error {
  constructor(
    readonly code: TranscriptErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "TranscriptError";
  }
}

export interface TranscriptExtraction {
  transcript: Transcript;
  warnings: string[];
}

/** Parses "MM:SS" or "H:MM:SS" into seconds. Returns null if malformed. */
export function parseTimestamp(raw: string): number | null {
  const parts = raw.trim().split(":");
  if (parts.length < 2 || parts.length > 3) return null;
  if (!parts.every((p) => /^\d+$/.test(p))) return null;

  const [seconds, minutes, hours = 0] = parts.map(Number).reverse();
  if (seconds >= 60) return null;
  if (parts.length === 3 && minutes >= 60) return null;
  return hours * 3600 + minutes * 60 + seconds;
}

export interface ParsedSegments {
  segments: TranscriptSegment[];
  /** Segment elements dropped for a malformed timestamp or missing text. */
  skipped: number;
}

/** Reads segment elements in document order. Text is kept exactly as displayed (trimmed). */
export function parseSegments(root: ParentNode): ParsedSegments {
  const segments: TranscriptSegment[] = [];
  let skipped = 0;

  for (const el of root.querySelectorAll(SELECTORS.segment)) {
    const start = parseTimestamp(el.querySelector(SELECTORS.timestamp)?.textContent ?? "");
    const text = Array.from(el.querySelectorAll(SELECTORS.text), (t) => t.textContent ?? "")
      .join(" ")
      .trim();
    if (start === null || text === "") {
      skipped++;
      continue;
    }
    segments.push({ start, text });
  }
  return { segments, skipped };
}

// ---- DOM helpers ---------------------------------------------------------------------

interface Context {
  videoId: string;
  signal: AbortSignal;
}

function assertCurrent({ videoId, signal }: Context): void {
  if (signal.aborted) throw new TranscriptError("CANCELLED", "Extraction was cancelled.");
  if (getVideoId() !== videoId) {
    throw new TranscriptError("NAVIGATED", "The video changed during extraction.");
  }
}

const findPanel = () => document.querySelector(SELECTORS.panel);
const segmentCount = () => document.querySelectorAll(SELECTORS.segment).length;
const isExpanded = (el: Element) => el.getAttribute(VISIBILITY_ATTRIBUTE) === EXPANDED;
const isHidden = (el: Element) => el.getAttribute(VISIBILITY_ATTRIBUTE) === HIDDEN;

function observeDocument(callback: () => void): MutationObserver {
  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true });
  return observer;
}

/**
 * Resolves with the first truthy `check()` result, re-evaluated on DOM mutations. Rejects
 * on timeout, and, when a context is given, on cancellation or navigation. Cleanup waits
 * pass no context: they must still run to completion after a cancellation.
 */
function waitFor<T>(
  check: () => T | null | undefined | false,
  timeoutMs: number,
  onTimeout: () => TranscriptError,
  ctx?: Context,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const finish = (settle: () => void) => {
      observer.disconnect();
      clearTimeout(timer);
      ctx?.signal.removeEventListener("abort", run);
      settle();
    };
    const run = () => {
      try {
        if (ctx) assertCurrent(ctx);
        const value = check();
        if (value) finish(() => resolve(value));
      } catch (error) {
        finish(() => reject(error));
      }
    };
    const observer = observeDocument(run);
    const timer = setTimeout(() => finish(() => reject(onTimeout())), timeoutMs);
    ctx?.signal.addEventListener("abort", run, { once: true });
    run();
  });
}

/** Resolves once segments exist and their count has not changed for `stabilityMs`. */
function waitForStableSegments(ctx: Context, config: TranscriptConfig): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let lastCount = 0;
    let stableTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (settle: () => void) => {
      observer.disconnect();
      clearTimeout(timeout);
      clearTimeout(stableTimer);
      ctx.signal.removeEventListener("abort", run);
      settle();
    };
    const run = () => {
      try {
        assertCurrent(ctx);
        const count = segmentCount();
        if (count === 0 || count === lastCount) return;
        lastCount = count;
        clearTimeout(stableTimer);
        stableTimer = setTimeout(() => finish(resolve), config.stabilityMs);
      } catch (error) {
        finish(() => reject(error));
      }
    };
    const observer = observeDocument(run);
    const timeout = setTimeout(
      () =>
        finish(() =>
          reject(new TranscriptError("TIMEOUT", "Transcript segments did not finish loading.")),
        ),
      config.segmentsTimeoutMs,
    );
    ctx.signal.addEventListener("abort", run, { once: true });
    run();
  });
}

function injectHidingStyle(): HTMLStyleElement {
  const style = document.createElement("style");
  style.textContent = HIDE_PANEL_CSS;
  (document.head ?? document.documentElement).append(style);
  return style;
}

/**
 * Closes the panel we opened and waits for it to report hidden. Never throws: returns a
 * warning instead, so the caller can always go on to remove the hiding CSS.
 */
async function closeOurPanel(videoId: string, config: TranscriptConfig): Promise<string | null> {
  // After navigation the panel may belong to the new video; leave it alone.
  if (getVideoId() !== videoId) return null;

  const panel = findPanel();
  if (!panel) return "Could not find the transcript panel to close it.";
  if (isHidden(panel)) return null;

  const closeButton = panel.querySelector<HTMLElement>(SELECTORS.closeButton);
  if (!closeButton) return "Could not find the transcript panel's close button.";
  closeButton.click();

  try {
    await waitFor(
      () => isHidden(panel),
      config.closeTimeoutMs,
      () => new TranscriptError("TIMEOUT", "Transcript panel did not close."),
    );
    return null;
  } catch {
    return "The transcript panel did not report hidden after closing; it may still be open.";
  }
}

// ---- Extraction ----------------------------------------------------------------------

function buildResult(videoId: string, root: ParentNode, warnings: string[]): TranscriptExtraction {
  const { segments, skipped } = parseSegments(root);
  if (segments.length === 0) {
    throw skipped > 0
      ? new TranscriptError("MALFORMED", `All ${skipped} transcript segments were malformed.`)
      : new TranscriptError("EMPTY", "The transcript has no segments.");
  }
  if (skipped > 0) warnings.push(`Skipped ${skipped} malformed transcript segments.`);
  return { transcript: { videoId, segments }, warnings };
}

async function extract(
  ctx: Context,
  config: TranscriptConfig,
): Promise<TranscriptExtraction> {
  assertCurrent(ctx);
  const warnings: string[] = [];

  // Segments already in the DOM (we or the user loaded them earlier): no panel needed.
  // Segments cannot be tied to a video ID, so we rely on YouTube clearing them on
  // navigation and on the ID being unchanged since the request.
  const existing = findPanel();
  if (existing) {
    // A panel the user has open may still be loading.
    if (isExpanded(existing)) await waitForStableSegments(ctx, config);
    assertCurrent(ctx);
    return buildResult(ctx.videoId, document, warnings);
  }

  const button = await waitFor(
    () => document.querySelector<HTMLElement>(SELECTORS.openButton),
    config.buttonTimeoutMs,
    () => new TranscriptError("UNAVAILABLE", "No transcript button found for this video."),
    ctx,
  );

  const openPanel = document.querySelector(
    `${SELECTORS.anyPanel}[${VISIBILITY_ATTRIBUTE}="${EXPANDED}"]`,
  );
  if (openPanel) {
    throw new TranscriptError(
      "BLOCKED_BY_OTHER_PANEL",
      "Another panel is open; transcript retrieval deferred.",
    );
  }

  const style = injectHidingStyle();
  let result: TranscriptExtraction;
  try {
    button.click();
    await waitForStableSegments(ctx, config);
    assertCurrent(ctx);
    result = buildResult(ctx.videoId, document, warnings);
  } finally {
    try {
      const warning = await closeOurPanel(ctx.videoId, config);
      if (warning) warnings.push(warning);
    } finally {
      style.remove();
    }
  }

  assertCurrent(ctx);
  return result;
}

// ---- Public API ----------------------------------------------------------------------

interface ActiveExtraction {
  videoId: string;
  controller: AbortController;
  promise: Promise<TranscriptExtraction>;
}

let active: ActiveExtraction | null = null;

/**
 * Extracts the transcript of the current video. Requests for the video already being
 * extracted share one extraction; a request for a different video cancels the old one and
 * starts only after its cleanup has finished, so two runs never touch the panel at once.
 */
export function getTranscript(config: TranscriptConfig = DEFAULT_CONFIG): Promise<TranscriptExtraction> {
  const videoId = getVideoId();
  if (!videoId) {
    return Promise.reject(new TranscriptError("NOT_WATCH_PAGE", "Not on a video page."));
  }
  if (active?.videoId === videoId && !active.controller.signal.aborted) return active.promise;

  const previous = active;
  previous?.controller.abort();
  const controller = new AbortController();
  const promise = (async () => {
    await previous?.promise.catch(() => undefined);
    return extract({ videoId, signal: controller.signal }, config);
  })();

  const entry: ActiveExtraction = { videoId, controller, promise };
  active = entry;
  const clear = () => {
    if (active === entry) active = null;
  };
  promise.then(clear, clear);
  return promise;
}

/** Cancels any extraction in flight; its cleanup still runs. */
export function cancelTranscript(): void {
  active?.controller.abort();
}
