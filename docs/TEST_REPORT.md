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
