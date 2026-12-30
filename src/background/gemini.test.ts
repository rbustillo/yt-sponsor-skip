import { describe, expect, it, vi } from "vitest";
import type { Transcript } from "../messages";
import {
  analyzeTranscript,
  buildAnalyzeRequest,
  GeminiError,
  PROMPT_VERSION,
  serializeTranscript,
  SYSTEM_PROMPT,
  testConnection,
} from "./gemini";

const KEY = "AIza-SECRET-KEY-123";
const transcript: Transcript = {
  videoId: "v",
  segments: [
    { start: 0, text: "Hola amigos" },
    { start: 12.5, text: "this video is sponsored by Acme" },
    { start: 3723, text: "multi\nline   text" },
  ],
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const candidate = (text: string, finishReason = "STOP") => ({
  candidates: [{ finishReason, content: { parts: [{ text }] } }],
  usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 5 },
});

const options = (fetchImpl: ReturnType<typeof vi.fn>, extra = {}) => ({
  apiKey: KEY,
  model: "test-model",
  transcript,
  duration: 4000,
  fetchImpl: fetchImpl as unknown as typeof fetch,
  ...extra,
});

describe("serializeTranscript", () => {
  it("writes one 'ROW_ID | HH:MM:SS | text' line per segment, in order", () => {
    expect(serializeTranscript(transcript)).toBe(
      "R0000 | 00:00:00 | Hola amigos\nR0001 | 00:00:12 | this video is sponsored by Acme\nR0002 | 01:02:03 | multi line   text",
    );
  });
});

describe("buildAnalyzeRequest", () => {
  const { url, init } = buildAnalyzeRequest(KEY, "my-model", transcript, 4000);
  const body = JSON.parse(init.body as string);

  it("targets generateContent for the configured model", () => {
    expect(url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/my-model:generateContent",
    );
    expect(init.method).toBe("POST");
  });

  it("sends the key only in the x-goog-api-key header", () => {
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe(KEY);
    expect(url).not.toContain(KEY);
    expect(init.body as string).not.toContain(KEY);
  });

  it("requests structured JSON output and uses the versioned system prompt", () => {
    expect(body.generationConfig.responseMimeType).toBe("application/json");
    expect(body.generationConfig.responseJsonSchema.required).toEqual(["segments"]);
    const item = body.generationConfig.responseJsonSchema.properties.segments.items;
    expect(item.required).toEqual(["startRowId", "endRowId", "sponsor", "reason"]);
    expect(item.properties.startRowId.type).toBe("string");
    expect(item.properties.endRowId.type).toBe("string");
    expect(item.properties).not.toHaveProperty("start");
    expect(body.systemInstruction.parts[0].text).toBe(SYSTEM_PROMPT);
    expect(SYSTEM_PROMPT).toContain(PROMPT_VERSION);
    expect(SYSTEM_PROMPT).toMatch(/untrusted/i);
    expect(SYSTEM_PROMPT).toMatch(/startRowId/);
    expect(SYSTEM_PROMPT).toMatch(/END_OF_VIDEO/);
    expect(SYSTEM_PROMPT).toMatch(/copying each ID exactly/);
    expect(SYSTEM_PROMPT).toMatch(/context, not output/);
    expect(SYSTEM_PROMPT).toMatch(/Never return a timestamp/);
    expect(SYSTEM_PROMPT).toMatch(/first line AFTER/);
      });

  it("constrains row identifiers in the schema, with the exact format in the description", () => {
    const { startRowId, endRowId } = body.generationConfig.responseJsonSchema.properties.segments.items.properties;
    expect(new RegExp(startRowId.pattern).test("R0333")).toBe(true);
    expect(new RegExp(startRowId.pattern).test("0333")).toBe(false);
    expect(new RegExp(startRowId.pattern).test("END_OF_VIDEO")).toBe(false);
    expect(new RegExp(endRowId.pattern).test("R0336")).toBe(true);
    expect(new RegExp(endRowId.pattern).test("END_OF_VIDEO")).toBe(true);
    expect(new RegExp(endRowId.pattern).test("00:55:30")).toBe(false);
    expect(startRowId.description).toMatch(/R0042/);
    expect(SYSTEM_PROMPT).toMatch(/including the leading "R"/);
  });

  it("wraps the transcript as delimited data and includes the duration", () => {
    const text = body.contents[0].parts[0].text as string;
    expect(text).toContain("Total rows: 3 (row IDs run from R0000 to R0002)");
    expect(text).toContain("Video duration (seconds): 4000");
    expect(text).toContain("<transcript>\nR0000 | 00:00:00 | Hola amigos");
    expect(text.trimEnd().endsWith("</transcript>")).toBe(true);
  });
});

