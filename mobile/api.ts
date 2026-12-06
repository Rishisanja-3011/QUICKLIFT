export type Account = { token: string; username: string };

export type Ride = {
  id: number;
  pickup: string;
  dropoff: string;
  pickup_stop_id: number | null;
  drop_stop_id: number | null;
  date: string;
  time: string;
  seats: number;
  vehicle: string | null;
  status: 'scheduled' | 'in_progress';
  price_per_seat: string;
};

export type Booking = {
  id: number;
  ride_id: number;
  pickup: string;
  dropoff: string;
  seats: number;
  total: string;
};

export type City = { name: string; state: string | null; latitude: number; longitude: number };

export type PublishedRide = {
  id: number; from: string; to: string; date: string; time: string; vehicle: string | null;
  status: string; seats: number; booked_seats: number; can_cancel: boolean;
};

export type Activity = {
  published: PublishedRide[];
  bookings: (Booking & { date: string; time: string; driver: string; status: string; can_cancel: boolean })[];
};

export type Passenger = {
  id: number; name: string; username: string; phone: string | null;
  pickup: string; dropoff: string; seats: number; status: string;
};

export type PublishedReceipt = {
  id: number; distance_km: number; total_price: number; price_per_seat: number; stop_count: number;
};

export type FareReview = {
  token: string;
  seat_fares: Record<number, { recommended: string; minimum: string; maximum: string }>;
};

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const apiUrl = process.env.EXPO_PUBLIC_API_URL?.trim().replace(/\/+$/, '')
  || (__DEV__ ? 'http://127.0.0.1:5000' : '');

async function request<T>(path: string, account?: Account, body?: object, timeoutMs = 12000): Promise<T> {
  if (!apiUrl || (!__DEV__ && !apiUrl.startsWith('https://'))) {
    throw new Error('Configure a QuickLift HTTPS server for this build.');
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${apiUrl}/api/mobile/v1${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        Accept: 'application/json',
        ...(body && { 'Content-Type': 'application/json' }),
        ...(account && { Authorization: `Bearer ${account.token}` }),
      },
      body: body && JSON.stringify(body),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) {
      throw new ApiError(data?.error || 'The QuickLift server could not complete the request.', response.status);
    }
    return data as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (controller.signal.aborted && body && account) {
      throw new Error('The request took too long. Check My Rides before trying again.');
    }
    throw new Error(__DEV__
      ? 'Could not reach QuickLift. Check that Flask is running on the laptop and USB forwarding is on.'
      : 'Could not reach QuickLift. Check your connection and try again.');
  } finally {
    clearTimeout(timeout);
  }
}

export function signIn(username: string, password: string) {
  return request<Account>('/login', undefined, { username, password });
}

export async function findRides(account: Account, from: string, to: string, date: string) {
  const params = new URLSearchParams({ from, to, date });
  const result = await request<{ rides: Ride[] }>(`/rides?${params}`, account);
  return result.rides;
}

export async function reserveSeats(account: Account, ride: Ride, seats: number) {
  const result = await request<{ booking: Booking }>(`/rides/${ride.id}/bookings`, account, {
    pickup_stop_id: ride.pickup_stop_id,
    drop_stop_id: ride.drop_stop_id,
    seat_count: seats,
  });
  return result.booking;
}

export async function lookupCities(account: Account, query: string) {
  const result = await request<{ cities: City[] }>(`/cities?q=${encodeURIComponent(query)}`, account);
  return result.cities;
}

export function reviewRideFare(account: Account, start: City, end: City) {
  return request<FareReview>('/rides/review-fare', account, {
    leaving_from: start.name, going_to: end.name, start_lat: start.latitude, start_lon: start.longitude,
    dest_lat: end.latitude, dest_lon: end.longitude,
  }, 90000);
}

export async function publishRide(account: Account, review: FareReview, date: string, time: string,
  vehicle: string, seats: number, pricePerSeat: string) {
  const result = await request<{ ride: PublishedReceipt }>('/rides', account, {
    plan_token: review.token, date, time, vehicle, seats, price_per_seat: pricePerSeat,
  }, 90000);
  return result.ride;
}

export function getActivity(account: Account) {
  return request<Activity>('/activity', account);
}

export async function getPassengers(account: Account, rideId: number) {
  const result = await request<{ passengers: Passenger[] }>(`/rides/${rideId}/passengers`, account);
  return result.passengers;
}

export function cancelBooking(account: Account, bookingId: number) {
  return request<{ message: string }>(`/bookings/${bookingId}/cancel`, account, {});
}

export function cancelRide(account: Account, rideId: number) {
  return request<{ message: string }>(`/rides/${rideId}/cancel`, account, {}, 90000);
}
