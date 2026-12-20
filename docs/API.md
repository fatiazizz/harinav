# HariNav — REST API

**Status:** Started in Phase 1 (2026-12-20). Covers the endpoints that exist today; later
endpoints (AI planning, authentication, trip status, location updates, preferences) are added as
they are built. Summary of the full design: ARCHITECTURE §8. Requirement AR-05.

## Conventions

- Base path `/api`. JSON in and out. Times are ISO 8601 in UTC; the browser shows them in the
  user's own time zone. Distances in metres, durations in seconds (the UI shows km and minutes).
- **Errors** always look like this, with a stable `code` and a message that is safe to show:

  ```json
  { "error": { "code": "invalid_request", "message": "The request is not valid.",
               "details": [{ "path": "stops", "message": "A trip can have at most 5 stops." }] } }
  ```

  | Status | Codes |
  |---|---|
  | 400 | `invalid_request` (validation; `details` lists the fields), `invalid_json` |
  | 403 | `forbidden_origin` (request did not come from the app, see below) |
  | 404 | `not_found` (also for other people's resources and malformed IDs) |
  | 409 | `plan_not_confirmable` |
  | 415 | `unsupported_media_type` |
  | 422 | `place_not_found`, `route_not_possible` |
  | 429 | `rate_limited` |
  | 502 / 503 | `maps_configuration`, `maps_unavailable`, `maps_quota`, `maps_not_configured` |
  | 500 | `internal_error` (details are logged on the server, never returned) |

## Authentication assumptions

- Every visitor gets a session in an `HttpOnly`, `SameSite=Lax` cookie (`harinav_sid`, `Secure` in
  production) holding a random 256-bit token. The database stores only its SHA-256 hash.
- Guests: 24 h of inactivity, 7 days at most. Registered users: 7-day rolling session.
- **Accounts (CP5):** email and password. Passwords are hashed with Argon2id (19 MiB, 2 passes,
  1 lane, random salt). **No email verification:** an account is active as soon as it is
  registered (DEC-17), so an address is not proven to belong to the user. No password reset.
- Signing in or registering always issues a **new** session token (no session fixation) and
  revokes a previous signed-in session in that browser. **Logout deletes the session row**, so the
  old cookie stops working at once, and history-OFF trips and planning drafts of that session go
  with it.
- After sign-in, a guest session that holds trips stays reachable through a second cookie,
  `harinav_guest` (same protections), only so the user can decide which trips to move (DEC-18).
  It never signs anyone in. An empty guest session is deleted at sign-in.
- **CSRF protection:** every `POST`/`PATCH`/`DELETE` must carry an `Origin` header equal to the app's
  origin (`APP_ORIGIN`, default `http://localhost:5173`) and, if it has a body, be
  `Content-Type: application/json`. Otherwise 403 / 415.
- Ownership: a trip or plan is visible only to the session or account that created it. Anything
  else returns 404, so IDs cannot be probed.

## Rate limits

| Endpoint | Per session | Per IP |
|---|---|---|
| `GET /api/places/autocomplete` | 300 / hour | 600 / hour |
| `POST /api/trips/plan/manual` | 60 / hour | 120 / hour |
| AI planning: `POST /api/trips/plan`, `/clarify`, `/retry` (each starts a model run) | 20 / day per guest session, 60 / day per account | 30 / hour |
| `POST /api/workflows/:id/adjust` | shares the 60 / hour route-plan limit | 120 / hour |

| `POST /api/auth/login` | — | 30 / hour |
| `POST /api/auth/register` | — | 10 / hour |

Also: one AI planning run at a time per session (`409 planning_in_progress`).

## Cost controls (Google Maps Platform)

Prices from Google's pricing pages (read 2026-12-20, USD per 1,000 calls after the monthly free
usage; first paid tier). Each billing category has its own daily cap, counted in PostgreSQL
(`provider_usage_daily`), so the caps **survive restarts** and concurrent requests **cannot
overshoot** (one atomic increment-if-below-cap statement). Retries count. Days are UTC.

