import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { fareRange, type Coordinates, type Place, type PlannedRoute } from '../shared/rides.ts';
import { ApiError } from './db.ts';
import { coordinates, localPlaces } from './places.ts';

const quoteKey = randomBytes(32);
const responseSchema = z.object({
  routes: z.array(z.object({
    distance: z.number().positive(), duration: z.number().positive(),
    geometry: z.object({ coordinates: z.array(coordinates).min(2) }),
    legs: z.array(z.object({ distance: z.number().nonnegative(), duration: z.number().nonnegative(),
      steps: z.array(z.object({ ref: z.string().optional(), name: z.string().optional(), distance: z.number() })).optional() })),
  })).min(1),
  waypoints: z.array(z.object({ location: coordinates, distance: z.number().nonnegative() })),
});

type Directions = z.infer<typeof responseSchema>;
type Draft = { kind: 'route'; route: PlannedRoute; expires: number };
type Quote = { kind: 'fare'; route: PlannedRoute; seats: number; expires: number; id: string };
const signature = (payload: string) => createHmac('sha256', quoteKey).update(payload).digest('base64url');
const expiry = () => Date.now() + 30 * 60 * 1000;

function sign(plan: Draft | Quote) {
  const payload = Buffer.from(JSON.stringify(plan)).toString('base64url');
  return `${payload}.${signature(payload)}`;
}

function readPlan(token: string) {
  const [payload, seal] = token.split('.');
  if (payload && seal) {
    const received = Buffer.from(seal);
    const expected = Buffer.from(signature(payload));
    if (received.length === expected.length && timingSafeEqual(received, expected)) {
      const plan = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Draft | Quote;
      if (plan.expires > Date.now()) return plan;
    }
  }
  throw new ApiError(400, 'This route preview has expired. Find your routes again.');
}

export function readQuote(token: string): Quote {
  const plan = readPlan(token);
  if (plan.kind !== 'fare') throw new ApiError(400, 'Review your stops and fare first.');
  return plan;
}

function approximateMeters(a: Coordinates, b: Coordinates) {
  const longitudeScale = 111320 * Math.cos((a[1] + b[1]) * Math.PI / 360);
  return Math.hypot((a[0] - b[0]) * longitudeScale, (a[1] - b[1]) * 111320);
}

function measureLine(points: Coordinates[]) {
  const segments = points.slice(1).map((end, index) => {
    const start = points[index];
    return { start, end, length: approximateMeters(start, end), offset: 0 };
  });
  let length = 0;
  for (const segment of segments) { segment.offset = length; length += segment.length; }

  function interpolate(segment: typeof segments[number], fraction: number): Coordinates {
    return [segment.start[0] + (segment.end[0] - segment.start[0]) * fraction,
      segment.start[1] + (segment.end[1] - segment.start[1]) * fraction];
  }

  function position(point: Coordinates) {
    let nearest = { distance: Infinity, progress: 0 };
    for (const segment of segments) {
      const { start, end } = segment;
      const scale = Math.cos(point[1] * Math.PI / 180);
      const dx = (end[0] - start[0]) * scale, dy = end[1] - start[1];
      const dot = (point[0] - start[0]) * scale * dx + (point[1] - start[1]) * dy;
      const fraction = dx || dy ? Math.max(0, Math.min(1, dot / (dx * dx + dy * dy))) : 0;
      const distance = approximateMeters(point, interpolate(segment, fraction));
      if (distance < nearest.distance) nearest = { distance, progress: segment.offset + fraction * segment.length };
    }
    return nearest;
  }

  function pointAt(progress: number) {
    const segment = segments.find(item => item.length > 0 && item.offset + item.length >= progress);
    return segment ? interpolate(segment, (progress - segment.offset) / segment.length) : points[points.length - 1];
  }

  return { length, position, pointAt };
}

