import { beforeEach, describe, expect, it } from "vitest";
import type { Transcript, TranscriptState } from "../messages";
import { createController, type ControllerDeps } from "./controller";
import { TranscriptError, type TranscriptExtraction } from "./transcript";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const extraction = (videoId: string, text = "hi"): TranscriptExtraction => ({
  transcript: { videoId, segments: [{ start: 1, text }] } satisfies Transcript,
  warnings: [],
  incomplete: false,
});

const flush = () => new Promise((r) => setTimeout(r, 0));

/** A fake navigation layer plus a queue of controllable extraction results. */
function setup() {
  const env = {
    videoId: "A" as string | null,
    generation: 1,
    extractions: [] as ReturnType<typeof deferred<TranscriptExtraction>>[],
    waits: [] as ReturnType<typeof deferred<void>>[],
    changes: [] as TranscriptState[],
    unnoticedChange: false,
  };
  const deps: ControllerDeps = {
    getVideoId: () => env.videoId,
    currentGeneration: () => env.generation,
    beginNavigation: () => ++env.generation,
    syncNavigation: () => {
      const changed = env.unnoticedChange;
      if (changed) env.generation++;
      env.unnoticedChange = false;
      return changed;
    },
    getTranscript: () => {
      const d = deferred<TranscriptExtraction>();
      env.extractions.push(d);
      return d.promise;
    },
    waitForPanelsClear: () => {
      const d = deferred<void>();
      env.waits.push(d);
      return d.promise;
    },
    onChange: (state) => env.changes.push(state),
  };
  return { env, controller: createController(deps) };
}

let t: ReturnType<typeof setup>;
beforeEach(() => {
  t = setup();
});

