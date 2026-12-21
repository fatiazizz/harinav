# HariNav — Decision Register

**Status:** Approved by the project owner on 2026-12-20.
**Purpose:** The single list of approved project decisions. Each decision has an ID that other documents refer to.
**Changing a decision:** Only the project owner can change one. Add a new entry that supersedes the old one, and never edit history silently.

## Document precedence

If documents conflict, the higher one wins:

1. **Original Hariat assessment** (confidential PDF, not in the repository). It is authoritative for *mandatory assessment compliance*. If an approved decision conflicts with a mandatory assessment requirement, stop and raise it with the owner.
2. **`docs/DECISIONS.md`**, this file.
3. **`docs/REQUIREMENTS_v1.1.md`**, the implementation specification.
4. **`docs/ARCHITECTURE.md`**, the technical design.
5. **`docs/IMPLEMENTATION_PLAN.md`**, the schedule and scope tiers.
6. **`PROJECT_REQUIREMENTS.md`** (Persian, v1.0). A historical reference only, used where nothing above covers a topic. Its out-of-scope IDs are renamed `LEGACY-FR-*`.

---

## A. Scope, schedule and process

| ID | Decision |
|---|---|
| DEC-01 | **The project is complete by the end of 2026-12-22.** That includes code, tests, documentation, setup instructions, demo scenarios and the video script. 2026-12-23 is reserved for the owner's rehearsal, recording and submission. No project work is scheduled on that day. |
| DEC-02 | Priority order: (1) core product, (2) Capability A, (3) Capability D, (4) essential security, privacy and reliability, (5) testing and evaluation, (6) documentation and deliverables, (7) optional enhancements. A smaller, reliable, complete system beats a larger, incomplete one. |
| DEC-03 | Capabilities: **A — Agentic Trip Planning Orchestrator** and **D — Privacy-Aware Trip Memory**. The other capabilities (B, C, E–J) are covered by design notes only. |
| DEC-04 | Local execution is enough; the assessment (§8) needs no hosting. The repository must contain complete setup instructions. |
| DEC-05 | Old out-of-scope IDs in v1.0 that clash with current IDs are renamed `LEGACY-FR-*`. Only FR-01 to FR-35 and the AR/NFR IDs in REQUIREMENTS_v1.1 are live requirements. |
| DEC-06 | Eight checkpoints. **The owner reviews and approves at CP1, CP4, CP7 and CP8**; at CP2, CP3, CP5 and CP6 the full report is written, the work committed, and work continues unless there is a blocker, a failed critical test, a security concern or a material deviation. Each report covers: what was built, the key decisions in plain language, run and test commands, *actual* test results, errors and limitations, what the owner should verify, and the files worth reading. |
| DEC-07 | Tests are reported as passed only when they actually ran and passed. Mocked tests are not presented as proof that the real OpenAI or Google integration works. |
| DEC-08 | No custom GPS or driving simulator, and no simulation UI. Location testing uses Chrome DevTools geolocation overrides, lightweight test fixtures (labelled as test data) or a real recorded drive. |

## B. Technology and environment

| ID | Decision |
|---|---|
| DEC-09 | TypeScript for the frontend (React with Vite) and the backend (Node.js with Express). PostgreSQL. OpenAI API. Google Maps Platform. REST. |
| DEC-10 | Node.js 24 LTS through fnm, pinned to this project (`.node-version`). Activated per terminal or command (`eval "$(fnm env)" && fnm use`). **Shell and personal configuration files, global git config, system PATH and macOS settings are never modified;** if a change is needed, the owner gets the exact instructions and makes it. No `sudo` without approval. |
| DEC-11 | PostgreSQL 17 through Homebrew. No Docker. Mailpit is installed only if email-based authentication is reached. |
| DEC-12 | Installing HariNav's development tools (fnm, Node 24, PostgreSQL 17, GitHub CLI; Mailpit only if email auth is built) and npm dependencies is authorised; each install is briefly explained first. Nothing outside HariNav is changed. |
| DEC-13 | GitHub repository managed by Claude, with full authority for HariNav git and GitHub operations; **public visibility is authorised** (no further approval needed). A commit at each meaningful checkpoint, with clear messages and an AI co-author line. Never in the repository, remote URL, docs or logs: the assessment PDF, Word documents, `PROJECT_REQUIREMENTS.md` (contains assessment-derived content), verbatim assessment text, `.env` files, credentials, database dumps. Before the first public push, staged files, tracked files and history are checked for secrets and confidential material. Reviewers must have access before submission. |
| DEC-14 | Approved technical defaults are in ARCHITECTURE.md. Ordinary technical choices use simple defaults without asking. Avoid unnecessary frameworks, dependencies, abstractions and custom tooling. |

