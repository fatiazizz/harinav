-- 006: live navigation (CP7, DEC-30, DEC-45). Operational only: active_trip_state is
-- deleted by the trip-end trigger (migrations 002/003), so none of this reaches history.

ALTER TABLE active_trip_state
  -- The deadline fixed when navigation started (DEC-45 (4)); null when there is none.
  ADD COLUMN deadline_kind TEXT CHECK (deadline_kind IN ('clock', 'relative', 'duration')),
  ADD COLUMN deadline_at TIMESTAMPTZ,
  ADD CONSTRAINT active_trip_deadline_pair CHECK ((deadline_kind IS NULL) = (deadline_at IS NULL)),
  -- Numbers from the last accepted update (remaining distance and times, the last
  -- notice). No coordinates: positions live only in location_samples (last 3).
  ADD COLUMN progress JSONB NOT NULL DEFAULT '{}'::jsonb;
