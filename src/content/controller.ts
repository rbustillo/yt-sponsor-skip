import type { TranscriptState } from "../messages";
import { TranscriptError, type TranscriptExtraction } from "./transcript";

// Owns the transcript state for the current navigation generation and decides when to
// extract. Everything it depends on is injected so the logic can be tested without a
// browser. Results are published only if their generation is still current, so late
// responses from a previous page (including A -> B -> A) are dropped.

export interface ControllerDeps {
  getVideoId(): string | null;
  currentGeneration(): number;
  beginNavigation(): number;
  /** Returns true if it had to start a new generation because the video changed. */
  syncNavigation(): boolean;
  getTranscript(): Promise<TranscriptExtraction>;
  waitForPanelsClear(): Promise<void>;
  onChange(state: TranscriptState): void;
}

export function createController(deps: ControllerDeps) {
  const session = crypto.randomUUID();
  let revision = 0;
  let inflightGeneration: number | null = null;
  let resumeGeneration: number | null = null;
  let state: TranscriptState = make({ status: "idle" });

  function make(fields: Partial<TranscriptState> & Pick<TranscriptState, "status">): TranscriptState {
    return {
      session,
      generation: deps.currentGeneration(),
      revision: ++revision,
      videoId: deps.getVideoId(),
      warnings: [],
      ...fields,
    };
  }

  function publish(next: TranscriptState) {
    state = next;
    deps.onChange(state);
  }

  function describe(error: unknown, generation: number): Partial<TranscriptState> & Pick<TranscriptState, "status"> {
    const message = error instanceof Error ? error.message : String(error);
    const code = error instanceof TranscriptError ? error.code : null;
    switch (code) {
      case "UNAVAILABLE":
      case "EMPTY":
        return { status: "unavailable", message };
      case "LIVE_STREAM":
        return { status: "unsupported", message };
      case "BLOCKED_BY_OTHER_PANEL":
        armResume(generation);
        return { status: "deferred", message };
      case "CANCELLED":
      case "NAVIGATED":
        return { status: "idle", message };
      default:
        return { status: "error", message };
    }
  }

  function start(): TranscriptState | null {
    const videoId = deps.getVideoId();
    if (!videoId) return null;
    const generation = deps.currentGeneration();
    if (inflightGeneration === generation) return state;

    inflightGeneration = generation;
    publish(make({ status: "loading", videoId }));
    const startedAt = performance.now();
    const elapsedMs = () => Math.round(performance.now() - startedAt);

    deps.getTranscript().then(
      ({ transcript, warnings, incomplete }) => {
        settle(generation, () =>
          transcript.videoId === deps.getVideoId()
            ? make({
                status: "success",
                transcript,
                warnings,
                incomplete,
                elapsedMs: elapsedMs(),
                jsonBytes: new TextEncoder().encode(JSON.stringify(transcript)).length,
              })
            : null,
        );
      },
      (error) => settle(generation, () => make({ ...describe(error, generation), elapsedMs: elapsedMs() })),
    );
    return state;
  }

  function settle(generation: number, build: () => TranscriptState | null) {
    if (inflightGeneration === generation) inflightGeneration = null;
    if (generation !== deps.currentGeneration()) return;
    const next = build();
    if (next) publish(next);
  }

  // Resume a deferred extraction once the blocking panel closes, provided we are still on
  // the same navigation generation. One pending wait per generation, bounded by a timeout.
  function armResume(generation: number) {
    if (resumeGeneration === generation) return;
    resumeGeneration = generation;
    deps.waitForPanelsClear().then(
      () => {
        if (resumeGeneration !== generation) return;
        resumeGeneration = null;
        if (deps.currentGeneration() === generation && state.status === "deferred") start();
      },
      () => {
        if (resumeGeneration === generation) resumeGeneration = null;
      },
    );
  }

  return {
    /** `yt-navigate-start`: drop everything belonging to the page being left. */
    navigationStarted() {
      deps.beginNavigation();
      inflightGeneration = null;
      resumeGeneration = null;
      publish(make({ status: "idle", videoId: null, message: "Navigating." }));
    },

    /** `yt-navigate-finish` (and initial load): extract automatically for this video. */
    navigationFinished() {
      if (deps.syncNavigation()) {
        inflightGeneration = null;
        resumeGeneration = null;
        publish(make({ status: "idle" }));
      }
      // Automatic extraction runs at most once per generation; later attempts are manual.
      if (state.generation === deps.currentGeneration() && state.status !== "idle") return;
      start();
    },

    getState: () => state,

    /** Manual extraction or retry. Joins an extraction already in flight. */
    extract: start,
  };
}