| Category (env variable) | Default cap / day | Used for | Google SKU (our field masks) | Free / month | Price |
|---|---|---|---|---|---|
| Autocomplete (`MAPS_DAILY_CAP_AUTOCOMPLETE`) | 400 | suggestions while typing | Autocomplete Requests | 10,000 | $2.83 |
| Place details (`MAPS_DAILY_CAP_PLACE_DETAILS`) | 150 | area of a picked place (UAT-001), `location` only | Place Details Essentials | 10,000 | $5.00 |
| Text search (`MAPS_DAILY_CAP_TEXT_SEARCH`) | 60 | AI agent: one per named place and one per kind of stop (a two-stop plan uses about 3, so about 20 plans a day); along a route it asks for 20 results in the same request | Text Search Pro; Enterprise when "open now" is requested | 5,000 / 1,000 | $32 / $35 |
| Routes (`MAPS_DAILY_CAP_ROUTES`) | 150 | every route (traffic-aware) | Compute Routes Pro (traffic-aware) | 5,000 | $10.00 |

**OpenAI** (`OPENAI_DAILY_CAP_REQUESTS`, default 300 requests per UTC day, counted in the same
table under `openai_requests`):
- One request is one agent turn; a full plan usually takes 2–4 turns.
- At about USD 0.001 per turn with gpt-5.4-mini, the cap limits AI spend to about USD 0.30–1.50 a
  day. See [MODEL_SELECTION.md](MODEL_SELECTION.md).
- When the cap is reached, AI planning stops with `provider_quota`, and the manual planner still works.

- Worst case if every Google cap were hit on one day, ignoring free usage: about USD 5.50. In practice
  this project's usage stays inside the monthly free amounts.
- A cap of `0` disables that category. When a cap is reached, the API answers
  `503 maps_daily_limit` (nothing is sent to Google; it resets at midnight UTC). If Google
  itself throttles us (its own HTTP 429), the answer is `503 maps_busy`: temporary, so retry
  in a minute.
- In AI planning the same distinction applies:
  - `daily_limit` (not retryable) names the limit (`error.limit`) and the reset time in the user's
    time zone. It suggests "Plan it myself" only if place suggestions and routes still have allowance
    (`manualAvailable`).
  - `provider_busy` is retryable.
- 2026-12-20: the text-search cap was raised from 60 to 150 in the owner's `server/.env`, for
  development, UAT and demo preparation. The default in code stays 60.
- If the counter cannot be written, the call is **not** made (fail closed).
- Autocomplete uses session tokens; a session ending in a location-only Place Details call makes
  requests 13+ of that session free (the first 12 are still billed).
- **Browser-side usage is separate:** the Maps JavaScript map (Dynamic Maps, 10,000 free loads a
  month, then $7 per 1,000) is billed per page load with the browser key; the server cannot count
  it. The key is restricted to localhost and the Maps JavaScript API.
