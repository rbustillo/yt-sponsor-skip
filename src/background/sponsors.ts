import type { CandidateDiagnostic, SponsorAnalysis, SponsorSegment, Transcript } from "../messages";

// Gemini's answer is untrusted input. It identifies sponsorships by transcript row ID, not
// by timestamp, so it never has to reproduce a number exactly. IDs are normalized and
// resolved to timestamps here, locally, against the original transcript, and every
// candidate is validated before anything downstream sees it. Invalid candidates are
// dropped, never repaired by guessing or clamping, and a structurally wrong answer is an
// error, not an empty result.
//
// startRowId: ID of the first row of the sponsorship.
// endRowId:   ID of the first row after it, or END_OF_VIDEO if it runs to the end of the
//             video, which has no row of its own and resolves to the video duration.

/** Sentinel for endRowId: the sponsorship continues to the end of the video. */
export const END_OF_VIDEO = "END_OF_VIDEO";

/** The ID shown to Gemini for a transcript row: R0000, R0001, ... */
export function rowId(index: number): string {
  return `R${String(index).padStart(4, "0")}`;
}

/**
 * Accepts the shapes a model plausibly returns for a row ID and maps them to the canonical
 * form, or null if the value is not a row number at all: "R0333", "r0333", "0333", "333",
 * each with optional surrounding whitespace. It only parses the spelling; whether the row
 * exists is decided later against the transcript. Timestamps ("00:03:33"), negative or
 * fractional numbers, and anything else with extra characters are not row numbers.
 */
export function normalizeRowId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /^[Rr]?(\d{1,9})$/.exec(value.trim());
  return match ? rowId(Number(match[1])) : null;
}

export class ValidationError extends Error {}

export interface ValidatedAnalysis {
  analysis: SponsorAnalysis;
  /** Human-readable summary of each rejected candidate. */
  warnings: string[];
  /** One entry per candidate Gemini returned, accepted or not, for development diagnostics. */
  diagnostics: CandidateDiagnostic[];
}

interface Accepted {
  segment: SponsorSegment;
  startIndex: number;
  /** Equal to the row count for END_OF_VIDEO. */
  endIndex: number;
  /** Position of the candidate in Gemini's list. */
  position: number;
}

/**
 * Validates Gemini's parsed JSON. Throws ValidationError if the structure is wrong.
 * Individually invalid candidates, and any candidate overlapping an earlier one, are
 * dropped and reported. An empty list is a valid result.
 */
