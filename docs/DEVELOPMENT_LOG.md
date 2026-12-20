# HariNav — Development Log (owner decisions and AI-assisted work)

This log supports deliverable DL-02 (what the owner personally decided, directed and checked,
and which AI tools were used). It is kept up to date at every checkpoint.

**AI tool used:** Claude Code (Anthropic), in VS Code. Commits written with AI assistance carry a
`Co-Authored-By: Claude` line.

## 2026-12-18 to 2026-12-20 — Requirements and design (before any code)

| Who | What |
|---|---|
| Owner | Wrote the original requirements baseline (Persian, v1.0) from the assessment. Selected Capabilities A and D. |
| Claude | Reviewed the baseline and the assessment. Reported inconsistencies, gaps, risks, a database review, a phased plan, costs and a test plan. |
| Owner | Answered every open question and made the final decisions: session lifetimes, Authentication Option B, privacy defaults OFF, traffic-aware routing, the four preferences, no GPS simulator, shared AI time budgets, deadline of 22 Dec, checkpoint policy. |
| Claude | Wrote DECISIONS, REQUIREMENTS_v1.1, ARCHITECTURE and IMPLEMENTATION_PLAN from those decisions. |
| Owner | Reviewed and approved the documents and authorised Phase 0. |

## 2026-12-20 — Phase 0 (foundation) → CP1

| Who | What |
|---|---|
| Claude | Installed fnm with Node 24.24.0 (project only), PostgreSQL 17.12 and the GitHub CLI via Homebrew. Created the workspace skeleton, configuration validation, database setup script (two roles, least privilege), initial migration, guest-session middleware, redacted logging, health endpoint, client shell, tests, CI and README. Checked Google's storage terms and adjusted the schema. |
| Owner | Set up Google Cloud personally: enabled the four APIs, created and restricted the browser key (Maps JavaScript only, localhost referrers) and the server key (Places (New), Geocoding, Routes), set a monthly budget with alerts. |
| Owner | Set up OpenAI personally: dedicated `HariNav` project and project key. Logged in to the GitHub CLI. Entered all three keys directly into the local `.env` files (never shared in the conversation). |
| Owner | Reviewed the CP1 report. Approved the Phase 0 foundation and the FR-14 change (DEC-44) with explicit conditions, approved a private repository until 22 Dec, and asked for the commit author email to be corrected before the first push. |
| Claude | CP1 verification: keys present (checked without printing values); env files ignored and untracked; repo-local git identity set to the owner's GitHub noreply address and the commit author corrected; repo-local `gh` credential helper (global git config unchanged); full history scan for secrets and confidential files; created the private repo and pushed; first CI run passed. Live checks: OpenAI model list (no tokens used), one call each to Geocoding, Places (New) and Routes. Added migration 002 (end-of-trip clean-up triggers, history measurements) and its tests. |

**System change note.** Installing `postgresql@17` with Homebrew also upgraded the shared Homebrew library `libunistring` from 1.4.2 to 1.5 (a Unicode text library used by other Homebrew tools such as `wget`). It is a minor-version upgrade of a Homebrew package, not a macOS system file. To inspect: `brew info libunistring`.

## 2026-12-20 — Phase 1 (maps and manual planner) → CP2

