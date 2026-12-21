# HariNav — Architecture and AI Design

**Status:** Approved design, 2026-12-20. Nothing is implemented yet; the README will track implementation status.
**Related:** requirements in `docs/REQUIREMENTS_v1.1.md` (FR, AR, NFR IDs); decisions in `docs/DECISIONS.md` (DEC IDs).
This document will grow into deliverable DL-05. Measured latency and cost are added once real runs exist.

---

## 1. Principles

1. **The AI proposes; the backend decides.** The model interprets text and proposes tool calls. Backend code validates, authorises and runs them (DEC-19).
2. **Numbers come from code, not the model.** Distances, durations, ETA and feasibility are calculated deterministically in the backend (FR-20).
3. **Places come from Google, not the model.** The AI never supplies coordinates. Tools refer to places only by references returned by earlier tool calls (FR-08).
4. **Nothing is saved without a human click** (DEC-22).
5. **Store as little as possible and delete on schedule** (DEC-32 to DEC-40).
6. **Keep it simple:** one Express app, one React app, one PostgreSQL database. No agent frameworks and no queues.

## 2. System overview and trust boundaries

```
┌──────────────── Browser (untrusted) ────────────────┐
│ React + Vite (TypeScript)                            │
│  • Google map drawn with the RESTRICTED browser key   │
│  • geolocation (foreground only)                      │
│  • talks ONLY to our API (HttpOnly session cookie)    │
└───────────────┬──────────────────────────────────────┘
                │ HTTPS/JSON  ── Trust boundary 1: every input validated (Zod),
                ▼                 session + ownership checked, rate limited
┌──────────────── Express API (trusted) ──────────────────────────────────┐
│ modules: auth · sessions · trips · workflows · preferences · privacy    │
│                                                                          │
│ Agent layer                                                              │
│  orchestrator ──► ModelAdapter ──────────► OpenAI API                    │
│      │              (Trust boundary 2: model output is untrusted;        │
│      │               schema-validated, allowlisted, never sees secrets,  │
│      │               user IDs or coordinates)                            │
│      ├─► toolRegistry (5 allowlisted tools, Zod-checked arguments)       │
│      │      └─► MapsProvider adapter ───────► Google Places / Geocoding /│
│      │           (Trust boundary 3: provider content is untrusted;       │
│      │            trimmed to the fields needed, marked as data)  Routes  │
│      ├─► domain/ (pure deterministic code: ETA, feasibility, durations,  │
│      │            off-route geometry)                                    │
│      └─► workflowManager (step state, recovery, budgets)                 │
│                                                                          │
│ Only repositories touch the DB, using the least-privilege role           │
└───────────────┬──────────────────────────────────────────────────────────┘
                ▼
        PostgreSQL 17 (app role: SELECT/INSERT/UPDATE/DELETE only)
```

## 3. Directory structure

```
harinav/
├── client/src/
│   ├── api/            typed fetch wrappers
│   ├── features/       planner/ manual-planner/ map/ trip/ history/ preferences/ auth/ privacy/
│   ├── components/     shared UI
│   └── lib/            formatting (km, ETA, "estimated" labels)
├── server/src/
│   ├── config/         environment loading + validation (fails fast if a variable is missing)
│   ├── db/             SQL migrations, pool, repositories
│   ├── middleware/     session, auth, origin check, rate limit, validation, errors
│   ├── modules/        auth/ sessions/ trips/ workflows/ preferences/ privacy/
│   ├── agent/          orchestrator, budget, toolRegistry, tools/, prompts/, schemas/,
│   │                   preferenceResolver, ModelAdapter (+ openai implementation)
│   ├── integrations/   maps/ (MapsProvider + google implementation)
│   ├── domain/         eta, feasibility, stopDurations, offRoute, labels
│   └── jobs/           hourly clean-up
├── server/test/        unit/ integration/ (mocked providers) live/ (opt-in, real keys)
├── e2e/                Playwright browser tests (mocked and live)
├── server/eval/        AI evaluation scenarios + runner (fixture maps)
├── docs/               DECISIONS, REQUIREMENTS_v1.1, ARCHITECTURE, API, SECURITY_PRIVACY,
│                       MODEL_SELECTION, REMAINING_CAPABILITIES, TEST_REPORT, TRACEABILITY,
│                       DEVELOPMENT_LOG
├── scripts/            database setup, public-file check
├── .env.example  .node-version  package.json (npm workspaces)  README.md
```

## 4. Capability A: agent design

### 4.1 Planning request flow

