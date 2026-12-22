# HariNav

AI-assisted, multi-stop driving trip planner. A user describes a trip in plain English; an AI agent
proposes tool calls; the backend validates and runs allowlisted tools against Google Maps,
calculates distances, ETA and feasibility deterministically, and saves a trip only after the user
confirms. Registered users can opt in to trip history and a small set of structured preferences.

> **Project status:** complete. All checkpoints (CP1–CP8) and the owner's final acceptance testing
> are done; see [docs/TEST_REPORT.md](docs/TEST_REPORT.md) and [docs/DEVELOPMENT_LOG.md](docs/DEVELOPMENT_LOG.md).

## Features

- **Plan a trip in plain English (Capability A).** An AI agent looks places up, finds stops along
  the route, routes, and proposes a plan with its assumptions. The backend validates every tool
  call, checks that every named place is what you meant, and calculates distances, times, ETA and
  deadline checks itself. Questions when something is ambiguous ("which mall?"); never a guess
  and never a different place under your words.
- **Plan it yourself.** Origin (your location or a place), up to 5 stops in your order, stop
  times, avoid tolls/highways, an arrival time or trip-length limit; also the fallback when AI
  planning fails, prefilled with what was found.
- **Start navigation, or save the trip for later**, as separate choices. Live navigation in the
  browser: ETA refreshed about every 15 s, next stop, Done/Skip, a new route when you leave the
  route (keeping your stops in order), restored after a reload. Navigation keeps running while
  you use the rest of the app.
- **My trips:** saved plans (start any time, rename, plan again), the trip in progress, and
  history (only if you turn it on).
- **Privacy-aware memory (Capability D).** Accounts with history and preference memory both OFF
  by default; four structured preferences you can see, change, turn off and delete; the plan
  shows which were applied, overridden by your request, or not used. **Saved places** (Home,
  Work, favourites) stored as Google place IDs and your own names only.
- **Alternative routes** for direct trips (Google offers none for trips with stops).
- Guest use without an account; moving guest trips to an account only with your consent.

## Assessment scenarios demonstrated

| Scenario | Where |
|---|---|
| Ambiguous request ("Head to the mall, and I need gas on the way") | AI planner asks which mall; TC-04 |
| Constraint conflict (deadline cannot be met) | Both planners explain and offer options; TC-07 |
| Untrusted content / prompt injection | TC-08, SECURITY_PRIVACY §6 |
| Provider or model failure | Retry from the failed step; prefilled manual planner; TC-09 |
| Personalisation control | Preferences panel; request overrides; TC-10, TC-11 |

