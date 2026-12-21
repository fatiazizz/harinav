# HariNav — Requirements v1.1 (English, authoritative)

**Status:** Approved 2026-12-20; extended at the CP7 and CP8 reviews (§3.6, §3.6a). Replaces the owner's earlier draft requirements (v1.0) for implementation.
**Precedence:** see `docs/DECISIONS.md`. The original assessment wins for mandatory compliance, then the decisions (DEC-xx), then this file.
**Assessment references:** `§n` points to sections of the assessment brief (confidential, not included in this repository).

## 1. Product summary

HariNav is a web app for planning driving trips from plain-English requests. An AI agent interprets the request and proposes tool calls. The backend validates and runs allowlisted tools against Google Maps. Distances, durations, ETA and feasibility are calculated deterministically. The user confirms before anything is saved. The app supports guests and registered users. Registered users can opt in to trip history and to a small set of structured preferences (Capability D).

## 2. Scope tiers

| Tier | Meaning |
|---|---|
| **M** — Must-have | Must work and be tested by 2026-12-22. |
| **T** — If time | Built only after every M item is done and verified, and only before the optional-feature cut-off (2026-12-22 11:00 NST). |
| **X** — Deferred | Not built. Listed in the README as a known limitation, or as a design note for B, C, E–J. |

Every requirement also states its assessment basis: **A-Mand** (a mandatory assessment requirement), **A-Cap** (required by our chosen capability A or D), or **Eng** (supporting engineering practice or a v1.0 baseline item).

## 3. Functional requirements

### 3.1 Users and accounts

| ID | Tier | Requirement (as amended) | Acceptance criteria | Basis |
|---|---|---|---|---|
| FR-01 Guest access | M | Visitors can plan, view and run trips without an account. Guest data lives in the guest session (DEC-15). | A guest plans a multi-stop trip and sees the route. Reloading in the same session keeps the trip. Once the session expires, its data cannot be retrieved and is removed by clean-up. | Eng (v1.0) |
| FR-02 Authentication | M (core) / T (email) | **M:** register (email + password), login, logout, Argon2id hashing, 7-day rolling session in a secure cookie, logout revokes the session, account data visible only to its owner. **T:** email verification (Mailpit) and resend; password reset with single-use, time-limited links that revokes all sessions. **Without email verification, an account is active as soon as it registers** (DEC-17); documented limitation. | Register, logout and log back in. Wrong password gives a generic error. User B cannot read user A's data. A revoked session cookie is rejected. *(T: an unverified account cannot log in; a used or expired link is rejected.)* | Eng; §4 "document authentication assumptions" |
| FR-03 Guest-to-account migration | **T (lowest)** | As DEC-18. | No migration without consent. Only the selected trips are moved, and no duplicates are created. Preferences are never moved. If both sides have an active trip, the user chooses. | Eng (v1.0) |

### 3.2 Location and trip planning