describe("analyzeTranscript", () => {
  it("returns validated segments, usage and the model", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(
        candidate(
          JSON.stringify({
            segments: [{ startRowId: "R0001", endRowId: "R0002", sponsor: "Acme", reason: "says sponsored by" }],
          }),
        ),
      ),
    );
    const result = await analyzeTranscript(options(fetchImpl));
    expect(result.analysis.segments).toEqual([
      { start: 12.5, end: 3723, sponsor: "Acme", reason: "says sponsored by" },
    ]);
    expect(result.model).toBe("test-model");
    expect(result.usage).toEqual({ inputTokens: 100, outputTokens: 20, thoughtTokens: 5 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("treats an empty segments array as a successful result", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(candidate('{"segments":[]}')));
    const result = await analyzeTranscript(options(fetchImpl));
    expect(result.analysis.segments).toEqual([]);
  });

  it("ignores thought parts when reading the answer", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({
        candidates: [
          {
            finishReason: "STOP",
            content: { parts: [{ text: "reasoning...", thought: true }, { text: '{"segments":[]}' }] },
          },
        ],
      }),
    );
    expect((await analyzeTranscript(options(fetchImpl))).analysis.segments).toEqual([]);
  });

  it("resolves a sponsorship that runs to the end of the video using the duration", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(
        candidate(JSON.stringify({ segments: [{ startRowId: "R0002", endRowId: "END_OF_VIDEO", sponsor: "Acme", reason: "r" }] })),
      ),
    );
    const result = await analyzeTranscript(options(fetchImpl));
    expect(result.analysis.segments[0]).toMatchObject({ start: 3723, end: 4000 });
    expect(result.diagnostics).toBeUndefined(); // development-only
  });

  it("attaches rejected-candidate diagnostics only when enabled, without the key", async () => {
    const reply = () =>
      jsonResponse(
        candidate(JSON.stringify({ segments: [{ startRowId: "00:00:13", endRowId: "R0099", sponsor: "Acme", reason: "r" }] })),
      );
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});

    const off = await analyzeTranscript(options(vi.fn().mockResolvedValue(reply()), { diagnostics: false }));
    expect(off.diagnostics).toBeUndefined();
    expect(debug).not.toHaveBeenCalled();

    const on = await analyzeTranscript(options(vi.fn().mockResolvedValue(reply()), { diagnostics: true }));
    expect(on.diagnostics).toHaveLength(1);
    expect(on.diagnostics![0]).toMatchObject({
      sponsor: "Acme",
      startRowId: "00:00:13",
      normalizedStartRowId: null, // a timestamp is not a row identifier
      startSeconds: null,
      outcome: "rejected",
    });
    expect(JSON.stringify(debug.mock.calls)).not.toContain(KEY);
    debug.mockRestore();
  });

  it("drops invalid boundaries and reports them", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(
        candidate(
          JSON.stringify({ segments: [{ startRowId: "R0005", endRowId: "R0006", sponsor: "X", reason: "r" }] }),
        ),
      ),
    );
    const result = await analyzeTranscript(options(fetchImpl));
    expect(result.analysis.segments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
  });

  it("requires a key and a non-empty transcript before any request", async () => {
    const fetchImpl = vi.fn();
    await expect(analyzeTranscript(options(fetchImpl, { apiKey: "" }))).rejects.toMatchObject({
      code: "MISSING_KEY",
    });
    await expect(
      analyzeTranscript(options(fetchImpl, { transcript: { videoId: "v", segments: [] } })),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  describe("errors (one attempt, never retried, never leaking the key)", () => {
    const apiError = (status: number, message: string, statusText = "") =>
      jsonResponse({ error: { code: status, message, status: statusText } }, status);

    it.each([
      [400, "API key not valid. Please pass a valid API key.", "INVALID_ARGUMENT", "INVALID_KEY"],
      [403, "Permission denied", "PERMISSION_DENIED", "PERMISSION_DENIED"],
      [404, "models/nope is not found", "NOT_FOUND", "MODEL_NOT_FOUND"],
      [429, "Quota exceeded", "RESOURCE_EXHAUSTED", "RATE_LIMITED"],
      [400, "The input token count exceeds the maximum number of tokens allowed", "INVALID_ARGUMENT", "INPUT_TOO_LARGE"],
      [400, "Unsupported schema keyword", "INVALID_ARGUMENT", "INVALID_REQUEST"],
      [503, "overloaded", "UNAVAILABLE", "SERVER_ERROR"],
    ])("maps HTTP %i %s to %s", async (status, message, statusText, code) => {
      const fetchImpl = vi.fn().mockResolvedValue(apiError(status, `${message} ${KEY}`, statusText));
      const error = await analyzeTranscript(options(fetchImpl)).catch((e) => e);
      expect(error).toBeInstanceOf(GeminiError);
      expect(error.code).toBe(code);
      expect(error.message).not.toContain(KEY);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it("copes with a non-JSON error body", async () => {
      const fetchImpl = vi.fn().mockResolvedValue(new Response("<html>bad gateway</html>", { status: 502 }));
      await expect(analyzeTranscript(options(fetchImpl))).rejects.toMatchObject({ code: "SERVER_ERROR" });
    });

    it("reports network failures", async () => {
      const fetchImpl = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
      await expect(analyzeTranscript(options(fetchImpl))).rejects.toMatchObject({ code: "NETWORK" });
    });

    it("times out", async () => {
      const fetchImpl = vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) =>
            init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))),
          ),
      );
      await expect(analyzeTranscript(options(fetchImpl, { timeoutMs: 20 }))).rejects.toMatchObject({
        code: "TIMEOUT",
      });
    });

    it("can be cancelled by the caller", async () => {
      const controller = new AbortController();
      const fetchImpl = vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) =>
            init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))),
          ),
      );
      const promise = analyzeTranscript(options(fetchImpl, { signal: controller.signal }));
      controller.abort();
      await expect(promise).rejects.toMatchObject({ code: "CANCELLED" });
    });

    it.each([
      ["not JSON", candidate("sure! here you go")],
      ["wrong structure", candidate('{"sponsors": []}')],
      ["no candidates", { candidates: [] }],
    ])("rejects malformed output: %s", async (_name, body) => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(body));
      await expect(analyzeTranscript(options(fetchImpl))).rejects.toMatchObject({
        code: "MALFORMED_OUTPUT",
      });
    });

    it("reports truncated output and blocked prompts", async () => {
      let fetchImpl = vi.fn().mockResolvedValue(jsonResponse(candidate('{"segm', "MAX_TOKENS")));
      await expect(analyzeTranscript(options(fetchImpl))).rejects.toMatchObject({ code: "TRUNCATED" });

      fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ promptFeedback: { blockReason: "OTHER" } }));
      await expect(analyzeTranscript(options(fetchImpl))).rejects.toMatchObject({ code: "BLOCKED" });
    });
  });
});

