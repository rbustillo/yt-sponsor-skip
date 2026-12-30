import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalysisState, SkipStatsState, SponsorSegment } from "../messages";
import { createNotice, NOTICE_MS } from "./notice";
import { createSkipper, usableSegments, type SkipNoticeInfo, type SkipVideo } from "./skipper";

class FakeVideo extends EventTarget {
  currentTime = 0;
  duration = 600;
  paused = false;
  ended = false;
  readyState = 4;
  isConnected = true;
  playbackRate = 1.5;
  /** Simulates the browser: set the time, then fire the events it would. */
  at(time: number, ...events: string[]) {
    this.currentTime = time;
    for (const e of events) this.dispatchEvent(new Event(e));
  }
}

const seg = (start: number, end: number, sponsor = "Acme"): SponsorSegment => ({ start, end, sponsor, reason: "r" });

function setup(segments: SponsorSegment[] = [seg(100, 120)]) {
  const env = {
    videoId: "A" as string | null,
    generation: 1,
    video: new FakeVideo() as FakeVideo | null,
    ad: false,
    live: false,
    analysis: undefined as unknown as AnalysisState,
    notices: [] as SkipNoticeInfo[],
    cleared: 0,
    stats: [] as SkipStatsState[],
  };
  const analysisFor = (videoId: string | null, generation: number, segs = segments): AnalysisState => ({
    session: "s",
    generation,
    revision: 1,
    videoId,
    status: "success",
    analysis: { segments: segs },
    warnings: [],
  });
  env.analysis = analysisFor("A", 1);
  const skipper = createSkipper({
    getVideoId: () => env.videoId,
    currentGeneration: () => env.generation,
    getVideo: () => env.video as SkipVideo | null,
    isAdPlaying: () => env.ad,
    isLive: () => env.live,
    getAnalysis: () => env.analysis,
    notice: { show: (i) => env.notices.push(i), clear: () => env.cleared++ },
    onStatsChange: (s) => env.stats.push(s),
  });
  skipper.setEnabled(true);
  skipper.start();
  const navigate = (videoId: string) => {
    env.generation++;
    env.videoId = videoId;
    skipper.navigationStarted();
  };
  return { env, skipper, analysisFor, navigate };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("skipping", () => {
  it("skips when playback enters a sponsorship, preserving speed and play state", () => {
    const { env, skipper } = setup();
    env.video!.at(99, "timeupdate");
    expect(env.video!.currentTime).toBe(99);
    env.video!.at(100.2, "timeupdate");
    expect(env.video!.currentTime).toBe(120);
    expect(env.video!.paused).toBe(false);
    expect(env.video!.playbackRate).toBe(1.5);
    expect(env.notices).toHaveLength(1);
    expect(env.notices[0].sponsor).toBe("Acme");
    expect(env.notices[0].seconds).toBeCloseTo(19.8);
    expect(skipper.getStats()).toMatchObject({ skipped: 1 });
  });

  it("skips after seeking into the middle of a sponsorship", () => {
    const { env } = setup();
    env.video!.at(110, "seeked");
    expect(env.video!.currentTime).toBe(120);
    expect(env.notices[0].seconds).toBe(10);
  });

  it("skips when analysis completes while already inside a sponsorship", () => {
    const { env, skipper, analysisFor } = setup();
    env.analysis = { ...analysisFor("A", 1), status: "analyzing", analysis: undefined };
    env.video!.at(105, "timeupdate");
    expect(env.video!.currentTime).toBe(105);
    env.analysis = analysisFor("A", 1);
    skipper.analysisChanged();
    expect(env.video!.currentTime).toBe(120);
  });

  it("skips when the setting is turned on mid-sponsorship", () => {
    const { env, skipper } = setup();
    skipper.setEnabled(false);
    env.video!.at(105, "timeupdate");
    expect(env.video!.currentTime).toBe(105);
    skipper.setEnabled(true);
    expect(env.video!.currentTime).toBe(120);
  });

  it("does nothing when auto-skip is disabled", () => {
    const { env, skipper } = setup();
    skipper.setEnabled(false);
    env.video!.at(105, "timeupdate", "seeked");
    vi.advanceTimersByTime(2000);
    expect(env.video!.currentTime).toBe(105);
    expect(env.notices).toHaveLength(0);
  });

  it("does nothing while paused, then skips once playing", () => {
    const { env } = setup();
    env.video!.paused = true;
    env.video!.at(105, "seeked", "timeupdate");
    expect(env.video!.currentTime).toBe(105);
    env.video!.paused = false;
    env.video!.dispatchEvent(new Event("playing"));
    expect(env.video!.currentTime).toBe(120);
  });

  it("skips several sponsorships, including back-to-back ones", () => {
    const { env, skipper } = setup([seg(100, 120, "A"), seg(120, 130, "B"), seg(300, 330, "C")]);
    env.video!.at(100, "timeupdate");
    env.video!.dispatchEvent(new Event("timeupdate"));
    env.video!.at(300, "timeupdate");
    expect(env.video!.currentTime).toBe(330);
    expect(env.notices.map((n) => n.sponsor)).toEqual(["A", "B", "C"]);
    expect(skipper.getStats()).toMatchObject({ skipped: 3, secondsSaved: 20 + 10 + 30 });
  });

  it("does not seek repeatedly for events fired by its own seek", () => {
    const { env } = setup();
    let writes = 0;
    let time = 0;
    Object.defineProperty(env.video!, "currentTime", {
      get: () => time,
      set: (v: number) => {
        writes++;
        time = v;
      },
    });
    env.video!.at(110, "timeupdate");
    env.video!.dispatchEvent(new Event("seeked"));
    env.video!.dispatchEvent(new Event("timeupdate"));
    vi.advanceTimersByTime(2000);
    expect(writes).toBe(2); // our test's set to 110, then exactly one skip
  });

  it("the interval catches playback that produced no event", () => {
    const { env } = setup();
    env.video!.currentTime = 105;
    vi.advanceTimersByTime(500);
    expect(env.video!.currentTime).toBe(120);
  });

  it("fails closed when the seek does not take effect", () => {
    const { env } = setup();
    Object.defineProperty(env.video!, "currentTime", { get: () => 105, set: () => {} });
    env.video!.dispatchEvent(new Event("timeupdate"));
    expect(env.notices).toHaveLength(0);
  });
});

describe("undo", () => {
  it("returns to the recorded position without skipping again, and reverses stats", () => {
    const { env, skipper } = setup();
    env.video!.at(104, "timeupdate");
    expect(env.video!.currentTime).toBe(120);
    env.notices[0].onUndo();
    expect(env.video!.currentTime).toBe(104);
    expect(skipper.getStats()).toMatchObject({ skipped: 0, secondsSaved: 0 });

    env.video!.dispatchEvent(new Event("seeked"));
    env.video!.at(105, "timeupdate");
    vi.advanceTimersByTime(2000);
    expect(env.video!.currentTime).toBe(105);
    expect(env.notices).toHaveLength(1);
  });

  it("re-arms the segment after playback leaves it", () => {
    const { env } = setup();
    env.video!.at(104, "timeupdate");
    env.notices[0].onUndo();
    env.video!.at(125, "timeupdate"); // watched through the sponsorship
    env.video!.at(110, "seeked"); // and came back to it
    expect(env.video!.currentTime).toBe(120);
    expect(env.notices).toHaveLength(2);
  });

  it("only undoes once", () => {
    const { env, skipper } = setup();
    env.video!.at(104, "timeupdate");
    env.notices[0].onUndo();
    env.video!.currentTime = 118;
    env.notices[0].onUndo();
    expect(env.video!.currentTime).toBe(118);
    expect(skipper.getStats().skipped).toBe(0);
  });

  it("refuses after navigation to another video", () => {
    const { env, navigate } = setup();
    env.video!.at(104, "timeupdate");
    navigate("B");
    env.video!.currentTime = 50;
    env.notices[0].onUndo();
    expect(env.video!.currentTime).toBe(50);
  });

  it("refuses when the video element was replaced", () => {
    const { env, skipper } = setup();
    env.video!.at(104, "timeupdate");
    const first = env.video!;
    env.video = new FakeVideo();
    env.video.currentTime = 10;
    skipper.analysisChanged();
    env.notices[0].onUndo();
    expect(env.video.currentTime).toBe(10);
    expect(first.currentTime).toBe(120);
  });

  it("refuses during an advertisement", () => {
    const { env } = setup();
    env.video!.at(104, "timeupdate");
    env.ad = true;
    env.video!.currentTime = 3;
    env.notices[0].onUndo();
    expect(env.video!.currentTime).toBe(3);
  });
});

describe("replay", () => {
  it("skips a previously skipped sponsorship again on a later pass", () => {
    const { env, skipper } = setup();
    env.video!.at(100, "timeupdate");
    env.video!.at(200, "timeupdate"); // observed outside
    env.video!.at(105, "seeked");
    expect(env.video!.currentTime).toBe(120);
    expect(skipper.getStats().skipped).toBe(2);
  });
});

describe("navigation and ownership", () => {
  it("resets stats and clears the notice on navigation", () => {
    const { env, skipper, navigate } = setup();
    env.video!.at(100, "timeupdate");
    const before = env.cleared;
    navigate("B");
    expect(env.cleared).toBeGreaterThan(before);
    expect(skipper.getStats()).toMatchObject({ videoId: "B", skipped: 0, secondsSaved: 0 });
  });

  it("does not skip with video A's analysis on video B", () => {
    const { env, navigate } = setup();
    navigate("B");
    env.video!.at(105, "timeupdate");
    expect(env.video!.currentTime).toBe(105);
  });

  it("ignores a stale analysis from an earlier generation of the same video (A -> B -> A)", () => {
    const { env, navigate } = setup();
    navigate("B");
    navigate("A");
    env.video!.at(105, "timeupdate");
    expect(env.video!.currentTime).toBe(105);
  });

  it("ignores a stale analysis whose video id differs from the page", () => {
    const { env, analysisFor } = setup();
    env.analysis = analysisFor("B", 1);
    env.video!.at(105, "timeupdate");
    expect(env.video!.currentTime).toBe(105);
  });

  it("ignores analyses that are not successful", () => {
    const { env } = setup();
    env.analysis = { ...env.analysis, status: "error" };
    env.video!.at(105, "timeupdate");
    expect(env.video!.currentTime).toBe(105);
  });

  it("moves to a replaced video element and detaches from the old one", () => {
    const { env } = setup();
    const old = env.video!;
    const replacement = new FakeVideo();
    env.video = replacement;
    vi.advanceTimersByTime(500);
    old.at(105, "timeupdate");
    expect(old.currentTime).toBe(105);
    replacement.at(105, "timeupdate");
    expect(replacement.currentTime).toBe(120);
  });

  it("does nothing without a video element", () => {
    const { env } = setup();
    env.video = null;
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow();
  });

  it("stop() removes listeners", () => {
    const { env, skipper } = setup();
    skipper.stop();
    env.video!.at(105, "timeupdate");
    expect(env.video!.currentTime).toBe(105);
  });
});

describe("invalid situations", () => {
  it("ignores invalid and overlapping segments", () => {
    const { env } = setup([
      seg(50, 40), // backwards
      seg(Number.NaN, 10),
      seg(10, Number.POSITIVE_INFINITY),
      seg(-5, 5),
      seg(500, 700), // past the end of the video
      seg(200, 230),
      seg(220, 250), // overlaps the previous one
    ]);
    for (const t of [45, 2, 15, 3, 550, 210, 225, 240]) {
      env.video!.at(t, "seeked");
      expect(env.video!.currentTime).toBe(t);
    }
    expect(env.notices).toHaveLength(0);
  });

  it("usableSegments keeps valid, non-overlapping segments", () => {
    expect(usableSegments([seg(1, 2), seg(2, 3), seg(5, 4)], 10)).toEqual([seg(1, 2), seg(2, 3)]);
    expect(usableSegments([seg(1, 10), seg(2, 3), seg(20, 30)], 40)).toEqual([seg(20, 30)]);
  });

  it("does nothing on live streams or unknown durations", () => {
    const { env } = setup();
    env.live = true;
    env.video!.at(105, "timeupdate");
    expect(env.video!.currentTime).toBe(105);
    env.live = false;
    env.video!.duration = Number.POSITIVE_INFINITY;
    env.video!.at(105, "timeupdate");
    expect(env.video!.currentTime).toBe(105);
    env.video!.duration = Number.NaN;
    env.video!.at(105, "timeupdate");
    expect(env.video!.currentTime).toBe(105);
  });

  it("never skips while an advertisement is playing", () => {
    const { env } = setup();
    env.ad = true;
    env.video!.at(105, "timeupdate");
    expect(env.video!.currentTime).toBe(105);
    // An ad shorter than the sponsorship's end is also rejected by the duration check.
    env.ad = false;
    env.video!.duration = 30;
    env.video!.at(105, "timeupdate");
    expect(env.video!.currentTime).toBe(105);
  });

  it("does nothing for a detached or ended video", () => {
    const { env } = setup();
    env.video!.isConnected = false;
    env.video!.at(105, "timeupdate");
    expect(env.video!.currentTime).toBe(105);
    env.video!.isConnected = true;
    env.video!.ended = true;
    env.video!.at(105, "timeupdate");
    expect(env.video!.currentTime).toBe(105);
  });
});

describe("popup closed", () => {
  it("skips even if nothing listens for stats changes", () => {
    const { env } = setup();
    env.video!.at(105, "timeupdate");
    expect(env.video!.currentTime).toBe(120);
  });
});

describe("notice", () => {
  let player: HTMLElement;
  beforeEach(() => {
    document.body.innerHTML = '<div id="movie_player"></div>';
    player = document.getElementById("movie_player")!;
  });

  const info = (over: Partial<SkipNoticeInfo> = {}): SkipNoticeInfo => ({
    sponsor: "ThreatLocker",
    seconds: 16,
    onUndo: () => {},
    ...over,
  });
  const text = () => player.firstElementChild?.shadowRoot?.textContent ?? "";

  it("renders inside the player in a shadow root and dismisses after about 5 seconds", () => {
    const notice = createNotice(() => player);
    notice.show(info());
    expect(text()).toContain("Skipped sponsorship");
    expect(text()).toContain("ThreatLocker · 16 seconds");
    vi.advanceTimersByTime(NOTICE_MS - 1);
    expect(player.children).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(player.children).toHaveLength(0);
  });

  it("renders the sponsor name as plain text", () => {
    const notice = createNotice(() => player);
    notice.show(info({ sponsor: '<img src=x onerror="alert(1)">' }));
    const root = player.firstElementChild!.shadowRoot!;
    expect(root.querySelector("img")).toBeNull();
    expect(root.textContent).toContain('<img src=x onerror="alert(1)">');
  });

  it("replaces a previous notice and restarts the timer", () => {
    const notice = createNotice(() => player);
    notice.show(info({ sponsor: "First" }));
    vi.advanceTimersByTime(3000);
    notice.show(info({ sponsor: "Second" }));
    expect(player.children).toHaveLength(1);
    expect(text()).toContain("Second");
    vi.advanceTimersByTime(3000);
    expect(player.children).toHaveLength(1);
  });

  it("undo button calls back, dismisses, and does not leak clicks to the player", () => {
    const onUndo = vi.fn();
    const playerClick = vi.fn();
    player.addEventListener("click", playerClick);
    const notice = createNotice(() => player);
    notice.show(info({ onUndo }));
    player.firstElementChild!.shadowRoot!.querySelector("button")!.click();
    expect(onUndo).toHaveBeenCalledOnce();
    expect(playerClick).not.toHaveBeenCalled();
    expect(player.children).toHaveLength(0);
  });

  it("clear() removes it, and a missing player is harmless", () => {
    const notice = createNotice(() => player);
    notice.show(info());
    notice.clear();
    expect(player.children).toHaveLength(0);
    expect(() => createNotice(() => null).show(info())).not.toThrow();
  });
});