## C. Users, sessions and authentication

| ID | Decision |
|---|---|
| DEC-15 | Guest sessions expire after **24 hours of inactivity**, and after **7 days** at most regardless of activity. |
| DEC-16 | Registered sessions last **7 days, renewed by activity**. Logout revokes the session immediately. A password reset, if built, revokes all of the user's sessions. |
| DEC-17 | **Authentication Option B.** Must-have: register, login, logout, Argon2id password hashing, hashed session tokens. If time permits: email verification (Mailpit) and password reset. **Without email verification, accounts are active immediately after registration**; this is a documented limitation and FR-02 is amended to match. |
| DEC-18 | **Guest-to-account migration** is the lowest priority. If built: offered on register or login in the same browser that still holds the guest session; selected trips only, with explicit consent; guest preferences are never migrated; ownership is reassigned in one transaction (no copies); if both sides have an active trip, the user chooses which one stays active. If it isn't built, it is documented as a limitation. |

## D. Trip planning and the agent

| ID | Decision |
|---|---|
| DEC-19 | **A bounded tool-calling loop.** At most **6 agent turns**. Only allowlisted tools. Every tool call and argument is validated. Route data, stop durations, ETA and feasibility come only from deterministic backend code. Workflow state is kept and failed steps can be resumed. Nothing is saved without explicit user confirmation. |
| DEC-20 | **Shared time budgets per planning request:** the cumulative AI model time is at most **10 seconds**, and the whole request is stopped at about **15 seconds**. Every model call, provider call and retry gets only the *remaining* budget. When the budget runs out, automatic calls stop, valid information and workflow state are kept, the reason is explained, and the user is offered a retry or a prefilled manual planner. Progress is shown. Real latency is measured and reported. A clarification answer from the user starts a new request with a fresh budget. |
| DEC-21 | **Fallback:** when the AI or a provider fails, the user gets a manual planning form (origin, destination and stops with place autocomplete), prefilled with everything valid collected so far. |
| DEC-22 | The `save_trip` tool can only *propose* a save. A trip is created only by the user's explicit confirmation, after backend permission checks. "Waiting for confirmation" is a status of the workflow, never of a trip. |
| DEC-23 | Workflow statuses: `pending`, `processing`, `awaiting_clarification`, `awaiting_confirmation`, `completed`, `failed`, `cancelled`. Step statuses: `pending`, `in_progress`, `completed`, `failed`. |
| DEC-24 | Driving only. At most **5 intermediate stops**, not counting origin and destination. The order the AI extracts is kept, and the user can reorder stops before confirming. No automatic route optimisation. |
| DEC-25 | Departure time is now, unless the user gives one. Times are read in the user's local time zone. Relative deadlines ("in 20 minutes") are supported. |
| DEC-26 | Stop durations come from a backend rules table. A duration the user gives always wins. System durations are always labelled as estimates. |
| DEC-27 | **Traffic-aware** Google routing is used when available. If not, traffic-unaware routing is used and the user is told. Traffic, road conditions, places, distances and times are never invented. |
| DEC-28 | Old FR-33 (place suggestions) is covered by `search_nearby_places`; there is no separate recommendation engine. Opening hours are shown for information when Google provides them, and are never used to validate or reject a route or to promise availability. |
| DEC-29 | English only for the interface and the AI input. Distances in kilometres. |

