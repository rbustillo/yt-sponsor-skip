import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cancelTranscript,
  getTranscript,
  parseSegments,
  parseTimestamp,
  type TranscriptConfig,
} from "./transcript";

const EXPANDED = "ENGAGEMENT_PANEL_VISIBILITY_EXPANDED";
const HIDDEN = "ENGAGEMENT_PANEL_VISIBILITY_HIDDEN";

const config: TranscriptConfig = {
  buttonTimeoutMs: 150,
  segmentsTimeoutMs: 300,
  stabilityMs: 20,
  closeTimeoutMs: 100,
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const setVideo = (id: string) => history.pushState({}, "", `/watch?v=${id}`);
// YouTube mutates the DOM when it navigates, which is what wakes our observers.
const touchDom = () => document.body.append(document.createElement("div"));

function segmentHtml(timestamp: string, text: string): string {
  return `<transcript-segment-view-model>
    <div class="ytwTranscriptSegmentViewModelTimestamp">${timestamp}</div>
    <span role="text">${text}</span>
  </transcript-segment-view-model>`;
}

const hidingStyles = () =>
  [...document.querySelectorAll("style")].filter((s) => s.textContent?.includes("display: none"));
const panelVisibility = () =>
  document.querySelector("ytd-engagement-panel-section-list-renderer")!.getAttribute("visibility");

interface FakeOptions {
  segments?: [string, string][];
  /** Reveal segments in batches this many ms apart, to simulate incremental loading. */
  batchDelayMs?: number;
  batchSize?: number;
  /** Panel ignores the close button. */
  stuckOpen?: boolean;
  /** A transcript panel already in the DOM before extraction starts. */
  existing?: "user-open" | "closed";
}

/** A minimal stand-in for YouTube's transcript UI. */
function mountYouTube(options: FakeOptions = {}) {
  const segments = options.segments ?? [
    ["0:05", "Hello"],
    ["0:10", "World"],
    ["1:02:03", "Late"],
  ];
  const state = { clicks: 0, closeClicks: 0 };

  document.body.innerHTML = `
    <ytd-video-description-transcript-section-renderer>
      <div id="primary-button"><button>Show transcript</button></div>
    </ytd-video-description-transcript-section-renderer>`;

  const buildPanel = (visibility: string) => {
    const panel = document.createElement("ytd-engagement-panel-section-list-renderer");
    panel.setAttribute("visibility", visibility);
    panel.innerHTML = `<div id="visibility-button"><button>x</button></div><div id="segments"></div>`;
    panel.querySelector("#visibility-button button")!.addEventListener("click", () => {
      state.closeClicks++;
      if (!options.stuckOpen) panel.setAttribute("visibility", HIDDEN);
    });
    document.body.append(panel);
    return panel;
  };

  if (options.existing) {
    const panel = buildPanel(options.existing === "user-open" ? EXPANDED : HIDDEN);
    panel.querySelector("#segments")!.innerHTML = segments
      .map(([t, text]) => segmentHtml(t, text))
      .join("");
  }

  document.querySelector("#primary-button button")!.addEventListener("click", () => {
    state.clicks++;
    const box = buildPanel(EXPANDED).querySelector("#segments")!;
    const size = options.batchSize ?? Math.max(segments.length, 1);
    segments.forEach(([t, text], i) => {
      const delay = 5 + Math.floor(i / size) * (options.batchDelayMs ?? 0);
      setTimeout(() => box.insertAdjacentHTML("beforeend", segmentHtml(t, text)), delay);
    });
  });
  return state;
}

beforeEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  setVideo("vid1");
});

afterEach(async () => {
  cancelTranscript();
  await sleep(0);
});

