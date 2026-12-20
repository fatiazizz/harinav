-- 003: Google's place name for a stop is operational only (DEC-44).
-- `label` keeps the user's own words (what they typed); `display_name` holds
-- Google's name while the trip is planned or active and is cleared when it ends.

ALTER TABLE trip_stops
  ADD COLUMN display_name TEXT CHECK (char_length(display_name) <= 200);

CREATE OR REPLACE FUNCTION trip_end_clear_operational() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IN ('completed', 'cancelled') AND OLD.status IN ('planned', 'active') THEN
    UPDATE trip_stops SET latitude = NULL, longitude = NULL, display_name = NULL
     WHERE trip_id = NEW.id
       AND (latitude IS NOT NULL OR display_name IS NOT NULL);
    DELETE FROM active_trip_state WHERE trip_id = NEW.id;
    DELETE FROM location_samples WHERE trip_id = NEW.id;
  END IF;
  RETURN NULL;
END $$;
