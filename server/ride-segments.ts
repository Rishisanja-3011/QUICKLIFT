import { placeNameKey, stopSearchKeys, type Ride, type RideSegment } from '../shared/rides.ts';
import { ApiError, type StoredRide } from './db.ts';

export function findSegment(ride: StoredRide, fromKey: string, toKey: string): RideSegment | undefined {
  const stops = ride.route.stops;
  if (!stops) {
    if (fromKey === `city:${placeNameKey(ride.route.from)}` && toKey === `city:${placeNameKey(ride.route.to)}`) return { pickupIndex: 0, dropoffIndex: 1 };
    return;
  }
  const keys = stops.map(stopSearchKeys);
  for (const [pickupIndex, pickupKeys] of keys.entries()) {
    if (!pickupKeys.includes(fromKey)) continue;
    const dropoffIndex = keys.findIndex((dropoffKeys, index) => index > pickupIndex && dropoffKeys.includes(toKey));
    if (dropoffIndex !== -1) return { pickupIndex, dropoffIndex };
  }
}

export function publicRide(ride: StoredRide, segment?: RideSegment): Ride {
  const { _id, route, departure, driver, vehicle, seats, remainingSeats, status } = ride;
  const stops = route.stops;
  let { from, to, distanceMeters, durationSeconds } = route;
  let { price } = ride;
  let secondsFromStart = 0;
  if (segment) {
    const { pickupIndex, dropoffIndex } = segment;
    const maxIndex = (stops?.length ?? 2) - 1;
    if (pickupIndex < 0 || dropoffIndex > maxIndex || pickupIndex >= dropoffIndex) {
      throw new ApiError(400, 'Choose a pickup and drop-off in route order.');
    }
    const start = stops?.[pickupIndex], end = stops?.[dropoffIndex];
    if (start && end) {
      from = start.name;
      to = end.name;
      distanceMeters = end.distanceFromStart - start.distanceFromStart;
      if (distanceMeters <= 0) throw new ApiError(400, 'Choose stops with a driving distance between them.');
      durationSeconds = end.secondsFromStart - start.secondsFromStart;
      secondsFromStart = start.secondsFromStart;
      price = Math.max(1, Math.round(ride.price * distanceMeters / route.distanceMeters));
    }
  }
  return { id: _id.toHexString(), from, to, departure: new Date(departure.getTime() + secondsFromStart * 1000).toISOString(),
    distanceMeters, durationSeconds, driver, vehicle, price, seats, remainingSeats, status, segment, route };
}
