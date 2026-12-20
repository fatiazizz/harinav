-- 007: CP7 review (owner, 2026-12-20). R09: starting navigation is separate from saving a
-- plan for later. E04: custom trip names. E03: explicit saved places (Home, Work, favourites).

-- ---------------------------------------------------------------- R09 saved plans
-- A saved plan is a reusable plan the user explicitly asked to keep ("Save trip for later").
-- Navigation never consumes it: starting one navigates a fresh, unsaved copy. Trips created
-- by "Start navigation" are not saved plans; once they end, the history setting decides
-- whether they are kept (DEC-33), exactly as before.
ALTER TABLE trips ADD COLUMN saved_plan BOOLEAN NOT NULL DEFAULT false;
-- Every planned trip so far was created by "Confirm and save trip": it was saved on purpose.
UPDATE trips SET saved_plan = true WHERE status = 'planned';
-- Only a planned trip can be a saved plan.
ALTER TABLE trips ADD CONSTRAINT trips_saved_plan_is_planned
  CHECK (NOT saved_plan OR status = 'planned');
CREATE INDEX trips_saved_plan_idx ON trips (saved_plan, updated_at) WHERE saved_plan;

-- ---------------------------------------------------------------- E04 custom names
-- A user-authored label only: never a place identity, never sent to the AI or logged.
ALTER TABLE trips ADD COLUMN custom_name TEXT
  CHECK (char_length(custom_name) BETWEEN 1 AND 60 AND custom_name !~ '[[:cntrl:]]');

-- ---------------------------------------------------------------- E03 saved places
-- Created only by an explicit user action, never inferred from trips. Only the Google
-- place ID (storable long-term, DEC-40) and the user's own label are kept: no address,
-- name or coordinates. Registered users only; deleted with the account.
CREATE TABLE saved_places (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('home', 'work', 'favorite')),
  label       TEXT NOT NULL CHECK (char_length(label) BETWEEN 1 AND 40 AND label !~ '[[:cntrl:]]'),
  place_id    TEXT NOT NULL CHECK (char_length(place_id) BETWEEN 10 AND 300 AND place_id ~ '^[A-Za-z0-9_-]+$'),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Home and Work at most once per account; favourite labels unique per account.
CREATE UNIQUE INDEX saved_places_one_alias ON saved_places (user_id, kind) WHERE kind <> 'favorite';
CREATE UNIQUE INDEX saved_places_label_key ON saved_places (user_id, lower(label));
-- At most 20 saved places per account (application rule, checked in the repository).
