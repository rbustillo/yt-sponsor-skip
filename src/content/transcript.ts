import type { Transcript, TranscriptSegment } from "../messages";
import { getVideoId, isLiveStream } from "./video";

// YouTube lazy-loads transcripts: a fresh video has none in the DOM until the transcript
// panel is opened. We open it programmatically while hiding it with temporary CSS, read
// the segments, close it, and remove the CSS. None of these selectors are a public
// interface, so every YouTube-specific string lives here.

const SELECTORS = {
  watchContainer: "ytd-watch-flexy",
  openButton: "ytd-video-description-transcript-section-renderer #primary-button button",
  panel: "ytd-engagement-panel-section-list-renderer:has(transcript-segment-view-model)",
  anyPanel: "ytd-engagement-panel-section-list-renderer",
  closeButton: "#visibility-button button",
  segment: "transcript-segment-view-model",
  timestamp: ".ytwTranscriptSegmentViewModelTimestamp",
  text: 'span[role="text"]',
} as const;

const WATCH_VIDEO_ID_ATTRIBUTE = "video-id";
const VISIBILITY_ATTRIBUTE = "visibility";
const EXPANDED = "ENGAGEMENT_PANEL_VISIBILITY_EXPANDED";
const HIDDEN = "ENGAGEMENT_PANEL_VISIBILITY_HIDDEN";

// The panels that can show a transcript or its loading spinner: the unnamed panel, the
// named modern transcript panel, the sync-scroll panel, and any panel holding segments.
// Used both to hide them and to decide that an expanded panel is the one we opened.
const TRANSCRIPT_PANEL_SELECTORS = [
  `${SELECTORS.anyPanel}:not([target-id])`,
  `${SELECTORS.anyPanel}[target-id="PAmodern_transcript_view"]`,
  `${SELECTORS.anyPanel}[is-sync-scroll-panel]`,
  SELECTORS.panel,
].join(",\n");

const HIDE_PANEL_CSS = `
${TRANSCRIPT_PANEL_SELECTORS} {
  display: none !important;
}`;

export interface TranscriptConfig {
  /** How long the destination page and its transcript button may take to become ready. */
  buttonTimeoutMs: number;
  /** How long segments may take to appear and settle after opening the panel. */
  segmentsTimeoutMs: number;
  /** Segment count must stay unchanged this long to count as fully loaded. A heuristic. */
  stabilityMs: number;
  /** How long the panel may take to report hidden after we ask it to close. */
  closeTimeoutMs: number;
  /** How long a deferred extraction waits for the blocking panel to close. */
  deferredTimeoutMs: number;
}

export const DEFAULT_CONFIG: TranscriptConfig = {
  buttonTimeoutMs: 8000,
  segmentsTimeoutMs: 10000,
  stabilityMs: 150,
  closeTimeoutMs: 3000,
  deferredTimeoutMs: 10 * 60 * 1000,
};

export type TranscriptErrorCode =
  | "NOT_WATCH_PAGE"
  | "UNAVAILABLE" // no owned transcript button appeared (no transcript, or unsupported layout)
  | "LIVE_STREAM" // active livestreams are unsupported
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
  /** Some segments were dropped as malformed, so the transcript has gaps. */
  incomplete: boolean;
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

