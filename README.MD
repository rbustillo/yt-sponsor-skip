We are building an open-source Chrome extension that uses AI to identify and automatically skip embedded sponsorship segments in YouTube videos.

The extension is not intended to block advertisements served by YouTube itself.

**Core requirements:**
- Chrome Manifest V3.
- TypeScript, Vite, and vanilla HTML/CSS.
- No backend, database, authentication, or hosted infrastructure.
- Users bring their own Google Gemini API key.
- Extract YouTube transcripts with timestamps.
- Use the Gemini REST API to identify sponsorship segment boundaries.
- Automatically seek past identified sponsorship segments.
- Keep API keys and analysis results in local extension storage.
- Never expose API keys to the YouTube page or log them.

**Development philosophy:**
- Keep dependencies and abstractions to a minimum.
- Prioritize readability, maintainability, privacy, and simplicity.
- Implement features incrementally.
- Avoid premature optimization.
- Do not implement features outside the current development phase.

For now, only create a README.md documenting the project objectives, technical architecture, constraints, and development milestones. Do not implement the extension yet.

Keep the popup functional and minimal during development. Treat it as a temporary debugging interface. Maintain separation between application logic and UI components so that the interface can be redesigned later without modifying core functionality. Do not spend time on visual styling, animations, branding, or UI libraries at this stage.

## Gemini sponsorship detection (Phase 4)

A debugging-only workflow: after a transcript has been extracted, the popup's **Analyze Transcript** button asks Gemini to find embedded paid sponsorships. Nothing is analyzed automatically, nothing is skipped, and results are kept in memory only.

### Data flow

1. The content script extracts the transcript (Phase 3) and holds it in memory, tied to a video ID and navigation generation.
2. On an explicit click, the content script re-checks that the transcript is complete and belongs to the current video and generation, then sends it to the background service worker.
3. The background worker reads the API key from extension storage and calls `POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent` with the transcript as `ROW_ID | HH:MM:SS | text` lines (IDs R0000, R0001, ...; Gemini answers with `startRowId`/`endRowId`, or `END_OF_VIDEO`, and the IDs are normalized, e.g. `0333` to `R0333`, then resolved to seconds locally; invalid IDs are rejected, never clamped), a versioned system prompt (`sponsor-detect-v4`, in `src/background/gemini.ts`) and structured JSON output (`responseMimeType` + `responseJsonSchema`). The key goes in the `x-goog-api-key` header only. One attempt, 120 s timeout, no retries.
4. The reply is validated against the transcript (finite, ordered, within the duration, on transcript boundaries, no overlaps). Invalid segments are dropped and reported. An empty list is a valid result. A malformed reply is an error, never a guess.
5. The validated result returns to the content script, which discards it if the video or navigation generation changed meanwhile (including A to B to A). Navigation also cancels the in-flight request.

**Privacy and cost:** clicking Analyze sends the whole video transcript to Google, billed to your own API key. The transcript is the only data sent. Check Google's current terms for how API data is used on your plan (free-tier data may be used to improve Google products).

### Credential storage

- The key is entered in the popup and sent once to the background worker; the popup never reads it back.
- Default: `chrome.storage.session` (memory only, cleared when the browser closes). Optional: `chrome.storage.local`, which is **not encrypted** and sits in your browser profile on disk.
- Both areas are restricted to trusted extension contexts (`setAccessLevel`), so content scripts and YouTube pages cannot read them. Only the background worker ever handles the key; it is not logged, not put in URLs, and scrubbed from error messages.
- Permissions: `storage`, and host permission for `https://generativelanguage.googleapis.com/*` only.
- Anyone with access to your OS account or browser profile can still extract a persisted key. Prefer a key restricted in Google AI Studio.

### Manual testing with a real key

1. `npm run build`, load `dist/` unpacked (or reload it), reload YouTube tabs.
2. Create a key at https://aistudio.google.com/app/apikey. In the popup, paste it under **Gemini settings**, optionally change the model ID, and press **Save**, then **Test connection** (uses `models.get`: validates key and model, costs no tokens). The default model ID (`gemini-3.5-flash-lite`) was taken from Google's docs at the time of writing; model names change, so if Test connection says not found, pick a current Flash model from the docs.
3. Open a video that has a transcript and a sponsor read, wait for the transcript status to read `success`, then press **Analyze Transcript**.
4. Check the listed segments by seeking to the start and end times in the video. Also try a video without sponsors (expect 0 segments), an invalid key, and a bogus model ID (expect readable errors), and navigate to another video mid-analysis (the result must not appear for the new video).

### Known limitations (Phase 3 transcript extraction)

See `PHASE_3_INVESTIGATION.md` and the Phase 3 reliability notes. In short: extraction depends on YouTube's undocumented DOM; it assumes YouTube replaces the transcript controls on navigation; livestream detection (`ytp-live`) and the `ytd-watch-flexy[video-id]` ownership signal are unverified in a live browser; a transcript with any malformed rows is marked incomplete and cannot be analyzed; very long videos are sent in one request (no chunking), so a transcript beyond the model's input limit fails with an "input too large" error; if Chrome stops the service worker mid-request the analysis reports an error and must be re-run.
