export interface MapFocusLocation {
  latitude: number;
  longitude: number;
}

export function getMapFocusLocation(state: unknown): MapFocusLocation | null {
  if (typeof state !== 'object' || state === null) return null;
  const focusLocation = (state as { focusLocation?: unknown }).focusLocation;
  if (typeof focusLocation !== 'object' || focusLocation === null) return null;

  const { latitude, longitude } = focusLocation as { latitude?: unknown; longitude?: unknown };
  if (
    typeof latitude !== 'number'
    || !Number.isFinite(latitude)
    || latitude < -90
    || latitude > 90
    || typeof longitude !== 'number'
    || !Number.isFinite(longitude)
    || longitude < -180
    || longitude > 180
  ) return null;

  return { latitude, longitude };
}