## E. Live navigation

| ID | Decision |
|---|---|
| DEC-30 | **Must-have:** foreground browser location updates about every **15 seconds** during an active trip; ETA refreshed on every update; **off route** means more than **75 m** from the route line on **3 consecutive valid updates**; automatic rerouting at most **once per minute**, keeping the remaining stops and their order. Any change to the stops needs explicit confirmation. |
| DEC-31 | Background tracking is deferred. It is documented that a web app cannot track location reliably in the background. |

## F. Privacy, memory and data lifecycle

| ID | Decision |
|---|---|
| DEC-32 | **Privacy-preserving defaults:** for new accounts, `save_trip_history` is **OFF** and `save_preferences` is **OFF**. Both are shown during registration with short explanations, and can be changed later. Persistent memory is never switched on silently, including for the demo. |
| DEC-33 | **History off:** a confirmed trip keeps only the minimum data needed for planning and navigation, and is hard deleted with its operational data after completion, cancellation or the end of the session. Live location samples and route lines are never kept as history. If the user turns history off while saved trips exist, the app explains that existing trips are **kept** until the user deletes them, and offers an explicit "delete all history" action. Existing trips are never deleted silently. |
| DEC-34 | **Preferences off:** stored preferences are not used and new ones cannot be saved. Existing preferences are kept until the user deletes them, and the app says so. |
| DEC-35 | Supported preferences: **`avoid_tolls`, `avoid_highways`, `preferred_stop_duration_minutes`, `preferred_fuel_type`**. Values are structured and validated; there is no free text. A preference is saved only when the user explicitly enters or confirms it. Only relevant preferences are applied, and the applied ones are shown. The current request always wins. Deferred: `requires_accessible_parking`, `likes_coffee_stops`, free-text preferences and other personalisation. |
| DEC-36 | Guest preferences stay in the session (the planning workflow) and never become account preferences. |
| DEC-37 | Sensitive personal traits are never inferred or stored. |
| DEC-38 | **Location minimisation:** precise GPS is never sent to the AI model. An origin from GPS is stored in history as the label "Current location" with no coordinates. Live location samples (at most the last 3 per trip) and route lines are deleted when the trip ends or is cancelled. Live data is kept apart from history. |
| DEC-39 | Trips, their stops and their live data are **hard deleted**, and only by their owner. |
| DEC-40 | Google Maps content is stored and cached only within Google's terms (only `place_id` is kept indefinitely). The exact terms are checked in Phase 0 and recorded in the security and privacy note. |

## G. Security, reliability and evaluation

