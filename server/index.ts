import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import express from 'express';
import type { Request, Response, ErrorRequestHandler } from 'express';
import { MongoServerError, ObjectId } from 'mongodb';
import { z } from 'zod';
import { dateInIndia, fareRange, placeNameKey, stopSearchKeys, vehicles } from '../shared/rides.ts';
import { ApiError, collections, type Account, type StoredRide } from './db.ts';
import { findPlaces, placeSchema } from './places.ts';
import { findRoutes, readQuote, reviewRoute } from './routes.ts';
import { findSegment, publicRide } from './ride-segments.ts';

const app = express();
const webPort = process.env.QUICKLIFT_WEB_PORT || '3000';
const apiPort = Number(process.env.QUICKLIFT_API_PORT || '3001');
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const origin = req.get('Origin');
  if (req.method !== 'GET' && origin && ![`http://127.0.0.1:${webPort}`, `http://localhost:${webPort}`].includes(origin)) {
    return next(new ApiError(403, 'Open QuickLift from the local website.'));
  }
  next();
});
app.use(express.json({ limit: '128kb' }));

const deriveKey = promisify(scrypt);
const sessionDuration = 7 * 24 * 60 * 60 * 1000;
const sessionCookie = 'quicklift_local_session';
const cookieOptions = { httpOnly: true, sameSite: 'lax' as const, path: '/' };
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const publicUser = (account: Account) => ({ id: account._id.toHexString(), name: account.name });
const credentials = z.object({ email: z.email().max(254).trim().toLowerCase(), password: z.string().min(8).max(128) });
const seatCount = z.number().int().min(1).max(4);
const placeKey = z.string().max(180).regex(/^(?:city|point):.+$/);
const routeToken = z.string().min(1).max(120000);
const segmentInput = z.object({ pickupIndex: z.number().int().min(0).max(13), dropoffIndex: z.number().int().min(1).max(13) });
const duplicate = (error: unknown) => error instanceof MongoServerError && error.code === 11000;

function cookieToken(req: Request) {
  return req.headers.cookie?.match(/(?:^|;\s*)quicklift_local_session=([a-f0-9]{64})(?:;|$)/)?.[1];
}

async function currentAccount(req: Request) {
  const token = cookieToken(req);
  if (!token) return null;
  const { sessions, users } = await collections();
  const session = await sessions.findOne({ tokenHash: hashToken(token), expiresAt: { $gt: new Date() } });
  return session ? users.findOne({ _id: session.accountId }) : null;
}

async function requireAccount(req: Request) {
  const account = await currentAccount(req);
  if (!account) throw new ApiError(401, 'Sign in to continue.');
  return account;
}

async function signIn(res: Response, account: Account, existingToken?: string) {
  const token = randomBytes(32).toString('hex');
  const { sessions } = await collections();
  if (existingToken) await sessions.deleteOne({ tokenHash: hashToken(existingToken) });
  await sessions.insertOne({ tokenHash: hashToken(token), accountId: account._id, expiresAt: new Date(Date.now() + sessionDuration) });
  res.cookie(sessionCookie, token, { ...cookieOptions, maxAge: sessionDuration });
  return publicUser(account);
}

function parseRideId(id: string) {
  if (!/^[a-f0-9]{24}$/i.test(id)) throw new ApiError(404, 'Ride not found.');
  return new ObjectId(id);
}

app.get('/api/health', (_req, res) => res.json({ status: 'ok', databaseConfigured: Boolean(process.env.MONGODB_URI?.trim()) }));
app.get('/api/account', async (req, res) => {
  const account = await currentAccount(req);
  res.json({ user: account ? publicUser(account) : null });
});

app.post('/api/register', async (req, res) => {
  const { name, email, password } = credentials.extend({ name: z.string().trim().min(2).max(60) }).parse(req.body);
  const { users } = await collections();
  const salt = randomBytes(16).toString('hex');
  const key = await deriveKey(password, salt, 64) as Buffer;
  const account = { _id: new ObjectId(), name, email, passwordHash: `${salt}:${key.toString('hex')}` };
  try {
    await users.insertOne(account);
  } catch (error) {
    if (!duplicate(error)) throw error;
    throw new ApiError(409, 'That email already has a QuickLift account.');
  }
  res.status(201).json({ user: await signIn(res, account, cookieToken(req)) });
});

app.post('/api/login', async (req, res) => {
  const { email, password } = credentials.parse(req.body);
  const { users } = await collections();
  const account = await users.findOne({ email });
  const [salt, hash] = (account?.passwordHash ?? `${'0'.repeat(32)}:${'0'.repeat(128)}`).split(':');
  const key = await deriveKey(password, salt, 64) as Buffer;
  if (!timingSafeEqual(key, Buffer.from(hash, 'hex')) || !account) {
    throw new ApiError(401, 'The email or password is incorrect.');
  }
  res.json({ user: await signIn(res, account, cookieToken(req)) });
});

