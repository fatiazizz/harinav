-- 002: DEC-44 (approved at CP1, 2026-12-20).
-- 1. Trip history keeps our own measurements instead of Google's estimates.
-- 2. When a trip ends, the database itself removes Google operational content
--    and precise location data, so no code path can forget it.

-- ---------------------------------------------------------------- measurements
-- Running total while the trip is active (from the user's own location updates).
ALTER TABLE active_trip_state
  ADD COLUMN measured_distance_m DOUBLE PRECISION NOT NULL DEFAULT 0
    CHECK (measured_distance_m >= 0),
  -- Number of location gaps too long or too inaccurate to measure across.
  ADD COLUMN measurement_gaps INTEGER NOT NULL DEFAULT 0 CHECK (measurement_gaps >= 0);

-- One number per ended trip. 'approximate' = measured from location updates
-- without large gaps; 'incomplete' = there were gaps, so it understates the trip.
-- Never presented as Google's route distance.
ALTER TABLE trips
  ADD COLUMN measured_distance_m INTEGER CHECK (measured_distance_m >= 0),
  ADD COLUMN distance_quality TEXT CHECK (distance_quality IN ('approximate', 'incomplete')),
  ADD CONSTRAINT trips_distance_pair CHECK ((measured_distance_m IS NULL) = (distance_quality IS NULL)),
  ADD CONSTRAINT trips_distance_only_when_ended
    CHECK (status IN ('completed', 'cancelled') OR measured_distance_m IS NULL);

-- ---------------------------------------------------------------- end-of-trip clean-up
-- BEFORE: drop the route data on the row being ended (Google Routes content is not storable).
CREATE FUNCTION trip_end_clear_route() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IN ('completed', 'cancelled') AND OLD.status IN ('planned', 'active') THEN
    NEW.route_data := NULL;
  END IF;
  RETURN NEW;
END $$;

-- AFTER: clear stop coordinates, live navigation state and location samples.
CREATE FUNCTION trip_end_clear_operational() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IN ('completed', 'cancelled') AND OLD.status IN ('planned', 'active') THEN
    UPDATE trip_stops SET latitude = NULL, longitude = NULL
     WHERE trip_id = NEW.id AND latitude IS NOT NULL;
    DELETE FROM active_trip_state WHERE trip_id = NEW.id;
    DELETE FROM location_samples WHERE trip_id = NEW.id;
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER trips_end_clear_route
  BEFORE UPDATE OF status ON trips
  FOR EACH ROW EXECUTE FUNCTION trip_end_clear_route();

CREATE TRIGGER trips_end_clear_operational
  AFTER UPDATE OF status ON trips
  FOR EACH ROW EXECUTE FUNCTION trip_end_clear_operational();
