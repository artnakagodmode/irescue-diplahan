import { DIPLAHAN_BOUNDS, diplomahanBoundaries } from '@/data/diplahan-boundary';

interface PhotonBarangayFeature {
  properties?: {
    name?: string;
    locality?: string;
    district?: string;
    countrycode?: string;
  };
  geometry?: {
    coordinates?: [number, number];
  };
}

interface PhotonBarangayResponse {
  features?: PhotonBarangayFeature[];
}

export function isWithinDiplahan(latitude: number, longitude: number) {
  const ring = diplomahanBoundaries.features[0].geometry.coordinates[0];
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const [currentLongitude, currentLatitude] = ring[index];
    const [previousLongitude, previousLatitude] = ring[previous];
    const crossesLatitude = (currentLatitude > latitude) !== (previousLatitude > latitude);
    const crossingLongitude = ((previousLongitude - currentLongitude) * (latitude - currentLatitude))
      / (previousLatitude - currentLatitude) + currentLongitude;
    if (crossesLatitude && longitude < crossingLongitude) inside = !inside;
  }
  return inside;
}

export async function findApproximateBarangayLocation(
  barangay: string,
  signal?: AbortSignal,
): Promise<{ latitude: number; longitude: number } | null> {
  const normalizedBarangay = barangay.trim().toLocaleLowerCase();
  if (!normalizedBarangay) return null;

  const bbox = `${DIPLAHAN_BOUNDS[0][1]},${DIPLAHAN_BOUNDS[0][0]},${DIPLAHAN_BOUNDS[1][1]},${DIPLAHAN_BOUNDS[1][0]}`;
  const query = new URL('https://photon.komoot.io/api/');
  query.searchParams.set('q', `${barangay} Diplahan Zamboanga Sibugay`);
  query.searchParams.set('bbox', bbox);
  query.searchParams.set('limit', '20');
  query.searchParams.set('lang', 'en');

  const controller = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 10000);
  const abortFromCaller = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', abortFromCaller, { once: true });

  try {
    const response = await fetch(query, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`OpenStreetMap location lookup failed (HTTP ${response.status}).`);
    }

    const data = await response.json() as PhotonBarangayResponse;
    const candidates = (data.features ?? []).filter(candidate => {
      const properties = candidate.properties;
      const coordinates = candidate.geometry?.coordinates;
      if (properties?.countrycode !== 'PH' || !coordinates) return false;
      const [longitude, latitude] = coordinates;
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || !isWithinDiplahan(latitude, longitude)) return false;
      return [properties.name, properties.locality, properties.district]
        .some(value => value?.trim().toLocaleLowerCase().includes(normalizedBarangay));
    });
    const matchScore = (candidate: PhotonBarangayFeature) => {
      const values = [
        candidate.properties?.name,
        candidate.properties?.locality,
        candidate.properties?.district,
      ].map(value => value?.trim().toLocaleLowerCase());
      if (values.some(value => value === normalizedBarangay)) return 2;
      return 1;
    };
    const feature = candidates.sort((first, second) => matchScore(second) - matchScore(first))[0];
    const coordinates = feature?.geometry?.coordinates;
    if (!coordinates) return null;

    const [longitude, latitude] = coordinates;
    return { latitude, longitude };
  } catch (error) {
    if (timedOut) throw new Error('OpenStreetMap location lookup timed out. Try again or pin the destination manually.');
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abortFromCaller);
  }
}
