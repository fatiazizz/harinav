# HariNav

AI-assisted, multi-stop driving trip planner. A user describes a trip in plain English; an AI agent
proposes tool calls; the backend validates and runs allowlisted tools against Google Maps,
calculates distances, ETA and feasibility deterministically, and saves a trip only after the user
confirms. Registered users can opt in to trip history and a small set of structured preferences.

> **Project status:** Phase 3, checkpoint CP4 (awaiting the owner's review). Implemented so far:
> project skeleton, PostgreSQL schema with database-level safety rules, guest sessions, Google Maps
> integration, the map, current location with a typed fallback, the **manual trip planner**, and
> **AI trip planning** (Capability A): describe a trip in plain English; the agent looks places up,
> routes, and proposes a plan with assumptions and deadline checks; nothing is saved until you
> confirm. Also: clarification questions, retry from the failed step, and the manual planner as a
> prefilled fallback. **Accounts** (register, sign in, sign out), trip history you can switch on or
> off and delete, moving guest trips to your account only with your consent, and **saved route
> preferences** (Capability D: opt-in, visible, editable, deletable). Rate limits and daily cost
> caps; CI. **Live navigation** (CP7): start a saved trip; the route and arrival time are
> recalculated from where you are, the next stop and remaining route are shown, the ETA refreshes
> about every 15 s, and leaving the route triggers a new route that keeps your remaining stops in
> order. Ending or cancelling the trip deletes the route and your positions.

| Document | Purpose |
|---|---|
| [docs/REQUIREMENTS_v1.1.md](docs/REQUIREMENTS_v1.1.md) | Authoritative requirements and scope tiers |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Approved decisions and document precedence |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Architecture, agent design, data model |
| [docs/SECURITY_PRIVACY.md](docs/SECURITY_PRIVACY.md) | Data, retention, Google storage terms, controls |
| [docs/API.md](docs/API.md) | REST API reference with examples |
| [docs/TEST_REPORT.md](docs/TEST_REPORT.md) | What was tested, how, and the actual results |
| [docs/MODEL_SELECTION.md](docs/MODEL_SELECTION.md) | How the OpenAI model was chosen; measured latency and cost |
| [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) | Schedule and checkpoints |
| [docs/DEVELOPMENT_LOG.md](docs/DEVELOPMENT_LOG.md) | Record of owner decisions and AI-assisted work |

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

Open <http://localhost:5173>. Choose **My current location** (or type a starting point), add up to
5 stops and a destination from the suggestions, then **Plan route** and **Confirm and save trip**.

To test location without moving, use Chrome DevTools → ⋮ → More tools → **Sensors** →
Location, and pick or type a position.

## Environment variables

| File | Variable | Purpose |
|---|---|---|
| `server/.env` | `DB_*` | Local PostgreSQL connection; app role and migrator role |
| `server/.env` | `GOOGLE_MAPS_SERVER_KEY` | Server-side Google key (Places API (New), Geocoding, Routes only) |
| `server/.env` | `OPENAI_API_KEY`, `OPENAI_MODEL` | OpenAI project key and model name (default `gpt-5.4-mini`, see docs/MODEL_SELECTION.md) |
| `server/.env` | `OPENAI_DAILY_CAP_REQUESTS` | Daily cap on OpenAI requests (agent turns), default 300 |
| `server/.env` | `FAULT_INJECT` | Development/test only: make one agent tool fail, e.g. `compute_route:once` (refused in production) |
| `server/.env` | `MAPS_DAILY_CAP_*` | Daily caps on paid Google calls per category (docs/API.md) |
| `client/.env.local` | `VITE_GOOGLE_MAPS_MAP_ID` | Optional map ID; defaults to Google's demo ID |
| `client/.env.local` | `VITE_GOOGLE_MAPS_BROWSER_KEY` | Browser key, restricted to localhost and Maps JavaScript API |

Full list with comments: [server/.env.example](server/.env.example),
[client/.env.local.example](client/.env.local.example). Never commit real values.

## Tests

```bash
npm test                     # unit + integration tests (harinav_test database; fake providers, no paid calls)
npm run typecheck            # TypeScript checks for server and client
npm run test:live -w server  # LIVE Google + OpenAI tests with your real keys (about 6 Google calls, 4 OpenAI requests)
npm run e2e                  # browser journeys with Playwright against the running app (live Google and OpenAI,
                             # except e2e/planner-state.spec.ts, which mocks the API: no paid calls)
```

Model comparison (live OpenAI, fixture maps, about USD 0.03 a run): `cd server && npx tsx eval/compareModels.ts`
(`EVAL_MODELS`, `EVAL_REPEATS` and `EVAL_SCENARIOS` choose models, repeats and scenarios).

The first `npm run e2e` needs a browser: `npx playwright install chromium`.
Results and what each suite proves: [docs/TEST_REPORT.md](docs/TEST_REPORT.md).

CI runs formatting, type checks and tests on every push (`.github/workflows/ci.yml`).

## Known limitations (so far)

- Accounts are active immediately after registration: email addresses are not verified, and there
  is no password reset or account deletion in this version (DEC-17).
- Unfinished planning drafts live only in the open page: a reload, signing in or signing out starts
  them again (saved trips are not affected).
- Guest trips you do not move to your account when you sign in are deleted with the guest session
  (24 h idle, 7 days at most).
- Background location tracking is not reliable in a web app: keep the navigation page open
  (foreground only, DEC-31). There is no voice guidance or turn-by-turn instruction list.
- To try navigation without driving, use Chrome DevTools → More tools → Sensors → Location to set
  a position (and, if the panel offers it, an accuracy of ±100 m or better); positions less
  precise than ±100 m are not used. There is no built-in simulator (DEC-08).
- The navigation ETA is an estimate from the route's driving time and your stop times; it is
  not live traffic re-checked on every update.
- Trip history keeps **what you typed** for each place (plus Google's place ID), not Google's place
  name, because Google's terms do not allow storing names (DEC-44).
- Rate limits are kept in memory and reset when the server restarts. The daily Google caps are
  stored in PostgreSQL and do not reset (docs/API.md "Cost controls").
- The origin marker shows your exact position; the route line starts at the nearest road.
- Changing the planner form clears the calculated route; plan again before confirming.
- Live-provider and browser tests are not run in CI because they need real API keys.
- AI planning understands English requests only. It may still ask a question a person would not
  need. When the stops it picks would double back, the backend picks better ones from the same
  results and says so on the plan.
- An AI plan's stops are the first good matches along the route, not a full detour optimisation.
- Saved preferences are used by AI planning; the manual planner uses only the options you tick.
  Only four preferences exist (tolls, highways, usual stop time, fuel type).
- The map uses Google's `DEMO_MAP_ID` unless `VITE_GOOGLE_MAPS_MAP_ID` is set.
- See [docs/REQUIREMENTS_v1.1.md §7](docs/REQUIREMENTS_v1.1.md) for all deferred items.

## AI-assisted development

This project is built by the project owner with Claude Code (Anthropic) as an AI coding assistant.
Owner decisions, AI-generated work and owner verification are recorded in
[docs/DEVELOPMENT_LOG.md](docs/DEVELOPMENT_LOG.md); commits carry a `Co-Authored-By` line.
