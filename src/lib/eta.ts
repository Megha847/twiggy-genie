const EARTH_RADIUS_KM = 6371;

export function getDeliverySpeedKmh(): number {
  const raw = Number(process.env.DELIVERY_SPEED_KMH);
  return Number.isFinite(raw) && raw > 0 ? raw : 20;
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/**
 * Great-circle distance between two lat/lng points in kilometres.
 */
export function haversineDistanceKm(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number }
): number {
  const dLat = toRadians(to.lat - from.lat);
  const dLng = toRadians(to.lng - from.lng);
  const lat1 = toRadians(from.lat);
  const lat2 = toRadians(to.lat);

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return EARTH_RADIUS_KM * c;
}

export function calculateTravelMinutes(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
  speedKmh = getDeliverySpeedKmh()
): { distanceKm: number; travelMinutes: number } {
  const distanceKm = haversineDistanceKm(from, to);
  const travelMinutes = Math.ceil((distanceKm / speedKmh) * 60);
  return {
    distanceKm: Number(distanceKm.toFixed(2)),
    travelMinutes: Math.max(0, travelMinutes),
  };
}

export function calculateDishEtaMinutes(
  prepMinutes: number,
  travelMinutes: number
): number {
  return prepMinutes + travelMinutes;
}

/**
 * For a cart, ETA = longest prep_minutes among cart items + travel time.
 */
export function calculateCartEtaMinutes(
  prepMinutesList: number[],
  travelMinutes: number
): number {
  if (prepMinutesList.length === 0) return travelMinutes;
  const maxPrep = Math.max(...prepMinutesList);
  return maxPrep + travelMinutes;
}
