# Phase 3 Chrome integration retest

## Summary

The current build stopped publishing the preceding video’s transcript in the routes retested. **The recommendation and playlist failures changed from wrong-video success to false `unavailable`.** Chrome showed working transcript controls in the destination watch page, but the extension still marked those controls stale because YouTube had reused the same elements. Both tested playlist item changes and the first recommendation hit the eight-second timeout.

History Back and Forward recovered the correct transcripts in the tested sequence. The **NASA round trip cleared the previous transcript and restored it correctly on Back**, but the active stream was labeled `unavailable` instead of `unsupported`. Closing a pending transcript panel worked initially. Releasing a held YouTube response after timeout or navigation reopened the panel after the extension’s CSS had been removed.

## Build and method

- Tested the same live YouTube site as [the first investigation](PHASE_3_INVESTIGATION.md) using Windows Chrome **159.0.8154.58**, CDP, and fresh signed-out profiles on December 16, 2026 Pacific time.
- Built Manifest V3 extension **0.1.0** from `e220892` plus the existing working-tree changes, including the controller and popup synchronization changes. Chrome loaded unpacked ID `oifglbeehnbimhojodmljcmcnbfjllpb`. The executing `content.js` matched the fresh production build byte for byte. Its SHA-256 was `9f0f5890e90f1e4a05b09fd548d6330ed60b1696ecec13f213706f0c26d8c6aa`.
- Used YouTube’s page controls for recommendations, playlist, Home, search, and Chapters. The NASA route used YouTube’s same-document navigation handler. Back and Forward used browser history. CDP held the real `/youtubei/v1/get_panel` request for cancellation and timeout tests. Popup checks used the actual toolbar popup.
- Compared ordered transcript timestamps and text using SHA-256 hashes. Counted controller entry calls in separate debugger runs. Timing results below come from runs without those pauses unless indicated. **Type checking and all 61 repository tests passed.** The application source, installed dependencies, and primary Chrome profile were untouched.

## Matrix

