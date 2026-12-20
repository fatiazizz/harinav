# HariNav — Test Report

**Status:** Started in Phase 1 (2026-12-20); completed as a deliverable on 2026-12-22.
Each entry records what was actually run, when, and the result. Mocked tests and live-provider
tests are reported separately: mocked tests prove our own logic, only live tests prove that the
real Google or OpenAI integration works.

## How to run

| Suite | Command | Uses real APIs? | In CI? |
|---|---|---|---|
| Unit + integration (server) | `npm test` | No (fake providers, test database) | Yes |
| Live providers | `npm run test:live -w server` | **Yes** (about 6 paid Google calls) | No |
| End-to-end (browser) | `npm run e2e` (starts or reuses `npm run dev`) | **Yes** (Google, via the app) | No |

Ordinary test runs cannot call Google by accident: in test mode the server refuses to create the
real provider unless `HARINAV_LIVE_TESTS=1` is set (only the live config sets it).

## Results log

### 2026-12-20 — CP1 verification (after owner's key setup)

| Check | Result |
|---|---|
| Keys present in `server/.env` and `client/.env.local` (checked without printing values) | Configured |
| `npm test` | 25 passed |
| OpenAI: list models (no tokens used) | HTTP 200; `gpt-4.1-mini`, `gpt-5.x` family and others available |
| Google Geocoding / Places (New) text search / Routes, one call each with `curl` | HTTP 200, real results |
| First GitHub Actions run | Passed |

### 2026-12-20 — Phase 1 (CP2)

**Automated, mocked providers** — `npm test`: **58 passed** (6 files)
- Unit: Google adapter request shape (field masks, key only in a header, traffic-aware request),
  fallback to traffic-unaware on 5xx, one retry for temporary failures, no retry on 4xx, time limit,
  daily cap, response validation; totals and ETA arithmetic; stop duration rules.
- Integration: autocomplete proxy and validation, rate limit (429), manual plan (order kept,
  estimates vs the user's own minutes, totals), > 5 stops / bad IDs / bad coordinates / unknown
  fields rejected without calling Google, provider errors → clear messages, CSRF origin check,
  confirmation creates exactly one trip (idempotent), other sessions get 404, history ON/OFF
  placement for registered users, end-of-trip clean-up triggers.

**Live provider tests** — `npm run test:live -w server`: **3 passed**, 6 paid Google calls

| Call | Latency |
|---|---|
| Places Autocomplete (New) | 317 ms |
| Places Text Search (location bias) ×2 | 314 ms, 270 ms |
| Routes computeRoutes, 1 stop, traffic-aware | 267 ms → 5.1 km, 15 min, `trafficAware=true` |
| Places Text Search along the route | 381 ms, 3 results |
| Invalid place ID | correctly reported as "not found" |

**Live through the running app** (API calls via the Vite proxy): search → manual plan → confirm.
Plan: 2 legs, 6.3 km, 18 min driving + 10 min stop, traffic-aware; plan request 328 ms; trip saved
(201) and listed. Server logs contained no coordinates, search text or keys.

**End-to-end, real browser (Playwright, Chromium)** — `npm run e2e`: **2 passed**
1. Guest: current location (fixed test position) → one stop and a destination picked from Google
   suggestions → route drawn on the Google map with A / 1 / B markers → summary with estimate
   labels → confirm → "Trip saved" → reload → trip still listed.
2. Location permission denied → explanation shown, typed starting point offered, planning blocked
   until places are chosen.

### 2026-12-20 — Owner user acceptance testing (UAT), manual planner

Performed personally by the project owner in their own browser, physically in St. John's, NL,
with location permission granted.

| Test | Result |
|---|---|
| Open the application | PASS |
| Grant browser location permission | PASS |
| Current location detected | PASS |
| Destination chosen from suggestions | PASS |
| Two intermediate stops added | PASS |
| Stop order changed | PASS |
| Stop durations entered; trip calculations checked | PASS |
| Route planned and displayed | PASS |
| Distance and travel time shown | PASS |
| Trip confirmed and saved | PASS |
| Reload: saved trip retained | PASS |
| Switch to "Choose a place" with permission still granted, search `ymca` | **FAIL → UAT-001** |
| Location permission denied | Not tested by the owner |

### UAT-001 — Search relevance lost when switching to a manual origin (Medium, fixed)

**Observed:** after switching to "Choose a place", `ymca` returned YMCAs in Hong Kong, India,
Calgary and Singapore.

**Investigation (what was actually checked):**
1. Server: the same query with and without coordinates (2 live calls). With `lat/lng` the top
   three results were in St. John's; without them the results were exactly the worldwide list the
   owner saw. So Google's bias works and the owner's searches were sent **without** a location.
2. Browser, the owner's steps in a fresh page (Playwright with a fixed test position): the request
   **did** carry `lat=47.57&lng=-52.73`. The bias was passed whenever a location fix existed in that
   page.
3. Code review of the location and search state found the causes:
   - **Main cause:** the location was read only when the user pressed the button, and only kept in
     the page's memory. After a reload (part of the owner's test) the toggle still showed "My
     current location" as selected, but no position was known, so every search went out without a
     location. Exact reproduction of the owner's session was not possible; this is the only path
     found that produces their result.
   - **Missing feature:** a manually chosen starting point gave no geographic context at all, and
     there was no fallback when location was unavailable.
   - **Gap:** revoking permission was not detected.
   - **Second bug found while fixing it:** if the location context changed while a search was in
     flight (e.g. the position arriving just after typing), the search was cancelled but recorded
     as done, so no suggestions appeared. Areas were also compared as objects, not by value.