export function validateAnalysis(
  raw: unknown,
  transcript: Transcript,
  duration: number | null,
): ValidatedAnalysis {
  const candidates = (raw as { segments?: unknown } | null)?.segments;
  if (typeof raw !== "object" || raw === null || !Array.isArray(candidates)) {
    throw new ValidationError('The response is not an object with a "segments" array.');
  }
  const rows = transcript.segments;
  const rowCount = rows.length;
  if (rowCount === 0) throw new ValidationError("The transcript is empty.");

  const ids = new Map(rows.map((_, i) => [rowId(i), i]));
  const durationKnown = duration !== null && Number.isFinite(duration);

  const evaluate = (candidate: unknown, position: number): { diagnostic: CandidateDiagnostic; accepted?: Accepted } => {
    const c = (typeof candidate === "object" && candidate !== null ? candidate : {}) as Record<string, unknown>;
    const diagnostic: CandidateDiagnostic = {
      candidate: position + 1,
      sponsor: typeof c.sponsor === "string" ? c.sponsor : null,
      startRowId: typeof c.startRowId === "string" ? c.startRowId : null,
      endRowId: typeof c.endRowId === "string" ? c.endRowId : null,
      normalizedStartRowId: null,
      normalizedEndRowId: null,
      startSeconds: null,
      endSeconds: null,
      outcome: "rejected",
      reason: null,
    };
    const fail = (reason: string) => {
      diagnostic.reason = reason;
      return { diagnostic };
    };

    if (typeof candidate !== "object" || candidate === null) return fail("candidate is not an object");
    if (typeof c.startRowId !== "string" || typeof c.endRowId !== "string") {
      return fail("startRowId/endRowId are not strings");
    }

    // Start: a row number, never the sentinel.
    const startId = normalizeRowId(c.startRowId);
    diagnostic.normalizedStartRowId = startId;
    if (startId === null) return fail(`startRowId "${c.startRowId}" is not a row identifier`);
    const startIndex = ids.get(startId);
    if (startIndex === undefined) {
      return fail(`startRowId ${startId} does not exist (rows are ${rowId(0)}-${rowId(rowCount - 1)})`);
    }
    diagnostic.startSeconds = rows[startIndex].start;

    // End: a row number, or the sentinel for "to the end of the video".
    let endIndex: number;
    if (c.endRowId.trim() === END_OF_VIDEO) {
      diagnostic.normalizedEndRowId = END_OF_VIDEO;
      endIndex = rowCount;
      diagnostic.endSeconds = durationKnown ? (duration as number) : null;
    } else {
      const endId = normalizeRowId(c.endRowId);
      diagnostic.normalizedEndRowId = endId;
      if (endId === null) return fail(`endRowId "${c.endRowId}" is not a row identifier or ${END_OF_VIDEO}`);
      const found = ids.get(endId);
      if (found === undefined) {
        return fail(`endRowId ${endId} does not exist (rows are ${rowId(0)}-${rowId(rowCount - 1)})`);
      }
      endIndex = found;
      diagnostic.endSeconds = rows[found].start;
    }

    if (endIndex <= startIndex) return fail("endRowId is not after startRowId");
    if (typeof c.sponsor !== "string" || c.sponsor.trim() === "") return fail("missing sponsor name");
    if (typeof c.reason !== "string" || c.reason.trim() === "") return fail("missing reason");

    const start = rows[startIndex].start;
    let end: number;
    if (endIndex < rowCount) {
      end = rows[endIndex].start;
    } else {
      // Runs to the end of the video: the duration is the only end the transcript cannot
      // provide. Without it there is nothing honest to return.
      if (!durationKnown) return fail("runs to the end of the video but the video duration is unknown");
      end = duration as number;
    }

    if (start < 0) return fail("start is negative");
    if (durationKnown) {
      if (start >= (duration as number)) return fail("start is at or beyond the video duration");
      if (end > (duration as number)) return fail("end exceeds the video duration");
    }
    if (end <= start) return fail("end is not after start (rows share a timestamp or the duration is too short)");

    diagnostic.outcome = "accepted";
    return {
      diagnostic,
      accepted: {
        segment: { start, end, sponsor: c.sponsor.trim(), reason: c.reason.trim() },
        startIndex,
        endIndex,
        position,
      },
    };
  };

  const evaluated = candidates.map(evaluate);
  const diagnostics = evaluated.map((e) => e.diagnostic);

  // Overlap is judged on row indices, which are exact: touching (end row === next start
  // row) is fine, anything else is a contradiction and the later candidate loses.
  const accepted = evaluated.flatMap((e) => (e.accepted ? [e.accepted] : []));
  accepted.sort((a, b) => a.startIndex - b.startIndex);
  const kept: Accepted[] = [];
  for (const item of accepted) {
    const previous = kept[kept.length - 1];
    if (previous && item.startIndex < previous.endIndex) {
      const diagnostic = diagnostics[item.position];
      diagnostic.outcome = "rejected";
      diagnostic.reason = `overlaps "${previous.segment.sponsor}"`;
    } else {
      kept.push(item);
    }
  }

  const warnings = diagnostics
    .filter((d) => d.outcome === "rejected")
    .map((d) => `Rejected candidate ${d.candidate}${d.sponsor ? ` (${d.sponsor})` : ""}: ${d.reason}.`);
  return { analysis: { segments: kept.map((k) => k.segment) }, warnings, diagnostics };
}