| ID | Decision |
|---|---|
| DEC-41 | Required controls: prompt-injection defences; input and output validation; tool allowlist; ownership checks on every request; secure cookie sessions; rate limits and caps on guest usage; secrets on the server only; restricted browser and server Maps keys; redacted logs; least-privilege database user; timeouts and bounded retries; idempotent trip changes; evaluation and observability without unnecessary personal data; mocked or simulated data clearly labelled. Anything not built is documented, never claimed. |
| DEC-42 | Evaluation: at least **12** cases, including unseen and adversarial ones. Reported separately as unit, integration (mocked providers), live-provider verification, end-to-end and AI evaluation results. Testing happens throughout development. |
| DEC-43 | Assessment-compliance additions (REQUIREMENTS_v1.1 §4) are approved. Each is labelled *Mandatory (assessment)* or *Supporting (engineering)* and built in the simplest reliable way. Optional assessment capabilities are not treated as mandatory. No extra features just to make testing or demos easier. |
| DEC-44 | **Google Maps storage terms (checked 2026-12-20, SECURITY_PRIVACY §2).** Only `place_id` is kept long-term. Google names, addresses, coordinates, route lines, distances and durations are held only operationally (planning workflow, planned/active trip) and deleted when the trip ends or the session expires. History shows the user's own labels. **Status: APPROVED by the owner at CP1 (2026-12-20).** History keeps our own measurements instead of Google estimates: actual trip time, approximate distance travelled (from the user's own location updates, labelled approximate, or *incomplete* when there were gaps), planned stop time. Conditions: Trip History stays; Google estimates are shown only while planned/active and clearly marked as estimates; place IDs only where permitted; user text only per the privacy settings; no GPS samples or route geometry after the trip ends; measurements kept only when the trip itself is kept; raw samples are never kept to compute history distance. Enforced in the database by migration 002 (see REQUIREMENTS_v1.1 FR-14). |
| DEC-45 | **Deadline kinds (owner decision at the CP4 review, 2026-12-20).** (1) An **absolute deadline** ("before 5:30 PM") stays fixed unless the user changes it. (2) A **relative arrival window** ("I need to be there in 30 minutes") is counted from *now*, and *now* is the assumed departure; before departure it may be recalculated whenever the plan is recalculated (for example after skipping or shortening a stop), and the app tells the user it assumes they leave now. (3) A **maximum trip duration** ("the trip should take no more than 30 minutes") is a limit on the trip's length counted from the departure time, not a clock deadline. (4) From CP7, once navigation starts, an accepted relative window is fixed to the **actual departure time**: it does not move with GPS updates or rerouting unless the user changes it. The relative-deadline recalculation seen in the owner's CP4 UAT is expected behaviour, not a defect. Implemented by REQUIREMENTS_v1.1 FR-20 and FR-22. |

## H. CP7 review (owner's consolidated UAT review, 2026-12-20)

The owner's CP7 review instructed these corrections (R01–R11) and approved enhancements (E01–E04). The direction of each entry below is the owner's; the details marked **(confirm at CP8)** are implementation choices made within that direction and are presented for the owner's confirmation at CP8.