**Fix:**
- Search context is now separate from the trip origin: a manual starting point's area, else the
  current location (if permitted right now), else the area of a place already picked, else none.
- If permission is **already granted**, the position is read on page load without any prompt; a
  denied or revoked permission drops the position immediately (the browser's Permissions API is
  watched). The app never prompts by itself.
- Picking a manual starting point (or the first place when nothing else is known) looks up its
  approximate area: one Place Details Essentials call with the `location` field only, rounded to
  about 1 km by the server, kept only in the page's memory, under its own daily cap.
- Location bias is a preference, not a restriction: explicit city or country searches still work.
  No region is hard-coded and browser language is not used.
- Searches are keyed by text + rounded area and marked done only after they succeed.

**Files:** `client/src/features/location/useCurrentLocation.ts`,
`client/src/features/manual-planner/PlaceInput.tsx`, `ManualPlanner.tsx`,
`server/src/integrations/maps/googleMapsProvider.ts` (`placeArea`),
`server/src/modules/planning/planningRoutes.ts` (`GET /api/places/:placeId/area`),
`e2e/search-bias.spec.ts`.

**Regression tests (live Google, real browser), `npm run e2e`: 8 passed**

| # | Scenario | Result |
|---|---|---|
| 1 | Current-location origin: request carries the rounded location; top result in St. John's | PASS |
| 2 | The UAT-001 steps: switch to "Choose a place" with permission granted → location still used | PASS |
| 3 | No permission: no location sent; after picking a manual origin, one area lookup, then later searches carry its area | PASS |
| 4 | Manual origin in Toronto (user in St. John's) → destination `ymca` ranked in the Toronto area (top: Oakville, ON) | PASS |
| 5 | Explicit `YMCA Hong Kong` with St. John's location → Hong Kong first | PASS |
| 6 | Permission revoked during the session → location dropped from searches | PASS |
| 7 | Existing guest planning journey and denied-location journey | PASS (2 tests) |

Server tests after the fix and the cost-control work: `npm test` **66 passed** (7 files), including
the place-area endpoint and the persistent usage caps (20 concurrent calls against a cap of 3 → exactly 3 allowed).

**Owner re-test:** pending (repeat the UAT-001 steps in your browser).

### 2026-12-20 — Phase 2 (CP3): domain logic, AI adapter, agent loop

| Kind | What ran | Result |
|---|---|---|
| Automated (mocked) | `npm test`: domain time/deadline/feasibility/geo, totals, budget, tool schemas (strict-mode check), labels, OpenAI adapter with a fake `fetch` (request shape, error mapping, daily cap), orchestrator with a scripted fake model (36 cases: success, privacy, deadline, preferences, unknown tool, invalid arguments, invented refs, wrong-format reply, duplicate save, turn limit, AI and overall budget, model errors, FR-24 retry resumes only the failed route call, cache reuse, clarification resume, injection escaping) | **136 passed** (11 files) |
| Live OpenAI | `test/live/openai.live.test.ts`: one real agent run (gpt-5.4-mini, fixture maps, no Google) | **Passed**: plan with gas → coffee; 4 turns; model 5,648 ms; est. USD 0.0024 |
| Live OpenAI | Model comparison, 4 rounds, 68 runs (see [MODEL_SELECTION.md](MODEL_SELECTION.md)) | gpt-5.4-mini chosen; est. total spend about USD 0.11 |
| Not yet | Agent through the HTTP API and UI, with real Google | CP4 |

Bugs found and fixed in this phase:
- **DST gap.** The first version of `instantFromWallClock` chose a time before a spring-forward gap. Rewritten, and covered by a test.
- **Rejected requests looked temporary.** An OpenAI 400 was reported as "service unavailable, retry". It is now a non-retryable configuration error.
- **Duplicate proposals left open.** A second `save_trip` in the same turn was left unanswered in the transcript. Duplicates are now answered first.
- **Prompt rules.** Three rules made the model ask needless questions or use extra turns. They are fixed and recorded in MODEL_SELECTION §4.

### 2026-12-20 — Phase 3 (CP4): AI planning end to end

| Kind | What ran | Result |
|---|---|---|
| Automated (mocked) | `npm test`: all earlier suites plus the agent HTTP flow with a scripted model and fixture maps (`test/integration/agentPlanning.test.ts`). Covers: plan → steps → confirm (idempotent), no GPS in agent state or conversation, evaluation events without text, validation and CSRF, clarification with candidates (tapped choice stored as a reference), FR-24 recovery over HTTP (route fault → retry resumes with the route only; geocoding called once), retry limits, interrupted runs, deadline conflict blocks confirmation, all 4 adjustments, ownership 404s, one run per session, daily AI limit. New unit tests: no guessed refs, along-route ranking, stop-order repair, single-match continuation, backend prefix cannot be faked. | **168 passed** (14 files) |
| Live (OpenAI + Google) | `npm run test:live -w server` | **4 passed**. Agent: 4 turns, 5.1 s model time, est. USD 0.0022 |
| Live evaluation | gpt-5.4-mini, prompt `trip-planner@2`, 4 scenarios × 3 | **12/12** (MODEL_SELECTION §8) |
| Browser (live) | `npm run e2e`: 8 manual-planner and search tests + 2 AI journeys (two-stop plan → steps → confirm → saved; ambiguous request → question with candidates → "Plan it myself") | **10 passed** |
| Browser (manual check by Claude) | Screenshot review of a live deadline conflict: alternatives shown, "Arrive by 3:55 PM instead" applied, confirm enabled | Looks and works as intended |
| Not yet | **Owner's personal UAT of AI planning** | Pending (CP4 review) |

Bugs found and fixed in this phase (all from live runs):
- The model guessed references (route and save in the same turn as searches).
- Off-route stop candidates.
- Stops that doubled back.
- Single-match confirmations, including one that ended the run.
- The model distrusting backend messages.
- `place:N` appearing in questions.
- Alarming wording on refused steps.
- The evaluation fixture's California route line.

### UAT-002 — AI planning stopped by a daily limit during the owner's CP4 testing (fixed)

- **What the owner saw:** "Find place — Failed: can be retried. HariNav has reached today's safety
  limit for AI or map requests. Please plan the trip yourself."
- **Which limit:** HariNav's own daily cap for Google **Text Search** (`places_text_search`), with
  60 of 60 used on 2026-12-20 (UTC). This was not a Google quota: the refused call was never sent.
  All other services were below their limits.
- **Cause:**
  - About 44 of the 60 searches came from Claude's live browser tests and screenshots before
    19:20 UTC; about 16 came from the owner's testing.
  - A two-stop AI plan uses about 3 searches, so 60 allowed only about 20 plans a day.
- **Message problems:**
  - It said "can be retried" although retrying could not work before the reset.
  - It did not say which limit was reached or when it resets.
  - It suggested manual planning without checking that manual planning could work.
- **Fix:**
  - **Limit raised (owner decision).** The text-search cap is now 150, in `server/.env` only.
    Counters were kept: nothing was reset or deleted.
  - **New errors.** HariNav's daily cap gives `daily_limit`: not retryable, names the limit, gives
    the reset time in the user's time zone, and offers "Plan it myself" only if place suggestions
    and routes still have allowance. A provider's own throttling gives `provider_busy`, which is
    retryable. The manual planner gets `maps_daily_limit` or `maps_busy` to match.
  - **Clearer step wording.** The step now reads "Stopped: today's limit reached".
- **Tests:**
  - `npm test`: 172 passed, including new unit and integration cases for both kinds of limit and
    for the manual-planner offer.
  - Not re-run live, so none of the owner's remaining search allowance was spent.
  - **Owner re-test pending.**

### Test data isolation

- `npm test` uses the separate `harinav_test` database, which is emptied between tests.
- Live provider tests write nothing to any database.
- Browser (e2e) tests and the API checks run against the development database but in **their own
  guest sessions**, so their trips never appear in the owner's browser session. They expire with
  those sessions (24 h idle). No trip created by the owner has been deleted.