- **Cloud budget alerts are not spending limits.** A Google Cloud or OpenAI budget alert only sends
  an email when spending passes a threshold; it does not stop calls. The hard limits are HariNav's
  own daily caps above (and, on Google's side, any per-API quotas the owner sets in the console).
- Usage and estimated cost are reported at every checkpoint (TEST_REPORT).
- These caps protect against runaway use **by the app**. They do not protect a stolen key; that is
  why both keys are restricted by API (and the browser key by site) and kept out of the repository.
- Ordinary automated tests cannot make paid calls (the real provider refuses to start in test mode
  unless live tests are explicitly enabled); live tests count in memory only.

---

## System

### `GET /api/health`

No session needed; creates none. Says whether things are configured, never the values.

```json
{ "status": "ok", "database": "ok",
  "providers": { "googleMaps": "configured", "openai": "configured" } }
```

`503` with `"status": "degraded"` if the database is unreachable.

### `GET /api/session`

Returns the caller's session, creating a guest session (and cookie) if there is none.

```json
{ "sessionType": "guest", "expiresAt": "2026-12-21T16:00:00.000Z", "user": null }
```

## Places

### `GET /api/places/autocomplete`

Place suggestions for the planner. The server calls Google Places Autocomplete (New); the
server key never reaches the browser.

| Query parameter | Rules |
|---|---|
| `q` | required, 2–120 characters |
| `sessionToken` | optional UUID; reuse it for all keystrokes of one search, then start a new one (cheaper billing) |
| `lat`, `lng` | optional, together; ranks nearby places first. The server rounds them to 2 decimals (about 1 km) before sending them to Google |

```http
GET /api/places/autocomplete?q=Signal%20Hill&sessionToken=0b9c…&lat=47.56&lng=-52.71
```

```json
{ "suggestions": [
  { "placeId": "ChIJfbRY2s-jDEsR_n_qGjZY2aM",
    "mainText": "Signal Hill National Historic Site",
    "secondaryText": "Signal Hill Road, St. John's, NL, Canada" } ] }
```

At most 5 suggestions. Show "Powered by Google" with them.

**Ranking (CP4-04).** With `lat`/`lng`, the same Google request also returns each suggestion's
distance from that point (no extra call and no Place Details). Suggestions within 25 km are
re-ordered nearest first *among the positions they already hold*; all others keep Google's order.
So a generic local search ("ymca") shows the closest branch first, while a search naming another
city ("YMCA Hong Kong") is unchanged. The location bias is a preference, never a restriction.

### `GET /api/places/:placeId/area`

The approximate area (rounded to about 1 km) of a place the user picked, used only to rank later
suggestions near it (UAT-001). Not stored. Query: optional `sessionToken` (the autocomplete
session it ends). Counted under the Place details cap and the autocomplete rate limit.

```json
{ "area": { "lat": 43.65, "lng": -79.38 } }
```

## Planning

### `POST /api/trips/plan/manual`

The manual planner, and the fallback when AI planning fails (DEC-21). Computes the route with one
Google Routes call (traffic-aware when available), calculates totals and ETA in the backend,
stores the plan as a workflow **awaiting confirmation**, and returns it. Nothing is saved as a
trip yet.

Request:

```json
{
  "origin": { "kind": "current_location", "lat": 47.5734, "lng": -52.7329 },
  "destination": { "placeId": "ChIJfbRY2s-jDEsR_n_qGjZY2aM", "label": "Signal Hill",
                   "displayName": "Signal Hill National Historic Site" },
  "stops": [
    { "placeId": "ChIJ…", "label": "Tim Hortons Water St", "displayName": "Tim Hortons",
      "category": "coffee" },
    { "placeId": "ChIJ…", "label": "groceries", "category": "grocery", "durationMinutes": 20 }
  ],
  "avoidTolls": false,
  "avoidHighways": false
}
```

| Field | Rules |
|---|---|
| `origin` | `{kind:"current_location", lat, lng}` (lat −90..90, lng −180..180) **or** `{kind:"place", placeId, label, displayName?}` |
| `placeId` | Google place ID, 10–300 characters of `A–Z a–z 0–9 _ -` |
| `label` | the user's own words (what they typed), 1–200 characters, no control characters. **Kept in trip history.** |
| `displayName` | optional, Google's name, ≤ 200 characters. **Operational only** (DEC-44) |
| `stops` | 0–5 items, routed **in this order** (DEC-24) |
| `category` | `coffee`, `gas_station`, `ev_charging`, `pharmacy`, `grocery`, `fast_food`, `restaurant`, `atm`, `other` (default) |
| `durationMinutes` | optional integer 1–240; otherwise the estimate for the category (DEC-26) |
| unknown fields | rejected (400) |

Response `201`:

```json
{
  "workflowId": "2f6d…",
  "status": "awaiting_confirmation",
  "plan": {
    "version": 1, "source": "manual",
    "points": [
      { "kind": "origin", "label": "Current location", "displayName": null, "placeId": null,
        "location": { "lat": 47.5734, "lng": -52.7329 }, "category": null,
        "durationMinutes": null, "durationSource": null },
      { "kind": "stop", "label": "Tim Hortons Water St", "displayName": "Tim Hortons",
        "placeId": "ChIJ…", "location": { "lat": 47.56, "lng": -52.71 }, "category": "coffee",
        "durationMinutes": 10, "durationSource": "estimated" },
      { "kind": "destination", "label": "Signal Hill", "…": "…" }
    ],
    "legs": [ { "distanceMeters": 3900, "durationSeconds": 610 },
              { "distanceMeters": 2400, "durationSeconds": 470 } ],
    "encodedPolyline": "…",
    "trafficAware": true,
    "options": { "avoidTolls": false, "avoidHighways": false },
    "totals": { "distanceMeters": 6300, "drivingSeconds": 1080, "stopMinutes": 10,
                "totalSeconds": 1680, "departureTime": "2026-12-20T16:10:20Z",
                "eta": "2026-12-20T16:38:20Z" },
    "computedAt": "2026-12-20T16:10:20Z"
  }
}
```

- Totals = sum of legs + stop minutes, calculated by the backend (FR-09). `eta` is an estimate.
- `trafficAware: false` means Google's traffic-aware routing was unavailable and a plain route was
  used; the UI says so (DEC-27).
- Planning again in the same session replaces the previous unconfirmed manual plan.
- Errors: `400` validation, `422 place_not_found` / `route_not_possible`, `503 maps_unavailable`.

### `POST /api/trips/plan` — AI planning (Capability A)

Starts the agent in the background and returns at once. Follow it with `GET /api/workflows/:id`.

```json
{
  "text": "Drive me to Avalon Mall, stop for gas and then coffee. I need to be there by 5:30 pm.",
  "timeZone": "America/St_Johns",
  "location": { "lat": 47.5734, "lng": -52.7329 }
}
```

- `text`: 3 to 1,000 characters. `timeZone`: a valid IANA name. `location`: the browser's GPS, or `null`.
- **The location is used only for Google requests.** It is never shown to the model (the model
  sees the token `CURRENT_LOCATION`) and is not kept in the agent's state. As with the manual
  planner, a finished plan's origin point holds it until the trip ends.
- `202 { "workflowId": "…", "status": "processing" }`.
- Errors:
  - `400` validation
  - `403` / `415` CSRF checks
  - `409 planning_in_progress`
  - `429 rate_limited` (`limit: "ai_plan_ip"` or `"ai_plan_daily"`)
  - `503 ai_not_configured` / `maps_not_configured`

### `GET /api/workflows/:id`

The state of a plan: the caller's own session or account only; otherwise `404`.

```json
{
  "workflow": {
    "id": "…",
    "status": "awaiting_confirmation",
    "request": "Drive me to Avalon Mall, …",
    "steps": [
      { "n": 1, "tool": "geocode_place", "status": "completed", "summary": "Searched for “Avalon Mall”: 3 result(s)", "ms": 424 },
      { "n": 2, "tool": "compute_route", "status": "completed", "summary": "Route: 4.4 km, 9 min driving", "ms": 344 }
    ],
    "plan": { "…": "a TripPlan plus `agent`: assumptions, feasibility, appliedPreferences, notes" },
    "clarification": null,
    "error": null,
    "fallback": null,
    "canRetry": false,
    "canClarify": false,
    "timing": { "turns": 4, "aiMs": 5145 },
    "model": "gpt-5.4-mini"
  }
}
```

- `status`: `processing` → `awaiting_confirmation` | `awaiting_clarification` | `failed`; then `completed` after confirmation.
- `clarification`: `{ question, candidates: [{ ref, placeId, name, address }] }`, verified places only.
- `error`: `{ code, message, retryable }`. Codes:
  - `budget_exhausted`, `turn_limit`, `provider_unavailable`, `interrupted`, `internal_error`: retryable
  - `provider_busy` (Google or OpenAI throttling for a moment): retryable
  - `daily_limit`, `provider_configuration`, `cannot_plan`, `model_refused`, `route_not_possible`: not retryable
- `fallback` (when failed, asking, or awaiting confirmation): what the manual planner should start with (DEC-21, CP4-02): `{ origin, destination, stops, avoidTolls, avoidHighways }`. `origin` is `{kind:"current"}`, `{kind:"place", placeId, label, displayName, secondaryText}` or `null`; each stop has `placeId, label, displayName, secondaryText, category, minutes` (the planned minutes); route options are `null` when unknown. Place IDs and labels only, never coordinates.
- `steps[].recovered: true` marks a failed step the planner corrected itself (for example a search sent before its route); clients show it muted, not as an error.
- `manualAvailable` is computed whenever `fallback` is present (failed, asking, awaiting confirmation).
- `plan.agent.feasibility`: `no_deadline` | `feasible { deadline, spareMinutes }` | `infeasible { deadline, shortByMinutes, alternatives[] }`.
- A run cut off by a server restart is reported as `failed` / `interrupted` and can be retried.

### `POST /api/workflows/:id/clarify`

```json
{ "candidateRef": "place:2", "answer": null, "location": { "lat": 47.57, "lng": -52.73 } }
```

- Give a tapped candidate (`candidateRef`), a typed `answer` (≤ 300 characters), or both.
- **A tapped candidate is passed on as its reference only**, so Google's text never becomes the
  user's words (labels, DEC-44).
- At most 3 answers per plan.
- `202`. Errors:
  - `409 not_awaiting_clarification`
  - `409 clarification_limit`
  - `422 invalid_candidate`

### `POST /api/workflows/:id/retry`

```json
{ "location": { "lat": 47.57, "lng": -52.73 } }
```

- Resumes a retryable failure from the failed step. Completed steps are reused and never repeated (FR-24).
- At most 2 retries.
- `202`. Errors: `409 not_retryable`, `409 retry_limit`.

### `POST /api/workflows/:id/adjust` — answer a deadline conflict (FR-22)

```json
{ "action": "skip_stop", "stopIndex": 0 }
```

- `action`: `skip_stop` (with `stopIndex`), `shorten_stops` (every stop to 5 min), `later_deadline`
  (the suggested time), or `remove_deadline`.
- Recomputed by the backend from the stored proposal: one Routes call and no model call.
- `200 { "plan": … }`. Errors:
  - `409 not_adjustable`
  - `422 invalid_stop` / `no_conflict` / `adjust_failed`

## Trips

### `POST /api/trips` — confirm a plan

The only way a trip is created (explicit confirmation, DEC-22).

```json
{ "workflowId": "2f6d…" }
```

`201` with the new trip. **Idempotent:** confirming the same plan again returns the same trip with
`200`, never a duplicate. `404` if the plan is not the caller's; `409 plan_not_confirmable` if it is
no longer waiting for confirmation; `409 deadline_conflict` if an AI plan still misses the user's
arrival time (the user must pick an option first, FR-22).

Where the trip is kept: guest → the guest session; registered user with history ON → their
history; registered user with history OFF → only until the session or trip ends (DEC-33).

### `GET /api/trips`

The caller's trips, newest first (summary fields only, no route data).

### `GET /api/trips/:id`

```json
{ "trip": {
  "id": "e5e5…", "status": "planned", "retainInHistory": false,
  "originLabel": "Current location", "destinationLabel": "Signal Hill",
  "options": { "avoidTolls": false, "avoidHighways": false },
  "plannedStopMinutes": 10, "measuredDistanceMeters": null, "distanceQuality": null,
  "createdAt": "…", "startedAt": null, "completedAt": null, "cancelledAt": null,
  "stops": [ { "id": "…", "sequence": 0, "type": "origin", "placeId": null,
               "label": "Current location", "displayName": null, "category": null,
               "durationMinutes": null, "durationSource": "none", "status": "pending" } ],
  "plan": { "…": "the plan above, only while the trip is planned or active" } } }
```

After a trip ends, `plan` is `null`, `displayName` is `null`, and history shows the user's labels
plus `measuredDistanceMeters` with `distanceQuality` = `approximate` or `incomplete` (DEC-44).

### `DELETE /api/trips/:id` — delete one trip (FR-15, DEC-39)

Hard delete: the trip, its stops and any live data are removed. `204`; `404` if the trip is not the
caller's (it is never revealed whether it exists).

### `DELETE /api/trips?all=true` — delete all of the caller's trips

One explicit action; `?all=true` is required (`400 confirmation_required` otherwise). Removes only
the caller's trips (their account's, or their guest session's). `{ "deleted": 3 }`.

### `POST /api/trips/:id/complete` · `/cancel` — trip lifecycle (FR-13)

Allowed: `planned → active → completed`, and `planned`/`active` → `cancelled` (starting is live
navigation, below). Anything else: `409 invalid_transition`, and the trip is unchanged. Answer:
`{ "trip": {…}, "kept": true|false }`. Ending an active trip stores the trip's own measured
distance (`measuredDistanceMeters`, `distanceQuality`: `approximate` or `incomplete`, DEC-44).

When a trip ends, the database clears its route data, stop coordinates, Google names and live
state (migration 002). A trip that is not kept in history (a guest trip, or history OFF) is then
deleted, and `kept` is `false`; the answer still carries the final summary.

### Live navigation (CP7, FR-12, FR-16, DEC-30, DEC-45)

No AI is involved. Every answer is `{ "navigation": NavigationView }`. Other people's trips are
`404`. Coordinates are never logged.

- `POST /api/trips/:id/start` `{ location: { lat, lng, accuracyM } }`: starts navigation from a
  **planned** trip. The route and ETA are recalculated from this position through the stops in
  their planned order (one Routes call). The deadline is fixed now: a clock deadline keeps its
  time; a relative window ("in 40 minutes") and a trip-length limit are counted from this moment
  and do not move afterwards (DEC-45). `400` without a location; `422 location_inaccurate` if
  worse than ±100 m; `409 invalid_transition` if not planned; `409 active_trip_exists`; if the
  route cannot be calculated the trip stays planned (`503`/`429` as for planning).
- `POST /api/trips/:id/location` `{ lat, lng, accuracyM }`: one update, about every 15 s.
  - Less precise than ±100 m: not stored and not counted (`notice: "inaccurate"`).
  - Under 5 s after the previous one: ignored (`"too_soon"`).
  - Otherwise: the ETA is refreshed; arrival at the next stop (within 75 m) and leaving it
    (beyond 150 m) are recorded; more than 75 m from the route on **3 updates in a row**
    triggers a new route from here through the stops still ahead, **in the same order**, at
    most **once a minute** (`"rerouted"`, `"reroute_waiting"`, `"reroute_failed"`; a failed
    reroute keeps the current route). Being at a stop never counts as off route.
  - Only the last 3 positions are kept.
- `POST /api/trips/:id/stops/:seq/done` · `/skip`: the user's own choice for the stop they are
  heading to or are at (`409 not_current_stop` otherwise). Skip recalculates the route without it.
- `GET /api/trips/:id/navigation`: the current view, used to restore navigation after a reload.

`NavigationView`: `{ tripId, startedAt, route {encodedPolyline, distanceMeters, durationSeconds,
trafficAware, computedAt}, stops [{seq, kind, label, displayName, location, minutes, status}],
next, eta, remainingDistanceM, remainingDrivingS, remainingStopS, deadline {kind, at, status:
on_time|at_risk|late, minutes} | null, offRoute {count, needed: 3, thresholdM: 75, distanceM},
reroutes {count, lastAt}, accuracyM, maxAccuracyM, updateIntervalMs, notice, lastUpdateAt,
arrivedAtDestination }`. The ETA is an estimate: the route's driving time for the share of the
route still ahead, plus remaining stop time (for a stop the user is at, what is left of it).
Arriving at the destination does not end the trip; the user ends it.

## Accounts

### `POST /api/auth/register`

```json
{ "email": "ana@example.com", "password": "at least 10 characters",
  "saveTripHistory": false, "savePreferences": false }
```

Both privacy choices are **required** and the app's form starts with both OFF (DEC-32). `201` with
`{ user: { email }, privacy }`, and the browser is signed in. `400` for an invalid email or a
password shorter than 10 or longer than 128 characters. `409 email_unavailable` if the email is
already registered (in any letter case); the message suggests signing in.

### `POST /api/auth/login`

`{ "email": "…", "password": "…" }` → `200` `{ user, privacy }`. A wrong password and an unknown
email get the same `401 invalid_credentials` ("The email or password is not correct.") and take
about as long.

### `POST /api/auth/logout`

`204`. Deletes the session (DEC-16).

### `GET /api/session`

`{ sessionType, expiresAt, user: { email } | null, privacy | null, guestTripsPending }`.
`guestTripsPending` is `true` when trips made as a guest in this browser are waiting for the user's
decision.

### `GET /api/account/privacy` · `PATCH /api/account/privacy`

Signed-in users only (`401 not_signed_in` otherwise). `PATCH` takes `saveTripHistory` and/or
`savePreferences`. Answer: `{ privacy, keptTrips }`. Turning history OFF **deletes nothing**: trips
already kept stay until the user deletes them, and `keptTrips` says how many there are, so the app
can explain this and offer "Delete all my trips" (DEC-33). The setting applies to trips confirmed
from then on.

### Saved preferences (Capability D, FR-25 to FR-29, CP6)

Signed-in users only (`401 not_signed_in` for guests: guests never have stored preferences, DEC-36).
Only four keys exist: `avoid_tolls` (boolean), `avoid_highways` (boolean),
`preferred_stop_duration_minutes` (integer 5–120), `preferred_fuel_type`
(`regular` | `premium` | `diesel` | `electric`). Any other key is `404 unknown_preference`; a wrong
value or an extra field is `400`.

- `GET /api/account/preferences` → `{ enabled, preferences: [{ key, value, isActive, updatedAt }] }`.
  `enabled` is the "Remember my route preferences" switch.
- `PUT /api/account/preferences/:key` `{ value }` → `{ preference }`: create or change (and turn on).
  `409 preferences_off` while the switch is off (DEC-34).
- `PATCH /api/account/preferences/:key` `{ isActive }` → `{ preference }`: turn one off or on
  without losing its value. `404` if it is not saved.
- `DELETE /api/account/preferences/:key` → `204` (hard delete; allowed even with the switch off).

Planning never saves a preference: "no tolls" in a request applies to that plan only. Saved
preferences are used by AI planning only while the switch is ON and the preference is on; the plan's
`agent.appliedPreferences` lists what was used (`source: "saved"` or `"request"`, with `overrides`
when the request replaced a saved value), and the confirmed trip keeps that list.

### Guest trips after sign-in (FR-03, DEC-18)

- `GET /api/account/guest-trips` → `{ trips: [{ id, status, originLabel, destinationLabel,
  createdAt, stops }] }`: the planned or active trips of this browser's previous guest session.
- `POST /api/account/guest-trips/migrate` `{ tripIds: [...], activeTripChoice?: "account" | "guest" }`:
  moves **only the selected trips**, in one transaction, by changing their owner (no copies; the
  IDs stay the same). They follow the account's history setting. Everything else in the guest
  session (unselected trips, planning drafts) is then deleted with it. Preferences are never moved.
  `422 invalid_selection` if a trip is not in this browser's guest session; `404 no_guest_trips`
  if there is nothing to move. If both the account and the guest session have an active trip:
  `409 active_trip_conflict` until the user chooses which stays active (the other is cancelled).
- `POST /api/account/guest-trips/discard`: the user chose not to keep them; the guest session and
  all it holds are deleted. `204`.

If the user decides later, the guest session simply expires (24 h idle, 7 days at most) and the
hourly clean-up removes it.

