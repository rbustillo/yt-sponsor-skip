import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalysisState, Transcript, TranscriptState } from "../messages";
import { createAnalyzer, type AnalyzeReply, type AnalyzerDeps } from "./analysis";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

const transcriptFor = (videoId: string): Transcript => ({
  videoId,
  segments: [{ start: 0, text: "hi" }],
});

const okReply = (label = "Acme"): AnalyzeReply => ({
  ok: true,
  data: {
    analysis: { segments: [{ start: 0, end: 10, sponsor: label, reason: "r" }] },
    model: "m",
    elapsedMs: 5,
    usage: { inputTokens: 1, outputTokens: 2 },
    warnings: [],
  },
});

function setup() {
  const env = {
    videoId: "A" as string | null,
    generation: 1,
    transcriptState: undefined as unknown as TranscriptState,
    requests: [] as { requestId: string; transcript: Transcript; d: ReturnType<typeof deferred<AnalyzeReply>> }[],
    cancelled: [] as string[],
    changes: [] as AnalysisState[],
  };
  const successState = (): TranscriptState => ({
    session: "s",
    generation: env.generation,
    revision: 1,
    videoId: env.videoId,
    status: "success",
    transcript: env.videoId ? transcriptFor(env.videoId) : undefined,
    incomplete: false,
    warnings: [],
  });
  env.transcriptState = successState();

  const deps: AnalyzerDeps = {
    getVideoId: () => env.videoId,
    currentGeneration: () => env.generation,
    getTranscriptState: () => env.transcriptState,
    getDuration: () => 100,
    analyze: (request) => {
      const d = deferred<AnalyzeReply>();
      env.requests.push({ ...request, d });
      return d.promise;
    },
    cancel: (id) => env.cancelled.push(id),
    onChange: (state) => env.changes.push(state),
  };
  const analyzer = createAnalyzer(deps);
  /** Simulates a navigation to `videoId` with a fresh successful transcript. */
  const navigate = (videoId: string) => {
    env.generation++;
    env.videoId = videoId;
    analyzer.navigationStarted();
    env.transcriptState = successState();
  };
  return { env, analyzer, navigate, successState };
}

let t: ReturnType<typeof setup>;
beforeEach(() => {
  t = setup();
});

describe("analyzer", () => {
  it("analyzes an owned, complete transcript and publishes the result", async () => {
    t.analyzer.start();
    expect(t.analyzer.getState().status).toBe("analyzing");
    expect(t.env.requests[0].transcript.videoId).toBe("A");

    t.env.requests[0].d.resolve(okReply());
    await flush();
    const state = t.analyzer.getState();
    expect(state).toMatchObject({ status: "success", videoId: "A", model: "m", generation: 1 });
    expect(state.analysis?.segments).toHaveLength(1);
  });

  it("prevents duplicate simultaneous requests", () => {
    t.analyzer.start();
    t.analyzer.start();
    t.analyzer.start();
    expect(t.env.requests).toHaveLength(1);
  });

  it("allows an explicit re-run after the previous request finished", async () => {
    t.analyzer.start();
    t.env.requests[0].d.resolve(okReply());
    await flush();
    t.analyzer.start();
    expect(t.env.requests).toHaveLength(2);
  });

  describe("eligibility (no request is sent)", () => {
    const cases: [string, (t: ReturnType<typeof setup>) => void][] = [
      ["no transcript yet", (s) => (s.env.transcriptState = { ...s.successState(), status: "idle", transcript: undefined })],
      ["a loading transcript", (s) => (s.env.transcriptState = { ...s.successState(), status: "loading" })],
      ["an incomplete transcript", (s) => (s.env.transcriptState = { ...s.successState(), incomplete: true })],
      ["a transcript from another generation", (s) => (s.env.transcriptState = { ...s.successState(), generation: 0 })],
      ["a transcript for another video", (s) => (s.env.transcriptState = { ...s.successState(), videoId: "B" })],
      [
        "a transcript object belonging to another video",
        (s) => (s.env.transcriptState = { ...s.successState(), transcript: transcriptFor("B") }),
      ],
    ];
    it.each(cases)("refuses %s", (_name, arrange) => {
      arrange(t);
      t.analyzer.start();
      expect(t.analyzer.getState().status).toBe("error");
      expect(t.env.requests).toHaveLength(0);
    });
  });

  it("cancels the request and discards its result when navigation starts", async () => {
    t.analyzer.start();
    const first = t.env.requests[0];
    t.navigate("B");
    expect(t.env.cancelled).toEqual([first.requestId]);
    expect(t.analyzer.getState()).toMatchObject({ status: "idle", videoId: null });

    first.d.resolve(okReply("from A"));
    await flush();
    expect(t.analyzer.getState().status).toBe("idle");
    expect(t.analyzer.getState().analysis).toBeUndefined();
  });

  it("never attaches video A's late analysis to video B, even when B is analyzing", async () => {
    t.analyzer.start();
    const forA = t.env.requests[0];
    t.navigate("B");
    t.analyzer.start();
    const forB = t.env.requests[1];

    forA.d.resolve(okReply("A sponsor"));
    await flush();
    expect(t.analyzer.getState()).toMatchObject({ status: "analyzing", videoId: "B" });

    forB.d.resolve(okReply("B sponsor"));
    await flush();
    expect(t.analyzer.getState().analysis?.segments[0].sponsor).toBe("B sponsor");
    expect(t.analyzer.getState().videoId).toBe("B");
  });

  it("survives A -> B -> A: the old A request is dropped despite the same video ID", async () => {
    t.analyzer.start();
    const firstA = t.env.requests[0];
    t.navigate("B");
    t.navigate("A");
    t.analyzer.start();
    const secondA = t.env.requests[1];

    firstA.d.resolve(okReply("stale"));
    await flush();
    expect(t.analyzer.getState().status).toBe("analyzing");

    secondA.d.resolve(okReply("fresh"));
    await flush();
    expect(t.analyzer.getState().analysis?.segments[0].sponsor).toBe("fresh");
  });

  it("reports API errors without inventing segments", async () => {
    t.analyzer.start();
    t.env.requests[0].d.resolve({ ok: false, error: { code: "RATE_LIMITED", message: "Quota exceeded" } });
    await flush();
    expect(t.analyzer.getState()).toMatchObject({ status: "error", message: "Quota exceeded" });
    expect(t.analyzer.getState().analysis).toBeUndefined();
  });

  it("reports a stopped background worker", async () => {
    t.analyzer.start();
    t.env.requests[0].d.reject(new Error("The message port closed before a response was received."));
    await flush();
    expect(t.analyzer.getState().status).toBe("error");
    expect(t.analyzer.getState().message).toMatch(/background worker/);
  });

  it("stamps states with increasing revisions", async () => {
    t.analyzer.start();
    t.env.requests[0].d.resolve(okReply());
    await flush();
    const revisions = t.env.changes.map((s) => s.revision);
    expect(revisions).toEqual([...revisions].sort((a, b) => a - b));
    expect(new Set(revisions).size).toBe(revisions.length);
    vi.restoreAllMocks();
  });
});
