# HariNav — Traceability (requirement → implementation → evidence → status)

Status values: **Verified** (automated tests and, where it matters, live checks passed);
**Verified (mocked)** (our logic proven with fake providers or a mocked API; no live proof);
**Owner check** (built and tested; the owner's manual check is still pending); **Deferred**;
**Design only**. Test files are under `server/test/` (unit, integration), `e2e/` (browser) and
`server/eval/` (live AI evaluation). Case IDs (TC-nn) are in TEST_REPORT "Assessment test cases".

## Assessment baseline and engineering controls

| Assessment area | Requirement IDs | Implementation | Evidence | Status |
|---|---|---|---|---|
| Location permission and fallback | FR-04 | `client/src/features/location`, `ManualPlanner` | `e2e/guest-manual-plan` (denied), TC-02 | Verified |
| Natural language → typed plan | FR-05, FR-06, FR-18 | `server/src/agent/schemas.ts`, `orchestrator.ts` | `agentOrchestrator`, eval, TC-03 | Verified |
| Ambiguity | FR-07, DEC-47 | `agent/placeMatch.ts`, `checkPlaces` | `placeMatch`, `destinationChecks`, eval `r01_*`, `e2e/ai-plan`, TC-04 | Verified |
| Geocoding and place search via provider adapter | FR-08, AR-04 | `integrations/maps/googleMapsProvider.ts` | `googleMapsProvider`, live `maps.live`, TC-05 | Verified |
| Route, ETA, multi-stop, map | FR-09–FR-11 | `domain/tripTotals.ts`, `planning/manualPlanning.ts`, `TripMap` | `tripTotals`, `planning`, TC-01, TC-03 | Verified |
| Live location, ETA refresh, off-route, reroute | FR-12, FR-16, DEC-30 | `modules/navigation`, `NavigationPanel` | `navigation` unit (22) + integration (17), `e2e/navigation`, TC-13, TC-14 | Verified (positions from browser overrides; no real drive) |
| Trip lifecycle, one active trip | FR-13 | `tripRepository.transitionTrip`, DB index | `accounts`, `tripPlans` | Verified |
| History, deletion | FR-14, FR-15, DEC-33, DEC-44 | `tripRepository`, migration 002 | `accounts`, `schema`, TC-17 | Verified |
| Schema incl. evaluation events | AR-01, §4 | `server/src/db/migrations` | `schema` (13) | Verified |
| API documentation | AR-05 | `docs/API.md` | — | Done |
| AI layer: adapter, prompt versions, validation, timeout/fallback | AR-02, AR-03, FR-17–FR-21, FR-24 | `agent/modelAdapter.ts`, `prompts/tripPlanner.v6.ts`, `budget.ts` | `agentOrchestrator` (51), `agentParts`, `agentPlanning` (26), TC-09 | Verified |
| Reliability: idempotency, retries, degradation, rate limits | AR-07, FR-23, FR-34 | `confirmTrip`, `/trips/navigate`, `usageGuard`, rate limits | `tripPlans`, `usageGuard`, `agentPlanning` daily limits | Verified |
| Privacy: minimal location, retention, secrets, deletion | AR-08, DEC-38 | SECURITY_PRIVACY, `jobs/cleanup.ts` | `accounts` clean-up, log scans | Verified |
| Testing: unit, integration, end-to-end | AR-06, AR-14 | `server/test`, `e2e`, CI | 404 server tests; browser suites; CI green | Verified |
| Guest access, accounts, migration | FR-01–FR-03 | `modules/auth`, `modules/sessions` | `accounts` (23), `e2e/accounts` | Verified (email verification and password reset deferred, DEC-17) |

## Capability A — agentic orchestrator

| Requirement | Implementation | Evidence | Status |
|---|---|---|---|
| FR-17 bounded loop, shared budget | `orchestrator.ts`, `budget.ts` | `agentOrchestrator` budget tests; live latency in MODEL_SELECTION | Verified |
| FR-19 allowlisted tools, validated arguments | `tools.ts`, `schemas.ts` | `agentOrchestrator` | Verified |
| FR-20 deterministic numbers | `domain/*` | `domainTime`, `domainFeasibilityGeo`, `tripTotals` | Verified |
| FR-22 infeasible trips, DEC-45 | `domain/feasibility.ts`, `adjustPlan` | `agentPlanning` deadline rules; eval `assessment_conflict` 2/2; TC-07 | Verified |
| FR-24 recovery, AR-10 fault fixture | `FAULT_INJECT`, step cache | `agentPlanning` recovery; TC-09 | Verified (mocked) |
| FR-32 prompt injection | marked untrusted blocks, escaping | `agentOrchestrator` FR-32 (4); eval `injection` 3/3; TC-08 | Verified |
| DEC-48 explicit words win | `agent/fuelWords.ts` | `fuelWords`, `destinationChecks`; eval 3/3; TC-11 | Verified |

## Capability D — privacy-aware memory

| Requirement | Implementation | Evidence | Status |
|---|---|---|---|
| FR-25 preferences, explicit only, switch OFF by default | `modules/preferences` | `preferences` (12), `e2e/preferences` | Verified |
| FR-26 relevant retrieval, FR-27 request wins | `agent/preferenceResolver.ts` | `preferenceResolver` (11); eval `saved_fuel_electric`; TC-10 | Verified |
| FR-28 visibility (applied / overridden / unused) | `AiPlanner.describeApplied` | `preferenceResolver`, `planner-state` | Verified |
| FR-29 deletion, FR-30 session vs long-term | `preferenceRepository` | `preferences` | Verified |
| FR-41 saved places (remembered destinations), DEC-49 | `modules/places`, `agent/savedPlaceAliases.ts`, `SavedPlacesPanel` | `savedPlaces` unit (8) + integration (5), `cp7-review` E03, TC-18 | Verified (mocked browser); owner check |

## CP7 review (R01–R11, E01–E04)

| Item | Requirement | Evidence | Status |
|---|---|---|---|
| R01 mall ambiguity | FR-07, DEC-47 | TC-04 | Verified |
| R02 manual deadlines | FR-38, DEC-53 | `deadlineText`, `agentPlanning` hand-over, `cp7-review` R02 | Verified (mocked browser); owner check |
| R03 free-text stops, explicit fuel | DEC-48 | TC-11, TC-12 | Verified |
| R04 app navigation | FR-37, DEC-54 | `cp7-review` R04, `navigation` mocked, TC-20 | Verified (mocked browser); owner check |
| R05 preference reporting | FR-28 | `preferenceResolver`, `planner-state` | Verified |
| R06 same-name stops | — | `stopOrder` | Verified |
| R07 ranking | — | UAT-001 / CP4-04 | No change needed |
| R08 dependency ordering | FR-24 | `agentOrchestrator` "no guessed references" | Verified |
| R09 start / save / history | FR-36, DEC-46 | `tripPlans` (14), TC-15 | Verified; owner check |
| R10 typo request completes | FR-17 | `destinationChecks` R10; eval 3/3; TC-06 | Verified |
| R11 no substitution | FR-08, DEC-47 | `placeMatch`, `destinationChecks` R11; eval 4/4; TC-05 | Verified |
| E01 plan again | FR-39, DEC-52 | `tripPlans`, `cp7-review` E01 | Verified (mocked browser); owner check |
| E02 alternative routes | FR-40, DEC-50 | `routeOptions` (6), `googleMapsProvider`, `cp7-review` E02, TC-19; live API check 2026-12-21: 3 routes returned for a direct trip | Verified; choosing a route in the live browser is an owner check |
| E03 saved places | FR-41, DEC-49 | TC-18 | Verified (mocked browser); owner check |
| E04 trip names | FR-42, DEC-51 | `tripPlans`, `cp7-review` E04 | Verified (mocked browser); owner check |

## Deliverables

| Deliverable | Where | Status |
|---|---|---|
| DL-01 repository with setup steps | README | Done; clean-install check in the CP8 report |
| DL-02 summary: features, scenarios, contribution, AI tools | README "Features", "Assessment scenarios", "Personal contribution" | Draft; owner to review the contribution wording |
| DL-03 video | Owner's presentation (script kept by the owner, not in the repository) | Recording by the owner on 23 Dec |
| DL-04 test cases | TEST_REPORT "Assessment test cases" (20) | Done |
| DL-05 architecture and AI design note | ARCHITECTURE.md (diagram §2, agent §4, as built §7.1), MODEL_SELECTION.md (model, parameters, latency, cost) | Done |
| DL-06 security and privacy note | SECURITY_PRIVACY.md | Done |
| DL-07 environment variables | `.env.example` files, README | Done |
| AR-11 design notes for B, C, E–J | REMAINING_CAPABILITIES.md | Done |

## CP8 final corrections (owner UAT, 2026-12-21)

| Item | Requirement | Implementation | Evidence | Status |
|---|---|---|---|---|
| CP8-UAT-01 place-only request | FR-44, DEC-57 | `agent/requestShape.ts`, `prompts/tripPlanner.v6.ts`, orchestrator `place_is_destination` | `destinationValidation`; eval `uat01_place_only` 2/2 | Verified; owner check |
| CP8-UAT-02 | — | Withdrawn by the owner | — | Withdrawn |
| CP8-UAT-03 durations | FR-48, DEC-61 | Investigation; detour note in `agent/finalise.ts` | Live Google reproduction (TEST_REPORT); `destinationValidation` | Investigated |
| CP8-UAT-04 relevance/routability | FR-43, DEC-56 | `agent/placeMatch.ts` (`exactMatch`, `relatedTo`), orchestrator `routeFailure`, `failedRoutes`, `unroutable` | `destinationValidation` (7 cases), `placeMatch`; eval `uat04_zorvex_unroutable` 2/2 | Verified; owner check |
| CP8-UAT-05 planner sync | FR-45, DEC-58 | `client/src/features/planning/plannerStore.tsx` (`aiSuperseded`, `needsReplan`), `AiPlanner.tsx` | browser `planner-state` (mocked) | Verified (mocked); owner check |
| CP8-UAT-06 display | FR-48, DEC-61 | `client/src/lib/format.ts` | browser `planner-state` (mocked) | Verified (mocked); owner check |
| CP8-UAT-07 limits | FR-47, DEC-60 | `middleware/rateLimits.ts`, `config/env.ts`, `AiPlanner.tsx` | `agentPlanning` (3), `usageGuard`; browser mocked 429 | Verified; owner check |
| CP8-UAT-08 saved-plan retention | FR-36 (revised), DEC-55 | `tripRepository.confirmTrip`, `deleteAllTrips`, `guestMigration`, migration 008 | `accounts` UAT-08, `tripPlans`, `planning` | Verified; owner check |
| CP8-UAT-09 names | FR-46, DEC-59 | `modules/places/freshNames.ts`, `MapsProvider.placeName`, `labelSource`, `NavigationPanel.tsx` | `tripPlans`, `planning`; browser `navigation` | Verified; owner check |
| §4B saved places, memory OFF | DEC-49 | `agent/savedPlaceAliases.ts` | unit `savedPlaces` (17) | Verified |

## Not built (deferred, REQUIREMENTS §7)

Mid-trip changes through the agent (assessment scenario "mid-trip change": not demonstrated),
disruption simulation (design in REMAINING_CAPABILITIES F), background tracking, voice, email
verification and password reset, account deletion, stop-order optimisation, opening-hours
validation.
