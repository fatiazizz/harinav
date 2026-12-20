import { useCallback, useState } from 'react';
import type { LatLng } from '../../api/client';

export type LocationState =
  | { status: 'idle' }
  | { status: 'locating' }
  | { status: 'ready'; position: LatLng; accuracyM: number }
  | { status: 'denied' | 'unavailable' | 'unsupported'; message: string };

/**
 * Asks for the user's position only when they press the button (FR-04).
 * If permission is denied or fails, the planner shows a manual origin field.
 */
export function useCurrentLocation() {
  const [state, setState] = useState<LocationState>({ status: 'idle' });

  const request = useCallback(() => {
    if (!('geolocation' in navigator)) {
      setState({
        status: 'unsupported',
        message: 'This browser cannot share your location. Please type a starting point instead.',
      });
      return;
    }
    setState({ status: 'locating' });
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        setState({
          status: 'ready',
          position: { lat: pos.coords.latitude, lng: pos.coords.longitude },
          accuracyM: pos.coords.accuracy,
        }),
      (err) =>
        setState(
          err.code === err.PERMISSION_DENIED
            ? {
                status: 'denied',
                message:
                  'Location permission was denied. You can type a starting point instead, or allow location in your browser settings.',
              }
            : {
                status: 'unavailable',
                message:
                  'Your location could not be found right now. Please type a starting point instead.',
              },
        ),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
    );
  }, []);

  const reset = useCallback(() => setState({ status: 'idle' }), []);
  return { state, request, reset };
}
