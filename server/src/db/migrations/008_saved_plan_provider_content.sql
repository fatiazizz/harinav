-- 008: CP8 (owner's final corrections, 2026-12-21).
--
-- DEC-46 revised + Google Maps Platform terms re-checked 2026-12-21 (Service Specific
-- Terms B.15.3, B.20.3; Places and Routes policies): only place IDs may be stored
-- indefinitely; route lines, distances and durations, and place names and addresses,
-- may not be stored at all. A saved plan is kept until the user deletes it, so it keeps
-- no Google content: only place IDs, the user's own labels, stop order, categories,
-- stop minutes, route options and its name. Names, routes and times are fetched fresh
-- whenever the plan is shown, planned again or started. This replaces the earlier
-- "route preview kept for 30 days".
UPDATE trips SET route_data = NULL WHERE saved_plan AND route_data IS NOT NULL;
UPDATE trip_stops s SET display_name = NULL, latitude = NULL, longitude = NULL
  FROM trips t
 WHERE s.trip_id = t.id AND t.saved_plan
   AND (s.display_name IS NOT NULL OR s.latitude IS NOT NULL);
ALTER TABLE trips ADD CONSTRAINT trips_saved_plan_no_route
  CHECK (NOT saved_plan OR route_data IS NULL);

-- CP8-UAT-09: where a stop's label came from, so a search fragment ("tim hor") is never
-- shown as if it were the user's chosen name.
--   words: the user's own words in an AI request ("gas", "Avalon Mall")
--   typed: what the user typed into a search box before picking a suggestion
--   alias: the user's own saved-place label ("Home", a favourite)
ALTER TABLE trip_stops ADD COLUMN label_source TEXT NOT NULL DEFAULT 'words'
  CHECK (label_source IN ('words', 'typed', 'alias'));
