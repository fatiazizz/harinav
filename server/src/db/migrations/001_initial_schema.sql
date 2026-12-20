-- HariNav initial schema (Must-have tables). See docs/ARCHITECTURE.md §6.
-- Rules are enforced in the database where practical, as a second line of
-- defence behind backend validation.
--
-- Google Maps storage terms (checked 2026-12-20, see docs/SECURITY_PRIVACY.md):
--   * place_id may be stored indefinitely.
--   * Google place names, addresses, coordinates, route lines, distances and
--     durations are NOT kept in long-term history. They live only in operational
--     data (route_data, active_trip_state, workflow_states) that is deleted
--     when the trip ends or the session expires.
--   * History shows the user's own labels plus our own timestamps.

-- ---------------------------------------------------------------- users
CREATE TABLE users (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email           TEXT NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254),
  password_hash   TEXT NOT NULL,
  account_status  TEXT NOT NULL DEFAULT 'active'
                  CHECK (account_status IN ('active', 'pending_verification', 'disabled')),
  email_verified_at TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at   TIMESTAMPTZ
);
CREATE UNIQUE INDEX users_email_lower_key ON users (lower(email));

-- Privacy-preserving defaults: both OFF (DEC-32).
CREATE TABLE privacy_settings (
  user_id           UUID PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  save_trip_history BOOLEAN NOT NULL DEFAULT false,
  save_preferences  BOOLEAN NOT NULL DEFAULT false,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- sessions
-- Only a SHA-256 hash of the cookie token is stored. Logout deletes the row.
CREATE TABLE sessions (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             UUID REFERENCES users (id) ON DELETE CASCADE,
  token_hash          TEXT NOT NULL UNIQUE,
  session_type        TEXT NOT NULL CHECK (session_type IN ('guest', 'authenticated')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_activity_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at          TIMESTAMPTZ NOT NULL,          -- idle expiry (rolling)
  absolute_expires_at TIMESTAMPTZ,                   -- guests only: 7-day hard limit
  CHECK ((session_type = 'guest') = (user_id IS NULL)),
  CHECK (session_type <> 'guest' OR absolute_expires_at IS NOT NULL)
);
CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);

-- ---------------------------------------------------------------- workflows (Capability A)
-- Operational planning state. Always tied to the session it was created in and
-- deleted with it. Access: same session OR same registered user.
CREATE TABLE workflow_states (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id      UUID NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  user_id         UUID REFERENCES users (id) ON DELETE CASCADE,
  workflow_type   TEXT NOT NULL DEFAULT 'trip_planning',
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'processing', 'awaiting_clarification',
                                    'awaiting_confirmation', 'completed', 'failed', 'cancelled')),
  current_step    TEXT,
  prompt_version  TEXT,
  model           TEXT,
  input_text      TEXT CHECK (char_length(input_text) <= 2000),
  plan_data       JSONB,
  execution_data  JSONB NOT NULL DEFAULT '{"steps": []}'::jsonb,
  clarifications  JSONB NOT NULL DEFAULT '[]'::jsonb,
  error_code      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at    TIMESTAMPTZ
);
CREATE INDEX workflow_states_session_idx ON workflow_states (session_id);
CREATE INDEX workflow_states_user_idx ON workflow_states (user_id);
CREATE INDEX workflow_states_status_idx ON workflow_states (status, updated_at);

-- ---------------------------------------------------------------- trips
CREATE TABLE trips (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id               UUID REFERENCES users (id) ON DELETE CASCADE,
  session_id            UUID REFERENCES sessions (id) ON DELETE CASCADE,
  -- Registered user with history OFF: the trip lives only as long as this session.
  ephemeral_session_id  UUID REFERENCES sessions (id) ON DELETE CASCADE,
  source_workflow_id    UUID UNIQUE REFERENCES workflow_states (id) ON DELETE SET NULL,
  status                TEXT NOT NULL DEFAULT 'planned'
                        CHECK (status IN ('planned', 'active', 'completed', 'cancelled')),
  retain_in_history     BOOLEAN NOT NULL DEFAULT false,
  -- User-facing labels are the user's own words (or "Current location"), not Google content.
  origin_label          TEXT NOT NULL CHECK (char_length(origin_label) <= 200),
  destination_label     TEXT NOT NULL CHECK (char_length(destination_label) <= 200),
  constraints           JSONB NOT NULL DEFAULT '{}'::jsonb,
  applied_preferences   JSONB NOT NULL DEFAULT '[]'::jsonb,
  planned_stop_minutes  INTEGER CHECK (planned_stop_minutes BETWEEN 0 AND 2000),
  -- Operational only: Google route summary and geometry while planned/active.
  route_data            JSONB,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at            TIMESTAMPTZ,
  completed_at          TIMESTAMPTZ,
  cancelled_at          TIMESTAMPTZ,
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- Exactly one owner: a registered user OR a guest session (DEC-07).
  CHECK ((user_id IS NOT NULL) <> (session_id IS NOT NULL)),
  -- Ephemeral trips belong to registered users and are never kept in history.
  CHECK (ephemeral_session_id IS NULL OR (user_id IS NOT NULL AND NOT retain_in_history)),
  -- Guest trips are never kept in history.
  CHECK (session_id IS NULL OR NOT retain_in_history),
  -- Google route data must be gone once the trip has ended (DEC-38/40).
  CHECK (status IN ('planned', 'active') OR route_data IS NULL),
  -- Timestamps match the status.
  CHECK (status <> 'completed' OR completed_at IS NOT NULL),
  CHECK (status <> 'cancelled' OR cancelled_at IS NOT NULL),
  CHECK (status NOT IN ('active', 'completed') OR started_at IS NOT NULL)
);
-- At most one active trip per owner.
CREATE UNIQUE INDEX one_active_trip_per_user ON trips (user_id) WHERE status = 'active';
CREATE UNIQUE INDEX one_active_trip_per_session ON trips (session_id) WHERE status = 'active';
CREATE INDEX trips_user_history_idx ON trips (user_id, created_at DESC);
CREATE INDEX trips_session_idx ON trips (session_id);
CREATE INDEX trips_ephemeral_session_idx ON trips (ephemeral_session_id);