describe("parseTimestamp", () => {
  it("parses MM:SS and H:MM:SS", () => {
    expect(parseTimestamp("0:05")).toBe(5);
    expect(parseTimestamp("12:34")).toBe(754);
    expect(parseTimestamp("1:02:03")).toBe(3723);
    expect(parseTimestamp(" 2:49:59 ")).toBe(10199);
  });

  it.each(["", "abc", "5", "1:2:3:4", "1:60", "1:60:00", "-1:00", "1.5:00", "1::00", "0:5s"])(
    "rejects %j",
    (raw) => expect(parseTimestamp(raw)).toBeNull(),
  );
});

describe("parseSegments", () => {
  const parse = (html: string) => {
    const root = document.createElement("div");
    root.innerHTML = html;
    return parseSegments(root);
  };

  it("preserves order, text and numeric start times", () => {
    const { segments, skipped } = parse(
      segmentHtml("0:01", "  Hola  ") + segmentHtml("1:00:00", "Fin"),
    );
    expect(segments).toEqual([
      { start: 1, text: "Hola" },
      { start: 3600, text: "Fin" },
    ]);
    expect(skipped).toBe(0);
  });

  it("skips malformed timestamps and missing text", () => {
    const { segments, skipped } = parse(
      segmentHtml("nope", "bad time") +
        segmentHtml("0:02", "  ") +
        segmentHtml("0:03", "ok") +
        "<transcript-segment-view-model></transcript-segment-view-model>",
    );
    expect(segments).toEqual([{ start: 3, text: "ok" }]);
    expect(skipped).toBe(3);
  });

  it("treats text as plain text, not markup", () => {
    const { segments } = parse(segmentHtml("0:01", "&lt;img src=x onerror=alert(1)&gt;"));
    expect(segments[0].text).toBe("<img src=x onerror=alert(1)>");
  });

  it("returns nothing when there are no segments", () => {
    expect(parse("<div></div>")).toEqual({ segments: [], skipped: 0 });
  });
});

