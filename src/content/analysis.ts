import type { AnalysisState, AnalyzeResult, BackgroundError, Transcript, TranscriptState } from "../messages";

// Owns the sponsorship analysis state for the current navigation generation. Like the
// transcript controller, its dependencies are injected for testing. An analysis belongs to
// the video and generation it started under: if either changes, the request is cancelled
// and its result discarded, so video A's analysis can never be shown for video B.
// Analysis only ever starts from an explicit call; nothing here is automatic.

export type AnalyzeReply =
  | { ok: true; data: AnalyzeResult }
  | { ok: false; error: BackgroundError };

export interface AnalyzerDeps {
  getVideoId(): string | null;
  currentGeneration(): number;
  getTranscriptState(): TranscriptState;
  getDuration(): number | null;
  /** Sends the request to the background worker. Rejects if the worker is unreachable. */
  analyze(request: { requestId: string; transcript: Transcript; duration: number | null }): Promise<AnalyzeReply>;
  cancel(requestId: string): void;
  onChange(state: AnalysisState): void;
}

export function createAnalyzer(deps: AnalyzerDeps) {
  const session = crypto.randomUUID();
  let revision = 0;
  let inflight: { generation: number; requestId: string } | null = null;
  let state = make({ status: "idle" });

  function make(fields: Partial<AnalysisState> & Pick<AnalysisState, "status">): AnalysisState {
    return {
      session,
      generation: deps.currentGeneration(),
      revision: ++revision,
      videoId: deps.getVideoId(),
      warnings: [],
      ...fields,
    };
  }

  function publish(next: AnalysisState) {
    state = next;
    deps.onChange(state);
  }

  /** The transcript must be a complete extraction owned by this video and generation. */
  function eligibleTranscript(): Transcript | null {
    const ts = deps.getTranscriptState();
    const videoId = deps.getVideoId();
    const ok =
      ts.status === "success" &&
      ts.transcript !== undefined &&
      ts.incomplete !== true &&
      videoId !== null &&
      ts.videoId === videoId &&
      ts.transcript.videoId === videoId &&
      ts.generation === deps.currentGeneration();
    return ok ? ts.transcript! : null;
  }

  function start(): AnalysisState {
    const generation = deps.currentGeneration();
    if (inflight?.generation === generation) return state; // duplicate request

    const transcript = eligibleTranscript();
    if (!transcript) {
      publish(
        make({
          status: "error",
          message: "No complete transcript is available for this video. Extract one first.",
        }),
      );
      return state;
    }

    const videoId = transcript.videoId;
    const requestId = crypto.randomUUID();
    inflight = { generation, requestId };
    publish(make({ status: "analyzing", videoId }));

    const stillCurrent = () =>
      deps.currentGeneration() === generation && deps.getVideoId() === videoId;
    const settle = (build: () => AnalysisState) => {
      if (inflight?.requestId === requestId) inflight = null;
      if (stillCurrent()) publish(build());
    };

    deps.analyze({ requestId, transcript, duration: deps.getDuration() }).then(
      (reply) =>
        settle(() =>
          reply.ok
            ? make({
                status: "success",
                videoId,
                analysis: reply.data.analysis,
                model: reply.data.model,
                elapsedMs: reply.data.elapsedMs,
                usage: reply.data.usage,
                warnings: reply.data.warnings,
                diagnostics: reply.data.diagnostics,
                debug: reply.data.debug,
              })
            : make({ status: "error", videoId, message: reply.error.message, debug: reply.error.debug }),
        ),
      () =>
        settle(() =>
          make({
            status: "error",
            videoId,
            message: "The background worker stopped before answering. Try again.",
          }),
        ),
    );
    return state;
  }

  return {
    getState: () => state,
    start,

    /** Call right after the transcript controller starts a new navigation generation. */
    navigationStarted() {
      if (inflight) deps.cancel(inflight.requestId);
      inflight = null;
      publish(make({ status: "idle", videoId: null }));
    },
  };
}
