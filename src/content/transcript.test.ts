import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  beginNavigation,
  getTranscript,
  parseSegments,
  parseTimestamp,
  syncNavigation,
  waitForPanelsClear,
  type TranscriptConfig,
} from "./transcript";

const EXPANDED = "ENGAGEMENT_PANEL_VISIBILITY_EXPANDED";
const HIDDEN = "ENGAGEMENT_PANEL_VISIBILITY_HIDDEN";

const config: TranscriptConfig = {
  buttonTimeoutMs: 150,
  segmentsTimeoutMs: 300,
  stabilityMs: 20,
  closeTimeoutMs: 100,
  deferredTimeoutMs: 300,
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const setVideo = (id: string) => history.pushState({}, "", `/watch?v=${id}`);
const currentId = () => new URLSearchParams(location.search).get("v")!;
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
const panels = () => [...document.querySelectorAll("ytd-engagement-panel-section-list-renderer")];
const panelVisibility = () => panels()[0].getAttribute("visibility");
const otherPanelHtml = (targetId: string) =>
  `<ytd-engagement-panel-section-list-renderer target-id="${targetId}" visibility="${EXPANDED}"></ytd-engagement-panel-section-list-renderer>`;
const setWatchId = (id: string) =>
  document.querySelector("ytd-watch-flexy")!.setAttribute("video-id", id);

/** Tracks whether a promise has settled, without making a rejection unhandled. */
function track<T>(promise: Promise<T>) {
  const t = { settled: false };
  promise.then(
    () => (t.settled = true),
    () => (t.settled = true),
  );
  return t;
}

type Rows = [string, string][];
const DEFAULT_ROWS: Rows = [
  ["0:05", "Hello"],
  ["0:10", "World"],
  ["1:02:03", "Late"],
];

interface FakeOptions {
  segments?: Rows;
  /** Reveal segments in batches this many ms apart, to simulate incremental loading. */
  batchDelayMs?: number;
  batchSize?: number;
  /** Panel ignores the close button. */
  stuckOpen?: boolean;
  /** A transcript panel already in the DOM before extraction starts. */
  existing?: "user-open" | "closed";
  /** target-id of the panel opened by the button (the loading variant under test). */
  targetId?: string;
  /** Replaces the default "append rows after 5 ms" behaviour once the button is clicked. */
  onOpen?: (panel: HTMLElement) => void;
  videoId?: string;
}

/** A minimal stand-in for YouTube's transcript UI, for the current video. */
function mountYouTube(options: FakeOptions = {}) {
  const segments = options.segments ?? DEFAULT_ROWS;
  const state = { clicks: 0, closeClicks: 0 };

  document.body.innerHTML = `
    <ytd-watch-flexy video-id="${options.videoId ?? currentId()}">
      <ytd-video-description-transcript-section-renderer>
        <div id="primary-button"><button>Show transcript</button></div>
      </ytd-video-description-transcript-section-renderer>
    </ytd-watch-flexy>`;

  const buildPanel = (visibility: string, targetId?: string) => {
    const panel = document.createElement("ytd-engagement-panel-section-list-renderer");
    panel.setAttribute("visibility", visibility);
    if (targetId) panel.setAttribute("target-id", targetId);
    panel.innerHTML = `<div id="visibility-button"><button>x</button></div><div id="segments"></div>`;
    panel.querySelector("#visibility-button button")!.addEventListener("click", () => {
      state.closeClicks++;
      if (!options.stuckOpen) panel.setAttribute("visibility", HIDDEN);
    });
    document.body.append(panel);
    return panel;
  };

  if (options.existing) {
    const panel = buildPanel(options.existing === "user-open" ? EXPANDED : HIDDEN, "PAmodern_transcript_view");
    panel.querySelector("#segments")!.innerHTML = segments
      .map(([t, text]) => segmentHtml(t, text))
      .join("");
  }

  document.querySelector("#primary-button button")!.addEventListener("click", () => {
    state.clicks++;
    const panel = buildPanel(EXPANDED, options.targetId);
    if (options.onOpen) return options.onOpen(panel);
    const box = panel.querySelector("#segments")!;
    const size = options.batchSize ?? Math.max(segments.length, 1);
    segments.forEach(([t, text], i) => {
      const delay = 5 + Math.floor(i / size) * (options.batchDelayMs ?? 0);
      setTimeout(() => box.insertAdjacentHTML("beforeend", segmentHtml(t, text)), delay);
    });
  });
  return { state, buildPanel };
}

beforeEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  setVideo("vid1");
  beginNavigation();
});