async function getDirections(points: Coordinates[], alternatives: boolean): Promise<Directions> {
  try {
    const origin = (process.env.OSRM_URL || 'https://router.project-osrm.org').replace(/\/$/, '');
    const path = points.map(point => point.map(value => value.toFixed(6)).join(',')).join(';');
    const query = new URLSearchParams({ overview: 'simplified', geometries: 'geojson', alternatives: String(alternatives), steps: String(alternatives) });
    const response = await fetch(`${origin}/route/v1/driving/${path}?${query}`, {
      headers: { 'User-Agent': 'QuickLift local development' }, signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) {
      const problem = await response.json().catch(() => null);
      if (problem?.code === 'NoRoute' || problem?.code === 'NoSegment') {
        throw new ApiError(400, 'No driving route was found. Choose places closer to a drivable road.');
      }
      throw new Error('Routing request failed');
    }
    const result = responseSchema.parse(await response.json());
    if (result.waypoints.length !== points.length || result.routes.some(route => route.legs.length !== points.length - 1)) {
      throw new Error('Incomplete directions');
    }
    return result;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(503, 'The routing service is unavailable. Try reviewing your route again.');
  }
}

function makeRoute(result: Directions, route: Directions['routes'][number], waypoints: { point: Coordinates; place?: Place }[]): PlannedRoute {
  let distanceFromStart = 0;
  let secondsFromStart = 0;
  const stops = waypoints.flatMap(({ place }, index) => {
    if (index > 0) {
      distanceFromStart += route.legs[index - 1].distance;
      secondsFromStart += route.legs[index - 1].duration;
    }
    if (!place) return [];
    const snapped = result.waypoints[index];
    if (snapped.distance > (place.kind === 'area' ? 2500 : 350)) {
      throw new ApiError(400, `Choose a meeting point closer to a drivable road near ${place.name}.`);
    }
    const final = index === waypoints.length - 1;
    return [{ ...place, point: snapped.location, distanceFromStart: Math.round(final ? route.distance : distanceFromStart),
      secondsFromStart: Math.round(final ? route.duration : secondsFromStart) }];
  });
  const geometry = route.geometry.coordinates;
  if (stops.some((stop, index) => index > 0 && stop.distanceFromStart <= stops[index - 1].distanceFromStart)) {
    throw new ApiError(400, 'Choose meeting points on different sections of the route.');
  }
  const stride = Math.ceil(geometry.length / 1800);
  const points = geometry.filter((_, index) => index % stride === 0 || index === geometry.length - 1);
  return { from: stops[0].name, to: stops[stops.length - 1].name, distanceMeters: Math.round(route.distance),
    durationSeconds: Math.round(route.duration), points, stops };
}

export async function findRoutes(from: Place, to: Place) {
  if (from.id === to.id || approximateMeters(from.point, to.point) < 100) {
    throw new ApiError(400, 'Choose two different places at least 100 metres apart.');
  }
  const places = [from, to];
  const result = await getDirections(places.map(place => place.point), true);
  return result.routes.slice(0, 3).map(raw => {
    const route = makeRoute(result, raw, places.map(place => ({ place, point: place.point })));
    const line = measureLine(route.points);
    const roads = new Map<string, number>();
    for (const step of raw.legs.flatMap(leg => leg.steps ?? [])) {
      const name = step.ref || step.name;
      if (name) roads.set(name, (roads.get(name) ?? 0) + step.distance);
    }
    const via = [...roads.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([name]) => name);
    const suggestions = localPlaces.map(place => ({ place, ...line.position(place.point) }))
      .filter(({ place, progress, distance }) => !places.some(endpoint => endpoint.id === place.id || approximateMeters(endpoint.point, place.point) < 100)
        && progress > 1800 && progress < line.length - 1800 && distance < (place.kind === 'area' ? 6000 : 3000))
      .sort((a, b) => a.progress - b.progress).slice(0, 8).map(({ place }) => place);
    return { token: sign({ kind: 'route', route, expires: expiry() }), route, via, suggestions };
  });
}

export async function reviewRoute(token: string, stops: Place[], seats: number) {
  const draft = readPlan(token);
  if (draft.kind !== 'route') throw new ApiError(400, 'Choose a route before reviewing the fare.');
  let route = draft.route;
  if (stops.length) {
    const [start, end] = route.stops;
    const all = [start, ...stops, end];
    if (all.some((stop, index) => all.slice(0, index).some(previous =>
      previous.id === stop.id || approximateMeters(previous.point, stop.point) < 100))) {
      throw new ApiError(400, 'Each meeting point must be at least 100 metres from the other stops.');
    }

    const line = measureLine(route.points);
    const positioned = stops.map(place => ({ place, point: place.point, progress: line.position(place.point).progress }));
    const anchors = Math.min(20, Math.max(2, Math.ceil(line.length / 18000)));
    const ordered: { point: Coordinates; progress: number; place?: Place }[] = [...positioned];
    for (let index = 1; index < anchors; index++) {
      const progress = line.length * index / anchors;
      if (!positioned.some(stop => Math.abs(stop.progress - progress) < 800)) {
        ordered.push({ progress, point: line.pointAt(progress) });
      }
    }
    ordered.sort((first, second) => first.progress - second.progress);
    const waypoints = [{ place: start, point: start.point }, ...ordered, { place: end, point: end.point }];
    const result = await getDirections(waypoints.map(item => item.point), false);
    route = makeRoute(result, result.routes[0], waypoints);
  }
  const quote: Quote = { kind: 'fare', route, seats, expires: expiry(), id: randomBytes(16).toString('hex') };
  return { token: sign(quote), route, fares: fareRange(route.distanceMeters, seats) };
}
