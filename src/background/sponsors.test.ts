import { describe, expect, it } from "vitest";
import type { Transcript } from "../messages";
import { END_OF_VIDEO, normalizeRowId, rowId, ValidationError, validateAnalysis } from "./sponsors";

// Rows R0000..R0006 start at 0, 10, ..., 60 seconds.
const transcript: Transcript = {
  videoId: "v",
  segments: [0, 10, 20, 30, 40, 50, 60].map((start) => ({ start, text: `line ${start}` })),
};
const R = rowId;

const seg = (
  startRowId: unknown,
  endRowId: unknown,
  sponsor: unknown = "Acme",
  reason: unknown = "ad read",
) => ({ startRowId, endRowId, sponsor, reason });

describe("rowId", () => {
  it("is zero-padded, unique and stays unique past four digits", () => {
    expect(R(0)).toBe("R0000");
    expect(R(42)).toBe("R0042");
    expect(R(12345)).toBe("R12345");
    expect(new Set(Array.from({ length: 20000 }, (_, i) => R(i))).size).toBe(20000);
  });
});

describe("normalizeRowId", () => {
  it.each([
    ["R0333", "R0333"],
    ["r0333", "R0333"],
    ["0333", "R0333"],
    ["333", "R0333"],
    ["R333", "R0333"],
    ["  R0333  ", "R0333"],
    ["\t0333\n", "R0333"],
    ["0", "R0000"],
    ["R10000", "R10000"],
  ])("accepts %j as %s", (input, canonical) => {
    expect(normalizeRowId(input)).toBe(canonical);
  });

  it.each([
    "",
    "   ",
    "R",
    "RR0333",
    "-1",
    "R-1",
    "-333",
    "3.5",
    "R3.5",
    "333.0",
    "1e3",
    "0x10",
    "00:03:33",
    "3:33",
    "1:02:03",
    "R0333 R0334",
    "R0333x",
    "END_OF_VIDEO",
    "12345678901", // too many digits to be a row number
  ])("does not treat %j as a row number", (input) => {
    expect(normalizeRowId(input)).toBeNull();
  });

  it.each([333, null, undefined, {}, ["R0333"]])("rejects non-strings: %j", (input) => {
    expect(normalizeRowId(input)).toBeNull();
  });
});