app.post('/api/logout', async (req, res) => {
  const token = cookieToken(req);
  if (token) {
    const { sessions } = await collections();
    await sessions.deleteOne({ tokenHash: hashToken(token) });
  }
  res.clearCookie(sessionCookie, cookieOptions).json({ user: null });
});

app.get('/api/places', async (req, res) => {
  const query = z.string().trim().min(3).max(100).parse(req.query.q);
  res.json(await findPlaces(query));
});

app.post('/api/rides/routes', async (req, res) => {
  const { from, to } = z.object({ from: placeSchema, to: placeSchema }).parse(req.body);
  res.json({ routes: await findRoutes(from, to) });
});

app.post('/api/rides/quote', async (req, res) => {
  const { token, stops, seats } = z.object({ token: routeToken, seats: seatCount, stops: z.array(placeSchema).max(12) }).parse(req.body);
  res.json(await reviewRoute(token, stops, seats));
});

app.get('/api/rides', async (req, res) => {
  const { from, to, pickupKey, dropoffKey, date, seats } = z.object({
    from: z.string().trim().min(1).max(150), to: z.string().trim().min(1).max(150),
    pickupKey: placeKey.optional(), dropoffKey: placeKey.optional(), date: z.iso.date(), seats: z.coerce.number().int().min(1).max(4),
  }).parse(req.query);
  const fromKey = pickupKey ?? `city:${placeNameKey(from)}`;
  const toKey = dropoffKey ?? `city:${placeNameKey(to)}`;
  if (fromKey === toKey) throw new ApiError(400, 'Choose two different places.');
  const { rides } = await collections();
  const candidates = rides.find({ date: { $lte: date }, status: 'scheduled', departure: { $gt: new Date() }, remainingSeats: { $gte: seats },
    $or: [{ stopKeys: { $all: [fromKey, toKey] } }, { stopKeys: { $exists: false }, 'route.from': from, 'route.to': to }],
  }).sort({ departure: 1 });
  const matches = [];
  for await (const ride of candidates) {
    const segment = findSegment(ride, fromKey, toKey);
    if (!segment) continue;
    const result = publicRide(ride, segment);
    if (dateInIndia(new Date(result.departure)) === date) matches.push(result);
  }
  res.json({ rides: matches.sort((a, b) => a.departure.localeCompare(b.departure)).slice(0, 40) });
});

app.post('/api/rides', async (req, res) => {
  const account = await requireAccount(req);
  const { token, date, time, vehicle, price } = z.object({ token: routeToken,
    date: z.iso.date(), time: z.iso.time({ precision: -1 }), vehicle: z.enum(vehicles), price: z.number().int() }).parse(req.body);
  const quote = readQuote(token);
  const driver = publicUser(account);
  const { rides } = await collections();
  const previous = await rides.findOne({ 'driver.id': driver.id, quoteId: quote.id });
  if (previous) return res.json({ ride: publicRide(previous) });
  const departure = new Date(`${date}T${time}:00+05:30`);
  if (departure <= new Date() || date > dateInIndia(new Date(Date.now() + 15 * 86400000))) {
    throw new ApiError(400, 'Choose a future departure within the next 15 days.');
  }
  const { minimum, maximum } = fareRange(quote.route.distanceMeters, quote.seats);
  if (price < minimum || price > maximum) throw new ApiError(400, 'Choose a price within the displayed fare range.');
  const ride: StoredRide = { _id: new ObjectId(), driver, route: quote.route, quoteId: quote.id,
    date, departure, vehicle, price, seats: quote.seats, remainingSeats: quote.seats, reservations: [], status: 'scheduled',
    stopKeys: [...new Set(quote.route.stops.flatMap(stopSearchKeys))] };
  try {
    await rides.insertOne(ride);
  } catch (error) {
    if (!duplicate(error)) throw error;
    const existing = await rides.findOne({ 'driver.id': driver.id, quoteId: quote.id });
    if (!existing) throw error;
    return res.json({ ride: publicRide(existing) });
  }
  res.status(201).json({ ride: publicRide(ride) });
});