| Who | What |
|---|---|
| Claude | Google Maps adapter (autocomplete, text search incl. along a route, traffic-aware routes with fallback; time limits, one retry, daily cap, response validation); manual planner API (plan → confirm), trip read endpoints, CSRF origin check, rate limits; migration 003 (Google names operational only); map, location and planner screens; unit, integration, live-provider and two browser (Playwright) tests; API.md and TEST_REPORT.md. Installed `express-rate-limit`, `@vis.gl/react-google-maps`, `@types/google.maps`, `@playwright/test` and Playwright's Chromium (in `~/Library/Caches/ms-playwright`). |
| Owner | Reviewed the CP1 close-out and CP2 report. **Personal user acceptance testing** of the running app (see TEST_REPORT "UAT"): opened the app, granted location, current location detected, chose a destination, added two stops, reordered them, entered stop durations and checked the calculations, planned and viewed the route with distance and times, confirmed and saved the trip, reloaded and found it kept: all PASS. Found and reported **UAT-001** (search relevance lost after switching to "Choose a place"). Did not personally test the denied-location scenario. |
| Owner | Decisions in the CP2 feedback: UAT-001 fix requirements; review the Google daily cap (per-service, persistent, concurrency-safe limits); review the demo map ID; lower-priority wish for meaningful history labels without storing Google content; keep test data apart from personal testing; approved a small, controlled OpenAI model comparison; authorised Phase 2 → CP3 and continuing to CP4 (stop there). |
| Claude | UAT-001 investigation and fix, per-service persistent Google usage caps (migration 004), configurable map ID, regression tests. Asked a web-fetch subagent to read Google's session-pricing and SKU pages (results in API.md "Cost controls"). |
| Claude | Phase 2 (CP3): deterministic domain modules (time zones and wall-clock times, relative and absolute deadlines, feasibility with alternatives, stop durations, totals and ETA, off-route geometry); strict tool and reply schemas; OpenAI adapter (Chat Completions, strict tools and JSON format, daily request cap); prompt `trip-planner@1`; bounded agent loop with shared time budget, validation, recovery and reuse; fixture maps and model-comparison harness; 136 automated tests and 1 live OpenAI test. Ran the owner-approved model comparison (about USD 0.11) and chose gpt-5.4-mini (MODEL_SELECTION.md). Set `OPENAI_MODEL=gpt-5.4-mini` in the owner's `server/.env` (non-secret line only). |
| Claude | Phase 3 (CP4): AI planning end to end. Background agent runs with progress, clarification, retry/resume, deadline adjustments and confirmation (`POST /api/trips/plan`, `/api/workflows/:id`, `/clarify`, `/retry`, `/adjust`); AI planner UI with steps, candidates, conflict options and a prefilled manual fallback; AI rate limits and one run per session; fault fixture. Live testing found 8 behaviour problems, each fixed deterministically and tested (MODEL_SELECTION §8). Prompt `trip-planner@2`. 168 automated tests, 4 live tests, 10 browser tests, 12/12 live evaluation. Estimated OpenAI spend about USD 0.18. |
| Owner | CP4 UAT in progress: reported a daily-limit error in AI planning; authorised raising the Google Text Search cap from 60 to 150 for development, UAT and demo preparation, with counters and all other safeguards preserved; asked for clearer limit messages. CP5 not started. |
| Claude | CP4-01 (first recorded as "UAT-002", renumbered at the CP4 review): found the Text Search cap (60/60, about 44 of them from Claude's own live tests); raised it to 150 in `server/.env`; separated daily limits from temporary provider throttling in errors and UI; manual planning offered only when its map services have allowance; restarted the dev server. 172 automated tests. |
| Owner | **CP4 review (conditional approval).** Personal UAT of AI planning: 16 scenarios, all PASS (TEST_REPORT "Owner UAT of AI planning"). Reported the planner state lost when switching tabs (high priority), and observations on search ranking, origin clarification, recovered errors, "no exact match" wording, progress labels and stop selection. Approved the deadline logic (DEC-45), the Text Search cap of 150, unique UAT IDs, and continuing to CP5 and CP6 after the fixes, stopping at CP7. |
| Claude | CP4 fixes: a shared planner store so tabs keep both drafts, with a hand-over that never silently overwrites edits (CP4-02); a hand-over carrying start, stops, minutes and route options; dependency-ordered tool calls with unambiguous same-turn references and muted "recovered" steps (CP4-06); user-chosen places locked against stop-order repair (CP4-07); "Plan with AI" waits for a position that is still being found (CP4-05); trip-duration deadlines and DEC-45; coarse distance bands from the user's position in AI requests; local autocomplete re-ranking by distance at no extra cost (CP4-04); fixed a place box that kept stale text after it was cleared; prompt `trip-planner@3` (18/18 live evaluation, about USD 0.07); UAT register with unique IDs. 189 automated tests, 18 browser tests (8 mocked). |
