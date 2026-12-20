# HariNav

AI-assisted, multi-stop driving trip planner. A user describes a trip in plain English; an AI agent
proposes tool calls; the backend validates and runs allowlisted tools against Google Maps,
calculates distances, ETA and feasibility deterministically, and saves a trip only after the user
confirms. Registered users can opt in to trip history and a small set of structured preferences.

> **Project status:** Phase 0 (foundation), checkpoint CP1. Implemented so far: project skeleton,
> PostgreSQL schema with database-level safety rules, guest sessions, health check, CI.
> **Not yet implemented:** maps, AI planning, accounts, preferences, live navigation. The
> sections below are updated as each phase lands.

| Document | Purpose |
|---|---|
| [docs/REQUIREMENTS_v1.1.md](docs/REQUIREMENTS_v1.1.md) | Authoritative requirements and scope tiers |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Approved decisions and document precedence |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Architecture, agent design, data model |
| [docs/SECURITY_PRIVACY.md](docs/SECURITY_PRIVACY.md) | Data, retention, Google storage terms, controls |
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

Open <http://localhost:5173>. The status panel shows whether the database and API keys are
configured.

## Environment variables

| File | Variable | Purpose |
|---|---|---|
| `server/.env` | `DB_*` | Local PostgreSQL connection; app role and migrator role |
| `server/.env` | `GOOGLE_MAPS_SERVER_KEY` | Server-side Google key (Places API (New), Geocoding, Routes only) |
| `server/.env` | `OPENAI_API_KEY`, `OPENAI_MODEL` | OpenAI project key and model name |
| `client/.env.local` | `VITE_GOOGLE_MAPS_BROWSER_KEY` | Browser key, restricted to localhost and Maps JavaScript API |

Full list with comments: [server/.env.example](server/.env.example),
[client/.env.local.example](client/.env.local.example). Never commit real values.

## Tests

```bash
npm test            # unit + integration tests (uses the harinav_test database; no external APIs)
npm run typecheck   # TypeScript checks for server and client
```

CI runs formatting, type checks and tests on every push (`.github/workflows/ci.yml`).

## Known limitations (so far)

- Accounts are active immediately after registration; email verification is optional scope.
- Background location tracking is not reliable in a web app (foreground only).
- See [docs/REQUIREMENTS_v1.1.md §7](docs/REQUIREMENTS_v1.1.md) for all deferred items.

## AI-assisted development

This project is built by the project owner with Claude Code (Anthropic) as an AI coding assistant.
Owner decisions, AI-generated work and owner verification are recorded in
[docs/DEVELOPMENT_LOG.md](docs/DEVELOPMENT_LOG.md); commits carry a `Co-Authored-By` line.