afterEach(async () => {
  beginNavigation();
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


describe("getTranscript: extraction", () => {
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
    expect(yt.state.clicks).toBe(1);
    expect(yt.state.closeClicks).toBe(1);
    expect(panelVisibility()).toBe(HIDDEN);
    expect(hidingStyles()).toHaveLength(0);
  });

  it("hides the panel with CSS only while extracting, including the named loading variant", async () => {
    mountYouTube({ batchDelayMs: 30, batchSize: 1, targetId: "PAmodern_transcript_view" });
    const promise = getTranscript(config);
    await sleep(15);
    expect(hidingStyles()).toHaveLength(1);
    expect(hidingStyles()[0].textContent).toContain('[target-id="PAmodern_transcript_view"]');
    await promise;
    expect(hidingStyles()).toHaveLength(0);
  });

  it("waits for incrementally loaded segments to stabilise", async () => {
    mountYouTube({ batchDelayMs: 8, batchSize: 1 });
    const { transcript } = await getTranscript(config);
    expect(transcript.segments).toHaveLength(3);
  });

  it("restarts stabilisation when the segment count drops to zero", async () => {
    mountYouTube({
      onOpen(panel) {
        const box = panel.querySelector("#segments")!;
        const rows = (r: Rows) => r.map(([t, x]) => segmentHtml(t, x)).join("");
        setTimeout(() => (box.innerHTML = rows([["0:01", "partial"]])), 5);
        setTimeout(() => (box.innerHTML = ""), 15); // before the 20 ms window ends
        setTimeout(
          () =>
            (box.innerHTML = rows([
              ["0:02", "a"],
              ["0:03", "b"],
            ])),
          60,
        );
      },
    });
    const { transcript } = await getTranscript(config);
    expect(transcript.segments.map((s) => s.text)).toEqual(["a", "b"]);
  });

  it("restarts stabilisation when the panel is replaced during loading", async () => {
    const yt = mountYouTube({
      onOpen(first) {
        first.querySelector("#segments")!.innerHTML = segmentHtml("0:01", "old panel");
        setTimeout(() => {
          first.remove();
          const second = yt.buildPanel(EXPANDED);
          second.querySelector("#segments")!.innerHTML =
            segmentHtml("0:02", "new panel") + segmentHtml("0:03", "rows");
        }, 10);
      },
    });
    const { transcript } = await getTranscript(config);
    expect(transcript.segments.map((s) => s.text)).toEqual(["new panel", "rows"]);
    expect(panels()[0].getAttribute("visibility")).toBe(HIDDEN);
    expect(hidingStyles()).toHaveLength(0);
  });

  it("reads already-loaded segments without opening the panel or injecting CSS", async () => {
    const yt = mountYouTube({ existing: "closed" });
    const { transcript } = await getTranscript(config);
    expect(transcript.segments).toHaveLength(3);
    expect(yt.state.clicks).toBe(0);
    expect(hidingStyles()).toHaveLength(0);
  });

  it("leaves a panel the user opened open", async () => {
    const yt = mountYouTube({ existing: "user-open" });
    await getTranscript(config);
    expect(yt.state.clicks).toBe(0);
    expect(yt.state.closeClicks).toBe(0);
    expect(panelVisibility()).toBe(EXPANDED);
  });

  it("does not close a named panel that opens while we extract", async () => {
    const yt = mountYouTube({ batchDelayMs: 30, batchSize: 1 });
    const promise = getTranscript(config);
    await sleep(15);
    document.body.insertAdjacentHTML("beforeend", otherPanelHtml("comments"));
    await promise;
    expect(yt.state.closeClicks).toBe(1);
    expect(document.querySelector('[target-id="comments"]')!.getAttribute("visibility")).toBe(
      EXPANDED,
    );
  });

  it("defers when an unrelated engagement panel is open", async () => {
    const yt = mountYouTube();
    document.body.insertAdjacentHTML("beforeend", otherPanelHtml("comments"));
    await expect(getTranscript(config)).rejects.toMatchObject({ code: "BLOCKED_BY_OTHER_PANEL" });
    expect(yt.state.clicks).toBe(0);
    expect(hidingStyles()).toHaveLength(0);
  });

  it("reports unavailable when the transcript button never appears", async () => {
    await expect(getTranscript(config)).rejects.toMatchObject({ code: "UNAVAILABLE" });
  });

  it("rejects outside a watch page", async () => {
    history.pushState({}, "", "/");
    await expect(getTranscript(config)).rejects.toMatchObject({ code: "NOT_WATCH_PAGE" });
  });

  it("times out before any segments appear, closing the owned loading panel and removing the CSS", async () => {
    const yt = mountYouTube({ segments: [], targetId: "PAmodern_transcript_view" });
    await expect(getTranscript(config)).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(yt.state.clicks).toBe(1);
    expect(yt.state.closeClicks).toBe(1);
    expect(panelVisibility()).toBe(HIDDEN);
    expect(hidingStyles()).toHaveLength(0);
  });

  it("fails with MALFORMED when every segment is invalid, and cleans up", async () => {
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

  it("shares one extraction between concurrent requests in the same generation", async () => {
    const yt = mountYouTube();
    const [a, b] = await Promise.all([getTranscript(config), getTranscript(config)]);
    expect(a).toBe(b);
    expect(yt.state.clicks).toBe(1);
  });

  it("fails with LIVE_STREAM for an active livestream and never opens the panel", async () => {
    const yt = mountYouTube();
    document.body.insertAdjacentHTML("beforeend", `<div id="movie_player" class="ytp-live"></div>`);
    await expect(getTranscript(config)).rejects.toMatchObject({ code: "LIVE_STREAM" });
    expect(yt.state.clicks).toBe(0);
  });
});

describe("getTranscript: navigation and ownership", () => {
  it("ignores the previous video's transcript DOM that stays mounted after the URL changes", async () => {
    mountYouTube({ existing: "closed" }); // video A, rows loaded
    beginNavigation();
    setVideo("vid2");
    setWatchId("vid2"); // URL and watch container ID already changed; DOM not yet swapped

    const promise = getTranscript(config);
    const t = track(promise);
    await sleep(60);
    expect(t.settled).toBe(false); // would have returned A's rows under B's ID

    mountYouTube({ segments: [["0:07", "B only"]] }); // YouTube swaps in B's DOM
    const { transcript } = await promise;
    expect(transcript).toEqual({ videoId: "vid2", segments: [{ start: 7, text: "B only" }] });
  });

  it("waits while the watch container still reports the previous video", async () => {
    mountYouTube({ videoId: "vid1" });
    setVideo("vid2"); // player ID is already vid2, the watch container is not
    beginNavigation();
    mountYouTube({ videoId: "vid1", segments: [["0:07", "B"]] });

    const promise = getTranscript(config);
    const t = track(promise);
    await sleep(60);
    expect(t.settled).toBe(false);
    setWatchId("vid2");
    expect((await promise).transcript.videoId).toBe("vid2");
  });

  it("survives rapid A -> B -> A and only publishes the final generation", async () => {
    mountYouTube({ existing: "closed" }); // A's DOM
    beginNavigation();
    setVideo("vid2");
    const forBSettled = getTranscript(config).catch((e) => e);

    beginNavigation(); // back to A before B finished
    setVideo("vid1");
    const forA = getTranscript(config);

    expect((await forBSettled).code).toBe("CANCELLED");
    // A's old rows were snapshotted as stale; only the re-mounted A DOM counts.
    mountYouTube({ segments: [["0:09", "A again"]] });
    const { transcript } = await forA;
    expect(transcript).toEqual({ videoId: "vid1", segments: [{ start: 9, text: "A again" }] });
  });

  it("cancels mid-extraction on navigation, closes its own panel and removes the CSS", async () => {
    const yt = mountYouTube({ batchDelayMs: 40, batchSize: 1 });
    const settled = getTranscript(config).catch((e) => e);
    await sleep(20);
    beginNavigation();
    expect((await settled).code).toBe("CANCELLED");
    expect(yt.state.closeClicks).toBe(1);
    expect(panelVisibility()).toBe(HIDDEN);
    expect(hidingStyles()).toHaveLength(0);
  });

  it("does not let a late response into an abandoned panel count for the next video", async () => {
    let late!: () => void;
    mountYouTube({
      onOpen(panel) {
        late = () => {
          panel.querySelector("#segments")!.innerHTML = segmentHtml("0:01", "A (late)");
        };
      },
    });
    const first = getTranscript(config).catch((e) => e);
    await sleep(20);
    beginNavigation();
    setVideo("vid2");
    const second = getTranscript(config);
    const t = track(second);
    expect((await first).code).toBe("CANCELLED");

    late(); // A's held request finally completes, into the panel we abandoned
    await sleep(60);
    expect(t.settled).toBe(false);
    mountYouTube({ segments: [["0:02", "B"]] });
    expect((await second).transcript.segments).toEqual([{ start: 2, text: "B" }]);
  });

  it("aborts with NAVIGATED if the URL changes without a navigation event, still cleaning up", async () => {
    const yt = mountYouTube({ batchDelayMs: 40, batchSize: 1 });
    const settled = getTranscript(config).catch((e) => e);
    await sleep(20);
    setVideo("vid2");
    touchDom();
    expect((await settled).code).toBe("NAVIGATED");
    expect(yt.state.closeClicks).toBe(1);
    expect(hidingStyles()).toHaveLength(0);
  });

  it("syncNavigation starts a new generation only when the video changed unnoticed", async () => {
    getTranscript(config).catch(() => undefined); // binds the generation to vid1
    expect(syncNavigation()).toBe(false);
    setVideo("vid2");
    expect(syncNavigation()).toBe(true);
    expect(syncNavigation()).toBe(false);
  });

  it("runs regular -> livestream -> regular, recovering on the second regular video", async () => {
    mountYouTube();
    expect((await getTranscript(config)).transcript.videoId).toBe("vid1");

    beginNavigation();
    setVideo("live1");
    mountYouTube();
    document.body.insertAdjacentHTML("beforeend", `<div id="movie_player" class="ytp-live"></div>`);
    await expect(getTranscript(config)).rejects.toMatchObject({ code: "LIVE_STREAM" });

    beginNavigation();
    setVideo("vid3");
    mountYouTube({ segments: [["0:04", "recorded"]] });
    expect((await getTranscript(config)).transcript).toEqual({
      videoId: "vid3",
      segments: [{ start: 4, text: "recorded" }],
    });
  });

  it("does not treat a finished livestream recording as live", async () => {
    mountYouTube();
    document.body.insertAdjacentHTML("beforeend", `<div id="movie_player"></div>`);
    expect((await getTranscript(config)).transcript.segments).toHaveLength(3);
  });
});

describe("waitForPanelsClear", () => {
  it("resolves when the blocking panel closes", async () => {
    mountYouTube();
    document.body.insertAdjacentHTML("beforeend", otherPanelHtml("chapters"));
    const promise = waitForPanelsClear(config);
    const t = track(promise);
    await sleep(20);
    expect(t.settled).toBe(false);
    document.querySelector('[target-id="chapters"]')!.setAttribute("visibility", HIDDEN);
    await promise;
  });

  it("rejects when navigation ends the generation, and when it times out", async () => {
    mountYouTube();
    document.body.insertAdjacentHTML("beforeend", otherPanelHtml("chapters"));
    const assertion = expect(waitForPanelsClear(config)).rejects.toMatchObject({ code: "CANCELLED" });
    beginNavigation();
    await assertion;

    await expect(waitForPanelsClear({ ...config, deferredTimeoutMs: 30 })).rejects.toMatchObject({
      code: "TIMEOUT",
    });
  });
});