app.post('/api/rides/:id/book', async (req, res) => {
  const account = await requireAccount(req);
  const id = parseRideId(req.params.id);
  const { seats, segment: requestedSegment } = z.object({ seats: seatCount, segment: segmentInput.optional() }).parse(req.body);
  const { rides } = await collections();
  const ride = await rides.findOne({ _id: id });
  if (!ride) throw new ApiError(404, 'Ride not found.');
  if (ride.driver.id === account._id.toHexString()) throw new ApiError(400, 'You are the driver of this ride.');
  const segment = requestedSegment ?? { pickupIndex: 0, dropoffIndex: (ride.route.stops?.length ?? 2) - 1 };
  const total = publicRide(ride, segment).price * seats;
  const updated = await rides.findOneAndUpdate({ _id: id, status: 'scheduled', departure: { $gt: new Date() },
    remainingSeats: { $gte: seats }, reservations: { $not: { $elemMatch: { passengerId: account._id, cancelled: false } } } },
  { $inc: { remainingSeats: -seats }, $push: { reservations: { _id: new ObjectId(), passengerId: account._id, seats, total, segment, cancelled: false } } },
  { returnDocument: 'after' });
  if (!updated) {
    const latest = await rides.findOne({ _id: id });
    const existing = latest?.reservations.find(item => item.passengerId.equals(account._id) && !item.cancelled);
    if (latest?.status === 'scheduled' && existing) {
      const previous = existing.segment ?? { pickupIndex: 0, dropoffIndex: (latest.route.stops?.length ?? 2) - 1 };
      if (existing.seats !== seats || previous.pickupIndex !== segment.pickupIndex || previous.dropoffIndex !== segment.dropoffIndex) {
        throw new ApiError(409, 'You already have a booking for this ride.');
      }
      return res.json({ booking: { ride: publicRide(latest, previous), seats, total: existing.total, cancelled: false } });
    }
    throw new ApiError(409, 'This ride no longer has enough available seats.');
  }
  res.status(201).json({ booking: { ride: publicRide(updated, segment), seats, total, cancelled: false } });
});

app.get('/api/activity', async (req, res) => {
  const account = await requireAccount(req);
  const { rides } = await collections();
  const rows = await rides.find({ $or: [{ 'driver.id': account._id.toHexString() },
    { 'reservations.passengerId': account._id }] }).sort({ departure: -1 }).limit(100).toArray();
  res.json({ published: rows.filter(ride => ride.driver.id === account._id.toHexString()).map(ride => publicRide(ride)),
    bookings: rows.flatMap(ride => ride.reservations.filter(item => item.passengerId.equals(account._id))
      .map(item => ({ ride: publicRide(ride, item.segment), seats: item.seats, total: item.total, cancelled: item.cancelled || ride.status === 'cancelled' }))) });
});

app.post('/api/rides/:id/cancel-booking', async (req, res) => {
  const account = await requireAccount(req);
  const id = parseRideId(req.params.id);
  const { rides } = await collections();
  const match = { passengerId: account._id, cancelled: false };
  const ride = await rides.findOne({ _id: id, reservations: { $elemMatch: match } });
  const booking = ride?.reservations.find(item => item.passengerId.equals(account._id) && !item.cancelled);
  if (!booking) throw new ApiError(404, 'Active booking not found.');
  const result = await rides.updateOne({ _id: id, status: 'scheduled', departure: { $gt: new Date() },
    reservations: { $elemMatch: { ...match, _id: booking._id } } },
  { $inc: { remainingSeats: booking.seats }, $set: { 'reservations.$.cancelled': true } });
  if (!result.modifiedCount) throw new ApiError(409, 'This booking can no longer be cancelled.');
  res.json({ cancelled: true });
});

app.post('/api/rides/:id/cancel', async (req, res) => {
  const account = await requireAccount(req);
  const id = parseRideId(req.params.id);
  const { rides } = await collections();
  const result = await rides.updateOne({ _id: id, 'driver.id': account._id.toHexString(), status: 'scheduled',
    departure: { $gt: new Date() } }, { $set: { status: 'cancelled' } });
  if (!result.modifiedCount) throw new ApiError(409, 'This ride can no longer be cancelled.');
  res.json({ cancelled: true });
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'QuickLift endpoint not found.' }));
const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof ApiError) return void res.status(error.status).json({ error: error.message });
  if (error instanceof z.ZodError) {
    const field = error.issues[0]?.path.join(' ');
    return void res.status(400).json({ error: field ? `Check the ${field} field and try again.` : 'Check the submitted details.' });
  }
  if (error?.type === 'entity.parse.failed' || error?.type === 'entity.too.large') {
    return void res.status(error.status).json({ error: 'The request could not be read.' });
  }
  console.error('QuickLift request failed:', error instanceof Error ? error.name : 'UnknownError');
  res.status(500).json({ error: 'QuickLift could not complete this request.' });
};
app.use(handleError);

app.listen(apiPort, '127.0.0.1', error => {
  if (error) throw error;
  console.log(`QuickLift API · http://127.0.0.1:${apiPort}`);
});
