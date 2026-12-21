# HariNav — Design notes for the capabilities not selected (AR-11)

HariNav implements **Capability A** (agentic trip-planning orchestrator) and **Capability D**
(privacy-aware trip memory). This note covers the others. For each: what HariNav already does
that touches it, and a design for the rest that fits the current architecture (ARCHITECTURE.md).
I and J are largely implemented because the whole application depends on them.

Common rules for every design below: the model proposes and the backend decides; numbers come
from deterministic code; anything from a user, a provider, an image or a document is untrusted
data; consequential changes need the user's confirmation; simulated data is labelled.

## B. Constraint solving and route optimisation

**Already in HariNav.** Hard constraints: arrival deadline (three kinds, DEC-45), stop order
(the user's, DEC-24), avoid tolls/highways, at most 5 stops. Feasibility is computed by the
backend, conflicts are explained with alternatives (skip or shorten a stop, later deadline) and
the deadline is never changed silently (FR-22). Fuel/charging type from the request or a saved
preference (DEC-48). Stops along the route are re-ranked by detour; a stop order that doubles
back is repaired from the same results. Alternative routes for direct trips (DEC-50).

**Design for the rest.**
- A typed constraint model: each constraint is `must` or `prefer` with a weight (`maxDetourMin`,
  `budget`, `accessibleParking`, `openUntil`, `visitMinutes`). The model only extracts them; Zod
  validates them.
- Candidate generation, not LLM reasoning: for each stop, take up to N candidates along the route;
  for small N (≤ 5 stops × 3 candidates) enumerate orders and candidates, compute legs with one
  Routes matrix call, and score in code: `must` violated → discarded; otherwise a weighted sum of
  time, detour, stop count and estimated fuel/energy.
- Explanation: the backend returns the winning plan, the runner-up, and which constraint decided
  it ("fastest by 4 min; the cheaper option adds a 2 km detour"). If no plan satisfies all `must`
  constraints, report the smallest set to relax.
- Opening hours are informational today (DEC-28); in B they become a `must` with Google's
  current-opening-hours field, labelled as provider data that may be wrong.

## C. Real-time conversational voice agent

**Already in HariNav.** A typed, touch-based planner and navigation panel (the safe alternative
required by C), clarification turns with workflow state, and confirmation before material
changes.

**Design.**
- Pipeline: browser microphone → streaming speech-to-text (e.g. OpenAI Realtime or Whisper) with
  voice-activity turn detection → the same orchestrator → text-to-speech. Barge-in: playback stops
  when the user starts talking; the partial turn is dropped.
- Mid-trip edits (for example, adding a pharmacy stop after the fuel stop without moving the arrival time) map to a new
  allowlisted tool `propose_trip_change` that returns a *proposal*; the backend recomputes ETA and
  feasibility and the user confirms by voice ("yes") **and** a large on-screen button.
- Safety: while the trip is active and the device is moving, voice is push-to-talk with short
  answers, no lists to read, and no text input; low-confidence transcripts are read back for
  confirmation. Noisy input: ask again rather than guess.

## E. Predictive ETA with uncertainty

**Already in HariNav.** A deterministic ETA from the route's driving time for the remaining share
plus stop time, refreshed every update; traffic-aware routing disclosed; every time labelled as an
estimate; deadline status on time / at risk / late (navigation).

**Design.**
- Output an ETA range (P10–P90) and a confidence label, from: provider traffic duration vs static
  duration (congestion ratio), time of day, remaining stop count (stop durations vary), and the
  trip's own progress (observed speed vs planned on the completed share).
- Model: a transparent prototype (e.g. quantile regression or simple multiplicative bands) trained
  on a **reproducible simulated dataset**, clearly labelled as such in the UI and docs; no claim of
  production accuracy.
- Show the main driver ("traffic on the next 3 km", "two stops ahead") and update when a reroute or
  a stop changes the inputs.

## F. Proactive disruption intelligence

**Already in HariNav.** Off-route detection and automatic rerouting that keeps the remaining stops
(DEC-30); deadline risk shown during navigation.

**Design.**
- A disruption source interface with two implementations: verified provider data (e.g. a traffic
  or weather alert API) and a **simulated** source for demos, labelled "simulated" in every UI
  string and log.
- On a disruption that intersects the remaining route, the backend computes alternatives (Routes),
  compares ETA and deadline impact, and *recommends* a reroute with the evidence and its source;
  the user accepts or keeps the current route.
- Rate-limited per trip, like rerouting, to control cost.

## G. Multimodal scene understanding

**Design.**
- Upload of a photo (parking sign, road notice, entrance) to the backend; a vision model extracts a
  typed result (`{kind: "parking_rule", text, timeWindow, confidence}`) validated by Zod.
- The result is advisory: always shown with "from your photo, please check", never used to override
  map data or road rules, and confirmed by the user before it changes a plan (e.g. a stop's
  duration because parking is limited to 30 minutes).
- Privacy: images are processed and discarded; EXIF location is stripped before the model call.

## H. Retrieval-augmented local knowledge

**Already in HariNav.** The pattern for untrusted text in prompts: user text and saved-place labels
go inside marked `untrusted_…` blocks, never as instructions (SECURITY_PRIVACY §6).

**Design.**
- A small curated corpus (accessibility notes, destination instructions, charging notes) with
  source, date and owner per passage, stored in PostgreSQL with full-text search (pgvector only if
  needed).
- A `lookup_local_info` tool returns passages with IDs; the UI cites the source and date; passages
  older than a freshness limit are flagged; with no relevant passage the assistant says it does not
  know.
- Retrieved text is untrusted data: wrapped and escaped like user text, never able to call tools.

## I. Self-checking AI, evaluation and observability — largely implemented

- **Evaluation:** `server/eval/compareModels.ts` runs real model scenarios with fixture maps
  (ambiguity, multi-stop order, deadlines and trip-length limits, injection, no exact match, saved
  preferences, typos, free-text stops); results in MODEL_SELECTION.md. The integration suite covers
  malformed model output, invalid tool arguments, timeouts and budget exhaustion, provider outage
  with resume, location denial and route changes (reroute). Test cases with expected and actual
  results: TEST_REPORT "Assessment test cases".
- **Metrics:** `evaluation_events` records model, prompt version, tool, success, error code,
  latency, tokens and estimated cost, with no user ID, text or coordinates (AR-01).
- **Logs:** structured and redacted (AR-13); scans of the dev log found no coordinates, request
  text, keys or emails.
- **Regression on every change:** CI runs type checks and all unit and integration tests,
  including scripted versions of every failure the owner found (AR-14).
- **Not built:** a dashboard; task-success and clarification-quality rates are computed by the
  evaluation script and reported in the docs, not tracked continuously.

## J. AI security and prompt-injection resistance — implemented

See SECURITY_PRIVACY.md. In short: user text, provider results and saved labels are untrusted and
marked; the model has five allowlisted tools, none of which writes to the database, runs SQL or
fetches URLs; every argument is validated; `save_trip` only proposes; ownership checks on every
request (404 otherwise); session cookies; rate limits and daily cost caps; secrets only on the
server; restricted Google keys; a least-privilege database role. Injection attempts are part of
the evaluation (TC-08) and of the tests (a provider's place name that tries to close the data block and issue instructions is escaped; a model tricked into saving still cannot skip confirmation).