| Scenario | Result | Retest evidence |
|---|---|---|
| Fresh captioned watch page | **PASS** | [Neural Networks Chapter 1 `aircAruvnKk`](https://www.youtube.com/watch?v=aircAruvnKk) extracted automatically. All **129** rows matched the native transcript. |
| Recommendations, two consecutive clicks | **FAIL** | [Gradient Descent `IHZwWFHWa-w`](https://www.youtube.com/watch?v=IHZwWFHWa-w) repeatedly became `unavailable` after about **8.0 s**. Manually opening the destination’s native transcript in the same document returned **145** rows. The next recommendation [`g5gXLQC6dr4`](https://www.youtube.com/watch?v=g5gXLQC6dr4) succeeded with **12** rows matching its native transcript. An alternate run’s next recommendation [`RorVZHriB7U`](https://www.youtube.com/watch?v=RorVZHriB7U) also matched its own **7** rows. |
| Browser Back and Forward | **PASS** | Back recovered Gradient Descent’s **145** native rows. Forward restored the correct **12** or **7** rows for the third video, depending on the recommendation served. Both history events produced one controller entry per transition in the counted run. |
| Playlist navigation | **FAIL** | In the [tested playlist](https://www.youtube.com/watch?v=fNk_zzaMoSs&list=PLZHQObOWTQDMsr9K-rj53DwVRMYO3t5Yr), the starting video extracted **72** rows. Both [`WUvTyaaNkzM`](https://www.youtube.com/watch?v=WUvTyaaNkzM) and [`S0_qX4VJhMQ`](https://www.youtube.com/watch?v=S0_qX4VJhMQ) timed out in two separate playlist runs, despite native references of **118** and **117** rows. Each transition started one controller attempt in the counted run. |
| Homepage and search to video | **PASS** | The initial profile offered no clickable Home video. A second profile’s [Home selection `4yCorJ1R3ho`](https://www.youtube.com/watch?v=4yCorJ1R3ho) matched **20** native rows. The [search result `k7RM-ot2NWY`](https://www.youtube.com/watch?v=k7RM-ot2NWY) matched **67** in two runs. One controller attempt per selection. |
| Captioned video → active NASA → Back | **FAIL** | [NASA `-7rurBIgjgw`](https://www.youtube.com/watch?v=-7rurBIgjgw) was live. State and popup showed `unavailable` after **8.012 s**, with no rows from the preceding video. Cold NASA showed the same outcome in **8.007 s**. Back restored all **129** rows in **684 ms**. |
| Held request, navigate to Home | **FAIL** | Home cleared transcript state and the pending panel initially disappeared. When the held request was released, the old transcript panel reopened visibly on Home. The extension did not publish a result. Same-document return to the captioned video timed out on this route. |
| Held request, rapid A → B → A | **FAIL** | The final generation published the correct **129** rows for A and no wrong-video payload was observed. The reopened panel remained visible, and one sample included its spinner with hiding CSS already removed. |
| Held request, timeout and release | **FAIL** | While held, the spinner was hidden. At **10.490 s**, the extension closed the panel, removed CSS, and reported `error`. The late response reopened the panel without changing the error state. A clean reload recovered all **129** rows. |
| Chapters open across navigation | **FAIL** | Chapters was visibly open before and at navigation finish. Gradient Descent stayed `loading` and then timed out at **8.007 s**. A separate route with Chapters open reached a different recommendation successfully. In a same-video control, an explicit request became `deferred` and resumed automatically after Chapters closed. |
| Videos without captions, instrumental, and recent upload | **PASS** | [One Second of Silence `Vbks4abvLEw`](https://www.youtube.com/watch?v=Vbks4abvLEw) reached `unavailable` in **8.007 s**, with no CSS or retry observed. [Moonlight Sonata `4Tr0otuiQuU`](https://www.youtube.com/watch?v=4Tr0otuiQuU) and [the recent piano upload `fqWr5dkczQk`](https://www.youtube.com/watch?v=fqWr5dkczQk) had captions and returned **17** and **8** rows. [`dQw4w9WgXcQ`](https://www.youtube.com/watch?v=dQw4w9WgXcQ) returned **24** after the no-caption test. |
| Long podcast | **FAIL** | [Lex Fridman #400 `JN3KPFbWCy8`](https://www.youtube.com/watch?v=JN3KPFbWCy8) initially published **1,130 of 1,141** native rows with a warning about 11 malformed segments. A fresh repeat published **1,141**, with the same transcript hash as the complete first-investigation reference. Playback advanced in both samples. |
| Playing, paused, theater, and fullscreen | **PASS** | The verified pause run stayed paused at **1.3 s** through extraction. Theater and fullscreen each stayed active through completion while player time advanced. Fullscreen used CDP focus emulation and a temporary permission in the isolated profile. |
| Invisible extraction and native panel | **FAIL** | The tagged modern panel and spinner stayed hidden in the ordinary automated routes sampled. A spinner was visible briefly during the same-video Chapters resume even though hiding CSS was installed. An already open user transcript stayed open through an explicit retry. Late-response cases left a visible transcript panel. |
| Popup completion, close, and explicit retry | **PASS** | A popup opened while a request was held updated from `loading` to `success / 129` after release. Closing a popup during loading left the original work running. A manual retry issued one additional publication with the same correct payload. Opening the popup on the silent video did not start another attempt. |
| Recent upload awaiting caption generation | **NOT TESTED** | The sampled upload already had captions. |

The counted runs recorded one controller entry per watch transition across recommendations, Back, Forward, Home-to-watch, search-to-watch, and the two playlist items. A controller call on non-watch routes could return immediately with a null ID. No extraction was published there.

## Confirmed failures and reproductions

### 1. Reused transcript controls are rejected after navigation

1. Open the neural-network video and wait for the automatic **129-row** result.
2. Click Gradient Descent in Recommendations. The destination loads and plays. Wait for the extension to report `unavailable`.
3. Click YouTube’s native transcript button in the same document. It opens all **145** rows.
4. Repeat using Vectors → Essence of Calculus in the playlist. The destination’s native transcript has **118** rows.

The diagnostic run inspected the actual extension’s stale-node set. Both matching destination buttons were connected, inside a watch container with the destination video ID, and still marked stale. This was verified on the recommendation and the playlist item. The recommendation failed with no extension click on the transcript button. The relative order in the ordinary run was:

| Document time | Observation |
|---:|---|
| 3,964–3,967 ms | `yt-navigate-start`, URL changed to Gradient Descent, generation advanced, old published state cleared. The old 129 rows and button node 1 were still present. |
| 4,563–4,592 ms | Player ID updated, `yt-navigate-finish` fired, and the destination reached `loading`. |
| 4,771–4,931 ms | `yt-page-data-updated` fired, the watch ID changed, and the previous rows disappeared. Button node 1 remained. |
| 12,591 ms | State became `unavailable` after **8,007 ms**. The button was still there. |

`beginNavigation` snapshots button and segment identities into a generation-wide `WeakSet`. `ownedButton` rejects a snapshot member for the whole generation, even when YouTube binds that same element to the destination. The resulting retry cannot help until a usable node appears or the page reloads. The popup reported the resulting state accurately. [Navigation snapshot](src/content/transcript.ts#L163) · [Ownership checks](src/content/transcript.ts#L212) · [Readiness and timeout](src/content/transcript.ts#L434)

### 2. Active NASA is classified as a missing transcript

From the captioned video, route to NASA within the YouTube document, open the toolbar popup after the state settles, then go Back. The state advanced from generation 1 to 2 to 3, with no stale success in generation 2. YouTube’s page API identified the stream as live, but the player lacked `ytp-live` and its media duration was finite, around **40,938 seconds** in the same-document run. The popup showed the current ID and the generic no-transcript message. On Back, Chrome observed `popstate`, a new transcript button, 129 segments, panel closure, and a successful publication.

`isLiveStream` checks the player class and infinite media duration. Neither matched this verified live stream. The extractor continued to the generic transcript-button timeout. [Live detection](src/content/video.ts#L14) · [Unsupported status mapping](src/content/controller.ts#L43)

### 3. A held response can reopen the panel after timeout or cancellation

Hold the actual transcript `get_panel` request at the request stage. For timeout, keep it held until the extension reports `error`, then release it. For cancellation, click Home while the request is held, then release it on Home. For a rapid return, route A → B → A with A’s request still held, then release.

In the timeout trace, Chrome saw the extension click Close at **11,408 ms** and remove the CSS at **11,415 ms**. No expanded panel was present when the error was reported. By **11,636 ms**, after release, the same panel node was expanded and visible with **129** rows. Home likewise remained free of extension transcript state while the panel reopened. The bounded cleanup succeeds at the time it runs. In these tests it did not keep YouTube from reopening the panel when the request later completed. [Owned-panel cleanup](src/content/transcript.ts#L378) · [Extraction teardown](src/content/transcript.ts#L477) · [Generation check at publication](src/content/controller.ts#L93)

### 4. Chapters deferral works in place, but the across-navigation result depends on destination readiness

Open Chapters on the neural-network video and click Gradient Descent. Chrome observed Chapters open at navigation start and finish, then YouTube removed it. The extension never entered `deferred` on this route. It was waiting for an eligible transcript button and ultimately hit the same readiness timeout as the route with Chapters closed. In the control, stay on the neural-network video, open Chapters, click the extension’s **Extract** button once, then close Chapters through its native control. The controller moved `deferred → loading → success` in the same generation with **129** rows and no second popup click.

The control also exposed a brief spinner. After the transcript click, the engagement panel still carried the Chapters target ID with no segments. It displayed a spinner while hiding CSS was installed, then became hidden after rows appeared. This is consistent with the selector matching known transcript panel targets or panels with rows, while the reused panel still carried a Chapters target. [Panel guard](src/content/transcript.ts#L470) · [Resume handler](src/content/controller.ts#L100) · [Hiding selectors](src/content/transcript.ts#L23)

## Performance and remaining uncertainty

| Sample | Video duration | First–last segment start | Time | Payload |
|---|---:|---|---:|---:|
| Neural-network video, cold and native-matched | 18:40.001 | 0:04–18:25 | 1,207 ms | 21,435 bytes |
| Podcast, first run | 2:16:46.321 | 0:00–2:16:29 | 1,571 ms | 138,356 bytes |
| Podcast, fresh repeat | 2:16:46.321 | 0:00–2:16:29 | 2,132 ms | 139,952 bytes |
| NASA Back to captioned video | 18:40.001 | 0:04–18:25 | 684 ms | 21,435 bytes |

The podcast’s shorter payload still reached the final timestamp. The first run logged `Skipped 11 malformed transcript segments.` The parser skips rows with an invalid timestamp or empty text. The available trace does not identify which fields were incomplete at capture time. The matching repeat shows that the loss was intermittent in the tested profiles. [Row parser](src/content/transcript.ts#L106) · [Warning and result](src/content/transcript.ts#L421)

All five navigation events requested in the first report fired in the sessions collectively. Player metadata in transition can describe a pre-roll ad or a live DVR window, so the reported media duration by itself was never used to establish transcript ownership. The tests used signed-out Chrome, and the frequency of the same behaviors in signed-in profiles is unknown. The popup was observed during extraction, across a user close, and during retry. Out-of-order popup replies across a live navigation were not independently forced.

## Recommended order and regression coverage

1. **Fix destination readiness on reused DOM.** Test a stable button element rebinding from A to B after the watch container updates. Verify the extractor continues to exclude A’s rows and gets B’s transcript through the reused button, including recommendations and playlists.
2. **Keep late panel responses from reopening a panel the extension opened.** Add browser checks for a real delayed response released after close on timeout and after exit to Home, as well as rapid A → B → A. Assert panel visibility and generation-scoped publication separately.
3. **Recognize active live streams with finite DVR duration.** Cover the observed no-class, finite-duration stream and a replay. Assert an explicit `unsupported` result on the live page and successful extraction on Back.
4. **Require usable rows to settle.** Cover a long transcript whose node count is stable while text or timestamps are still arriving. Compare content and timestamps against the native result. Preserve the Chapters deferral control and cover the reused-panel spinner.

## Local Chrome evidence

- [Main matrix, recommendations, history, playlist, and podcast](node_modules/.phase3/retest-all-1797491426041.jsonl)
- [Reused-button ownership check and native destination control](node_modules/.phase3/retest-diagnose-1797491550668.jsonl)
- [NASA round trip and caption availability cases](node_modules/.phase3/retest-edge-1797491455046.jsonl)
- [Held request, timeout, navigation, and rapid return](node_modules/.phase3/retest-race-1797491455039.jsonl)
- [Chapters across navigation and same-video resume](node_modules/.phase3/retest-chapters-1797491550686.jsonl)
- [Recommendation and history counts](node_modules/.phase3/retest-counted-1797491478976.jsonl) and [Home, search, and playlist counts](node_modules/.phase3/retest-counted2-1797491478976.jsonl)
- [Native playlist and search references](node_modules/.phase3/retest-references-1797491455039.jsonl) and [dynamic recommendation and Home references](node_modules/.phase3/retest-dynamic-references-1797491595283.jsonl)
- [Fullscreen, theater, and user panel](node_modules/.phase3/retest-ux-1797491455063.jsonl), [verified pause](node_modules/.phase3/retest-pause-only-1797491550668.jsonl), and [popup completion](node_modules/.phase3/retest-closeout-1797491478971.jsonl)
- [Podcast repeat](node_modules/.phase3/retest-podcast-1797491550689.jsonl)