describe("validateAnalysis", () => {
  it("accepts an empty segments array as a valid result", () => {
    expect(validateAnalysis({ segments: [] }, transcript, 70)).toEqual({
      analysis: { segments: [] },
      warnings: [],
      diagnostics: [],
    });
  });

  it("resolves row IDs to timestamps locally, in time order", () => {
    const { analysis, warnings } = validateAnalysis(
      { segments: [seg(R(4), R(5)), seg(R(1), R(2))] },
      transcript,
      70,
    );
    expect(analysis.segments).toEqual([
      { start: 10, end: 20, sponsor: "Acme", reason: "ad read" },
      { start: 40, end: 50, sponsor: "Acme", reason: "ad read" },
    ]);
    expect(warnings).toEqual([]);
  });

  it("trims sponsor and reason", () => {
    const { analysis } = validateAnalysis({ segments: [seg(R(1), R(2), "  Acme ", " why ")] }, transcript, 70);
    expect(analysis.segments[0]).toMatchObject({ sponsor: "Acme", reason: "why" });
  });

  describe("identifier normalization", () => {
    it.each(["R0001", "r0001", "0001", "1", " R0001 ", "R1"])("accepts the start ID %j", (id) => {
      const { analysis } = validateAnalysis({ segments: [seg(id, R(3))] }, transcript, 70);
      expect(analysis.segments).toEqual([{ start: 10, end: 30, sponsor: "Acme", reason: "ad read" }]);
    });

    it.each(["R0003", "r0003", "0003", "3", " R0003 "])("accepts the end ID %j", (id) => {
      const { analysis } = validateAnalysis({ segments: [seg(R(1), id)] }, transcript, 70);
      expect(analysis.segments).toEqual([{ start: 10, end: 30, sponsor: "Acme", reason: "ad read" }]);
    });

    it("accepts END_OF_VIDEO, also with surrounding whitespace", () => {
      const { analysis } = validateAnalysis({ segments: [seg("5", " END_OF_VIDEO ")] }, transcript, 70);
      expect(analysis.segments[0]).toMatchObject({ start: 50, end: 70 });
    });

    it.each([
      ["out-of-range start", seg("R0007", END_OF_VIDEO)],
      ["out-of-range numeric start", seg("7", END_OF_VIDEO)],
      ["out-of-range end", seg(R(1), "R0007")],
      ["negative start", seg("-1", R(3))],
      ["negative end", seg(R(1), "R-3")],
      ["fractional start", seg("1.5", R(3))],
      ["fractional end", seg(R(1), "3.5")],
      ["timestamp start", seg("00:00:10", R(3))],
      ["timestamp end", seg(R(1), "00:00:30")],
      ["short timestamp", seg("0:10", R(3))],
      ["unknown text", seg("banana", R(3))],
      ["lowercase sentinel", seg(R(1), "end_of_video")],
      ["sentinel as start", seg(END_OF_VIDEO, R(3))],
      ["numeric JSON value", seg(1, 3)],
      ["end equal to start", seg("0003", "R0003")],
      ["end before start (mixed spellings)", seg("0004", "R0002")],
    ])("still rejects %s", (_name, bad) => {
      const { analysis, diagnostics } = validateAnalysis({ segments: [bad] }, transcript, 70);
      expect(analysis.segments).toEqual([]);
      expect(diagnostics[0].outcome).toBe("rejected");
    });

    it("never clamps or reinterprets an out-of-range value as a timestamp", () => {
      const { diagnostics } = validateAnalysis(
        { segments: [seg("R0099", R(3)), seg("00:00:10", R(3)), seg("333", END_OF_VIDEO)] },
        transcript,
        70,
      );
      for (const d of diagnostics) {
        expect(d.outcome).toBe("rejected");
        expect(d.startSeconds).toBeNull();
      }
      expect(diagnostics[1].normalizedStartRowId).toBeNull(); // a timestamp is not an identifier
    });
  });

  describe("regression: the exact Gemini reply startRowId=0333, endRowId=R0336 (340 rows)", () => {
    const big: Transcript = {
      videoId: "v",
      segments: Array.from({ length: 340 }, (_, i) => ({ start: i * 10, text: `row ${i}` })),
    };

    it("accepts it and resolves rows 333 and 336", () => {
      const { analysis, warnings, diagnostics } = validateAnalysis(
        { segments: [seg("0333", "R0336", "Second sponsor")] },
        big,
        3500,
      );
      expect(analysis.segments).toEqual([
        { start: 3330, end: 3360, sponsor: "Second sponsor", reason: "ad read" },
      ]);
      expect(warnings).toEqual([]);
      expect(diagnostics[0]).toEqual({
        candidate: 1,
        sponsor: "Second sponsor",
        startRowId: "0333",
        endRowId: "R0336",
        normalizedStartRowId: "R0333",
        normalizedEndRowId: "R0336",
        startSeconds: 3330,
        endSeconds: 3360,
        outcome: "accepted",
        reason: null,
      });
    });

    it("accepts both sponsorships of the original reply, one with a canonical ID", () => {
      const { analysis } = validateAnalysis(
        { segments: [seg("R0010", "R0020", "First"), seg("0333", "R0336", "Second")] },
        big,
        3500,
      );
      expect(analysis.segments.map((s) => s.sponsor)).toEqual(["First", "Second"]);
    });

    it("still rejects the row just past the end", () => {
      const { analysis } = validateAnalysis({ segments: [seg("0340", "R0341")] }, big, 3500);
      expect(analysis.segments).toEqual([]);
    });
  });

  describe("END_OF_VIDEO", () => {
    it("resolves to the video duration", () => {
      const { analysis } = validateAnalysis({ segments: [seg(R(6), END_OF_VIDEO)] }, transcript, 75);
      expect(analysis.segments[0]).toMatchObject({ start: 60, end: 75 });
    });

    it("works from the first row", () => {
      const { analysis } = validateAnalysis({ segments: [seg(R(0), END_OF_VIDEO)] }, transcript, 70);
      expect(analysis.segments[0]).toMatchObject({ start: 0, end: 70 });
    });

    it("is rejected when the duration is unknown", () => {
      const { analysis, diagnostics } = validateAnalysis({ segments: [seg(R(6), END_OF_VIDEO)] }, transcript, null);
      expect(analysis.segments).toEqual([]);
      expect(diagnostics[0].reason).toMatch(/duration is unknown/);
    });

    it("is rejected when the duration does not extend past the start", () => {
      const { analysis } = validateAnalysis({ segments: [seg(R(6), END_OF_VIDEO)] }, transcript, 60);
      expect(analysis.segments).toEqual([]);
    });
  });

  it("rejects candidates with a missing sponsor or reason, or that are not objects", () => {
    for (const bad of [seg(R(1), R(2), "  "), seg(R(1), R(2), "Acme", null), "nope", null]) {
      const { analysis, diagnostics } = validateAnalysis({ segments: [bad] }, transcript, 70);
      expect(analysis.segments).toEqual([]);
      expect(diagnostics[0].outcome).toBe("rejected");
    }
  });

  it("rejects segments beyond the video duration", () => {
    // Duration shorter than the transcript's own timestamps (e.g. wrong metadata).
    const { analysis, diagnostics } = validateAnalysis({ segments: [seg(R(5), R(6))] }, transcript, 55);
    expect(analysis.segments).toEqual([]);
    expect(diagnostics[0].reason).toMatch(/duration/);
  });

  it("rejects rows that share a timestamp, which would give a zero-length segment", () => {
    const duplicate: Transcript = {
      videoId: "v",
      segments: [
        { start: 0, text: "a" },
        { start: 5, text: "b" },
        { start: 5, text: "c" },
      ],
    };
    const { analysis } = validateAnalysis({ segments: [seg(R(1), R(2))] }, duplicate, 20);
    expect(analysis.segments).toEqual([]);
  });

  it("keeps valid candidates next to rejected ones", () => {
    const { analysis, warnings } = validateAnalysis(
      { segments: [seg(R(1), R(2)), seg(R(4), R(3))] },
      transcript,
      70,
    );
    expect(analysis.segments).toHaveLength(1);
    expect(warnings).toHaveLength(1);
  });

  describe("overlap", () => {
    it("rejects the later of two overlapping candidates, judged after normalization", () => {
      const { analysis, diagnostics } = validateAnalysis(
        { segments: [seg(R(1), R(4), "First"), seg("2", "0005", "Second")] },
        transcript,
        70,
      );
      expect(analysis.segments.map((s) => s.sponsor)).toEqual(["First"]);
      expect(diagnostics.map((d) => d.outcome)).toEqual(["accepted", "rejected"]);
      expect(diagnostics[1]).toMatchObject({ candidate: 2, sponsor: "Second", startRowId: "2", endRowId: "0005" });
      expect(diagnostics[1].reason).toMatch(/overlaps "First"/);
    });

    it("rejects a candidate nested inside another", () => {
      const { analysis } = validateAnalysis(
        { segments: [seg(R(1), R(5), "Outer"), seg(R(2), R(3), "Inner")] },
        transcript,
        70,
      );
      expect(analysis.segments.map((s) => s.sponsor)).toEqual(["Outer"]);
    });

    it("rejects a candidate overlapping an END_OF_VIDEO segment", () => {
      const { analysis } = validateAnalysis(
        { segments: [seg(R(4), END_OF_VIDEO, "Tail"), seg(R(5), R(6), "Inside")] },
        transcript,
        70,
      );
      expect(analysis.segments.map((s) => s.sponsor)).toEqual(["Tail"]);
    });

    it("allows touching candidates", () => {
      const { analysis } = validateAnalysis(
        { segments: [seg(R(1), R(3), "A"), seg(R(3), R(5), "B")] },
        transcript,
        70,
      );
      expect(analysis.segments).toHaveLength(2);
    });
  });

  describe("diagnostics", () => {
    it("lists every candidate in Gemini's order with original, normalized, resolved and outcome", () => {
      const { diagnostics } = validateAnalysis(
        { segments: [seg("r0001", "R0003", "A"), seg("R0099", R(2), "B"), seg(R(4), END_OF_VIDEO, "C")] },
        transcript,
        70,
      );
      expect(diagnostics).toEqual([
        {
          candidate: 1,
          sponsor: "A",
          startRowId: "r0001",
          endRowId: "R0003",
          normalizedStartRowId: "R0001",
          normalizedEndRowId: "R0003",
          startSeconds: 10,
          endSeconds: 30,
          outcome: "accepted",
          reason: null,
        },
        {
          candidate: 2,
          sponsor: "B",
          startRowId: "R0099",
          endRowId: "R0002",
          normalizedStartRowId: "R0099", // well-formed, but there is no such row
          normalizedEndRowId: null, // not reached: the start already failed
          startSeconds: null,
          endSeconds: null,
          outcome: "rejected",
          reason: expect.stringMatching(/R0099 does not exist/),
        },
        {
          candidate: 3,
          sponsor: "C",
          startRowId: "R0004",
          endRowId: "END_OF_VIDEO",
          normalizedStartRowId: "R0004",
          normalizedEndRowId: END_OF_VIDEO,
          startSeconds: 40,
          endSeconds: 70,
          outcome: "accepted",
          reason: null,
        },
      ]);
    });

    it("tolerates unreadable candidates", () => {
      const { diagnostics } = validateAnalysis({ segments: ["junk"] }, transcript, 70);
      expect(diagnostics[0]).toMatchObject({
        candidate: 1,
        sponsor: null,
        startRowId: null,
        normalizedStartRowId: null,
        startSeconds: null,
        outcome: "rejected",
      });
      expect(JSON.stringify(diagnostics)).not.toMatch(/NaN|undefined/);
    });
  });

  it.each([null, "x", {}, { segments: "no" }, []])("throws on a malformed structure: %j", (raw) => {
    expect(() => validateAnalysis(raw, transcript, 70)).toThrow(ValidationError);
  });

  it("throws on an empty transcript", () => {
    expect(() => validateAnalysis({ segments: [] }, { videoId: "v", segments: [] }, 70)).toThrow(ValidationError);
  });
});