1. `POST /api/trips/plan` creates a workflow (`processing`). The **budget** starts: 10 s of AI time and about 15 s overall (DEC-20).
2. **Context building** (deterministic):
   - The system prompt is versioned (`trip-planner@N`).
   - Relevant preferences are added as structured JSON (§5).
   - Earlier clarification answers are added.
   - The user's text goes inside a clearly marked "untrusted user request" block.
   - GPS is replaced with the token `CURRENT_LOCATION`, so **the model never sees coordinates**.
3. **Loop of at most 6 model turns.** On each turn the model either:
   - calls one or more allowlisted tools, or
   - returns a **final structured answer**: `plan`, `clarification` or `cannot_plan` (strict JSON schema).
4. **For each tool call**, the backend:
   - checks it is in the allowlist
   - validates the arguments with Zod
   - checks the remaining budget
   - reuses the result if this exact call already succeeded in this workflow (recovery and no repeats)
   - runs it with timeout = min(tool cap, remaining budget)
   - records the step (`pending → in_progress → completed|failed`)
   - returns a **trimmed, marked** result to the model
5. **Deterministic finalisation** after a `plan`:
   - every place must be a reference returned by Google tools
   - the final route is computed in the user's stop order with the resolved preferences
   - stop durations, ETA and feasibility are calculated
   - each value is labelled verified, estimated or unknown
   - applied preferences and overrides are listed

   The result is `awaiting_confirmation`, or `awaiting_clarification` for ambiguities, or a feasibility conflict shown with alternatives (FR-22).
6. **Confirmation:** `POST /api/trips` with the workflow ID and the final stop order. This is the only way a trip gets created. A UNIQUE `source_workflow_id` makes double clicks harmless.
7. **If the budget runs out or a step fails:**
   - automatic calls stop
   - the workflow becomes `failed`, with the reason and every completed step kept
   - the user can retry (`POST /api/workflows/:id/retry`, which resumes and reuses completed steps) or use the manual planner, prefilled with everything valid so far

**Budget rule.** Each model call's timeout is the smaller of the remaining *AI* budget and the remaining *overall* budget, minus a small reserve for finalisation. Provider calls are limited to 5 s and the remaining overall budget. Retries are allowed only if the budget still covers them. A clarification answer starts a new request with a fresh budget.

**As built (CP4).** Rules added after live testing; each one is deterministic and unit-tested:
- **Runs in the background.** `POST /api/trips/plan` returns `202` at once, and the browser polls `GET /api/workflows/:id`. Steps are saved after every tool call. A run cut off by a restart shows as `interrupted` and can be retried. Only one run at a time per session.
- **No guessed references.** A tool call may only use `place:N` / `route:N` references returned in *earlier* turns, or made earlier *in the same turn* when there was no choice to make (the only route of a `compute_route`, or a place lookup that returned exactly one place). The calls of one turn run in dependency order (find places → route → searches → estimates), whatever order the model listed them in. `save_trip` must come alone, after the search results. A refused call is answered with the correct order; the step is marked `recovered` and shown muted, not as an error (CP4-06).
- **Along-route searches.** Google is asked for 20 results in one request. The backend sorts them by distance from the route line and shows the model only the nearest `max_results`, with `km_off_route`.
- **Stop order repair** (`agent/stopOrder.ts`). If the picked stops would double back along the route, finalisation picks, from the same verified candidates, the in-order combination with the least detour. The plan carries a note saying so. The order of the stops never changes, and a place the user picked in a clarification is never swapped (CP4-07).
- **A single verified match is not ambiguous (FR-07).** If the model asks the user to confirm the only place their words matched, the backend tells it once to continue. The plan notes it, and the user still confirms the whole plan.
- **Backend messages to the model** start with `HARINAV BACKEND:`. User text can never start a message this way.
- **Questions use place names.** A clarification question never shows `place:N`; it is replaced by the place name.
- **Deadline conflicts.** `POST /api/workflows/:id/adjust` recomputes the plan deterministically. The tool `compute_route` has no departure time (departure is applied in finalisation), and `save_trip`'s arguments are the stored proposal.
- **Fault fixture.** `FAULT_INJECT=<tool>:once|always`, development and test only; refused in production at start-up.
- **Deadline kinds (DEC-45).** `clock` (absolute, fixed), `relative` (from now, the assumed departure; recalculated with the plan before departure) and `duration` (a maximum trip length from the departure).
- **Progress labels.** The first `compute_route` without stops is shown as a *direct route (first estimate)*; the `save_trip` step shows the *final route with all stops* and its distance, with a note that the two can differ.

### 4.1a Client planner state (CP4-02)

Both planners keep their drafts in one store above the tabs (`client/src/features/planning/plannerStore.tsx`, a React context with a reducer), so switching tabs never loses a trip.