| ID | Decision |
|---|---|
| DEC-46 | **Starting, saving and history are three separate things (R09).** (1) **Start navigation** is the user's explicit confirmation of a validated plan; navigation starts at once and nothing is kept as a reusable plan. A trip record exists only so navigation survives a reload and can reroute; if navigation cannot start, the record is removed. When the trip ends, DEC-33 decides whether it is kept. (2) **Save trip for later** keeps a reusable *saved plan* (optional name, DEC-51). Starting a saved plan navigates a fresh copy; the saved plan stays. (3) **History** holds only trips that were navigated and ended, under DEC-33 and DEC-44. `save_trip` still only proposes (DEC-22): it never forces persistence. Retention (**superseded by DEC-55**, owner CP8 decision): a guest's saved plans live in the guest session (DEC-15); a registered user's saved plans are kept until deleted when history is ON, and only until sign-out when history is OFF (as DEC-33); a saved plan never keeps a deadline or the user's GPS position (a plan from "my current location" is saved without its route and recalculated at start); a saved plan's route preview is cleared after 30 days (places and labels stay); an unstarted navigation record is deleted after 24 hours. Supersedes the single "Confirm and save trip" action of FR-23. |
| DEC-47 | **Destination certainty is decided by the backend, not the model (R01, R11).** The number of results is not match quality. A named place is accepted only when the user's own words match it (typos allowed) and no other distinct nearby result matches equally; a generic name ("the mall") always asks; an unknown name ("Zorvex") is never replaced by an unrelated result, which may only be offered as a suggestion; nothing is routed before the check passes. No place names are hard-coded. Two results with the same name within 300 m, or a transit stop named after a place that is also found, are one place; same-name branches further apart are different places. |
| DEC-48 | **Explicit words in the request beat saved preferences, enforced in code (R03, R05).** "Gas/gasoline/petrol/diesel" means a gas station and "charge/charging/EV" a charging station, whatever the saved fuel type; "fuel", "refuel" and "fill up" follow the saved type. A stop type outside the fixed categories is searched by the user's own words (category `other` + keyword; ice cream is not coffee). The plan shows which saved preferences were applied, which were overridden by the request (unchanged in storage) and which were not used, and why. |
| DEC-49 | **Saved places (E03).** Registered users only; guests store none. Only Google's `place_id` (permitted long-term, DEC-40) and the user's own label are stored: never an address or coordinates. Home and Work once each, named favourites (1–40 characters), at most 20. A saved place is used only when the user picks it in a place field or names it in an AI request ("take me home", a favourite's name); it is never used to guess or to personalise automatically. The AI model sees only a reference and the user's label, never an address. A request naming Home or Work that is not saved, or matching two favourites, gets a question before any model call. **Approved by the owner at CP8 (2026-12-21):** saved places work whether or not preference memory is on, because they are explicit user data used only on explicit request; memory OFF still prevents any automatic use of stored preferences (DEC-34 unchanged). Each place can be deleted by the user at any time (account deletion itself is deferred, REQUIREMENTS §7). |
| DEC-50 | **Alternative routes (E02).** Offered only for direct trips: Google returns no alternatives for requests with intermediate stops (Routes API documentation), and HariNav does not reorder or split stops. Up to 3 genuine routes from Google, Google's recommended one first. Choosing one recomputes distance, time, ETA and the deadline check in the backend with no new Google call. At navigation start the chosen route is kept with one pass-through (via) point; reroutes during navigation use Google's default route. Route options are operational data only (DEC-44). |
| DEC-51 | **Trip names (E04).** Optional, 1–60 characters of plain single-line text, set when saving or by renaming; no effect on the route and no external call. The name is the user's own text, kept and deleted with the trip under the same rules. |
| DEC-52 | **Plan this trip again (E01).** From a saved plan or a history trip, the planner is filled with the same places (place IDs and the user's labels), stop types, the user's own stop minutes, route options and name, starting from the user's current location. No coordinates, route or deadline are copied. Nothing is planned until the user chooses; an edited draft is never replaced without asking. |
| DEC-53 | **Manual-planner deadlines (R02).** The manual planner supports the same three deadline kinds with the same meaning as the AI planner (DEC-45), checked by the same backend code in the user's time zone; an infeasible plan cannot be started or saved until the user changes it. A deadline in the AI request travels to the manual planner: from the AI's proposal, or, if the AI stopped earlier, read strictly from the user's words (unclear wording such as "by 5" is left for the user to set). |
| DEC-54 | **App navigation (R04).** A header with Home (HariNav), Plan, My trips, Saved places and Account; Back and Close on every other view. Switching views never loses a planner draft and never ends navigation: live navigation keeps running while another view is open, with a "Return to navigation" banner and header entry. Only one trip can be navigated at a time; the start buttons explain this and link back to the active trip. |

## I. CP8 final corrections (owner's CP8 UAT review, 2026-12-21)

| ID | Decision |
|---|---|
| DEC-55 | **Revised retention of saved plans (owner decision, CP8-UAT-08; supersedes the retention part of DEC-46).** A registered user's saved plan is account data: it is kept across sign-out, whatever the history setting, with its custom name, until the user deletes it. History OFF only prevents keeping *completed trips*. Starting without saving creates no permanent plan. Deleting history never deletes saved plans, and deleting a saved plan never deletes history. Ending navigation of a saved plan leaves the saved plan in place. Turning history OFF deletes nothing that exists. Guests keep the session rules (DEC-15): a guest's saved plan is moved to the account only with migration consent (DEC-16). A saved plan stores only place IDs, the user's labels, stop types and minutes, route options and its name: **no Google names, addresses, coordinates or route** (DB constraint `trips_saved_plan_no_route`). Every reuse fetches fresh names and a fresh route; a deadline is never restored; replanning creates a new draft. The earlier "route preview cleared after 30 days" rule is removed because no route is kept at all (Google Maps Platform Service Specific Terms re-checked 2026-12-21: place IDs may be kept indefinitely; latitude/longitude at most 30 days; names, addresses and route data are not cacheable). |
| DEC-56 | **Relevance and routability of resolved places (CP8-UAT-04; extends DEC-47).** A search result is used only if the user's words exactly name it (all identity words present) and it is not known to be unroutable; a typo-tolerant match is offered as "Did you mean …?". A single unrelated result is treated as no match. A non-exact match more than 200 km from the user's position asks first. When Google returns no driving route to a place, the place is marked unroutable for that workflow, the same route request is never repeated, the user is told plainly that the place was found but cannot be reached by road, related alternatives from the same search are offered, and the collected stops, deadline and options are kept for the correction. The same rules apply to origins, stops and destinations, and are enforced in the backend, not by the model. |
| DEC-57 | **A request that is only a place name is the destination (CP8-UAT-01).** A short request with no trip words (for example just a mall's name) means "take me there": the destination, starting from the current location. If no location is available, the app asks for the start. The backend refuses a plan that makes such a place the origin. An explicit origin ("from X to Y") is unaffected, and the ambiguity rules of DEC-47/56 still apply. Bare "home" or "work" resolves to the saved place. Prompt version `trip-planner@6`. |
| DEC-58 | **One source of truth after a manual hand-over (CP8-UAT-05).** Once the AI plan is moved to the manual planner and edited there, the AI tab shows that it has been superseded and offers "Go to my edited trip" or an explicit "Restore the AI plan" (with confirmation). The superseded AI plan cannot be started or saved. Any edit clears the calculated result, so a route must be recalculated before it can be started or saved. |
| DEC-59 | **Names shown for places (CP8-UAT-09).** The app distinguishes the user's typed text, a saved-place alias, the Google place ID and the Google display name. Typed search fragments are never shown as names; names are fetched fresh from the place ID (Place Details, name and address only) whenever a stored trip or saved plan is shown or reused, and are not stored for saved plans. A saved-place alias is shown next to the place name ("Tim Hortons (Work)"). |
| DEC-60 | **Usage limits per environment (CP8 §5, owner-approved development values).** Production defaults stay conservative. In development only: Google daily caps of Text Search 1000, Autocomplete 2000, Place Details 1000, Routes 1000 and OpenAI 600 requests per UTC day, and higher per-IP/per-session request limits. The persistent daily counters (PostgreSQL, atomic, survive restarts, fail closed), timeouts, retries, cooldowns, auth throttling and the agent step limit are unchanged; nothing is unlimited and no counters are reset. HariNav uses no Geocoding API, so no Geocoding cap exists. A "too many requests" answer names the limit, says whether it is a short-term or daily limit and when to retry, keeps the draft, offers the manual planner, and never blocks account operations. |
| DEC-61 | **Times and distances shown precisely (CP8-UAT-06).** Distances under 100 km show one decimal everywhere. An arrival exactly at the deadline is "right at your deadline, with less than a minute to spare", not "0 min to spare". A time on a different day shows the date. A trip whose stops add a large detour (at least 10 minutes and 50% over going straight there) says so (CP8-UAT-03). |

## Superseded recommendations (for traceability)

| Earlier proposal | Superseded by |
|---|---|
| Privacy switches ON by default | DEC-32 |
| "Plan, then execute" with 1–2 AI calls | DEC-19 |
| A 10-second limit per AI call | DEC-20 (shared budgets) |
| Custom simulated drive for the demo | DEC-08 |
| Docker for PostgreSQL and Mailpit | DEC-11 |
| A line in `~/.zshrc` for Node switching | DEC-10 |
| Private repository; approval needed to go public | DEC-13 |
| Storing Google distance/duration and names in history | DEC-44 (approved at CP1) |
| Feature freeze on the evening of 22 Dec, documents on 23 Dec | DEC-01 |
| One "Confirm and save trip" action that saved every confirmed plan | DEC-46 (CP7 review R09) |
| "Only one result, so use it" (CP4-08 single-match correction) | DEC-47 (CP7 review R11) |
| Saved plans kept only until sign-out when history is OFF; route preview cleared after 30 days | DEC-55 (CP8-UAT-08) |
| One unrelated or unroutable result treated as the match | DEC-56 (CP8-UAT-04) |