describe("transcript controller", () => {
  it("extracts automatically once per generation and publishes success", async () => {
    t.controller.navigationFinished();
    t.controller.navigationFinished(); // duplicate finish event
    expect(t.env.extractions).toHaveLength(1);
    expect(t.controller.getState().status).toBe("loading");

    t.env.extractions[0].resolve(extraction("A"));
    await flush();
    const state = t.controller.getState();
    expect(state).toMatchObject({ status: "success", videoId: "A", generation: 1 });
    expect(state.jsonBytes).toBeGreaterThan(0);

    t.controller.navigationFinished(); // still the same generation: no second automatic run
    expect(t.env.extractions).toHaveLength(1);
  });

  it("prevents duplicate manual extractions while one is in flight", () => {
    t.controller.navigationFinished();
    t.controller.extract();
    t.controller.extract();
    expect(t.env.extractions).toHaveLength(1);
  });

  it("allows an explicit retry after a failure, but never retries by itself", async () => {
    t.controller.navigationFinished();
    t.env.extractions[0].reject(new TranscriptError("TIMEOUT", "slow"));
    await flush();
    expect(t.controller.getState()).toMatchObject({ status: "error", message: "slow" });
    expect(t.env.extractions).toHaveLength(1);

    t.controller.extract();
    expect(t.env.extractions).toHaveLength(2);
  });

  it("clears the previous transcript the moment navigation starts", async () => {
    t.controller.navigationFinished();
    t.env.extractions[0].resolve(extraction("A"));
    await flush();
    expect(t.controller.getState().transcript).toBeDefined();

    t.controller.navigationStarted();
    expect(t.controller.getState()).toMatchObject({ status: "idle", videoId: null, generation: 2 });
    expect(t.controller.getState().transcript).toBeUndefined();
  });

  it("drops a late result from an earlier generation, including on A -> B -> A", async () => {
    t.controller.navigationFinished(); // generation 1, video A
    t.controller.navigationStarted(); // -> B
    t.env.videoId = "B";
    t.controller.navigationStarted(); // -> A again
    t.env.videoId = "A";
    t.controller.navigationFinished(); // generation 3, video A
    expect(t.env.extractions).toHaveLength(2);

    t.env.extractions[0].resolve(extraction("A", "from generation 1")); // same ID, old generation
    await flush();
    expect(t.controller.getState().status).toBe("loading");
    expect(t.controller.getState().transcript).toBeUndefined();

    t.env.extractions[1].resolve(extraction("A", "from generation 3"));
    await flush();
    expect(t.controller.getState().transcript?.segments[0].text).toBe("from generation 3");
  });

  it("does not publish a transcript whose video no longer matches the URL", async () => {
    t.controller.navigationFinished();
    t.env.videoId = "B"; // URL moved on without any event
    t.env.extractions[0].resolve(extraction("A"));
    await flush();
    expect(t.controller.getState().status).toBe("loading");
  });

  it("starts a new generation when the video changed without a navigation event", () => {
    t.controller.navigationFinished();
    t.env.videoId = "B";
    t.env.unnoticedChange = true;
    t.controller.navigationFinished();
    expect(t.env.generation).toBe(2);
    expect(t.env.extractions).toHaveLength(2);
  });

  it("goes regular -> livestream -> regular: unsupported, cleared, then recovered", async () => {
    t.controller.navigationFinished();
    t.env.extractions[0].resolve(extraction("A"));
    await flush();

    t.controller.navigationStarted();
    expect(t.controller.getState().transcript).toBeUndefined();
    t.env.videoId = "LIVE";
    t.controller.navigationFinished();
    t.env.extractions[1].reject(new TranscriptError("LIVE_STREAM", "live"));
    await flush();
    expect(t.controller.getState()).toMatchObject({ status: "unsupported", videoId: "LIVE" });
    expect(t.controller.getState().transcript).toBeUndefined();

    t.controller.navigationStarted();
    t.env.videoId = "C";
    t.controller.navigationFinished();
    t.env.extractions[2].resolve(extraction("C"));
    await flush();
    expect(t.controller.getState()).toMatchObject({ status: "success", videoId: "C" });
  });

  it("maps unavailable and empty transcripts to unavailable", async () => {
    t.controller.navigationFinished();
    t.env.extractions[0].reject(new TranscriptError("UNAVAILABLE", "none"));
    await flush();
    expect(t.controller.getState().status).toBe("unavailable");
  });

  describe("deferred extraction", () => {
    beforeEach(async () => {
      t.controller.navigationFinished();
      t.env.extractions[0].reject(new TranscriptError("BLOCKED_BY_OTHER_PANEL", "panel open"));
      await flush();
    });

    it("is deferred, then resumes exactly once when the blocking panel closes", async () => {
      expect(t.controller.getState().status).toBe("deferred");
      expect(t.env.waits).toHaveLength(1);

      t.env.waits[0].resolve();
      await flush();
      expect(t.env.extractions).toHaveLength(2);
      expect(t.controller.getState().status).toBe("loading");

      t.env.extractions[1].resolve(extraction("A"));
      await flush();
      expect(t.controller.getState().status).toBe("success");
      expect(t.env.extractions).toHaveLength(2);
    });

    it("does not arm a second wait for a manual retry that defers again", async () => {
      t.controller.extract();
      t.env.extractions[1].reject(new TranscriptError("BLOCKED_BY_OTHER_PANEL", "still open"));
      await flush();
      expect(t.env.waits).toHaveLength(1);
    });

    it("does not resume after navigating away", async () => {
      t.controller.navigationStarted();
      t.env.waits[0].resolve();
      await flush();
      expect(t.env.extractions).toHaveLength(1);
    });

    it("stays deferred if the wait gives up", async () => {
      t.env.waits[0].reject(new TranscriptError("TIMEOUT", "gave up"));
      await flush();
      expect(t.controller.getState().status).toBe("deferred");
      expect(t.env.extractions).toHaveLength(1);
    });
  });

  it("gives every state a unique, increasing revision within the session", async () => {
    t.controller.navigationFinished();
    t.env.extractions[0].resolve(extraction("A"));
    await flush();
    t.controller.navigationStarted();
    const revisions = t.env.changes.map((s) => s.revision);
    expect(revisions).toEqual([...revisions].sort((a, b) => a - b));
    expect(new Set(revisions).size).toBe(revisions.length);
  });
});
