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