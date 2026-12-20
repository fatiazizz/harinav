-- 005: Capability D (CP6). A stop's time can come from the user's saved
-- preferred stop time, and is labelled as such (FR-28, FR-35).
ALTER TABLE trip_stops DROP CONSTRAINT trip_stops_duration_source_check;
ALTER TABLE trip_stops ADD CONSTRAINT trip_stops_duration_source_check
  CHECK (duration_source IN ('user', 'estimated', 'preference', 'none'));