| ID | Tier | Requirement | Acceptance criteria | Basis |
|---|---|---|---|---|
| FR-04 Current location | M | Ask for location permission and read coordinates. If permission is denied or fails, show a clear message and let the user enter the origin manually. | When denied, the app keeps working and the manual origin field appears. When allowed, coordinates reach the backend. | A-Mand §2 |
| FR-05 Natural-language input | M | Accept an English request and turn it into a typed plan (origin, destination, stops, constraints, preferences stated in the request). | A request with a named destination, a fuel stop and an arrival time produces a plan that passes validation. | A-Mand §2 |
| FR-06 Destination and stop extraction | M | Extract the destination and up to 5 intermediate stops in the order given (DEC-24). Report anything missing. | The stop order in the request is kept. More than 5 stops gives a clear validation message. | A-Mand §2 |
| FR-07 Ambiguity detection | M | When something essential is missing or ambiguous (a generic place like "the mall", a chain with several branches, no destination), ask a targeted question or show verified candidates. Never guess. | A request naming only a generic place type (e.g. "a shopping centre") leads to a question or a list of verified candidates. The user's answer is kept in the workflow. **CP7 review (DEC-47):** the backend, not the model, decides whether a chosen place is what the user meant; a fictional name is never replaced by an unrelated result; result count is not match quality. | A-Mand §2, §5 |
| FR-08 Place search and geocoding | M | Resolve places only through Google (Geocoding, Places (New)), including search along the route for stops on the way. Attributes the provider doesn't supply (e.g. "quiet") are reported as unknown. | A non-existent place produces a "not found" message and no invented place. Names, addresses and coordinates suggested by the AI are ignored unless Google confirms them. | A-Mand §1, §2 |
| FR-09 Route and ETA | M | Calculate the route, distance, driving time and total time including stops, and the ETA, from Google Routes plus backend arithmetic. Traffic-aware when available; otherwise the app says so (DEC-27). | Totals = sum of legs + stop durations, calculated in the backend. The ETA is labelled as an estimate. Traffic status is disclosed. | A-Mand §2 |
| FR-10 Multi-stop | M | Route through up to 5 stops in the user's order. The user can reorder before confirming. | A 3-stop trip gives 4 legs in the right order. A reorder is reflected in the route. | A-Mand §2 |
| FR-11 Map | M | Show origin, stops, destination, route line, distance and ETA on a Google map. | Visible on screen and checked in the live-provider test. | A-Mand §2 |
| FR-12 Live location and rerouting | M | As DEC-30: foreground updates, ETA refresh, off-route detection, automatic reroute keeping the remaining stops. Background tracking is X (DEC-31). | A test fixture or DevTools sequence 3 × >75 m off route triggers a new route that keeps the remaining stops. One noisy update does not. A second reroute within 60 s is suppressed. The ETA refreshes on each update. | A-Mand §2, §9 |
| FR-13 Trip lifecycle | M | Statuses `planned → active → completed`, and `planned/active → cancelled`. Invalid transitions are rejected. At most one active trip per owner. | Invalid transitions return an error and the trip is unchanged. A second active trip is rejected. | Eng (v1.0) |

### 3.3 History and trip state

| ID | Tier | Requirement | Acceptance criteria | Basis |
|---|---|---|---|---|
| FR-14 Trip history | M | Guests see the trips in their session. Registered users with `save_trip_history` ON see past trips (ID, created, origin and destination labels, stops in order, status, started, completed or cancelled time) after logging in again. **Distance and duration in history follow DEC-44 (below): actual trip time, approximate distance travelled, planned stop time; never Google's estimates.** With history OFF, DEC-33 applies. History never holds route lines or live location. | Logout and login → the history is there (history ON). With history OFF, a completed trip is gone. User B cannot see user A's trips. An ended trip holds no route data, stop coordinates, live state or location samples; distance is labelled approximate (or incomplete). | A-Mand §2 |
| FR-15 History deletion | M | The owner can hard delete one trip (DEC-39), or **all** history in one explicit action. Turning history OFF while trips exist shows an explanation and offers "delete all" (DEC-33). | A deleted trip and its stops are gone from the database and other trips are untouched. Deleting someone else's trip returns 404. "Delete all" removes only the caller's trips. | A-Mand §2, §4 Privacy |
| FR-16 Active trip state | M | The current route, remaining stops and their status, live ETA, off-route count and last-reroute time are stored apart from history and removed when the trip ends. | After completion, the active state and location samples are gone and the history summary remains (if history is ON). | Eng (v1.0); A-Cap D |