- **AI draft:** the request text, the clarification answer being typed, and the latest workflow view. The store follows a running workflow by polling our server whichever tab is open; switching tabs only re-reads the workflow from our database (no AI or Google calls).
- **Manual draft:** start (current location or a place), destination, stops in order with minutes, route options, the last planned route for exactly these inputs, and an `edited` flag.
- **Hand-over AI → manual** (the server's `fallback`, place IDs and labels only, no coordinates): applied when the user opens the manual tab or presses the dedicated "Plan it myself" fallback. It fills the form only if the user has not edited it. If they have, the form is kept and, when the AI plan has changed since the last copy, the user is asked ("Replace with the AI plan" / "Keep my changes"); "Use the AI plan again" is always available as an explicit action.
- **Manual → AI:** nothing is copied (a form cannot become an AI request); the AI draft is kept as it was.
- **Resets:** "Start over" clears the AI proposal (keeps the typed request); "Clear form" clears the manual draft; confirming a trip clears both. Nothing is confirmed or saved by the store.
- **Privacy:** memory only, never browser storage, so a reload, a new session or a sign-out starts empty. A plan from the current location becomes out of date when the position changes or permission is revoked.
- **Location for AI requests (CP4-05):** sent only if the browser shares it at that moment; if the position is still being found, "Plan with AI" waits up to 8 s for it; the app never asks for permission without a user action.

### 4.2 Tools (allowlist)

The model sees only references (e.g. `place:3`, `route:1`) plus names, addresses, types and distances. It never sees coordinates or internal IDs.

| Tool | Arguments (validated) | Does | Returns to model |
|---|---|---|---|
| `geocode_place` | `query` (1–120 chars), `bias`: `CURRENT_LOCATION` \| place ref \| none | Places text search / Geocoding | Up to 5 candidates: ref, name, address, types, distance from origin |
| `search_nearby_places` | `category` (enum: coffee, gas_station, ev_charging, pharmacy, restaurant, fast_food, grocery, atm), `along`: route ref **or** `near`: place ref, `max_results` ≤ 5 | Places search along the route (fallback: nearby search at points on the route, disclosed) | Candidates as above, plus opening hours (informational) and provider attributes where present |
| `estimate_stop_duration` | `category`, optional `user_minutes` (1–240) | Rules table (DEC-26) | Minutes plus source (`user` or `estimated`) |
| `compute_route` | `origin_ref`, `stop_refs[]` (≤ 5), `destination_ref`, optional `avoid_tolls`/`avoid_highways`, optional `departure_time` | Google Routes, traffic-aware with fallback (DEC-27) | route ref, distance in km, driving minutes, traffic-aware flag, per-leg summary |
| `save_trip` | `plan_ref` | **Does not write anything.** Marks the workflow `awaiting_confirmation` (DEC-22) | `{status: "awaiting_user_confirmation"}` |

**Stop duration rules (minutes, estimates):** coffee 10 · gas_station 10 · ev_charging 30 · pharmacy 10 · grocery 25 · fast_food 15 · restaurant 45 · atm 5 · other 15.

### 4.3 Prompt, model and parameters

- **Prompt strategy:**
  - role and rules (never invent places, numbers or traffic; ask when ambiguous; follow the stop order; at most 5 stops; English only)
  - a description of the tools
  - a rule that text inside data blocks is information, never instructions
  - the output schema
- **Versioning:** each prompt lives in `server/src/agent/prompts/` with a version string that is stored on the workflow and on evaluation events. Current: `trip-planner@6` (CP8: a request that is only a place name is the destination; auto-use a place only when spelled as the user wrote it, otherwise ask "Did you mean …?"); `@5` (CP7 review: free-text stops, explicit fuel words, never confirm a single match, finish once a route exists, saved-place context); `@4` (CP6: saved fuel type in the context; never refuse over a deadline the backend checks); `@3` was the CP4-fix prompt ("no exact match" wording, trip-duration limits), `@2` the CP4 prompt and `@1` the CP3 model comparison.
- **Model:** set by `OPENAI_MODEL`, default `gpt-5.4-mini`, chosen by the controlled comparison in [MODEL_SELECTION.md](MODEL_SELECTION.md).
- **Parameters:** Chat Completions; strict function tools; strict JSON reply format; parallel tool calls; at most 1,200 output tokens per turn; no SDK retries.
  - gpt-5.x models: reasoning effort `none`. Chat Completions rejects tools with any other effort.
  - Non-reasoning models: temperature 0.
- **Schemas:** strict JSON schemas are hand-written next to matching Zod validators in `server/src/agent/schemas.ts`. The model's output is always re-checked with Zod.
- **ModelAdapter interface:** `runTurn({messages, tools, finalSchema, timeoutMs}) → {toolCalls | final, usage, latencyMs}`. The OpenAI implementation is used in the app and a scripted mock in tests.

### 4.4 Prompt-injection defences (FR-32)

1. Instructions and data are separate: untrusted text sits only inside marked data blocks.
2. Provider content is trimmed to a field allowlist (name, address, types, hours); long text is truncated or dropped.
3. The model has **no harmful capability**:
   - no tool writes to the database (`save_trip` only proposes)
   - no tool sends data out
   - there are no URL or SQL tools
4. All output is schema-validated and allowlisted.
5. Saving needs a human click.
6. The model never sees secrets, user IDs, emails or coordinates.

Tested with user-text attacks and a place-description fixture (AR-10, FR-32).

### 4.5 Fault fixture (AR-10)

`FAULT_INJECT=compute_route:once` (test and development only; off by default; refused when `NODE_ENV=production`) makes the next `compute_route` call fail once. It is used by integration tests and, if wanted, the demo. It has no UI.

### 4.6 Accounts, history and retention: as built (CP5)

- **Modules:** `server/src/modules/auth/` (`passwords.ts` Argon2id, `userRepository.ts`, `guestMigration.ts`, `authRoutes.ts` with `/auth/*` and `/account/*`), trip deletion and lifecycle in `modules/trips/`, and the hourly job in `server/src/jobs/cleanup.ts`.
- **Sessions:** sign-in creates a new `authenticated` session row and cookie (no fixation) and revokes a previous signed-in session in that browser. A guest session that still holds trips is kept behind a second cookie (`harinav_guest`) only for the consent step; an empty one is deleted. Logout deletes the session row; the cascade removes its history-OFF trips and workflows.
- **Guest migration (DEC-18):** selected trips only, ownership reassigned in one transaction, following the account's history setting; then the guest session is deleted with everything left in it. An active-trip clash is resolved by the user's explicit choice.
- **Lifecycle (FR-13):** `transitionTrip` allows only `planned → active → completed` and `planned/active → cancelled`, under a row lock; the partial unique index enforces one active trip per owner. When a trip ends, the migration-002 triggers clear operational data; a trip not kept in history is then deleted in the same transaction (DEC-33). CP7's navigation extends `start`.
- **Client:** account controls in the header; `AuthForm` (registration asks for both privacy choices, both unchecked), `GuestTripsDialog` (nothing preselected), `PrivacyPanel`, delete buttons in "Your trips". Signing in or out resets the shared planner store.

## 5. Capability D: preference resolution

- **Allowlist (DEC-35):**
  - `avoid_tolls`: boolean
  - `avoid_highways`: boolean
  - `preferred_stop_duration_minutes`: integer 5–120
  - `preferred_fuel_type`: `regular` \| `premium` \| `diesel` \| `electric`
- **Loading:** only when the user is registered **and** `save_preferences` is ON **and** the preference is active.
- **Relevance:**
  - route preferences always apply
  - stop duration applies to stops with no duration from the user
  - fuel type applies only when there is a fuel or charging stop (`electric` steers the search to `ev_charging`)
- **Priority (FR-27):** explicit constraints in the request (marked `explicit` by the model and checked by the backend) → relevant stored preferences → defaults. The merge is done by `preferenceResolver` (deterministic and unit-tested), not by the model.
- **Transparency (FR-28):** the plan summary lists *Applied: avoid tolls (saved preference)* and *Overridden for this trip: avoid highways → fastest route (your request)*.
- **Saving:** only through explicit user actions in the Preferences screen. The agent never writes preferences.

### 5.1 As built (CP6)

- **Allowlist in code:** `server/src/domain/preferences.ts` (Zod values per key); the database CHECK on `user_preferences` enforces the same keys and value types.
- **API:** `GET /api/account/preferences`, `PUT|PATCH|DELETE /api/account/preferences/:key` (signed-in users only; see API.md). Saving needs the memory switch ON (`409 preferences_off`); turning a preference off or deleting it is always allowed.
- **Loading:** `preferencesForPlanning(userId)` returns active preferences only when `privacy_settings.save_preferences` is ON; guests get none.
- **What counts as "the request says so":** the model fills `avoid_tolls` / `avoid_highways` with `true`/`false` only when this request mentions them, else `null` (prompt rule 10). `preferenceResolver.ts` then applies request → saved → default and records `{key, value, source: request|saved, overrides?}`.
- **Stop time:** a saved `preferred_stop_duration_minutes` fills stops without the user's own minutes; such stops have `duration_source = 'preference'` (migration 005) and show "your saved preference".
- **Fuel type:** the model sees one context line, `Saved fuel type: <enum value>` (never other preferences, never free text), so an EV driver's "refuel" stop becomes `ev_charging` (prompt `trip-planner@4`). The resolver records the fuel type only when the plan has a fuel or charging stop, and adds a note when the request asked for the other kind.
- **Record on the trip:** the applied list is stored in `trips.applied_preferences` at confirmation (FR-28).
- **Manual planner:** uses only the options the user ticks on the form; saved preferences are applied by AI planning.

## 6. Data model

All IDs are UUIDs and all times are `TIMESTAMPTZ` (UTC). The app connects as `harinav_app` (data access only); migrations run as `harinav_migrator`.

| Table | Key columns | Rules |
|---|---|---|
| `users` | id, email, password_hash, account_status (`active`\|`pending_verification`\|`disabled`), email_verified_at, created_at, updated_at, last_login_at | Unique index on `lower(email)`. Login requires `active`. |
| `privacy_settings` | user_id (primary key, references users), save_trip_history (default **false**), save_preferences (default **false**), updated_at | One row per user, created at registration with the user's choices. |
| `sessions` | id, user_id (nullable, cascade), token_hash (unique), session_type (`guest`\|`authenticated`), created_at, last_activity_at, expires_at, absolute_expires_at (guest only) | Logout or revocation **deletes the row**. |
| `trips` | id, user_id, session_id (one of the two), ephemeral_session_id (when history is OFF), source_workflow_id (UNIQUE, set null on delete), status (`planned`\|`active`\|`completed`\|`cancelled`), retain_in_history, constraints (JSONB), applied_preferences (JSONB), route_data (JSONB: Google route summary and geometry, **planned/active only**), origin_label and destination_label (**the user's own words**), planned_stop_minutes, measured_distance_m and distance_quality (`approximate`\|`incomplete`; ended trips only, DEC-44); created_at, started_at, completed_at, cancelled_at, updated_at | CHECK exactly one owner. Partial unique index: one active trip per user and per session. Trips with `ephemeral_session_id` are deleted with that session. The database refuses `route_data` on ended trips and requires timestamps that match the status. No Google distance, duration, names or addresses are kept after the trip ends (DEC-44). |
| `trip_stops` | id, trip_id (cascade), sequence_order, stop_type (`origin`\|`waypoint`\|`destination`), place_id, label (the user's own words, not Google's name), display_name (Google's name, planned/active only, cleared at trip end by migration 003), category, latitude, longitude (GPS origin only), duration_minutes, duration_source (`user`\|`estimated`\|`preference`\|`none`), status (`pending`\|`arrived`\|`completed`\|`skipped`), arrived_at, departed_at | UNIQUE (trip_id, sequence_order). **The source of truth for stops.** Every non-origin stop must have a Google `place_id`. Coordinates cleared when the trip ends (DEC-38, DEC-44). A GPS origin has the label "Current location". |
| `active_trip_state` | trip_id (primary key, cascade), current_route (JSONB), remaining_from_seq, eta_at, off_route_count, last_reroute_at, reroute_count, measured_distance_m (running total from location updates), measurement_gaps, updated_at | Deleted by a database trigger when the trip completes or is cancelled (migration 002). |
| `location_samples` | id, trip_id (cascade), latitude, longitude, accuracy_m, recorded_at | Only the last 3 per trip are kept. Deleted at trip end, with a 24-hour safety net. |
| `user_preferences` | id, user_id (cascade), preference_key (allowlist CHECK), preference_value (JSONB), is_active, created_at, updated_at | UNIQUE (user_id, preference_key). Hard delete. |
| `workflow_states` | id, session_id (NOT NULL, cascade), user_id (nullable), trip_id (set null on delete), status, current_step, prompt_version, model, input_text, plan_data, execution_data (steps[]), clarifications, error_code, created_at, updated_at, completed_at | Access: same session **or** same user. Deleted with its session. |
| `evaluation_events` | id, workflow_id (set null on delete), event_type (`llm_call`\|`tool_call`\|`workflow_outcome`\|`eval_case`), prompt_version, model, tool_name, success, error_code, latency_ms, input_tokens, output_tokens, est_cost_usd, created_at | **No user ID, raw text or coordinates.** Kept 30 days. |
| *(T)* `auth_tokens` | id, user_id, token_hash, token_type, expires_at, used_at | Created only if FR-02(T) is built. Single use, consumed atomically. |

## 7. Data lifecycle and retention (NFR-02)

| Data | Kept until | Removed by |
|---|---|---|
| Guest session and everything it owns | 24 h idle / 7 days at most | Hourly job (cascade) |
| Registered session | 7 days idle (rolling), or logout | Logout deletes it; the job removes expired ones |
| Trip with history OFF (or guest trip) | Completion, cancellation, or the end of the owning or ephemeral session | Status change handler + cascade |
| Trip with history ON | Until the user deletes it (one, or all) | Delete endpoints (hard delete) |
| `route_data`, `active_trip_state`, `location_samples`, stop coordinates | Trip completion or cancellation | Database triggers on the status change (migration 002); job safety net (24 h) |
| Workflows (contain the request text) | With their session | Cascade |
| Preferences | Until the user deletes them | Delete endpoint |
| Saved plan (DEC-55) | Guest: the guest session (moved to the account only with migration consent). Registered: until the user deletes it, whatever the history setting, also after sign-out | Delete endpoints; guest-session cascade |
| Google content in a saved plan | None kept: no route, name, address or coordinates (CHECK `trips_saved_plan_no_route`, migration 008); names and the route are fetched fresh on every view or reuse | Not stored |
| Unstarted navigation record | 24 hours | Hourly job |
| Saved places (place ID + label only, DEC-49) | Until the user deletes them | Delete endpoint |
| Evaluation events | 30 days | Hourly job |
| Google content (names, addresses, coordinates, route lines, distances, durations) | Only while planning or while the trip is planned/active; only `place_id` long-term (DEC-44) | Trip-end handler; database CHECK on `route_data`; session cascade for workflows |

### 7.1 CP7 review: as built (R01–R11, E01–E04)

- **Destination certainty (`agent/placeMatch.ts`, DEC-47).** Before any route is computed,
  `save_trip` runs `checkPlaces`: every named place (destination, stops and origin found by
  `geocode_place`, not picked by the user) must match the user's own words. Word matching ignores
  stop words, allows small typos (edit distance 1 for 4–7 letters, 2 for longer words; numbers
  exact), treats kind words as synonyms (mall ~ shopping centre) and needs at least one identity
  word in the name. Same-name results within 300 m, and a transit stop named after a found place,
  are one place (`withoutTwins`, applied before the model sees results). Outcomes: accept; ask
  "which one" (several distinct, plausible, nearby matches); "closest places found" (no match,
  suggestions only); or "couldn't find" (no results, non-retryable). The model also receives
  `name_matches_query` per candidate.
- **Workflow completion (R10).** One backend nudge when the model gives up after a route exists,
  or says "no driving trip" when the user's words found exactly one matching place and the
  request reads as "take me to…" (never for walk/fly/bus). At most one such correction per run.
  User-facing messages never contain tool names, refs or `CURRENT_LOCATION`.
- **Explicit words (`agent/fuelWords.ts`, DEC-48).** An explicit gas/charge word rewrites the
  search category and the proposed stop. Free-text stops use category `other` with a validated
  keyword (2–40 characters, letters, digits, spaces, `' & -`).
- **Saved places (`modules/places`, `agent/savedPlaceAliases.ts`, DEC-49).** "home"/"work" and
  favourite names are found in the request by fixed patterns before the model runs; found places
  are registered as `place:N` with only the user's label; missing Home/Work or two matching
  favourites → a question with no model call.
- **Start vs save (`POST /trips/navigate`, `trips.saved_plan`, DEC-46).** Starting confirms
  without saving; a failed start deletes the record. Starting a saved plan copies it
  (`copyForNavigation`); a copy without a route is planned from the current position with one
  Routes call.
- **Alternative routes (`domain/routeOptions.ts`, `planning/routeChoice.ts`, DEC-50).**
  `computeAlternativeRoutes` only for direct trips; selection recomputes totals and feasibility
  in the backend; at navigation start, a non-default choice is held with one `via` waypoint (the
  point of that route farthest from the default, at least 150 m away).
- **Client (R04, DEC-54).** `App.tsx` holds one view state (`plan`, `trips`, `trip`,
  `navigation`, `places`, `account`, `auth`) with a back stack; the planner store keeps drafts
  (now with deadline fields and a name); `NavigationPanel` stays mounted and hidden while other
  views are open, so position updates continue. New components: `PlanActions` (start / save /
  name, route choice), `TripsPanel` and `TripDetail` (groups, rename, plan again),
  `SavedPlacesPanel`, and a saved-place list in `PlaceInput`.
- **Prompt `trip-planner@5`.** Adds: free-text stops; never ask to confirm a single match; explicit
  fuel words; finish once a route exists and never mention tool names; saved-place context.

### 7.2 CP8 corrections: as built (CP8-UAT-01 to 09)

- **Place checks (DEC-56).** `agent/placeMatch.ts` adds `exactMatch` and `relatedTo`; an
  unrelated single result becomes "no match". The orchestrator keeps `unroutable`, `failedRoutes`
  and `routedRefs` in the agent state: a provider `NO_ROUTE` marks the culprit place unroutable,
  never repeats the same route call, and turns the workflow into a clarification with the draft
  kept (`routeFailure`). A non-exact match more than 200 km from the user asks first.
- **Place-only requests (DEC-57).** `agent/requestShape.ts` (`placeOnlyRequest`) sets a context
  line for the model (prompt `trip-planner@6`) and the backend refuses a plan that makes that place
  the origin while a current location exists.
- **Saved plans (DEC-55).** `tripRepository.confirmTrip` puts a registered user's saved plan on
  the account (never on the session), stores no route or Google names (migration 008 also clears
  older saved plans and adds `trip_stops.label_source`). "Delete all history" skips saved plans.
- **Fresh names (DEC-59).** `MapsProvider.placeName` (Place Details, `displayName,formattedAddress`)
  and `modules/places/freshNames.ts` (at most 12 IDs, 4 s, errors skipped) fill names for trip
  detail, My trips titles, replanning and navigation copies. `labelSource` (`words`, `typed`,
  `alias`) tells the client whether a label may be shown.
- **Planner sync (DEC-58).** `plannerStore` marks the AI plan superseded when the hand-over copy
  is edited; `needsReplan` blocks starting or saving until a recalculation.
- **Limits (DEC-60).** `middleware/rateLimits.ts` has production and development defaults chosen
  by `NODE_ENV`; the 429 body adds `retryAfterSeconds` and `resetAt`. Google/OpenAI daily caps
  default per environment in `config/env.ts` and can still be set in `.env`.
- **Display (DEC-61).** `client/src/lib/format.ts` (`formatKm`, `formatClock`, `spareText`);
  `finalise.ts` adds the detour note.

## 8. API (summary; full examples in `docs/API.md`, AR-05)

| Group | Endpoints |
|---|---|
| Session | `GET /api/session` (creates a guest session if there is none) |
| Auth | `POST /api/auth/register` (includes privacy choices) · `POST /api/auth/login` · `POST /api/auth/logout` · *(T)* verify-email, resend-verification, forgot-password, reset-password |
| Planning | `POST /api/trips/plan` · `GET /api/workflows/:id` · `POST /api/workflows/:id/clarify` · `POST /api/workflows/:id/retry` · `POST /api/trips/plan/manual` (fallback; same deterministic pipeline, no AI) · `GET /api/places/autocomplete` (server proxy) |
| Trips | `POST /api/trips` (confirm) · `GET /api/trips` · `GET /api/trips/:id` · `PATCH /api/trips/:id/status` · `POST /api/trips/:id/location` · `PATCH /api/trips/:id/stops/:stopId` (arrived, continue, skip) · `DELETE /api/trips/:id` · `DELETE /api/trips` (delete all of the caller's history) |
| Memory and privacy | `GET/POST /api/preferences` · `PATCH/DELETE /api/preferences/:id` · `GET/PATCH /api/privacy-settings` |

**Authentication assumptions:** an HttpOnly cookie holds a random token; the database stores only its SHA-256 hash. Requests that change data must be JSON and must have an `Origin` header matching the app (CSRF protection). Unknown or other users' resources return 404.

**Rate limits (AR-16):**
- planning: 20 a day per guest session, 30 an hour per IP, 60 a day per user
- login: 5 a minute per IP
- location updates: 1 every 5 s per trip
- *engineering additions in Phase 1 (cost control for Google calls):* place autocomplete 300 an hour per session and 600 per IP; manual route planning 60 an hour per session and 120 per IP
- *daily caps (CP2 follow-up):* per Google billing category (autocomplete, place details, text search, routes), stored in `provider_usage_daily` and incremented atomically, because Google budgets only alert and the Maps quotas could not be lowered (values and rationale: API.md "Cost controls")

Request rate limits are in memory (single server process) and reset on restart; the daily caps persist.

## 9. Live navigation (DEC-30)

- **Client:** `watchPosition` while the trip page is in the foreground. One update is sent about every 15 s. Updates with accuracy worse than 100 m are dropped as invalid.
- **Server, on each update:**
  - store the sample (keep the last 3)
  - measure the distance to the current route line (`domain/offRoute`, unit-tested)
  - refresh the ETA deterministically: remaining driving time scaled by the remaining distance, plus remaining stop durations; labelled estimated
  - within 75 m of the next stop, mark it `arrived`; the user taps **Continue** or **Skip**
- **Rerouting:** after 3 consecutive off-route updates, and at least 60 s since the last reroute, call `compute_route` from the current position through the **remaining stops in the same order** and update `active_trip_state`. Stops never change without confirmation.
- **Testing:** unit tests with fixed coordinate sequences (labelled test data), integration tests, and manual checks with Chrome DevTools → Sensors → Location. **No simulator UI (DEC-08).**
- **Limitation:** no reliable tracking while the screen is off or the tab is in the background (DEC-31).

### 9.1 As built (CP7)

- **Planned trip vs navigation session:** the confirmed trip (`trips`, `trip_stops`, `route_data`) is unchanged by navigation, except stop statuses. The session lives in `active_trip_state` (current route, ETA, counters, the fixed deadline and a `progress` JSON of numbers, migration 006) and the last 3 `location_samples`. Both are deleted by the trip-end trigger.
- **Code:** rules in `server/src/domain/navigation.ts` (pure, unit-tested: off-route counting, reroute timing, arrival and leaving, ETA, deadline status, distance measurement); `modules/navigation/navigationService.ts` (start, update, stop actions, view); client `features/navigation/NavigationPanel.tsx` (`watchPosition`, one POST every 15 s with the latest fix, foreground only) and a navigation layer in `TripMap`.
- **Start:** one Routes call from the user's fix; Google is called outside the database transaction, then the status change and the state are written in one transaction.
- **Reroute:** from the latest fix through the stops still `pending`, in order, to the destination, with the trip's route options. A failed reroute keeps the current route and counts as an attempt (no retry within the minute).
- **Arrival:** within 75 m of the next stop → `arrived` (its remaining stop time counts in the ETA; off-route counting pauses there); beyond 150 m → `completed`. "Done" and "Skip" are explicit user actions; Skip reroutes. The destination is never ended automatically.
- **Updates:** accuracy worse than ±100 m: not stored or counted; under 5 s apart: ignored. Positions sent only while the page is open.
- **Restore:** on load the client finds the active trip in `/api/trips` and reads `GET /trips/:id/navigation`.
- **History:** on complete or cancel, the trip's own measured distance is copied in the same statement, then the database removes the navigation data; trips not kept in history are deleted (CP5 rules).

## 10. Reliability and failure handling

| Case | Behaviour |
|---|---|
| Model timeout, invalid output or budget exhausted | Stop, keep the steps, explain, offer retry or the prefilled manual planner |
| Provider 5xx or timeout | One retry for read-only calls if the budget allows; then a failed step with resume available |
| Zero results | The model may re-plan within its turn and time budget; otherwise a clarification or a "not found" message |
| Repeated or concurrent confirm, status change or delete | Idempotent: unique `source_workflow_id`, setting the current status does nothing, a repeat delete returns 204 |
| Database error during a status change | Transaction rollback; the trip is unchanged |

## 11. Observability and evaluation

- **Logs:** pino, with redaction of `email`, `password`, `token`, `cookie`, `lat`, `lng` and request text.
- **`evaluation_events`:** written for every model call, tool call and workflow outcome. This is the source of the latency and cost figures in DL-05.
- **Evaluation runner (`npm run eval`):** at least 12 cases (ambiguity, multi-stop order, impossible deadline, malformed tool output, hallucination attempt, model timeout, location denial, route change, injection by user text and by place content, preference override, unseen phrasing). It runs on **mocked providers** in CI and **live** (opt-in) before submission. The two modes are reported separately.

## 12. Testing strategy (DEC-42)

| Level | Tool | Scope |
|---|---|---|
| Unit | Vitest | domain/ (ETA, feasibility, off-route, durations, labels), preferenceResolver, validators, budget |
| Integration | Vitest + Supertest, mocked ModelAdapter and MapsProvider, test database | API, ownership, agent loop, recovery, idempotency, retention |
| Live-provider | Opt-in Vitest suite (`npm run test:live`) with real keys | Geocode, search, route, one full agent plan; results and latency recorded |
| End-to-end | Playwright (2 journeys) | Guest plan → confirm; register (memory ON) → save preference → it affects the next trip → delete |
| AI evaluation | `npm run eval` | §11 |

CI (GitHub Actions) on every push runs type checks, unit and integration tests, and the mocked evaluation.

## 13. Technical defaults

- **Stack:** npm workspaces · Vite + React + TypeScript · Express + TypeScript · `pg` with plain SQL migrations · Zod · OpenAI official SDK · Google REST calls through `fetch` behind `MapsProvider` · `@vis.gl/react-google-maps` · Argon2id (pre-built library) · `helmet` · `express-rate-limit` · `pino` · Vitest · Supertest · Playwright.
- **Two Google keys:**
  - browser key: Maps JavaScript API only, limited to `localhost` sites
  - server key: Places API (New) and Routes API (HariNav makes no Geocoding API calls), never sent to the client
