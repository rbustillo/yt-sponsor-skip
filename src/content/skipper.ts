import type { AnalysisState, SkipStatsState, SponsorSegment } from "../messages";

// Automatic skip engine. Runs in the content script, independently of the popup. It only
// ever acts on a validated analysis that belongs to the video and navigation generation
// currently on screen, and fails closed whenever ownership is uncertain. It only writes
// `currentTime`: playback speed and play/pause state are never touched.

/** The parts of HTMLVideoElement the engine uses, so tests can supply a fake. */
export type SkipVideo = EventTarget &
  Pick<HTMLVideoElement, "currentTime" | "duration" | "paused" | "ended" | "readyState" | "isConnected">;

export interface SkipNoticeInfo {
  sponsor: string;
  /** Actual seconds jumped. */
  seconds: number;
  onUndo(): void;
}

export interface SkipperDeps {
  getVideoId(): string | null;
  currentGeneration(): number;
  /** The player's current main video element, or null. Looked up on every call. */
  getVideo(): SkipVideo | null;
  isAdPlaying(): boolean;
  isLive(): boolean;
  getAnalysis(): AnalysisState;
  notice: { show(info: SkipNoticeInfo): void; clear(): void };
  onStatsChange(state: SkipStatsState): void;
}

const VIDEO_EVENTS = ["timeupdate", "seeked", "playing", "durationchange", "loadedmetadata"];
const TICK_MS = 500;
/** HTMLMediaElement.HAVE_CURRENT_DATA */
const HAVE_CURRENT_DATA = 2;
const EPSILON = 1e-3;

/**
 * Segments that are safe to skip: finite, forward, inside the video, and overlapping no
 * other segment. Both sides of an overlap are dropped, since neither can be trusted.
 */
export function usableSegments(segments: readonly SponsorSegment[], duration: number): SponsorSegment[] {
  const valid = segments.filter(
    (s) =>
      Number.isFinite(s.start) &&
      Number.isFinite(s.end) &&
      s.start >= 0 &&
      s.end > s.start &&
      s.end <= duration + EPSILON,
  );
  return valid.filter((a) => !valid.some((b) => b !== a && a.start < b.end && b.start < a.end));
}

const keyOf = (s: SponsorSegment) => `${s.start}-${s.end}`;

interface SkipRecord {
  videoId: string;
  generation: number;
  video: SkipVideo;
  key: string;
  /** Playback position immediately before the skip. */
  from: number;
  /** Seconds actually jumped. */
  saved: number;
  undone: boolean;
}

export function createSkipper(deps: SkipperDeps) {
  const session = crypto.randomUUID();
  let revision = 0;
  let enabled = false;
  let video: SkipVideo | null = null;
  let listeners: AbortController | null = null;
  /** A segment that must not be skipped until playback has left it (just skipped, or undone). */
  let suppressed: string | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let stats = freshStats();

  function freshStats(): SkipStatsState {
    return {
      session,
      generation: deps.currentGeneration(),
      revision: ++revision,
      videoId: deps.getVideoId(),
      skipped: 0,
      secondsSaved: 0,
    };
  }

  function currentStats(): SkipStatsState {
    if (stats.generation !== deps.currentGeneration() || stats.videoId !== deps.getVideoId()) {
      stats = freshStats();
    }
    return stats;
  }

  function adjustStats(skipped: number, seconds: number) {
    const base = currentStats();
    stats = {
      ...base,
      revision: ++revision,
      skipped: Math.max(0, base.skipped + skipped),
      secondsSaved: Math.max(0, base.secondsSaved + seconds),
    };
    deps.onStatsChange(stats);
  }

  function bind(next: SkipVideo | null) {
    listeners?.abort();
    listeners = null;
    video = next;
    suppressed = null;
    if (!next) return;
    listeners = new AbortController();
    for (const type of VIDEO_EVENTS) {
      next.addEventListener(type, evaluate, { signal: listeners.signal });
    }
  }

  /** Segments this video may be skipped over right now; empty unless ownership is certain. */
  function eligibleSegments(v: SkipVideo): SponsorSegment[] {
    const videoId = deps.getVideoId();
    const analysis = deps.getAnalysis();
    if (
      !videoId ||
      analysis.status !== "success" ||
      !analysis.analysis ||
      analysis.videoId !== videoId ||
      analysis.generation !== deps.currentGeneration()
    ) {
      return [];
    }
    if (!v.isConnected || v.paused || v.ended || v.readyState < HAVE_CURRENT_DATA) return [];
    if (deps.isLive() || deps.isAdPlaying()) return [];
    if (!Number.isFinite(v.duration) || v.duration <= 0) return [];
    return usableSegments(analysis.analysis.segments, v.duration);
  }

  function evaluate() {
    const current = deps.getVideo();
    if (current !== video) bind(current);
    if (!video) return;

    const from = video.currentTime;
    if (!Number.isFinite(from)) return;

    // Leaving the segment re-arms it, whether or not skipping is possible right now.
    if (suppressed !== null) {
      const [start, end] = suppressed.split("-").map(Number);
      if (from < start || from >= end) suppressed = null;
    }
    if (!enabled) return;

    const segment = eligibleSegments(video).find((s) => from >= s.start && from < s.end);
    if (!segment || suppressed === keyOf(segment)) return;

    // Suppress before seeking so the events the seek fires cannot trigger a second skip.
    suppressed = keyOf(segment);
    const target = video;
    target.currentTime = segment.end;
    const saved = target.currentTime - from;
    if (!(saved > 0)) return; // the seek did not take effect: fail closed, no notice or stats

    const record: SkipRecord = {
      videoId: deps.getVideoId()!,
      generation: deps.currentGeneration(),
      video: target,
      key: keyOf(segment),
      from,
      saved,
      undone: false,
    };
    adjustStats(1, saved);
    deps.notice.show({ sponsor: segment.sponsor, seconds: saved, onUndo: () => undo(record) });
  }

  function undo(record: SkipRecord): boolean {
    if (
      record.undone ||
      record.generation !== deps.currentGeneration() ||
      record.videoId !== deps.getVideoId() ||
      deps.getVideo() !== record.video ||
      video !== record.video ||
      !record.video.isConnected ||
      deps.isLive() ||
      deps.isAdPlaying()
    ) {
      return false;
    }
    record.undone = true;
    suppressed = record.key;
    record.video.currentTime = record.from;
    adjustStats(-1, -record.saved);
    deps.notice.clear();
    return true;
  }

  return {
    getStats: currentStats,

    setEnabled(value: boolean) {
      enabled = value;
      evaluate(); // playback may already be inside a sponsorship
    },

    /** Call after the transcript controller has started a new navigation generation. */
    navigationStarted() {
      suppressed = null;
      deps.notice.clear();
      stats = freshStats();
      deps.onStatsChange(stats);
    },

    /** The analysis state changed, e.g. a result arrived while playback is in a sponsorship. */
    analysisChanged: evaluate,

    start() {
      if (timer === null) timer = setInterval(evaluate, TICK_MS); // also notices a replaced element
      evaluate();
    },

    stop() {
      if (timer !== null) clearInterval(timer);
      timer = null;
      bind(null);
      deps.notice.clear();
    },
  };
}
