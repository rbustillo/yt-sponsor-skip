# Phase 3 browser integration report

## 1. Executive summary

**Same-page navigation can publish the previous video’s transcript under the current video ID.** This occurred on recommendations, playlist items, homepage links, search results, browser history, and an active NASA livestream. The toolbar popup displayed the current ID alongside the stale transcript and reported `success`.

The main failure was premature access to YouTube’s transcript DOM. Navigation events arrived, the extension cleared its previous state, and one new extraction started on each instrumented route. YouTube still exposed the previous video’s transcript nodes when extraction ran. In other runs, YouTube removed the nodes during extraction and a captioned video reported `unavailable`.

Fresh loads of a short reference video and a 2-hour-16-minute podcast matched YouTube’s native transcripts row for row. Two visibility failures also reproduced. A spinner could appear during ordinary extraction, and a delayed request could leave the extension-opened panel visible after timeout or navigation.

## 2. Browser and build tested

- **Chrome 159.0.8154.58 on Windows**, headless, controlled through Chrome DevTools Protocol on December 16, 2026 Pacific time. Tests used signed-out, isolated profiles and the actual Chrome toolbar popup.
- **YouTube Sponsor Skipper 0.1.0**, Manifest V3, freshly built from the working tree at `b921d1e` plus its existing uncommitted changes. Chrome confirmed the unpacked path. The executing `content.js` matched the fresh build byte for byte. SHA-256 was `40f0d056762c9b460946d7487986ab85acb5abdfe9cc19a1808cde5d1aaffdeb`.
- The [README](README.MD) describes the planned Gemini workflow. The tested build uses a content script for extraction and in-memory state, one-shot messages from the popup, and a background worker that logs installation.
- Type checking and all **31 existing tests** passed. The investigation used ignored test files and isolated profiles. It left the application source, existing `dist` build, and primary Chrome profile untouched.

## 3. Test matrix

| Scenario | Result | Observation |
|---|---|---|
| Fresh captioned watch page | **PASS** | Automatic extraction completed before any popup or native transcript interaction. All 129 rows matched the native transcript. |
| Recommended video and third video | **FAIL** | IDs changed and extraction ran automatically. The second video received the first video’s 129 rows. The third received the second video’s 145 rows in the reference run. |
| Playlist navigation | **FAIL** | Two item changes each started one extraction. Native counts were 118 and 117. The extension published 72 and 118 from the preceding items. |
| Homepage and search results to video | **FAIL** | Each counted route started one extraction. The homepage destination received stale rows. Search produced stale rows in one run and false `unavailable` in another. |
| Browser back and forward | **FAIL** | `popstate` and YouTube navigation events fired. Results included stale success and false `unavailable` after returning to a captioned video. |
| Rapid A → B → A and watch → home during loading | **FAIL** | A delayed request left a visible panel. The rapid return settled at `idle` with “Another panel is open.” On Home, transcript state cleared and the late response did not republish it. |
| Captioned video → active livestream → back | **FAIL** | Chrome reported the NASA player as live. The extension published the previous video’s 129 rows and the popup showed them as successful. A cold load of NASA returned `unavailable` in 8.014 seconds. Back restored the captioned video’s correct transcript. |
| No-caption, instrumental, and recent upload samples | **PASS** | The silent video settled at `unavailable` in about 8 seconds, with no hiding CSS or repeated attempt observed. Both music samples had a caption track and extracted successfully. A subsequent captioned video extracted normally. |
| Podcast over two hours | **PASS** | All 1,141 rows matched the native transcript, including text and timestamps. Playback advanced throughout the extraction window. |
| Playing, paused, theater, and fullscreen | **PASS** | Player time advanced when playing and stayed at 0.9 seconds when paused. Theater mode and DOM fullscreen stayed active through completion, with stable player bounds and scroll position in those runs. Fullscreen used CDP focus emulation and a temporary permission in the isolated profile. |
| Invisible extraction and CSS cleanup | **FAIL** | Temporary CSS was removed on success, timeout, and navigation. A loading panel was visible in some normal runs while the CSS was installed. In delayed runs, removing the CSS exposed a panel that remained open. |
| Native transcript and unrelated engagement panels | **FAIL** | A manually opened native transcript stayed open during an explicit retry. During automatic navigation with Chapters open, extraction deferred and stayed `idle` after Chapters disappeared. A manual retry then succeeded. |
| Popup ID, completion, close, and retry | **FAIL** | The popup showed the correct ID, joined an in-flight extraction, and updated on completion. Closing it during loading left the extraction running. The popup also displayed stale results, and a quick manual retry could republish the same stale rows. |
| Recent upload awaiting caption generation | **NOT TESTED** | The recent upload tested already had a caption track. |

