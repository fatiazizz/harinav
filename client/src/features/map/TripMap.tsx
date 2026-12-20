import { AdvancedMarker, APIProvider, Map, Pin, Polyline, useMap } from '@vis.gl/react-google-maps';
import { useEffect } from 'react';
import type { LatLng, NavigationView, TripPlan } from '../../api/client';

// The browser key is restricted to the Maps JavaScript API and localhost
// (SECURITY_PRIVACY §4); it is visible to the browser by design.
const BROWSER_KEY = import.meta.env.VITE_GOOGLE_MAPS_BROWSER_KEY as string | undefined;
// Advanced Markers need a map ID. Google's documented demo ID works for development
// and the local demo; a dedicated (free) map ID can be set without code changes.
const MAP_ID = (import.meta.env.VITE_GOOGLE_MAPS_MAP_ID as string | undefined) || 'DEMO_MAP_ID';
const ST_JOHNS: LatLng = { lat: 47.5615, lng: -52.7126 };

interface Props {
  plan: TripPlan | null;
  /** Shown before a plan exists, e.g. the user's current location. */
  focus?: LatLng | null;
  /** During live navigation: the current route and stops, shown instead of the plan. */
  navigation?: NavigationView | null;
  /** During live navigation: the user's latest position. */
  position?: LatLng | null;
}

function markerLabel(index: number, total: number): string {
  if (index === 0) return 'A';
  if (index === total - 1) return 'B';
  return String(index);
}

/** Moves the camera to show the whole route (or the focus point). */
function FitToContent({ plan, focus }: Props) {
  const map = useMap();
  useEffect(() => {
    if (!map) return;
    if (plan && plan.points.length > 0) {
      const bounds = new google.maps.LatLngBounds();
      plan.points.forEach((p) => bounds.extend(p.location));
      map.fitBounds(bounds, 48);
    } else if (focus) {
      map.panTo(focus);
      map.setZoom(14);
    }
  }, [map, plan, focus]);
  return null;
}

/** Fits the map to the navigation route once when navigation starts (not on every update). */
function FitToNavigation({ navigation, position }: Pick<Props, 'navigation' | 'position'>) {
  const map = useMap();
  const tripId = navigation?.tripId;
  useEffect(() => {
    if (!map || !navigation) return;
    const bounds = new google.maps.LatLngBounds();
    navigation.stops.forEach((s) => bounds.extend(s.location));
    if (position) bounds.extend(position);
    map.fitBounds(bounds, 48);
    // Only when a navigation session starts or is restored.
  }, [map, tripId]);
  return null;
}

function NavigationLayer({
  navigation,
  position,
}: Required<Pick<Props, 'navigation' | 'position'>>) {
  if (!navigation) return null;
  return (
    <>
      <Polyline
        encodedPath={navigation.route.encodedPolyline}
        strokeColor="#1a73e8"
        strokeOpacity={0.9}
        strokeWeight={6}
      />
      {navigation.stops.map((s, i) => {
        const done = s.status === 'completed' || s.status === 'skipped';
        return (
          <AdvancedMarker key={s.seq} position={s.location} title={s.displayName ?? s.label}>
            <Pin
              background={done ? '#9aa0a6' : s.kind === 'stop' ? '#f29900' : '#d93025'}
              borderColor="#ffffff"
              glyphColor="#ffffff"
              glyphText={s.kind === 'destination' ? 'B' : String(i + 1)}
            />
          </AdvancedMarker>
        );
      })}
      {position && (
        <AdvancedMarker position={position} title="You are here" zIndex={10}>
          <div className="you-are-here" aria-label="Your position" />
        </AdvancedMarker>
      )}
    </>
  );
}

export function TripMap({ plan, focus, navigation = null, position = null }: Props) {
  if (!BROWSER_KEY) {
    return (
      <div className="map-placeholder" role="status">
        The map is not configured. Add <code>VITE_GOOGLE_MAPS_BROWSER_KEY</code> to{' '}
        <code>client/.env.local</code> and restart the app.
      </div>
    );
  }

  return (
    <APIProvider apiKey={BROWSER_KEY} libraries={['geometry', 'marker']}>
      <Map
        className="map"
        mapId={MAP_ID}
        defaultCenter={focus ?? ST_JOHNS}
        defaultZoom={12}
        gestureHandling="greedy"
        disableDefaultUI={false}
        clickableIcons={false}
      >
        <NavigationLayer navigation={navigation} position={position} />
        {!navigation && plan && (
          <>
            {/* E02: the other routes Google returned, greyed under the chosen one. */}
            {plan.routeOptions?.map((o, i) =>
              i === (plan.selectedRoute ?? 0) ? null : (
                <Polyline
                  key={`alt-${i}`}
                  encodedPath={o.encodedPolyline}
                  strokeColor="#9aa0a6"
                  strokeOpacity={0.8}
                  strokeWeight={4}
                />
              ),
            )}
            <Polyline
              key={`route-${plan.selectedRoute ?? 0}`}
              encodedPath={plan.encodedPolyline}
              strokeColor="#1a73e8"
              strokeOpacity={0.85}
              strokeWeight={5}
            />
            {plan.points.map((p, i) => (
              <AdvancedMarker
                key={`${i}-${p.placeId ?? 'gps'}`}
                position={p.location}
                title={p.displayName ?? p.label}
              >
                <Pin
                  background={
                    p.kind === 'stop' ? '#f29900' : p.kind === 'origin' ? '#188038' : '#d93025'
                  }
                  borderColor="#ffffff"
                  glyphColor="#ffffff"
                  glyphText={markerLabel(i, plan.points.length)}
                />
              </AdvancedMarker>
            ))}
          </>
        )}
        {!navigation && !plan && focus && (
          <AdvancedMarker position={focus} title="Your location">
            <Pin background="#188038" borderColor="#ffffff" glyphColor="#ffffff" glyphText="•" />
          </AdvancedMarker>
        )}
        {navigation ? (
          <FitToNavigation navigation={navigation} position={position} />
        ) : (
          <FitToContent plan={plan} focus={focus ?? null} />
        )}
      </Map>
    </APIProvider>
  );
}