> **FR-14 change approved (DEC-44, owner, CP1 2026-12-20).** Google's terms do not allow keeping Routes distances and durations, or Places names and addresses, in long-term history (SECURITY_PRIVACY §2). While a trip is planned or active, the app shows Google's route distance and duration, **labelled as estimates**. After the trip ends, history shows the user's own labels plus **our own measurements**: (1) actual trip time, from the start and end timestamps; (2) **approximate distance travelled**, summed from the user's own foreground location updates during the trip and stored as one number with a quality label: `approximate`, or `incomplete` when updates had long or inaccurate gaps (shown as "at least X km, incomplete measurement"); (3) planned stop time. No raw location samples or route geometry are kept for this, and measurements exist only on trips that are themselves kept (history ON, or the guest's own session). The database enforces the clean-up (migration 002).

### 3.4 Capability A — Agentic Trip Planning Orchestrator

| ID | Tier | Requirement | Acceptance criteria | Basis |
|---|---|---|---|---|
| FR-17 Orchestrator | M | A bounded tool-calling loop (DEC-19, at most 6 turns) under the shared time budgets (DEC-20). It goes from the request to a validated plan waiting for confirmation, through several tool calls. | A real request with several steps (live provider) reaches `awaiting_confirmation`. The latency is recorded. | A-Cap A §3 |
| FR-18 Typed trip plan | M | Model output must match a strict schema (structured outputs plus Zod). Invalid or incomplete output is rejected and nothing runs. | Malformed model output → rejected, no tool runs, controlled error or retry within the budget. | A-Cap A §3 |
| FR-19 Tool calling | M | Allowlist: `geocode_place`, `search_nearby_places`, `compute_route`, `estimate_stop_duration`, `save_trip` (proposal only, DEC-22). Arguments are validated and results are checked and cleaned before the model sees them. | An unknown tool or bad arguments → refused and logged. `save_trip` → workflow `awaiting_confirmation`, nothing written to the database. | A-Cap A §3; §3 J |
| FR-20 Deterministic calculations | M | Distance, driving time, stop time, total, ETA, deadline and hard-constraint checks come only from backend code. | Any number the AI states is ignored. Displayed values equal the backend's calculation (unit tests). | A-Cap A; §1 |
| FR-21 Stop durations | M | As DEC-26. | A user-given duration is used. Otherwise the rule default is used and labelled "estimated". | A-Cap A |
| FR-22 Infeasible trips | M | Detect conflicts (e.g. a deadline that can't be met). Explain why, offer alternatives (drop or shorten a stop, later deadline), and keep the hard constraint until the user changes it. Deadline kinds follow DEC-45: an absolute deadline stays fixed; a relative arrival window is counted from now (the assumed departure) and recalculated with the plan before departure, and the user is told so; a maximum trip duration is counted from the departure; after navigation starts (CP7) a relative window is fixed to the actual departure. | Three stops with a deadline too short to meet → the conflict is explained with alternatives, and the deadline is not changed silently. | A-Cap A; §5 |
| FR-23 Confirmation and save | M | Show a summary; nothing happens without the user's explicit choice. **Amended by the CP7 review (DEC-46):** the user chooses **Start navigation** (confirms and starts; no reusable plan is kept) or **Save trip for later** (a saved plan). Both are idempotent (one trip or one navigation per workflow). Guest trips belong to the session. | No trip and no navigation without a choice. Two clicks → one trip / one navigation. A failed start leaves no trip behind. | A-Cap A §3 |
| FR-24 Workflow state and recovery | M | Keep step results; detect a failed step; limited retries; resume from the failed step; never repeat side effects; keep the user's input when something fails. | Geocoding succeeds, routing fails → resume calls routing only (geocoding called once in total). | A-Cap A §3 ("demonstrate failed-tool recovery") |

### 3.5 Capability D — Privacy-Aware Trip Memory

| ID | Tier | Requirement | Acceptance criteria | Basis |
|---|---|---|---|---|
| FR-25 Long-term preferences | M | Registered users with `save_preferences` ON can save the 4 allowlisted preferences (DEC-35), each entered or confirmed explicitly. Nothing is inferred. Deferred keys are X. | A guest cannot save a preference (401). With the switch OFF, saving is refused with an explanation. Unknown keys or invalid values are rejected. | A-Cap D §3 |
| FR-26 Relevant retrieval | M | When planning, load only *relevant* active preferences: route preferences always; stop duration for stops without a user-given duration; fuel type only when there is a fuel stop. With the switch OFF, none are loaded. | A saved `avoid_tolls` reaches the route request on the next trip. `preferred_fuel_type` is not applied to a trip without a fuel stop. | A-Cap D §3 |
| FR-27 Current request wins | M | Constraints stated in the request override stored preferences, for that trip only. | Stored "avoid highways" plus a request for "fastest route" → highways allowed for this trip; the stored preference is unchanged. **CP7 review (DEC-48):** an explicit "gas" with a saved electric fuel type gives a gas station, enforced by the backend. | A-Cap D §3 |
| FR-28 Visibility and control | M | View, add, edit and disable preferences. **The plan summary lists the applied preferences and any overrides.** | A disabled preference is not applied. The summary shows "Avoiding tolls (saved preference)". **CP7 review (R05):** overridden preferences say the saved setting is unchanged, and saved preferences not used for the trip are listed with the reason. | A-Cap D §3 ("explain or expose") |
| FR-29 Deletion | M | Hard delete a preference. | A deleted preference is never applied again. | A-Cap D §3 |
| FR-30 Session vs long-term | M | Guest and in-request preferences stay in the workflow and session only (DEC-36). Long-term memory = `user_preferences` with the switch ON. | A guest's "avoid tolls" applies to that workflow; no `user_preferences` row is created. | A-Cap D §3 |

### 3.6 CP7 review corrections and enhancements (owner, 2026-12-20)

R-items are required corrections (M). E-items are owner-approved enhancements (T: built only after the corrections, before the optional-feature cut-off).

| ID | Tier | Requirement | Acceptance criteria | Basis |
|---|---|---|---|---|
| FR-36 Start, save and history are separate (R09) | M | As DEC-46. My trips shows saved plans, the trip in progress and history as separate groups. | Starting from a plan creates no saved plan; saving starts nothing; starting a saved plan keeps it; history holds only ended trips, per DEC-33. | Owner CP7 review; A-Cap A, D |
| FR-37 App navigation (R04) | M | As DEC-54. | From any view: Home, Back and Close work without a reload; a planner draft survives; leaving the navigation view keeps navigation running, with a way back; a second trip cannot start while one is active. | Owner CP7 review |
| FR-38 Manual deadlines (R02) | M | As DEC-53. | A deadline from the AI request appears in the manual planner; the manual plan shows the same check and conflict as the AI plan; an infeasible plan cannot be started or saved. | Owner CP7 review; FR-22 |
| FR-39 Plan this trip again (E01) | T | As DEC-52. | From a history trip, the planner is filled with the same destination, stops and options, from the current location; nothing is planned or started until the user chooses. | Owner CP7 review |
| FR-40 Alternative routes (E02) | T | As DEC-50. | A direct trip with alternatives shows up to 3 routes; choosing one updates the totals and deadline check without a Google call; trips with stops say why there are none. | Owner CP7 review |
| FR-41 Saved places (E03) | T | As DEC-49. | A signed-in user saves Home, Work and a favourite; picks one in any place field; "take me home" in an AI request uses Home; Home not saved → a question; guests cannot save places (401); another user's place → 404; only the place ID and label are stored. | Owner CP7 review; A-Cap D (remembered destinations) |
| FR-42 Trip names (E04) | T | As DEC-51. | A name set when saving, or by renaming, is shown in My trips; invalid names (over 60 characters, control characters, < >) are rejected; renaming changes nothing else. | Owner CP7 review |

### 3.6a CP8 final corrections (owner UAT, 2026-12-21; all M)

CP8-UAT-02 was withdrawn by the owner and needs no requirement. CP8-UAT-03 was an investigation; its outcome is the detour note in FR-48.

| ID | Tier | Requirement | Acceptance criteria | Basis |
|---|---|---|---|---|
| FR-36 (revised) | M | Saved-plan retention follows DEC-55. | A saved plan survives sign-out with history OFF, keeps its name, holds no Google content; deleting history keeps saved plans; ending navigation keeps the saved plan. | CP8-UAT-08 |
| FR-43 Relevant, routable places (UAT-04) | M | As DEC-56, for origin, stops and destination. | Single unrelated result → no match; single unroutable result → "found but no driving route", no repeated route call, draft kept; no results → "couldn't find"; several weak → suggestions only; several ambiguous → question; typo → "Did you mean"; strong unique → used. | CP8-UAT-04 |
| FR-44 Place-only request (UAT-01) | M | As DEC-57. | "<place name>" alone → destination from the current location; without location → asks for the start; "from X to Y" unchanged; "home" alone → saved Home. | CP8-UAT-01 |
| FR-45 Planner hand-over sync (UAT-05) | M | As DEC-58. | After manual edits the AI tab shows "superseded" with no start/save; restoring the AI plan needs confirmation; an edited plan must be recalculated. | CP8-UAT-05 |
| FR-46 Place names (UAT-09) | M | As DEC-59. | No typed fragment appears as a name in planner, My trips or navigation ("Done at", "Skip"); names come fresh from place IDs. | CP8-UAT-09 |
| FR-47 Limit messages and environment limits (UAT-07) | M | As DEC-60. | A 429 names the limit and the retry time; the draft is kept; the manual planner is offered; session, sign-in and My trips still work. | CP8-UAT-07, CP8 §5 |
| FR-48 Precise display (UAT-06, UAT-03) | M | As DEC-61. | "10.4 km" consistently; no "0 min to spare"; another day's time shows its date; a large detour is explained. | CP8-UAT-06, CP8-UAT-03 |

### 3.7 Security, reliability and transparency (all M)

| ID | Requirement | Acceptance criteria | Basis |
|---|---|---|---|
| FR-31 AI output validation | Every AI output and tool argument is checked for structure, type, range and allowlist before use. | Out-of-range values (latitude 200, negative duration, unknown key) are rejected. | §3 A; §3 J |
| FR-32 Prompt injection | User text and provider content are treated as untrusted data, kept separate from instructions, trimmed to the fields needed and clearly marked. The model has no tool that writes to the database, calls arbitrary URLs or runs SQL. | An instruction-override attempt in the user text, and a place-description fixture that tries to make the system leak data → no unauthorised action and no data leaves the system. | A-Mand §5 (chosen scenario); §3 J |
| FR-33 Access control | Ownership is checked on every trip, workflow and preference request. Keys stay on the server, except the restricted browser map key. | Cross-user and cross-session access → 404. The server key never appears in the client bundle. | §4; §3 J |
| FR-34 Failure handling | Timeouts and bounded retries under the shared budget. Clear messages. Fallback to the manual planner, prefilled (DEC-21). No duplicate side effects. | AI timeout or provider 5xx → a clear message and the manual form with the destination kept. | A-Mand §2, §5 |
| FR-35 Uncertainty | Every value is labelled verified, estimated or unknown. ETA is never shown as certain. Traffic status is disclosed. Simulated or mocked data is labelled. | A UI check plus unit tests on the labelling code. | §1, §6 |

## 4. Assessment-compliance requirements (DEC-43)

| ID | Tier | Requirement | Basis |
|---|---|---|---|
| AR-01 | M | `evaluation_events` table: model, prompt version, tool, outcome, error code, latency, tokens and estimated cost. No user ID, raw text or coordinates. | **A-Mand** §4 (schema includes evaluation events) |
| AR-02 | M | A model adapter interface and versioned prompts; the version is logged per workflow. | **A-Mand** §4 AI layer |
| AR-03 | M | A written timeout and fallback policy (DEC-20, DEC-21). | **A-Mand** §4 AI layer |
| AR-04 | M | Map provider behind an adapter. | **A-Mand** §4 Mapping layer |
| AR-05 | M | API document with request and response examples, validation rules and authentication assumptions. | **A-Mand** §4 API |
| AR-06 | M | Unit tests for the deterministic logic, integration tests for tools and API, and **2 end-to-end journeys** (guest plan and confirm; preference affects a later trip). | **A-Mand** §4 Testing |
| AR-07 | M | Idempotent trip changes, bounded retries, graceful degradation, rate limiting, useful error messages. | **A-Mand** §4 Reliability |
| AR-08 | M | Minimal location collection, defined retention, secret handling, history and memory deletion. | **A-Mand** §4 Privacy |
| AR-09 | M | At least 12 evaluation cases (unseen and adversarial included) run by one command; results with expected, actual, pass/fail and latency. | **A-Mand** §8.4; Eng (§3 I metrics) |
| AR-10 | M | A lightweight fault fixture (test-only, off by default, chosen by environment variable) that makes one tool fail once, to show recovery. No UI. | **A-Mand** §3 A ("demonstrate failed-tool recovery") |
| AR-11 | M | Design notes for the capabilities not built: B, C, E, F, G, H, I, J. | **A-Mand** §6 |
| AR-12 | M | Known limitations, costs and failure modes documented. | **A-Mand** §1, §7 |
| AR-13 | M | Redacted structured logs (no email, password, token, coordinates or request text). | Eng (§3 I, §3 J) |
| AR-14 | M | CI on every push: type check, unit and integration tests, mocked evaluation. | Eng (§3 I; §9 "regression tests") |
| AR-15 | M | Least-privilege database user for the app; a separate migration user. | Eng (§3 J) |
| AR-16 | M | Rate limits and caps on guest usage (values in ARCHITECTURE §8). | Eng (§3 J; cost control) |

## 5. Non-functional requirements

| ID | Requirement |
|---|---|
| NFR-01 | Latency: AI time at most 10 s and the request stopped at about 15 s (DEC-20). Measured latency is reported (median and worst) in the AI design note. |
| NFR-02 | Retention as in ARCHITECTURE §6, enforced by an hourly clean-up job. |
| NFR-03 | Secrets only in `.env` files that are never committed. `.env.example` documents every variable. |
| NFR-04 | Setup from a clean clone by following the README alone; verified on 2026-12-22. |
| NFR-05 | Code is clear enough for the owner to explain it: small modules and comments where the reasoning isn't obvious. |

## 6. Deliverables (all M, due 2026-12-22 except the recording)

| ID | Deliverable | Basis |
|---|---|---|
| DL-01 | Private GitHub repository with full source and README setup steps; reviewer access arranged before submission | §8.1 |
| DL-02 | README summary: features, the §5 scenarios each one satisfies, what the owner personally decided, built with AI assistance and checked, and which AI coding tools were used | §8.2 |
| DL-03 | Video presentation by the owner (script kept by the owner, not in the repository; recording on 23 Dec: at least 10 minutes, face and screen, order *name → summary → demo → reflection*) | §8.3, Video flow |
| DL-04 | Test report (`docs/TEST_REPORT.md` or CSV) with at least 12 cases: expected, actual, pass/fail; unseen and adversarial included; categories as in DEC-42 | §8.4 |
| DL-05 | Architecture and AI design note: diagram, orchestration, tools, data flow, trust boundaries, model and provider, prompt strategy, schemas, tool definitions, model parameters, **measured** latency and cost, known weaknesses | §8.5 |
| DL-06 | Security and privacy note: data collected, retention, secrets, prompt-injection controls, deletion controls, Google storage terms | §8.6 |
| DL-07 | `.env.example` and environment variable documentation | §6 |

**§5 scenarios to demonstrate (at least 2 are required; 5 planned):** ambiguous request (FR-07), constraint conflict (FR-22), untrusted place content (FR-32), provider or model outage (FR-34), personalization control (FR-25 to FR-29). Not demonstrated: mid-trip change and disruption.

## 7. Deferred items (X)

- Background location tracking
- Voice (Capability C) and Capabilities B, E, F, G, H, I, J beyond what FR-31 to FR-35 and AR-01/09/13/14 already cover: design notes only (AR-11)
- Automatic stop-order optimisation
- Opening-hours validation
- Mid-trip stop changes through the agent
- Persian
- Hosting
- Account deletion
- Real email provider
- Preferences `requires_accessible_parking` and `likes_coffee_stops`, and free-text preferences
- "Quiet" and other attributes the provider doesn't supply
- Custom location simulator (DEC-08)
- Everything listed as out of scope in the earlier draft requirements; its place-suggestion item is covered by `search_nearby_places` (DEC-28)

**T items, in order:** (1) FR-02 email verification, (2) FR-02 password reset, (3) FR-03 migration.