The call-count runs used debugger breakpoints on the executing bundle. They recorded one extractor entry per tested recommendation, homepage, search, playlist, Back, and Forward transition, and zero on exit to Home. Performance timings below come from separate runs without those breakpoints.

## 4. Videos and performance

| Video | Result | Extraction time | JSON size |
|---|---|---:|---:|
| [Neural Networks Chapter 1 · `aircAruvnKk`](https://www.youtube.com/watch?v=aircAruvnKk) | 129/129 native rows. Duration **18:40.001**, first **0:04**, last **18:25**. | 1,012 ms in the comparison run | 21,435 bytes |
| [Lex Fridman Podcast #400 · `JN3KPFbWCy8`](https://www.youtube.com/watch?v=JN3KPFbWCy8) | 1,141/1,141 native rows. Duration **2:16:46.321**, first **0:00**, last **2:16:29**. | 1,112 ms | 139,952 bytes |
| [One Second of Silence · `Vbks4abvLEw`](https://www.youtube.com/watch?v=Vbks4abvLEw) | `unavailable`. No caption tracks or transcript button observed. | 8,015–8,045 ms | — |
| [Moonlight Sonata · `4Tr0otuiQuU`](https://www.youtube.com/watch?v=4Tr0otuiQuU) | 17 rows, one caption track. | 663 ms | 554 bytes |
| [Victoria Piano upload, Dec. 16 · `fqWr5dkczQk`](https://www.youtube.com/watch?v=fqWr5dkczQk) | 8 rows, one caption track. | 707 ms | — |
| [NASA ISS live · `-7rurBIgjgw`](https://www.youtube.com/watch?v=-7rurBIgjgw) | Cold `unavailable`. Same-page `success` with 129 stale rows. | 8,014 ms cold, 1 ms stale | 21,435 bytes stale |
| [Rick Astley recovery check · `dQw4w9WgXcQ`](https://www.youtube.com/watch?v=dQw4w9WgXcQ) | 24 rows after the no-caption test. | 599 ms | — |

Native comparisons checked ordered timestamps and text. The first and last timestamps are segment starts. Playlist and navigation references were [Gradient Descent `IHZwWFHWa-w`](https://www.youtube.com/watch?v=IHZwWFHWa-w), [Transformers `wjZofJX0v4M`](https://www.youtube.com/watch?v=wjZofJX0v4M), [Vectors `fNk_zzaMoSs` in the tested playlist](https://www.youtube.com/watch?v=fNk_zzaMoSs&list=PLZHQObOWTQDMsr9K-rj53DwVRMYO3t5Yr), [Essence of Calculus `WUvTyaaNkzM`](https://www.youtube.com/watch?v=WUvTyaaNkzM), [Derivative Formulas `S0_qX4VJhMQ`](https://www.youtube.com/watch?v=S0_qX4VJhMQ), and [Linear Combinations `k7RM-ot2NWY`](https://www.youtube.com/watch?v=k7RM-ot2NWY).

Other sessions reached [homepage result `hUYP14z7zOQ`](https://www.youtube.com/watch?v=hUYP14z7zOQ), [homepage result `6nbaB0tphCA`](https://www.youtube.com/watch?v=6nbaB0tphCA), [SNL `3rvzNEnZ5mc`](https://www.youtube.com/watch?v=3rvzNEnZ5mc), [recommendation `RorVZHriB7U`](https://www.youtube.com/watch?v=RorVZHriB7U), and [60 Minutes of Silence `wu2djWZzmz0`](https://www.youtube.com/watch?v=wu2djWZzmz0). The [Lofi recording `jfKfPfyJRdk`](https://www.youtube.com/watch?v=jfKfPfyJRdk) and [candidate `zPH5_O4AW_g`](https://www.youtube.com/watch?v=zPH5_O4AW_g) were unplayable in the test profile. NASA was the verified active livestream.

## 5. Reproductions and root causes

### Wrong-video success and false `unavailable`

**Reproduce.** Fresh-load Neural Networks Chapter 1, wait for automatic extraction, then click Gradient Descent in recommendations. Leave both the popup and native transcript alone until the transition. Open the popup afterward to see `success` with **129 rows**. Once the destination DOM settles, YouTube’s native transcript has **145**. Clicking **Extract** immediately after navigation reproduced the stale result again. The same sequence from the captioned video to the active NASA stream through YouTube’s navigation handler published the same 129-row payload. One debugger-assisted run also returned seven rows from an `engagement-panel-ads` panel on the stream.

**Confirmed cause.** `autoExtract` and the navigation listeners start extraction at `yt-navigate-finish`. `getVideoId` verifies the URL. `extract` accepts an existing transcript panel and parses rows from the whole document, including hidden remnants. `extractTranscript` then publishes under the URL ID. The finish event and matching player ID both preceded the transcript DOM swap. There is no explicit active-livestream classification in the extractor. [Navigation listeners](src/content/content.ts#L125) · [URL ID](src/content/video.ts#L4) · [DOM extraction](src/content/transcript.ts#L257) · [State publication](src/content/content.ts#L92)

In a separate search-to-video run, the early button opened while the previous watch container was still mounted. Chrome observed 24 rows, then zero as the container swapped. The extension reported `unavailable` after **369 ms** and logged `[Sponsor Skipper] The transcript has no segments.` The destination returned **67** rows on a fresh load, matching its native transcript. `waitForStableSegments` also ignores a drop to zero when a stability timer is already pending. The trace establishes DOM replacement and the empty result. The role of this timer branch in each empty result remains unverified. [Stability timer](src/content/transcript.ts#L171)

### Spinner flash and panel left open

**Reproduce the flash.** Cold-load the captioned reference. In one ordinary run, Chrome sampled the expanded `PAmodern_transcript_view` panel as `display: flex` with a spinner while the extension’s style was installed, from at least **2,053 to 2,167 ms**. Other runs hid the spinner. Layout-shift entries occurred during fresh loading alongside YouTube’s own rendering. Their cause was not isolated. Scroll stayed at zero in the monitored extraction windows.

**Reproduce the cleanup failure.** Hold YouTube’s actual `/youtubei/v1/get_panel` request through CDP. Either wait for timeout or click Home while it is pending. At **10,282 ms**, the timeout run logged `[Sponsor Skipper] Transcript segments did not finish loading.` CSS was gone and the spinner was visible. Releasing the request populated the open panel. On Home, the old result stayed cleared, but the panel was still expanded. With the same delay, a rapid A → B → A returned `idle` and left an expanded spinner.

**Confirmed cause.** The hiding selectors missed the tagged loading variant. `closeOurPanel` exits on a URL mismatch and otherwise searches for a panel that already contains segments, so a pending panel can escape closure. The `finally` block still removes the CSS. [Hiding selectors](src/content/transcript.ts#L23) · [Panel close](src/content/transcript.ts#L220) · [CSS cleanup](src/content/transcript.ts#L292)

### Deferred extraction stays idle after Chapters closes

**Reproduce.** Open Chapters on Neural Networks Chapter 1, then click Gradient Descent in recommendations while Chapters is open. Wait for the old panel to disappear. The extension stays `idle` with `Another panel is open; transcript retrieval deferred.` Opening the popup preserves that status. Clicking **Extract** then returns the correct 145 rows.

**Confirmed cause.** The expanded-panel guard correctly avoids disturbing Chapters. The deferral is stored as a same-video `idle` result. The extension has no continuation tied to panel closure. This is a confirmed path where automatic extraction fails to recover even while navigation detection is working. [Panel guard](src/content/transcript.ts#L282) · [Status mapping](src/content/content.ts#L59) · [Automatic extraction guard](src/content/content.ts#L125)

### Popup shows stale data and can repeat a stale read

**Reproduce.** Follow the wrong-video reproduction, open the toolbar popup promptly, and click **Extract** before YouTube removes the old transcript nodes. The ID stays correct while both requests report the stale count. Separately, open the popup during a held automatic request and release the request. The popup updates when the original extraction settles. Closing the popup during the hold leaves the automatic work running.

**Confirmed cause and remaining hypothesis.** The popup fetches transcript and player state independently. The observed stale result was already present in content state. `readTranscript` joins active work, while **Extract** explicitly starts another attempt after settlement. The popup does not validate the transcript response against the displayed video or subscribe to navigation changes. A response crossing a navigation boundary while the same popup stays open remains a source-level risk. [Popup player and transcript requests](src/popup/popup.ts#L94) · [Content transcript request](src/content/content.ts#L111)

## 6. Navigation timeline and console evidence

All five requested events occurred in Chrome. These were `yt-navigate-start`, `yt-navigate-finish`, `yt-page-data-updated`, `yt-player-updated`, and `popstate`. The last was observed on browser history navigation.

Times are relative to the same YouTube document in the recommendation run without debugger pauses.

| Time | Observation |
|---:|---|
| 1,363 ms | Initial extraction was `loading`. |
| 2,002 ms | The extension clicked the first video’s transcript button with temporary CSS installed. |
| 2,421 ms | First video’s 129 segments were present. |
| 2,430–2,543 ms | CSS was removed, then `success` was observed in content state. |
| 2,605–2,607 ms | `yt-navigate-start` fired, the URL changed to `IHZwWFHWa-w`, and previous state cleared. The old watch container, button, and 129 segments were still present. |
| 3,765–3,777 ms | `yt-player-updated` reported the new player ID, then `yt-navigate-finish` fired. The old transcript DOM remained. |
| 3,790 ms | New-ID state was `success` with the old payload. The extension measured the extraction at **1 ms**. |
| 3,849–4,154 ms | Media metadata loaded, `yt-page-data-updated` fired, and YouTube eventually replaced the watch container and transcript button and removed the old rows. |
| After the transition | The popup pulled `success / 129` for `IHZwWFHWa-w`. Opening the new native transcript produced 145 rows. |

The silent video and cold active livestream logged `[Sponsor Skipper] No transcript button found for this video.` The false unavailable and delayed-response logs are in the reproductions above.

## 7. Recommended minimal fixes and regression tests

| Priority | Fix | Regression test |
|---|---|---|
| **P0** | Separate navigation detection from extraction readiness. Wait for destination watch data and the destination transcript control, scope row reads to the owned panel, and bind publication to the current navigation attempt as well as the video ID. | Keep A’s hidden rows mounted after B’s URL and player ID change. Verify exactly one B extraction and only B rows. Cover recommendations, history, playlist, Home, search, and A → B → A. |
| **P1** | Track the panel opened by the attempt from its loading state. Include the tagged loading variant in the narrowly scoped hiding rule. Close the owned panel before revealing it on cancellation or timeout. Reset segment stability when the panel is replaced or its count falls to zero. | Hold the panel request through timeout and navigation. Assert the spinner stays hidden, the owned panel closes, late completion cannot republish state, and user-opened panels are preserved. |
| **P1** | Classify active live playback explicitly as unsupported for the MVP. For a Chapters deferral, resume once when the blocker clears if the same navigation attempt is still current. | Verify recorded video → live → recorded video clears the old transcript and recovers. Open Chapters across navigation and assert one automatic attempt after the panel closes. |
| **P2** | Key popup rendering to the active video and attempt. Make status reads side-effect-free and keep explicit retry separate. | Open and close during auto extraction, change videos with a reply pending, and click retry around completion. Assert the correct ID, status, and attempt count. |

## 8. Remaining uncertainties and evidence

The signed-out profile saw multiple YouTube panel variants and occasional pre-roll ads. Their frequency in signed-in or headed Chrome remains unverified. The delayed-request tests demonstrated cleanup and recovery failures. They did not confirm that an old extension promise overwrote a newer committed result. The already-open native panel check used an explicit retry. Automatic extraction with a user-opened transcript verified to belong to the destination video remains untested. The recent upload had a caption track, so a newly uploaded video awaiting caption generation was **NOT TESTED**.

Local traces are under the ignored `node_modules/.phase3` directory. They include document-relative timestamps, player and watch IDs, panel visibility, segment counts, and transcript hashes.

- [Same-page navigation and popup trace](node_modules/.phase3/targeted-1797489346997.jsonl)
- [Main navigation and performance matrix](node_modules/.phase3/all-1797489273253.jsonl)
- [Race and timeout trace](node_modules/.phase3/race-1797489420918.jsonl)
- [Active livestream and caption availability](node_modules/.phase3/edge-1797489420913.jsonl)
- [Native reference comparisons](node_modules/.phase3/references-1797489671498.jsonl)
- [Extractor call counts for recommendations and history](node_modules/.phase3/counted-1797489574895.jsonl)
- [Extractor call counts for Home, search, and playlist](node_modules/.phase3/counted2-1797489610330.jsonl)
- [Popup completion and Chapters deferral](node_modules/.phase3/closeout-1797489544459.jsonl)
- [Verified fullscreen trace](node_modules/.phase3/fullscreen-1797489691087.jsonl)