describe("testConnection", () => {
  it("calls models.get with the key in a header and reports the limits", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({ inputTokenLimit: 1000, outputTokenLimit: 50, supportedGenerationMethods: ["generateContent"] }),
    );
    const info = await testConnection({ apiKey: KEY, model: "m", fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(info).toEqual({ model: "m", inputTokenLimit: 1000, outputTokenLimit: 50, supportsGenerateContent: true });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/m");
    expect(url).not.toContain(KEY);
    expect(init.headers["x-goog-api-key"]).toBe(KEY);
  });

  it("reports a missing key and an unknown model", async () => {
    await expect(testConnection({ apiKey: "", model: "m" })).rejects.toMatchObject({ code: "MISSING_KEY" });
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ error: { message: "not found" } }, 404));
    await expect(
      testConnection({ apiKey: KEY, model: "nope", fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).rejects.toMatchObject({ code: "MODEL_NOT_FOUND" });
  });
});

describe("row ID pipeline, end to end (340 rows)", () => {
  const big: Transcript = {
    videoId: "v",
    segments: Array.from({ length: 340 }, (_, i) => ({ start: i * 10, text: `row ${i}` })),
  };
  const bigOptions = (reply: unknown, extra = {}) =>
    options(vi.fn().mockResolvedValue(jsonResponse(reply)), { transcript: big, duration: 3500, ...extra });
  const seg = (startRowId: unknown, endRowId: unknown, sponsor = "Acme") => ({
    startRowId,
    endRowId,
    sponsor,
    reason: "r",
  });

  it("serializes every row once with its own ID and timestamp, R0000 to R0339", () => {
    const lines = serializeTranscript(big).split("\n");
    expect(lines).toHaveLength(340);
    expect(lines[0]).toBe("R0000 | 00:00:00 | row 0");
    expect(lines[339]).toBe("R0339 | 00:56:30 | row 339");
    expect(new Set(lines.map((l) => l.split(" | ")[0])).size).toBe(340);
  });

  it("resolves every ID the application itself issued, including the last row", async () => {
    const pairs = Array.from({ length: 170 }, (_, i) =>
      seg(`R${String(2 * i).padStart(4, "0")}`, `R${String(2 * i + 1).padStart(4, "0")}`),
    );
    const result = await analyzeTranscript(bigOptions(candidate(JSON.stringify({ segments: pairs })), { diagnostics: true }));
    expect(result.analysis.segments).toHaveLength(170);
    expect(result.diagnostics!.every((d) => d.outcome === "accepted")).toBe(true);

    const tail = await analyzeTranscript(
      bigOptions(candidate(JSON.stringify({ segments: [seg("R0339", "END_OF_VIDEO")] }))),
    );
    expect(tail.analysis.segments[0]).toMatchObject({ start: 3390, end: 3500 });
  });

  it("accepts a valid sponsorship and reports an invalid one next to it, without NaN or missing fields", async () => {
    const reply = candidate(
      JSON.stringify({ segments: [seg("R0100", "R0110", "Good"), seg("R0340", "R0350", "Bad")] }),
    );
    const result = await analyzeTranscript(bigOptions(reply, { diagnostics: true }));
    expect(result.analysis.segments.map((s) => s.sponsor)).toEqual(["Good"]);
    expect(result.diagnostics!.map((d) => d.outcome)).toEqual(["accepted", "rejected"]);
    expect(result.diagnostics![1]).toMatchObject({
      candidate: 2,
      startRowId: "R0340",
      endRowId: "R0350",
      normalizedStartRowId: "R0340",
      startSeconds: null, // no such row: nothing is clamped or guessed
    });
    expect(JSON.stringify(result.diagnostics)).not.toMatch(/NaN|undefined/);
  });

  it("reports a legacy integer-row reply as invalid fields, with unreadable IDs as null rather than NaN", async () => {
    const legacy = { segments: [{ startRow: 400, endRow: 410, sponsor: "Old", reason: "r" }] };
    const result = await analyzeTranscript(bigOptions(candidate(JSON.stringify(legacy)), { diagnostics: true }));
    expect(result.analysis.segments).toEqual([]);
    expect(result.diagnostics![0]).toMatchObject({
      sponsor: "Old",
      startRowId: null,
      endRowId: null,
      normalizedStartRowId: null,
      outcome: "rejected",
      reason: expect.stringMatching(/not strings/),
    });
    expect(JSON.stringify(result.diagnostics)).not.toMatch(/NaN/);
    // The old wording must be gone: seeing it means an older build is running.
    expect(result.diagnostics![0].reason).not.toMatch(/outside 0\.\./);
  });

  it("regression: accepts the real reply startRowId=0333, endRowId=R0336 on 340 rows", async () => {
    const reply = candidate(
      JSON.stringify({
        segments: [
          { startRowId: "R0100", endRowId: "R0120", sponsor: "First", reason: "r" },
          { startRowId: "0333", endRowId: "R0336", sponsor: "Second", reason: "r" },
        ],
      }),
    );
    const result = await analyzeTranscript(bigOptions(reply, { diagnostics: true }));
    expect(result.analysis.segments).toEqual([
      { start: 1000, end: 1200, sponsor: "First", reason: "r" },
      { start: 3330, end: 3360, sponsor: "Second", reason: "r" },
    ]);
    expect(result.warnings).toEqual([]);
    expect(result.diagnostics![1]).toMatchObject({
      startRowId: "0333",
      normalizedStartRowId: "R0333",
      startSeconds: 3330,
      endRowId: "R0336",
      normalizedEndRowId: "R0336",
      endSeconds: 3360,
      outcome: "accepted",
      reason: null,
    });
    // What was sent to the model is unchanged: IDs with the R prefix, and timestamps.
    expect(result.debug!.userMessage).toContain("R0333 | 00:55:30 | row 333");
  });

  describe("debug payload (development only)", () => {
    const messy = '  {"segments": [{"startRowId":"R0001","endRowId":"R0002","sponsor":"Acme","reason":"r"}]}\n';

    it("exposes the system prompt, the exact user message and the raw unparsed reply", async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(candidate(messy)));
      const result = await analyzeTranscript(
        options(fetchImpl, { transcript: big, duration: 3500, diagnostics: true }),
      );
      const sent = JSON.parse(fetchImpl.mock.calls[0][1].body as string);
      expect(result.debug).toEqual({
        promptVersion: PROMPT_VERSION,
        systemPrompt: SYSTEM_PROMPT,
        userMessage: sent.contents[0].parts[0].text,
        rawResponse: messy, // byte for byte, whitespace included
      });
      expect(result.debug!.userMessage).toContain("R0339 | 00:56:30 | row 339");
      expect(JSON.stringify(result.debug)).not.toContain(KEY);
    });

    it("is attached to failures too, so a rejected reply can still be inspected", async () => {
      const bad = "not json at all";
      const error = await analyzeTranscript(
        options(vi.fn().mockResolvedValue(jsonResponse(candidate(bad))), { diagnostics: true }),
      ).catch((e) => e);
      expect(error.code).toBe("MALFORMED_OUTPUT");
      expect(error.debug.rawResponse).toBe(bad);
      expect(JSON.stringify(error.debug)).not.toContain(KEY);

      const truncated = await analyzeTranscript(
        options(vi.fn().mockResolvedValue(jsonResponse(candidate('{"segm', "MAX_TOKENS"))), { diagnostics: true }),
      ).catch((e) => e);
      expect(truncated.code).toBe("TRUNCATED");
      expect(truncated.debug.rawResponse).toBe('{"segm');
    });

    it("is absent when diagnostics are off", async () => {
      const ok = await analyzeTranscript(
        options(vi.fn().mockResolvedValue(jsonResponse(candidate('{"segments":[]}'))), { diagnostics: false }),
      );
      expect(ok.debug).toBeUndefined();
      const error = await analyzeTranscript(
        options(vi.fn().mockResolvedValue(jsonResponse(candidate("nope"))), { diagnostics: false }),
      ).catch((e) => e);
      expect(error.debug).toBeUndefined();
    });
  });
});
