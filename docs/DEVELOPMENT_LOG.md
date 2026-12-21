# HariNav — Development Log

A concise record of how HariNav was built: what the project owner decided, directed and verified,
and what was done with AI assistance. Detailed test evidence is in [TEST_REPORT.md](TEST_REPORT.md);
decisions are in [DECISIONS.md](DECISIONS.md).

## Roles and tools

| Who / tool | Role |
|---|---|
| Project owner | Requirements analysis, scope and acceptance criteria; selection of Capabilities A and D; every product, privacy, retention, security and cost-control decision; Google Cloud and OpenAI project setup (keys entered locally by the owner, never shared); checkpoint reviews; hands-on user acceptance testing (UAT) at CP2, CP4, CP7 and CP8; defect reports and correction priorities. |
| Claude Code (Anthropic) | Primary AI coding assistant: implementation, automated tests, debugging, refactoring, evaluation harness and technical documentation, under the owner's direction. Commits written with it carry a `Co-Authored-By: Claude` line. Web pages it relied on (Google terms, pricing and Routes documentation, OpenAI pricing) were read from official sources and are cited in the documents. |
| ChatGPT (OpenAI) | Used by the owner as a learning and technical-guidance resource for agentic AI, the OpenAI API and Google Maps Platform. |
| OpenAI `gpt-5.4-mini` | Not a development tool: the model used inside HariNav's trip planner ([MODEL_SELECTION.md](MODEL_SELECTION.md)). |

## Timeline

Development ran in eight checkpoints (CP1–CP8). The owner reviewed and approved CP1, CP4, CP7 and
CP8 in person; CP2, CP3, CP5 and CP6 were reported in writing and continued unless a blocker was
found.

| Dates | Stage | Owner | AI-assisted work |
|---|---|---|---|
| 2026-12-18 → 20 | Requirements and design | Wrote the original requirements baseline; selected Capabilities A and D; answered every open question (session lifetimes, authentication scope, privacy defaults OFF, traffic-aware routing, the four preferences, no GPS simulator, AI time budgets, deadline policy); approved the specification. | Reviewed the baseline for gaps and risks; wrote the decision register, English requirements specification and architecture from the owner's decisions. |
| 2026-12-20 | CP1 — foundation | Set up Google Cloud (restricted browser and server keys, budget alerts) and the OpenAI project; approved the foundation and the history-storage change required by Google's terms (DEC-44); required a private repository during development. | Project-local toolchain (Node 24 via fnm, PostgreSQL 17, GitHub CLI); workspace, configuration validation, least-privilege database roles, migrations, guest sessions, redacted logging, CI; Google storage-terms review; secret scans before the first push. |
| 2026-12-20 | CP2 — maps and manual planner | UAT of the manual planner (all core steps passed); found UAT-001 (search relevance); asked for persistent per-service Google caps. | Google Maps adapter (autocomplete, text search, traffic-aware routes with fallback, timeouts, retry, caps); manual planning API and UI; persistent usage caps (migration 004); first browser tests. |
| 2026-12-20 | CP3 — domain logic and agent loop | Approved a small model comparison. | Deterministic time, deadline, feasibility, duration and ETA modules; strict tool schemas; OpenAI adapter; bounded agent loop; fixture maps and evaluation harness; model comparison (chose `gpt-5.4-mini`). |
| 2026-12-20 | CP4 — AI planning | UAT of AI planning (16 scenarios passed); reported planner state lost between tabs and other findings (CP4-01 … CP4-10); approved the deadline model (DEC-45). | End-to-end AI planning with progress, clarification, retry, deadline options, confirmation and manual fallback; fixes for every CP4 finding with regression tests; prompt `@3`. |
| 2026-12-20 | CP5 — accounts and history | — (reported in writing) | Registration, login and logout (Argon2id, hashed tokens); privacy choices (OFF by default); consent-based guest migration; trip deletion; retention clean-up job. |
| 2026-12-20 | CP6 — preference memory (Capability D) | — (reported in writing) | Four typed preferences, saved only with memory ON; deterministic resolver; applied preferences shown on the plan; saved fuel type given to the model as an enum only (prompt `@4`). |
| 2026-12-20 | CP7 — live navigation | Conditional acceptance: UAT found R01–R11 (including a release blocker where an unknown place name was replaced by an unrelated place) and approved enhancements E01–E04 with privacy conditions. | Foreground navigation (ETA, off-route detection, rerouting, stop arrival, restore, clean-up of live data, migration 006); then all R01–R11 corrections and E01–E04 (deterministic destination check, start vs save vs history, manual deadlines, plan again, alternative routes, saved places, trip names, app navigation; prompt `@5`). |
| 2026-12-21 | CP8 — final corrections | UAT passed the CP7 corrections and the no-location case; reported CP8-UAT-01 … 09 and withdrew UAT-02; decided revised saved-plan retention (DEC-55), approved saved places with memory OFF (DEC-49) and the development API limits. | Root causes from stored evidence; DEC-55 to DEC-61 (relevance and routability, place-only requests, saved plans without Google content, fresh place names, planner sync, display precision, limit messages and environment-specific limits; prompt `@6`); UAT-03 investigated with a live reproduction; clean install, log and repository scans; documentation. |
| 2026-12-21 | Release preparation | Approved the personal-contribution wording; required private working material to be kept out of the public repository. | Moved private working documents out of the repository, sanitized git history of confidential assessment wording and private files, added a public-file check to CI. |
| 2026-12-21 | Final acceptance | Replaced the GitHub repository with a new private one holding only the sanitized history. Ran the final manual acceptance checklist (10 scenarios passed, navigation with DevTools locations and live Google). Reported that the end-of-trip message was not seen, and two minor non-blocking display observations. | Verified the controlled navigation demo on live Google. Reproduced the missing message (the side panel stayed scrolled down) and fixed it by scrolling the message into view, with a browser regression test. Added isolated tests proving that ending a trip with history OFF deletes the trip, stops, route state and positions. Recorded the owner's results in TEST_REPORT. |

## Verification principles

- A test is reported as passed only after it actually ran and passed; mocked tests are never
  presented as proof of a live Google or OpenAI integration (DEC-07).
- No custom driving or GPS simulator was built (DEC-08). Navigation was tested with automated tests
  and browser geolocation overrides; **no real driving test was performed**.
- Provider costs in the documents are estimates from list prices (in USD), not billed amounts.