-- Stops are the source of truth for origin, waypoints, destination and order.
CREATE TABLE trip_stops (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id           UUID NOT NULL REFERENCES trips (id) ON DELETE CASCADE,
  sequence_order    INTEGER NOT NULL CHECK (sequence_order >= 0),
  stop_type         TEXT NOT NULL CHECK (stop_type IN ('origin', 'waypoint', 'destination')),
  place_id          TEXT CHECK (char_length(place_id) <= 512),   -- Google place ID (storable)
  label             TEXT NOT NULL CHECK (char_length(label) <= 200), -- user's own words
  category          TEXT CHECK (char_length(category) <= 40),
  -- Coordinates only for a GPS origin while the trip is planned/active; cleared at the end.
  latitude          NUMERIC(10, 7) CHECK (latitude BETWEEN -90 AND 90),
  longitude         NUMERIC(10, 7) CHECK (longitude BETWEEN -180 AND 180),
  duration_minutes  INTEGER CHECK (duration_minutes BETWEEN 0 AND 240),
  duration_source   TEXT NOT NULL DEFAULT 'none' CHECK (duration_source IN ('user', 'estimated', 'none')),
  status            TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'arrived', 'completed', 'skipped')),
  arrived_at        TIMESTAMPTZ,
  departed_at       TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (trip_id, sequence_order),
  CHECK ((latitude IS NULL) = (longitude IS NULL)),
  -- Every stop except a GPS origin is a verified Google place.
  CHECK (stop_type = 'origin' OR place_id IS NOT NULL)
);

-- Live navigation state, separate from history; deleted when the trip ends.
CREATE TABLE active_trip_state (
  trip_id           UUID PRIMARY KEY REFERENCES trips (id) ON DELETE CASCADE,
  current_route     JSONB NOT NULL,
  remaining_from_seq INTEGER NOT NULL DEFAULT 1,
  eta_at            TIMESTAMPTZ,
  off_route_count   INTEGER NOT NULL DEFAULT 0 CHECK (off_route_count >= 0),
  last_reroute_at   TIMESTAMPTZ,
  reroute_count     INTEGER NOT NULL DEFAULT 0 CHECK (reroute_count >= 0),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- At most the last 3 samples per trip are kept (application rule), deleted at trip end.
CREATE TABLE location_samples (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id      UUID NOT NULL REFERENCES trips (id) ON DELETE CASCADE,
  latitude     NUMERIC(10, 7) NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude    NUMERIC(10, 7) NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  accuracy_m   REAL CHECK (accuracy_m >= 0),
  recorded_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX location_samples_trip_idx ON location_samples (trip_id, recorded_at DESC);

-- ---------------------------------------------------------------- preferences (Capability D)
-- Only the four approved keys, each with a typed value (DEC-35). No free text.
CREATE TABLE user_preferences (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  preference_key    TEXT NOT NULL CHECK (preference_key IN (
                      'avoid_tolls', 'avoid_highways',
                      'preferred_stop_duration_minutes', 'preferred_fuel_type')),
  preference_value  JSONB NOT NULL,
  is_active         BOOLEAN NOT NULL DEFAULT true,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, preference_key),
  CHECK (
    (preference_key IN ('avoid_tolls', 'avoid_highways')
       AND jsonb_typeof(preference_value) = 'boolean')
    OR (preference_key = 'preferred_stop_duration_minutes'
       AND jsonb_typeof(preference_value) = 'number'
       AND (preference_value #>> '{}')::numeric BETWEEN 5 AND 120)
    OR (preference_key = 'preferred_fuel_type'
       AND jsonb_typeof(preference_value) = 'string'
       AND (preference_value #>> '{}') IN ('regular', 'premium', 'diesel', 'electric'))
  )
);
CREATE INDEX user_preferences_active_idx ON user_preferences (user_id, is_active);

-- ---------------------------------------------------------------- evaluation (AR-01)
-- Quality, latency and cost measurements. No user ID, raw text or coordinates.
CREATE TABLE evaluation_events (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id     UUID REFERENCES workflow_states (id) ON DELETE SET NULL,
  event_type      TEXT NOT NULL CHECK (event_type IN ('llm_call', 'tool_call', 'workflow_outcome', 'eval_case')),
  prompt_version  TEXT,
  model           TEXT,
  tool_name       TEXT,
  success         BOOLEAN NOT NULL,
  error_code      TEXT,
  latency_ms      INTEGER CHECK (latency_ms >= 0),
  input_tokens    INTEGER CHECK (input_tokens >= 0),
  output_tokens   INTEGER CHECK (output_tokens >= 0),
  est_cost_usd    NUMERIC(10, 6),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX evaluation_events_created_idx ON evaluation_events (created_at);
