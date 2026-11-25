/** Route ordering for a day's jobs — pure. Nearest-neighbour over lat/lng; jobs without coordinates keep their order at the end. */

export interface RouteStop {
  id: string;
  lat: number | null;
  lng: number | null;
}

export interface LatLng {
  lat: number;
  lng: number;
}

const EARTH_KM = 6371.0088;
const rad = (d: number) => (d * Math.PI) / 180;

export function validCoord(lat: unknown, lng: unknown): boolean {
  return typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

/** Great-circle distance in kilometres. */
export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Greedy nearest-neighbour order. Starts from `origin` when given, else from the first stop that has
 * coordinates. Stops without coordinates are appended in their original order (manual reorder).
 */
export function nearestNeighbourOrder(stops: readonly RouteStop[], origin?: LatLng | null): string[] {
  const located = stops.filter((s) => validCoord(s.lat, s.lng)) as Array<{ id: string; lat: number; lng: number }>;
  const rest = stops.filter((s) => !validCoord(s.lat, s.lng));
  const order: string[] = [];
  const pending = [...located];
  let here: LatLng | null = origin && validCoord(origin.lat, origin.lng) ? origin : null;
  if (!here && pending.length > 0) {
    const first = pending.shift();
    if (first) {
      order.push(first.id);
      here = first;
    }
  }
  while (pending.length > 0 && here) {
    let bestIdx = 0;
    let bestKm = Infinity;
    for (let i = 0; i < pending.length; i++) {
      const km = haversineKm(here, pending[i]);
      if (km < bestKm) {
        bestKm = km;
        bestIdx = i;
      }
    }
    const [next] = pending.splice(bestIdx, 1);
    order.push(next.id);
    here = next;
  }
  return [...order, ...rest.map((s) => s.id)];
}

/** Total distance of an ordered route (located stops only), in km. */
export function routeDistanceKm(stops: readonly RouteStop[], order: readonly string[], origin?: LatLng | null): number {
  const byId = new Map(stops.map((s) => [s.id, s]));
  let here: LatLng | null = origin && validCoord(origin.lat, origin.lng) ? origin : null;
  let total = 0;
  for (const id of order) {
    const s = byId.get(id);
    if (!s || !validCoord(s.lat, s.lng)) continue;
    const p = { lat: s.lat as number, lng: s.lng as number };
    if (here) total += haversineKm(here, p);
    here = p;
  }
  return total;
}

/** Apply a manual order: ids listed first in the given order, anything unlisted keeps its relative order after them. */
export function applyManualOrder(ids: readonly string[], manual: readonly string[]): string[] {
  const known = new Set(ids);
  const head = manual.filter((id, i) => known.has(id) && manual.indexOf(id) === i);
  const seen = new Set(head);
  return [...head, ...ids.filter((id) => !seen.has(id))];
}
