export const cities = [
  { name: 'Ahmedabad', state: 'Gujarat', point: [72.5714, 23.0225] },
  { name: 'Vadodara', state: 'Gujarat', point: [73.1812, 22.3072] },
  { name: 'Anand', state: 'Gujarat', point: [72.9289, 22.5645] },
  { name: 'Nadiad', state: 'Gujarat', point: [72.8634, 22.6916] },
  { name: 'Surat', state: 'Gujarat', point: [72.8311, 21.1702] },
  { name: 'Rajkot', state: 'Gujarat', point: [70.8022, 22.3039] },
  { name: 'Gandhinagar', state: 'Gujarat', point: [72.6369, 23.2156] },
  { name: 'Bharuch', state: 'Gujarat', point: [72.9959, 21.7051] },
  { name: 'Vapi', state: 'Gujarat', point: [72.9148, 20.3893] },
  { name: 'Mumbai', state: 'Maharashtra', point: [72.8777, 19.076] },
  { name: 'Pune', state: 'Maharashtra', point: [73.8567, 18.5204] },
  { name: 'Nashik', state: 'Maharashtra', point: [73.7898, 19.9975] },
  { name: 'Udaipur', state: 'Rajasthan', point: [73.7125, 24.5854] },
  { name: 'Jaipur', state: 'Rajasthan', point: [75.7873, 26.9124] },
  { name: 'Indore', state: 'Madhya Pradesh', point: [75.8577, 22.7196] },
  { name: 'Delhi', state: 'Delhi', point: [77.209, 28.6139] },
] as const;

export const vehicles = ['Hatchback', 'Sedan', 'SUV', 'Electric car'] as const;
export const fareAdjustmentPercent = 10;

export function fareRange(distanceMeters: number, seats: number) {
  // Store fares in integer paise. Round the allowed bounds inward.
  const recommended = Math.round((4000 + distanceMeters * 1.2) / seats);
  const minimum = Math.ceil(recommended * (100 - fareAdjustmentPercent) / 100);
  const maximum = Math.floor(recommended * (100 + fareAdjustmentPercent) / 100);
  return { recommended, minimum, maximum };
}

export function dateInIndia(date = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' }).format(date);
}

export type Coordinates = [number, number];
export type Place = { id: string; name: string; label: string; city: string; point: Coordinates; kind: 'area' | 'point' };
export type Stop = Place & { distanceFromStart: number; secondsFromStart: number };
export type Route = { from: string; to: string; distanceMeters: number; durationSeconds: number; points: Coordinates[]; stops?: Stop[] };
export type PlannedRoute = Route & { stops: Stop[] };
export type RouteChoice = { token: string; route: PlannedRoute; via: string[]; suggestions: Place[] };
export type FareQuote = { token: string; route: PlannedRoute; fares: ReturnType<typeof fareRange> };

export function placeNameKey(value: string) {
  return value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function placeSearchKey(place: Place) {
  return place.kind === 'area' ? `city:${placeNameKey(place.name)}` : `point:${place.id}`;
}

export function stopSearchKeys(stop: Place) {
  const keys = [placeSearchKey(stop)];
  if (stop.kind === 'point' && stop.city) keys.push(`city:${placeNameKey(stop.city)}`);
  return keys;
}

export const cityPlaces: Place[] = cities.map(city => ({ id: `city:${placeNameKey(city.name)}`,
  name: city.name, label: `${city.name}, ${city.state}`, city: city.name, point: [...city.point], kind: 'area' }));

export type RideSegment = { pickupIndex: number; dropoffIndex: number };
export type User = { id: string; name: string };
export type Ride = {
  id: string; from: string; to: string; departure: string; driver: User; vehicle: string;
  seats: number; remainingSeats: number; price: number; durationSeconds: number; distanceMeters: number;
  status: 'scheduled' | 'cancelled';
  segment?: RideSegment;
  route?: Route;
};
export type Booking = { ride: Ride; seats: number; total: number; cancelled: boolean };
