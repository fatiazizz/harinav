import { useCallback, useEffect, useState } from 'react';
import type { LatLng } from '../../api/client';

export type LocationState =
  | { status: 'idle' }
  | { status: 'locating' }
  | { status: 'ready'; position: LatLng; accuracyM: number }
  | { status: 'denied' | 'unavailable' | 'unsupported'; message: string };

const DENIED: LocationState = {
  status: 'denied',
  message:
    'Location permission was denied. You can type a starting point instead, or allow location in your browser settings.',
};

/**
 * The user's current position (FR-04), kept only in this page's memory.
 *
 * - The browser asks for permission only when the user presses the button.
 * - If permission was already granted earlier, the position is read on page
 *   load without any prompt (UAT-001: after a reload the app still knows the
 *   area to rank search suggestions).
 * - If permission is later revoked, the known position is dropped at once.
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
            ? DENIED
            : {
                status: 'unavailable',
                message:
                  'Your location could not be found right now. Please type a starting point instead.',
              },
        ),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
    );
  }, []);

  // Follow the browser's permission state without ever prompting.
  useEffect(() => {
    let permission: PermissionStatus | null = null;
    let cancelled = false;
    navigator.permissions
      ?.query({ name: 'geolocation' })
      .then((p) => {
        if (cancelled) return;
        permission = p;
        if (p.state === 'granted') request();
        p.onchange = () => {
          if (p.state === 'granted') request();
          else setState(p.state === 'denied' ? DENIED : { status: 'idle' });
        };
      })
      .catch(() => undefined); // Permissions API not available: button-only behaviour
    return () => {
      cancelled = true;
      if (permission) permission.onchange = null;
    };
  }, [request]);

  const reset = useCallback(() => setState({ status: 'idle' }), []);
  return { state, request, reset };
}