/** Reads segment elements in the order given. Text is kept as displayed (trimmed). */
export function parseRows(rows: Iterable<Element>): ParsedSegments {
  const segments: TranscriptSegment[] = [];
  let skipped = 0;

  for (const el of rows) {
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

export function parseSegments(root: ParentNode): ParsedSegments {
  return parseRows(root.querySelectorAll(SELECTORS.segment));
}

// ---- Navigation generations ----------------------------------------------------------
//
// After the URL changes YouTube keeps the previous video's transcript DOM mounted until
// it swaps in the destination's, and the URL and player ID both change before that swap.
// So neither identifies who owns a transcript node. Instead every navigation gets a
// generation. At its start we snapshot the transcript nodes that exist (all of them
// belong to the page being left) and treat those as stale for the whole generation. A
// node is the destination's only if it was created after that snapshot, inside a watch
// container whose own video ID, when it has one, matches the URL. Everything async checks
// its generation before acting or publishing, which also covers A -> B -> A.

interface Navigation {
  generation: number;
  /** The video this generation was bound to, set once the destination page is known. */
  videoId: string | null;
  controller: AbortController;
  /** Nodes known to belong to an earlier page or to an abandoned extraction. */
  stale: WeakSet<Element>;
  inflight?: Promise<TranscriptExtraction>;
}

let navigation: Navigation = {
  generation: 1,
  videoId: null,
  controller: new AbortController(),
  stale: new WeakSet(),
};
let tail: Promise<unknown> = Promise.resolve();

export function currentGeneration(): number {
  return navigation.generation;
}

/** Call at `yt-navigate-start`: cancels the previous generation's work and marks the
 *  transcript nodes currently in the DOM as belonging to the page being left. */
export function beginNavigation(): number {
  navigation.controller.abort();
  const stale = new WeakSet<Element>();
  for (const el of document.querySelectorAll(`${SELECTORS.openButton}, ${SELECTORS.segment}`)) {
    stale.add(el);
  }
  navigation = {
    generation: navigation.generation + 1,
    videoId: null,
    controller: new AbortController(),
    stale,
  };
  return navigation.generation;
}

/** Call at `yt-navigate-finish`. Binds the generation to the current video, and starts a
 *  new generation if the video changed without a start event. Returns true in that case. */
export function syncNavigation(): boolean {
  const videoId = getVideoId();
  if (navigation.videoId !== null && navigation.videoId !== videoId) {
    beginNavigation();
    navigation.videoId = videoId;
    return true;
  }
  navigation.videoId ??= videoId;
  return false;
}

// ---- DOM helpers ---------------------------------------------------------------------

interface Context {
  generation: number;
  videoId: string;
  signal: AbortSignal;
  stale: WeakSet<Element>;
}

function assertCurrent(ctx: Context): void {
  if (ctx.signal.aborted || ctx.generation !== navigation.generation) {
    throw new TranscriptError("CANCELLED", "Extraction was cancelled by navigation.");
  }
  if (getVideoId() !== ctx.videoId) {
    throw new TranscriptError("NAVIGATED", "The video changed during extraction.");
  }
}

const isExpanded = (el: Element) => el.getAttribute(VISIBILITY_ATTRIBUTE) === EXPANDED;
const isHidden = (el: Element) => el.getAttribute(VISIBILITY_ATTRIBUTE) === HIDDEN;

function isStale(ctx: Context, el: Element): boolean {
  if (ctx.stale.has(el)) return true;
  const panel = el.closest(SELECTORS.anyPanel);
  return panel !== null && ctx.stale.has(panel);
}

/** The destination's watch container exists and, if it reports a video ID, agrees. */
function watchContainerReady(ctx: Context): boolean {
  const container = document.querySelector(SELECTORS.watchContainer);
  if (!container) return false;
  const id = container.getAttribute(WATCH_VIDEO_ID_ATTRIBUTE);
  return id === null || id === ctx.videoId;
}

function ownedButton(ctx: Context): HTMLElement | null {
  for (const button of document.querySelectorAll<HTMLElement>(SELECTORS.openButton)) {
    if (!isStale(ctx, button)) return button;
  }
  return null;
}

interface FoundRows {
  panel: Element;
  rows: Element[];
}

function ownedRowsIn(ctx: Context, panel: Element): FoundRows | null {
  const rows = Array.from(panel.querySelectorAll(SELECTORS.segment)).filter(
    (row) => !isStale(ctx, row),
  );
  return rows.length > 0 ? { panel, rows } : null;
}

/** Rows that appeared after the navigation snapshot, in any non-stale transcript panel. */
function ownedRowsAnywhere(ctx: Context): FoundRows | null {
  for (const panel of document.querySelectorAll(SELECTORS.panel)) {
    if (isStale(ctx, panel)) continue;
    const found = ownedRowsIn(ctx, panel);
    if (found) return found;
  }
  return null;
}

const expandedPanels = () =>
  Array.from(document.querySelectorAll(SELECTORS.anyPanel)).filter(isExpanded);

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

const sameFound = (a: FoundRows | null, b: FoundRows | null) =>
  a?.panel === b?.panel &&
  a?.rows.length === b?.rows.length &&
  a?.rows[0] === b?.rows[0] &&
  a?.rows[a.rows.length - 1] === b?.rows[b.rows.length - 1];

/**
 * Resolves with the rows once they exist and have not changed (count, panel, first or
 * last row) for `stabilityMs`. Any change, including a drop to zero or the panel being
 * replaced, cancels the pending stability timer. Stability is a heuristic: it shows the
 * list stopped growing, not that it is complete.
 */
function waitForStableRows(
  ctx: Context,
  config: TranscriptConfig,
  find: () => FoundRows | null,
  track?: () => void,
): Promise<Element[]> {
  return new Promise<Element[]>((resolve, reject) => {
    let last: FoundRows | null = null;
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
        track?.();
        const found = find();
        if (sameFound(found, last)) return;
        last = found;
        clearTimeout(stableTimer);
        stableTimer = undefined;
        if (!found) return;
        stableTimer = setTimeout(() => {
          const latest = find();
          if (latest && sameFound(latest, found)) finish(() => resolve(latest.rows));
          else run();
        }, config.stabilityMs);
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

/** Expanded panels of the kind we hide are ours: we verified none was open before clicking. */
function trackOwnedPanels(ctx: Context, owned: Set<Element>): void {
  for (const panel of expandedPanels()) {
    if (panel.matches(TRANSCRIPT_PANEL_SELECTORS) && !isStale(ctx, panel)) owned.add(panel);
  }
}

/**
 * Closes the panels we opened (tracked from the moment of the click) and waits for them to
 * report hidden. Never throws: problems become warnings, so the caller always goes on to
 * remove the hiding CSS. Panels the user opened are never in `owned`.
 */
async function closeOwnedPanels(
  ctx: Context,
  owned: Set<Element>,
  config: TranscriptConfig,
  warnings: string[],
): Promise<void> {
  trackOwnedPanels(ctx, owned);

  // If navigation superseded this run, a late response may still fill the panel we are
  // abandoning; keep a later extraction from mistaking those rows for its own.
  if (ctx.generation !== navigation.generation) {
    for (const panel of owned) navigation.stale.add(panel);
  }

  const open = Array.from(owned).filter((panel) => panel.isConnected && isExpanded(panel));
  const closing: Promise<void>[] = [];
  for (const panel of open) {
    const closeButton = panel.querySelector<HTMLElement>(SELECTORS.closeButton);
    if (!closeButton) {
      warnings.push("Could not find the transcript panel's close button.");
      continue;
    }
    closeButton.click();
    closing.push(
      waitFor(
        () => isHidden(panel) || !panel.isConnected,
        config.closeTimeoutMs,
        () => new TranscriptError("TIMEOUT", "Transcript panel did not close."),
      ).then(
        () => undefined,
        () => {
          warnings.push(
            "The transcript panel did not report hidden after closing; it may still be open.",
          );
        },
      ),
    );
  }
  await Promise.all(closing);
}

// ---- Extraction ----------------------------------------------------------------------

function buildResult(videoId: string, rows: Element[], warnings: string[]): TranscriptExtraction {
  const { segments, skipped } = parseRows(rows);
  if (segments.length === 0) {
    throw skipped > 0
      ? new TranscriptError("MALFORMED", `All ${skipped} transcript segments were malformed.`)
      : new TranscriptError("EMPTY", "The transcript has no segments.");
  }
  if (skipped > 0) warnings.push(`Skipped ${skipped} malformed transcript segments.`);
  return { transcript: { videoId, segments }, warnings, incomplete: skipped > 0 };
}

type Ready = { kind: "rows"; found: FoundRows } | { kind: "button"; button: HTMLElement };

async function extract(ctx: Context, config: TranscriptConfig): Promise<TranscriptExtraction> {
  assertCurrent(ctx);
  const warnings: string[] = [];

  // Wait until the destination page owns something we can use: rows it loaded itself
  // (user-opened or from an earlier run), or its own transcript button. Leftovers of the
  // previous page never qualify, so we simply keep waiting for YouTube to swap them out.
  const ready = await waitFor<Ready>(
    () => {
      if (!watchContainerReady(ctx)) return false;
      if (isLiveStream()) {
        throw new TranscriptError("LIVE_STREAM", "Active livestreams are not supported.");
      }
      const found = ownedRowsAnywhere(ctx);
      if (found) return { kind: "rows", found };
      const button = ownedButton(ctx);
      return button ? { kind: "button", button } : false;
    },
    config.buttonTimeoutMs,
    () =>
      new TranscriptError(
        "UNAVAILABLE",
        "No transcript button found for this video (or the page did not finish loading).",
      ),
    ctx,
  );

  if (ready.kind === "rows") {
    // A panel the user has open may still be loading.
    const rows = isExpanded(ready.found.panel)
      ? await waitForStableRows(ctx, config, () => ownedRowsAnywhere(ctx))
      : ready.found.rows;
    assertCurrent(ctx);
    return buildResult(ctx.videoId, rows, warnings);
  }

  if (expandedPanels().length > 0) {
    throw new TranscriptError(
      "BLOCKED_BY_OTHER_PANEL",
      "Another panel is open; transcript retrieval deferred.",
    );
  }

  const owned = new Set<Element>();
  const ownedRows = () => {
    for (const panel of owned) {
      if (!panel.isConnected) continue;
      const found = ownedRowsIn(ctx, panel);
      if (found) return found;
    }
    return null;
  };

  const style = injectHidingStyle();
  let result: TranscriptExtraction;
  try {
    ready.button.click();
    const rows = await waitForStableRows(ctx, config, ownedRows, () => trackOwnedPanels(ctx, owned));
    assertCurrent(ctx);
    result = buildResult(ctx.videoId, rows, warnings);
  } finally {
    try {
      await closeOwnedPanels(ctx, owned, config, warnings);
    } finally {
      style.remove();
    }
  }

  assertCurrent(ctx);
  return result;
}

// ---- Public API ----------------------------------------------------------------------

function currentContext(): Context | null {
  const videoId = getVideoId();
  if (!videoId) return null;
  navigation.videoId ??= videoId;
  return {
    generation: navigation.generation,
    videoId,
    signal: navigation.controller.signal,
    stale: navigation.stale,
  };
}

/**
 * Extracts the transcript of the current video for the current navigation generation.
 * Callers in the same generation share one extraction. Extractions run strictly one at a
 * time: a new one starts only after the previous one has finished its cleanup.
 */
export function getTranscript(
  config: TranscriptConfig = DEFAULT_CONFIG,
): Promise<TranscriptExtraction> {
  const ctx = currentContext();
  if (!ctx) return Promise.reject(new TranscriptError("NOT_WATCH_PAGE", "Not on a video page."));

  const nav = navigation;
  if (nav.inflight) return nav.inflight;

  const run = tail.then(() => extract(ctx, config));
  const clear = () => {
    if (nav.inflight === run) nav.inflight = undefined;
  };
  nav.inflight = run;
  tail = run.then(clear, clear);
  return run;
}

/**
 * Resolves once no engagement panel is expanded, so a deferred extraction can resume.
 * Bounded by `deferredTimeoutMs`, and rejects if the navigation generation ends first.
 */
export function waitForPanelsClear(config: TranscriptConfig = DEFAULT_CONFIG): Promise<void> {
  const ctx = currentContext();
  if (!ctx) return Promise.reject(new TranscriptError("NOT_WATCH_PAGE", "Not on a video page."));
  return waitFor(
    () => expandedPanels().length === 0,
    config.deferredTimeoutMs,
    () => new TranscriptError("TIMEOUT", "Gave up waiting for the open panel to close."),
    ctx,
  ).then(() => undefined);
}
