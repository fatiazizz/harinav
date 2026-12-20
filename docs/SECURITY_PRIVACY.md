# HariNav — Security and Privacy Note

**Status:** Draft, started in Phase 0 (2026-12-20). Completed as deliverable DL-06 on 2026-12-22.
Sections marked *(planned)* describe approved design that is not implemented yet.

## 1. Data we collect

| Data | Who | Why | Where |
|---|---|---|---|
| Session token (hash only) | Everyone | Keep the user's trip during a visit | `sessions` |
| Email and password hash (Argon2id) *(planned)* | Registered users | Login | `users` |
| Privacy choices (default OFF) | Registered users | Consent for history and memory | `privacy_settings` |
| Request text | Everyone, while planning | Interpreting the trip | `workflow_states` (deleted with the session) |
| Trip labels, stop order, timestamps | Trip owners | Plan, navigate, history (if enabled) | `trips`, `trip_stops` |
| Precise GPS *(planned)* | During an active trip | Off-route detection and ETA | `location_samples` (last 3, deleted at trip end) |
| Preferences (4 typed keys) *(planned)* | Registered users with memory ON | Personalisation | `user_preferences` |
| Quality metrics | System | Latency, cost, reliability | `evaluation_events` (no user ID, text or coordinates) |

**Never collected:** free-text preferences, sensitive traits, background location, location history.
**Never sent to the AI model:** coordinates, user IDs, emails, secrets (ARCHITECTURE §4).

## 2. Google Maps Platform storage terms (checked 2026-12-20)

Sources:
- Google Maps Platform Service Specific Terms (page last updated 16 Dec 2026), sections A.3, B.6, B.15, B.20
- Policy pages for Places API, Geocoding API and Routes API

The terms that apply to us are for non-EEA billing addresses.

| Content | What the terms allow | HariNav approach |
|---|---|---|
| **Place IDs** | May be stored **indefinitely** | Stored in `trip_stops.place_id` for history |
| **Latitude/longitude** (Places, Routes) | Temporary cache of up to **30 days** | Kept only while a trip is planned or active, then cleared. Never in history. |
| Geocoding results | Indefinite caching only under strict conditions (per user, end-user-facing, not instead of a new call) | Not relied on; treated like Places |
| **Place names and addresses (Places)** | No permission to store; "copy and save business names, addresses" is prohibited | **Not stored in history.** History shows the *user's own words* (e.g. what they typed, "Current location") plus the place ID. |
| **Route lines, distances, durations (Routes)** | Not on the list of cacheable content | Only in operational data (`trips.route_data`, `active_trip_state`) while the trip is planned or active; the database **refuses** route data on an ended trip |
| Display | Places, Geocoding and Routes content must not be shown on a non-Google map; attribution is required when shown without a Google map | We use a Google map; attribution is visible on it |

**Interpretation and remaining risk.** Planning workflows and active trips briefly hold Google content (names, route lines) in the database so that planning, recovery and navigation work. It is kept per user, used only for that user's trip, and deleted when the trip ends or the session expires (at most 7 days for guests). We treat this as operational use rather than building a cache, and record it here as a known risk.

**Consequence for FR-14 (pending owner approval at CP1):** trip history cannot keep Google's estimated distance and duration. Proposed replacement: history shows our *own* measurements instead (actual trip time from start and end timestamps, and approximate distance driven from the user's own location updates), plus planned stop time. Google estimates are shown only while a trip is planned or active.

## 3. Retention

See ARCHITECTURE §7. Summary:
- Guest data: 24 h idle / 7 days at most.
- Trips with history OFF: until the trip ends.
- Live location and route data: until the trip ends.
- Preferences and saved history: until the user deletes them.
- Evaluation metrics: 30 days.

## 4. Secrets

- Real keys live only in `server/.env` and `client/.env.local`. Both are git-ignored and created with owner-only file permissions (600).
- `.env.example` files contain placeholders only.
- Two Google keys:
  - browser key: Maps JavaScript only, limited to localhost sites, visible to the browser by design
  - server key: Places, Geocoding and Routes only, never sent to the browser
- Database passwords are generated at random per machine. CI uses throwaway values for a temporary database.
- Logs redact email, password, tokens, cookies, coordinates and request text. Request logs record only method, path (no query string) and status.

## 5. Access control

- Session cookie: `HttpOnly`, `SameSite=Lax`, `Secure` in production. Only a SHA-256 hash of the token is stored.
- Ownership checks on every trip, workflow and preference request *(planned with those endpoints)*.
- The database enforces: one owner per trip, one active trip per owner, typed preference values, no route data on ended trips.
- The app's database role (`harinav_app`) can only read and write rows; it cannot create, alter, drop or truncate tables. This is verified by tests.

## 6. Prompt-injection controls *(planned, Phase 3)*

See ARCHITECTURE §4.4.

## 7. User deletion controls *(planned)*

- Delete one trip, or all history.
- Delete or disable a preference.
- Turning off history or memory explains what happens to existing data and offers deletion.
