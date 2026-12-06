import { MongoClient } from 'mongodb';
import type { ObjectId } from 'mongodb';
import type { Ride, Route, RideSegment } from '../shared/rides.ts';

export class ApiError extends Error {
  constructor(publicStatus: number, message: string) {
    super(message);
    this.status = publicStatus;
  }
  readonly status: number;
}

export type Account = { _id: ObjectId; email: string; name: string; passwordHash: string };
export type Session = { tokenHash: string; accountId: ObjectId; expiresAt: Date };
export type Reservation = { _id: ObjectId; passengerId: ObjectId; seats: number; total: number; cancelled: boolean; segment?: RideSegment };
export type StoredRide = Omit<Ride, 'id' | 'departure' | 'from' | 'to' | 'distanceMeters' | 'durationSeconds' | 'segment' | 'route'> & {
  _id: ObjectId; date: string; departure: Date; route: Route; quoteId: string; reservations: Reservation[]; stopKeys?: string[];
};

let pending: ReturnType<typeof connect> | undefined;

async function connect() {
  const uri = process.env.MONGODB_URI?.trim();
  if (!uri) throw new ApiError(503, 'Add your MongoDB Atlas connection string to server/.env.local to use rides and accounts.');
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
    const db = client.db(process.env.MONGODB_DB || 'quicklift');
    const users = db.collection<Account>('users');
    const sessions = db.collection<Session>('sessions');
    const rides = db.collection<StoredRide>('rides');
    await Promise.all([
      users.createIndex({ email: 1 }, { unique: true }),
      sessions.createIndex({ tokenHash: 1 }, { unique: true }),
      sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      rides.createIndex({ 'driver.id': 1, quoteId: 1 }, { unique: true }),
      rides.createIndex({ 'route.from': 1, 'route.to': 1, date: 1, status: 1, departure: 1 }),
      rides.createIndex({ stopKeys: 1, date: 1, status: 1, departure: 1 }),
      rides.createIndex({ 'reservations.passengerId': 1, departure: -1 }),
    ]);
    return { users, sessions, rides };
  } catch {
    await client.close();
    throw new ApiError(503, 'QuickLift could not connect to MongoDB Atlas. Check the database user and network access.');
  }
}

export function collections() {
  pending ??= connect().catch(error => {
    pending = undefined;
    throw error;
  });
  return pending;
}