describe("getTranscript", () => {
  it("extracts a cold transcript, then closes the panel and removes the CSS", async () => {
    const yt = mountYouTube();
    const { transcript, warnings } = await getTranscript(config);

    expect(transcript).toEqual({
      videoId: "vid1",
      segments: [
        { start: 5, text: "Hello" },
        { start: 10, text: "World" },
        { start: 3723, text: "Late" },
      ],
    });
    expect(warnings).toEqual([]);
    expect(yt.clicks).toBe(1);
    expect(yt.closeClicks).toBe(1);
    expect(panelVisibility()).toBe(HIDDEN);
    expect(hidingStyles()).toHaveLength(0);
  });

  it("hides the panel with CSS only while extracting", async () => {
    mountYouTube({ batchDelayMs: 30, batchSize: 1 });
    const promise = getTranscript(config);
    await sleep(15);
    expect(hidingStyles()).toHaveLength(1);
    await promise;
    expect(hidingStyles()).toHaveLength(0);
  });

  it("waits for incrementally loaded segments to stabilise", async () => {
    mountYouTube({ batchDelayMs: 8, batchSize: 1 });
    const { transcript } = await getTranscript(config);
    expect(transcript.segments).toHaveLength(3);
  });

  it("reads already-loaded segments without opening the panel or injecting CSS", async () => {
    const yt = mountYouTube({ existing: "closed" });
    const { transcript } = await getTranscript(config);
    expect(transcript.segments).toHaveLength(3);
    expect(yt.clicks).toBe(0);
    expect(yt.closeClicks).toBe(0);
    expect(hidingStyles()).toHaveLength(0);
  });

  it("leaves a panel the user opened open", async () => {
    const yt = mountYouTube({ existing: "user-open" });
    await getTranscript(config);
    expect(yt.clicks).toBe(0);
    expect(yt.closeClicks).toBe(0);
    expect(panelVisibility()).toBe(EXPANDED);
  });

  it("defers when an unrelated engagement panel is open", async () => {
    const yt = mountYouTube();
    document.body.insertAdjacentHTML(
      "beforeend",
      `<ytd-engagement-panel-section-list-renderer target-id="comments" visibility="${EXPANDED}"></ytd-engagement-panel-section-list-renderer>`,
    );
    await expect(getTranscript(config)).rejects.toMatchObject({ code: "BLOCKED_BY_OTHER_PANEL" });
    expect(yt.clicks).toBe(0);
    expect(hidingStyles()).toHaveLength(0);
  });

  it("reports unavailable when the transcript button never appears", async () => {
    await expect(getTranscript(config)).rejects.toMatchObject({ code: "UNAVAILABLE" });
  });

  it("rejects outside a watch page", async () => {
    history.pushState({}, "", "/");
    await expect(getTranscript(config)).rejects.toMatchObject({ code: "NOT_WATCH_PAGE" });
  });

  it("times out when no segments appear, and still closes the panel and removes the CSS", async () => {
    const yt = mountYouTube({ segments: [] });
    await expect(getTranscript(config)).rejects.toMatchObject({ code: "TIMEOUT" });
    // The fake panel only gains segments-less content, so cleanup cannot find it by
    // selector: the CSS must be removed regardless.
    expect(yt.clicks).toBe(1);
    expect(hidingStyles()).toHaveLength(0);
  });

  it("fails with MALFORMED when every segment is invalid", async () => {
    mountYouTube({
      segments: [
        ["??", "x"],
        ["0:01", ""],
      ],
    });
    await expect(getTranscript(config)).rejects.toMatchObject({ code: "MALFORMED" });
    expect(panelVisibility()).toBe(HIDDEN);
    expect(hidingStyles()).toHaveLength(0);
  });

  it("returns valid segments with a warning when some are malformed", async () => {
    mountYouTube({
      segments: [
        ["0:01", "ok"],
        ["bad", "x"],
      ],
    });
    const { transcript, warnings } = await getTranscript(config);
    expect(transcript.segments).toEqual([{ start: 1, text: "ok" }]);
    expect(warnings[0]).toMatch(/Skipped 1/);
  });

  it("removes the CSS and warns when the panel will not close", async () => {
    mountYouTube({ stuckOpen: true });
    const { warnings } = await getTranscript(config);
    expect(warnings.join(" ")).toMatch(/did not report hidden/);
    expect(hidingStyles()).toHaveLength(0);
  });

  it("cancels mid-extraction and cleans up", async () => {
    const yt = mountYouTube({ batchDelayMs: 40, batchSize: 1 });
    const promise = getTranscript(config);
    const settled = expect(promise).rejects.toMatchObject({ code: "CANCELLED" });
    await sleep(20);
    cancelTranscript();
    await settled;
    expect(yt.closeClicks).toBe(1);
    expect(hidingStyles()).toHaveLength(0);
  });

  it("shares one extraction between concurrent requests for the same video", async () => {
    const yt = mountYouTube();
    const [a, b] = await Promise.all([getTranscript(config), getTranscript(config)]);
    expect(a).toBe(b);
    expect(yt.clicks).toBe(1);
  });

  it("aborts when the video changes and does not close the new video's panel", async () => {
    const yt = mountYouTube({ batchDelayMs: 40, batchSize: 1 });
    const promise = getTranscript(config);
    const settled = expect(promise).rejects.toMatchObject({ code: "NAVIGATED" });
    await sleep(20);
    setVideo("vid2");
    touchDom();
    await settled;
    expect(yt.closeClicks).toBe(0);
    expect(hidingStyles()).toHaveLength(0);
  });

  it("runs a new video's extraction only after the old one has cleaned up", async () => {
    mountYouTube({ batchDelayMs: 40, batchSize: 1 });
    const first = getTranscript(config).catch((e) => e);
    await sleep(20);

    setVideo("vid2");
    const second = getTranscript(config);
    touchDom();

    expect((await first).code).toBe("CANCELLED");
    // Never resolves with the first video's data under the second video's ID.
    const result = await second.catch((e) => e);
    if ("transcript" in result) expect(result.transcript.videoId).toBe("vid2");
    expect(hidingStyles()).toHaveLength(0);
  });
});