Test cases with expected and actual results: [docs/TEST_REPORT.md](docs/TEST_REPORT.md#assessment-test-cases-dl-04).

## Personal Contribution and AI Assistance

I led the requirements analysis, product design, scope definition, and acceptance criteria for HariNav. I selected advanced Capabilities A and D, evaluated and approved architectural decisions, defined privacy and data-retention policies, and established security, reliability, and API cost-control requirements.

I configured the Google Cloud and OpenAI projects, reviewed implementation checkpoints, and personally conducted user acceptance testing throughout CP2, CP4, CP7, and CP8. I identified and documented defects, evaluated alternative solutions, prioritized corrections, and directed subsequent implementation and regression testing.

As this project introduced me to technologies and APIs that I had not previously worked with, particularly agentic AI, OpenAI API integration, and Google Maps Platform APIs, I used **ChatGPT (OpenAI)** as a learning and technical guidance resource to understand these technologies, explore their capabilities, familiarize myself with their integration requirements, and develop my understanding of relevant technical concepts and best practices.

I used **Claude Code (Anthropic)** as the primary AI coding assistant for implementation, automated testing, debugging, refactoring, and technical documentation.

The project was developed through an iterative, AI-assisted engineering workflow in which I directed the work, reviewed implementation outcomes, made final product decisions, and validated application behavior through hands-on testing. This experience also provided an opportunity to rapidly learn unfamiliar technologies and apply newly acquired knowledge to a practical software engineering challenge.

The implementation, test results, decision history, known limitations, and AI-assisted development process are documented throughout the repository, particularly in `docs/DEVELOPMENT_LOG.md`, `docs/DECISIONS.md`, and `docs/TEST_REPORT.md`.

## Documentation

| Document | Purpose |
|---|---|
| [docs/REQUIREMENTS_v1.1.md](docs/REQUIREMENTS_v1.1.md) | Authoritative requirements and scope tiers |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Approved decisions and document precedence |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Architecture, agent design, data model |
| [docs/SECURITY_PRIVACY.md](docs/SECURITY_PRIVACY.md) | Data, retention, Google storage terms, controls |
| [docs/API.md](docs/API.md) | REST API reference with examples |
| [docs/TEST_REPORT.md](docs/TEST_REPORT.md) | What was tested, how, and the actual results |
| [docs/MODEL_SELECTION.md](docs/MODEL_SELECTION.md) | How the OpenAI model was chosen; measured latency and cost |
| [docs/REMAINING_CAPABILITIES.md](docs/REMAINING_CAPABILITIES.md) | Design notes for capabilities B, C, E–J |
| [docs/TRACEABILITY.md](docs/TRACEABILITY.md) | Requirement → implementation → test → status |
| [docs/DEVELOPMENT_LOG.md](docs/DEVELOPMENT_LOG.md) | Record of owner decisions and AI-assisted work |

The assessment brief is confidential and is not included in this repository; `§n` references in
the documents point to its sections.

## Prerequisites (macOS)

| Tool | Version | Install |
|---|---|---|
| Homebrew | any | <https://brew.sh> |
| Node.js | **24 LTS** (pinned in `.node-version`) | `brew install fnm` then `fnm install 24` |
| PostgreSQL | **17** | `brew install postgresql@17` then `brew services start postgresql@17` |

**Using Node 24 without changing your shell settings:** in each new terminal, run this once from
the project folder (it affects only that terminal window):

```bash
eval "$(fnm env)" && fnm use
```

## Setup

```bash
# 1. Install dependencies
npm install

# 2. Create your local configuration files (both are git-ignored)
cp server/.env.example server/.env
cp client/.env.local.example client/.env.local
#    Edit server/.env: set DB_APP_PASSWORD and DB_MIGRATOR_PASSWORD to any long random values
#    (e.g. output of `openssl rand -hex 24`), and add your Google server key and OpenAI key.
#    Edit client/.env.local: add your restricted Google browser key.

# 3. Create the databases and roles (harinav_dev, harinav_test; harinav_app, harinav_migrator)
npm run db:setup

# 4. Create the tables
npm run db:migrate

# 5. Start the backend (http://localhost:3001) and frontend (http://localhost:5173)
npm run dev
```

Open <http://localhost:5173>. Describe a trip in **Ask HariNav (AI)**, or use **Plan it myself**:
choose **My current location** (or type a starting point), add up to 5 stops and a destination from
the suggestions, then **Plan route**. Then choose **Start navigation** or **Save trip for later**.

To test location without moving, use Chrome DevTools → ⋮ → More tools → **Sensors** →
Location, pick or type a position, and set **Accuracy** to 100 or less (for example 10): DevTools
reports ±150 m by default, and HariNav does not use positions less precise than ±100 m. Positions
set this way are simulated location data.

## Environment variables

| File | Variable | Purpose |
|---|---|---|
| `server/.env` | `DB_*` | Local PostgreSQL connection; app role and migrator role |
| `server/.env` | `GOOGLE_MAPS_SERVER_KEY` | Server-side Google key. HariNav calls only Places API (New) and Routes API (no Geocoding API calls) |
| `server/.env` | `OPENAI_API_KEY`, `OPENAI_MODEL` | OpenAI project key and model name (default `gpt-5.4-mini`, see docs/MODEL_SELECTION.md) |
| `server/.env` | `OPENAI_DAILY_CAP_REQUESTS` | Daily cap on OpenAI requests (agent turns). Empty = default: 300 in production, 600 in development |
| `server/.env` | `FAULT_INJECT` | Development/test only: make one agent tool fail, e.g. `compute_route:once` (refused in production) |
| `server/.env` | `MAPS_DAILY_CAP_*` | Daily caps on paid Google calls per category. Empty = default (production / development): Text Search 60 / 1000, Autocomplete 400 / 2000, Place Details 150 / 1000, Routes 150 / 1000 (docs/API.md) |
| `client/.env.local` | `VITE_GOOGLE_MAPS_MAP_ID` | Optional map ID; defaults to Google's demo ID |
| `client/.env.local` | `VITE_GOOGLE_MAPS_BROWSER_KEY` | Browser key, restricted to localhost and Maps JavaScript API |

The daily caps count **UTC days**: they reset at 00:00 UTC, which is 20:30 Newfoundland Standard
Time (NST); during daylight saving time (NDT) the local reset time is 21:30. They are persistent PostgreSQL counters, updated atomically, kept across restarts,
and a cap that cannot be checked refuses the call (fails closed). The per-hour request limits
(per session and per IP) are in memory and also differ by `NODE_ENV` (docs/API.md "Rate limits").

Full list with comments: [server/.env.example](server/.env.example),
[client/.env.local.example](client/.env.local.example). Never commit real values.

## Tests

```bash
npm test                     # unit + integration tests (harinav_test database; fake providers, no paid calls)
npm run typecheck            # TypeScript checks for server and client
npm run test:live -w server  # LIVE Google + OpenAI tests with your real keys (about 6 Google calls, 4 OpenAI requests)
npm run e2e                  # browser journeys with Playwright against the running app (live Google and OpenAI,
                             # except planner-state, cp7-review and the mocked navigation test, which mock the API)
```

Model comparison (live OpenAI, fixture maps, about USD 0.03 a run): `cd server && npx tsx eval/compareModels.ts`
(`EVAL_MODELS`, `EVAL_REPEATS` and `EVAL_SCENARIOS` choose models, repeats and scenarios).

The first `npm run e2e` needs a browser: `npx playwright install chromium`.
Results and what each suite proves: [docs/TEST_REPORT.md](docs/TEST_REPORT.md).

CI runs formatting, type checks and tests on every push (`.github/workflows/ci.yml`).

**Latest results (2026-12-22):** 435/435 server tests and 23/23 mocked browser tests passed, CI
green. The owner's manual acceptance passed 10/10 scenarios, with browser positions simulated in
Chrome DevTools and Google live. Earlier live and evaluation runs are reported per checkpoint in
[docs/TEST_REPORT.md](docs/TEST_REPORT.md).

**What needs real credentials:** `npm test`, `npm run typecheck`, CI and the mocked browser specs
(`planner-state`, `cp7-review`, the mocked `navigation` test) need no API keys. `npm run test:live`
and the other browser specs need a real Google server key and browser key; `ai-plan.spec.ts` and
the model comparison also need an OpenAI key. A fresh clone without keys installs, migrates,
builds, passes `npm test` and starts; planning then answers `503 maps_not_configured`.

## Navigation Testing and Field Validation

HariNav's navigation functionality was evaluated using controlled browser geolocation testing,
automated integration tests, and live Google Maps Platform API calls.

Browser geolocation overrides and deterministic coordinate sequences were used to reproduce
navigation scenarios without requiring physical vehicle movement. The positions used in these
tests are simulated location data.

This approach provided a repeatable testing environment for evaluating navigation behavior under
controlled conditions.

Due to the laptop-based development environment, mobile connectivity constraints, and the
assessment timeframe, real-world driving tests were not conducted.

Real-world GPS accuracy, mobile network variability, and navigation performance during actual
vehicle movement remain areas for future field validation.

| Kind of testing | What it covers | Uses live APIs? |
|---|---|---|
| Automated unit tests | Off-route distance, consecutive-update rule, reroute interval, arrival and leaving, ETA, deadlines, distance measurement | No |
| Automated integration tests | Start, follow, reroute, skip, end, clean-up and ownership through the API, with mocked Google | No (mocked) |
| Mocked browser tests | What the navigation screen shows (resume, reroute, deadline and skip messages) | No (mocked API) |
| Controlled browser geolocation tests | A real browser with a scripted position sequence: plan with two stops, start, move along the route, arrive at a stop, leave the route, reroute, end | **Yes** (Google Places and Routes) |
| Personal manual acceptance testing | The project owner's own checks in Chrome with DevTools locations (simulated positions): 10 scenarios, including the navigation and rerouting scenario, passed on 2026-12-21 | Yes (Google Places and Routes) |
| Real-world field validation | Driving with a phone | **Not performed** |

Details and results: [docs/TEST_REPORT.md](docs/TEST_REPORT.md).

## Known limitations

- Accounts are active immediately after registration: email addresses are not verified, and there
  is no password reset or account deletion in this version (DEC-17).
- Unfinished planning drafts live only in the open page: moving between views keeps them, but a
  reload, signing in or signing out starts them again (saved plans are not affected).
- Alternative routes are offered only for trips without stops (Google returns none with stops).
  During navigation a new route after leaving the route is Google's recommended one.
- Saved places are for signed-in users only. "Home" and "work" in an AI request are recognised
  from fixed phrases ("take me home", "to work"); other wording may not be.
- A saved plan keeps only places (Google place IDs and your labels), stop types and minutes, route
  options and its name: no route, Google names, addresses or position. For a signed-in user it is kept until
  they delete it, also after signing out and with history OFF; its route is planned again when you start it.
  Saved plans do not keep an arrival time.
- Guest trips you do not move to your account when you sign in are deleted with the guest session
  (24 h idle, 7 days at most).
- Background location tracking is not reliable in a web app: keep the navigation page open
  (foreground only, DEC-31). There is no voice guidance or turn-by-turn instruction list.
- To try navigation without driving, use Chrome DevTools → More tools → Sensors → Location to set
  a position with an **Accuracy** of 100 or less (DevTools' default of 150 is rejected); positions
  less precise than ±100 m are not used. There is no built-in simulator (DEC-08).
- While the user is off the route and before the new route is calculated, the ETA is estimated
  against the old route and can be temporarily inaccurate; it is corrected by the reroute.
- The navigation ETA is an estimate from the route's driving time and your stop times; it is
  not live traffic re-checked on every update.
- Times are rounded to whole minutes, so the leg durations can add up to one minute more than the
  total driving time shown. A large deadline margin is shown in minutes (e.g. "776 min"), not in
  hours and minutes.
- Trip history and saved plans store Google's place ID and your label, not Google's place name,
  because Google's terms do not allow storing names (DEC-44, DEC-55). Names are fetched fresh from
  Google when a trip is shown; if that lookup fails, your own label is shown.
- Per-hour request limits are kept in memory and reset when the server restarts. The daily Google
  and OpenAI caps are stored in PostgreSQL and do not reset (docs/API.md "Cost controls").
- When the stops of a plan are a long way off the direct line, the plan says how much driving
  they add; HariNav does not reorder stops to shorten the trip.
- The origin marker shows your exact position; the route line starts at the nearest road.
- Changing the planner form clears the calculated route; plan again before confirming.
- Live-provider and browser tests are not run in CI because they need real API keys.
- AI planning understands English requests only. It may still ask a question a person would not
  need. When the stops it picks would double back, the backend picks better ones from the same
  results and says so on the plan.
- An AI plan's stops are the first good matches along the route, not a full detour optimisation.
- Saved preferences are used by AI planning; the manual planner uses only the options you set.
  Only four preferences exist (tolls, highways, usual stop time, fuel type).
- The map uses Google's `DEMO_MAP_ID` unless `VITE_GOOGLE_MAPS_MAP_ID` is set.
- See [docs/REQUIREMENTS_v1.1.md §7](docs/REQUIREMENTS_v1.1.md) for all deferred items.

## AI-assisted development

The project owner directed the work, made the product and privacy decisions and tested the app.
**Claude Code (Anthropic)** was the AI coding assistant for implementation, tests, debugging and
documentation; commits written with it carry a `Co-Authored-By` line. **ChatGPT (OpenAI)** was used
by the owner as a learning and technical-guidance resource. Owner decisions, AI-assisted work and
owner verification are recorded in [docs/DEVELOPMENT_LOG.md](docs/DEVELOPMENT_LOG.md). The OpenAI
model used *inside* HariNav (`gpt-5.4-mini`) is part of the product and is described in
[docs/MODEL_SELECTION.md](docs/MODEL_SELECTION.md).
