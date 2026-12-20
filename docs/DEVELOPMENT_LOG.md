# HariNav — Development Log (owner decisions and AI-assisted work)

This log supports deliverable DL-02 (what the owner personally decided, directed and checked,
and which AI tools were used). It is kept up to date at every checkpoint.

**AI tool used:** Claude Code (Anthropic), in VS Code. Commits written with AI assistance carry a
`Co-Authored-By: Claude` line.

## 2026-12-18 to 2026-12-20 — Requirements and design (before any code)

| Who | What |
|---|---|
| Owner | Wrote the original requirements baseline (Persian, v1.0) from the assessment. Selected Capabilities A and D. |
| Claude | Reviewed the baseline and the assessment. Reported inconsistencies, gaps, risks, a database review, a phased plan, costs and a test plan. |
| Owner | Answered every open question and made the final decisions: session lifetimes, Authentication Option B, privacy defaults OFF, traffic-aware routing, the four preferences, no GPS simulator, shared AI time budgets, deadline of 22 Dec, checkpoint policy. |
| Claude | Wrote DECISIONS, REQUIREMENTS_v1.1, ARCHITECTURE and IMPLEMENTATION_PLAN from those decisions. |
| Owner | Reviewed and approved the documents and authorised Phase 0. |

## 2026-12-20 — Phase 0 (foundation) → CP1

| Who | What |
|---|---|
| Claude | Installed fnm with Node 24.24.0 (project only), PostgreSQL 17.12 and the GitHub CLI via Homebrew. Created the workspace skeleton, configuration validation, database setup script (two roles, least privilege), initial migration, guest-session middleware, redacted logging, health endpoint, client shell, tests, CI and README. Checked Google's storage terms and adjusted the schema. |
| Owner | *(to complete at CP1)* Google Cloud, OpenAI and GitHub setup; keys entered into the local `.env` files; CP1 review and verification. |
