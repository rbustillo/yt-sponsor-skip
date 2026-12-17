import { describe, expect, it } from "vitest";
import type { TranscriptState } from "../messages";
import { shouldAccept } from "./sync";

const state = (generation: number, revision: number, session = "s1"): TranscriptState => ({
  session,
  generation,
  revision,
  videoId: "abc",
  status: "loading",
  warnings: [],
});

describe("shouldAccept (stale popup responses)", () => {
  it("accepts anything when nothing is shown", () => {
    expect(shouldAccept(null, state(1, 1))).toBe(true);
  });

  it("rejects replies from a previous navigation generation", () => {
    expect(shouldAccept(state(3, 9), state(2, 20))).toBe(false);
    expect(shouldAccept(state(2, 9), state(3, 10))).toBe(true);
  });

  it("orders states within a generation by revision", () => {
    expect(shouldAccept(state(2, 5), state(2, 4))).toBe(false);
    expect(shouldAccept(state(2, 5), state(2, 5))).toBe(false);
    expect(shouldAccept(state(2, 5), state(2, 6))).toBe(true);
  });

  it("accepts a new content-script session even with lower numbers (page reload)", () => {
    expect(shouldAccept(state(7, 40, "old"), state(1, 1, "new"))).toBe(true);
  });
});
