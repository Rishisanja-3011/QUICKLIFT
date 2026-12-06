import { useState } from 'react';
import { Alert, Text, TextInput, View } from 'react-native';
import { cancelBooking, cancelRide, getActivity, getPassengers, lookupCities, publishRide, reviewRideFare } from './api';
import type { Account, Activity, City, FareReview, Passenger, PublishedReceipt, PublishedRide } from './api';
import { Button, fare, styles } from './ui';

type Workflow = {
  account: Account;
  pending: boolean;
  run: (action: () => Promise<void>) => Promise<void>;
};

const vehicles = ['Sedan / Honda City', 'SUV / Toyota Fortuner', 'Hatchback / Swift', 'Electric / Tesla Model 3'];
const statusLabel = (status: string) => status === 'in_progress'
  ? 'In progress' : status.charAt(0).toUpperCase() + status.slice(1);

function Field({ label, value, onChange, placeholder, editable = true }: {
  label: string; value: string; onChange: (text: string) => void; placeholder?: string; editable?: boolean;
}) {
  return <>
    <Text style={styles.label}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={onChange} style={styles.input}
      placeholder={placeholder} placeholderTextColor="#94a3b8" editable={editable} />
  </>;
}

function CityField({ label, city, onSelect, account, pending, run }: Workflow & {
  label: string; city: City | null; onSelect: (city: City | null) => void;
}) {
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<City[] | null>(null);
  return <>
    <Field label={label} value={city?.name ?? query} placeholder="City name" editable={!pending} onChange={(value) => {
      setQuery(value);
      setMatches(null);
      onSelect(null);
    }} />
    {!city && <Button label={`Search ${label.toLowerCase()}`} secondary disabled={pending || query.trim().length < 3}
      onPress={() => { void run(async () => setMatches(await lookupCities(account, query.trim()))); }} />}
    {matches?.length === 0 && <Text style={styles.muted}>No matching cities.</Text>}
    {matches?.map((match) => (
      <Button key={`${match.name}-${match.latitude}-${match.longitude}`}
        label={match.state && match.state !== match.name ? `${match.name}, ${match.state}` : match.name}
        secondary disabled={pending} onPress={() => {
          onSelect(match);
          setQuery(match.name);
          setMatches(null);
        }} />
    ))}
  </>;
}

export function PublishScreen({ account, pending, run, onViewActivity, revealTop }: Workflow & {
  onViewActivity: () => void; revealTop: () => void;
}) {
  const [start, setStart] = useState<City | null>(null);
  const [end, setEnd] = useState<City | null>(null);
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [vehicle, setVehicle] = useState(vehicles[0]);
  const [seats, setSeats] = useState(1);
  const [receipt, setReceipt] = useState<PublishedReceipt | null>(null);
  const [review, setReview] = useState<FareReview | null>(null);
  const [price, setPrice] = useState('');
  const range = review?.seat_fares[seats];
  const amount = Number(price);
  const validPrice = range && /^\d+(?:\.\d{0,2})?$/.test(price)
    && amount >= Number(range.minimum) && amount <= Number(range.maximum);

  function adjustFare(change: number) {
    if (!range) return;
    const current = Number.isFinite(amount) && price ? amount : Number(range.recommended);
    const next = Math.min(Number(range.maximum), Math.max(Number(range.minimum), current + change));
    setPrice(next.toFixed(2));
  }

  if (receipt) {
    return <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.heading}>Ride published</Text>
      <Text style={styles.route}>{start?.name} → {end?.name}</Text>
      <Text style={styles.muted}>{receipt.distance_km} km · {receipt.stop_count} route stops</Text>
      <Text style={styles.label}>{fare(receipt.price_per_seat)} per seat · {fare(receipt.total_price)} total fare</Text>
      <Button label="View my rides" onPress={onViewActivity} disabled={pending} />
    </View>;
  }

  return <View style={styles.card}>
    <Text accessibilityRole="header" style={styles.heading}>Publish a ride</Text>
    <CityField label="Start city" city={start} onSelect={(city) => { setStart(city); setReview(null); }}
      account={account} pending={pending} run={run} />
    <CityField label="Destination city" city={end} onSelect={(city) => { setEnd(city); setReview(null); }}
      account={account} pending={pending} run={run} />
    <Field label="Departure date" value={date} onChange={setDate} placeholder="YYYY-MM-DD" editable={!pending} />
    <Field label="Departure time" value={time} onChange={setTime} placeholder="HH:MM (24-hour)" editable={!pending} />
    <Text style={styles.label}>Vehicle</Text>
    {vehicles.map((option) => <Button key={option} label={option} secondary={option !== vehicle}
      disabled={pending} onPress={() => setVehicle(option)} />)}
    <Text style={styles.label}>Available seats</Text>
    <View style={styles.counter}>
      {[1, 2, 3, 4].map((number) => <Button key={number} label={String(number)} secondary={seats !== number}
        disabled={pending} onPress={() => {
          if (seats === number) return;
          setSeats(number);
          setPrice(review?.seat_fares[number].recommended ?? '');
        }} />)}
    </View>
    <Button label={review ? 'Refresh fare' : 'Review fare'} secondary={!!review}
      disabled={pending || !start || !end} onPress={() => {
        if (!start || !end) return;
        void run(async () => {
          const result = await reviewRideFare(account, start, end);
          setReview(result);
          setPrice(result.seat_fares[seats].recommended);
        });
      }} />
    {review && range && <>
      <Text style={styles.label}>Fare per seat (₹)</Text>
      <TextInput accessibilityLabel="Fare per seat in rupees" keyboardType="decimal-pad" value={price}
        onChangeText={setPrice} style={styles.input} editable={!pending} />
      <Text style={styles.muted}>Recommended {fare(range.recommended)} · Allowed {fare(range.minimum)} to {fare(range.maximum)}</Text>
      <View style={styles.counter}>
        <Button label="− ₹1" secondary disabled={pending || (!!price && amount <= Number(range.minimum))}
          onPress={() => adjustFare(-1)} />
        <Button label="+ ₹1" secondary disabled={pending || amount >= Number(range.maximum)}
          onPress={() => adjustFare(1)} />
      </View>
      <Button label="Publish ride" disabled={pending || !validPrice || !date.trim() || !time.trim()} onPress={() => {
        void run(async () => {
          setReceipt(await publishRide(account, review, date.trim(), time.trim(), vehicle, seats, price));
          revealTop();
        });
      }} />
    </>}
  </View>;
}

function confirm(title: string, message: string, action: () => void) {
  Alert.alert(title, message, [
    { text: 'Keep it', style: 'cancel' },
    { text: 'Confirm cancellation', style: 'destructive', onPress: action },
  ]);
}

export function ActivityScreen({ account, pending, run, activity, setActivity, revealTop }: Workflow & {
  activity: Activity | null; setActivity: (activity: Activity) => void; revealTop: () => void;
}) {
  const [manifest, setManifest] = useState<{ ride: PublishedRide; passengers: Passenger[] } | null>(null);
  const [notice, setNotice] = useState('');

  function cancel(action: () => Promise<{ message: string }>) {
    setNotice('');
    void run(async () => {
      const result = await action();
      setNotice(result.message);
      revealTop();
      setActivity(await getActivity(account));
    });
  }

  if (manifest) {
    return <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.heading}>Passengers</Text>
      <Text style={styles.route}>{manifest.ride.from} → {manifest.ride.to}</Text>
      {manifest.passengers.length === 0 && <Text style={styles.muted}>No passengers have booked this ride.</Text>}
      {manifest.passengers.map((passenger) => <View key={passenger.id} style={styles.card}>
        <Text style={styles.label}>{passenger.name} · @{passenger.username}</Text>
        <Text style={styles.muted}>{passenger.pickup} → {passenger.dropoff}</Text>
        <Text style={styles.muted}>{passenger.seats} seat(s) · {statusLabel(passenger.status)}</Text>
        {!!passenger.phone && <Text selectable style={styles.muted}>{passenger.phone}</Text>}
      </View>)}
      <Button label="Back to my rides" secondary onPress={() => setManifest(null)} />
    </View>;
  }

  return <>
    <Text accessibilityRole="header" style={styles.heading}>My Rides</Text>
    <Button label="Refresh rides" secondary disabled={pending} onPress={() => {
      void run(async () => setActivity(await getActivity(account)));
    }} />
    {!!notice && <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text>}
    {activity && <>
      <Text accessibilityRole="header" style={styles.section}>Published rides</Text>
      {activity.published.length === 0 && <Text style={styles.muted}>You haven’t published a ride yet.</Text>}
      {activity.published.map((ride) => <View style={styles.card} key={ride.id}>
        <Text style={styles.route}>{ride.from} → {ride.to}</Text>
        <Text style={styles.muted}>{ride.date} · {ride.time} · {statusLabel(ride.status)}</Text>
        <Text style={styles.label}>{ride.booked_seats} booked · {ride.seats} seats available</Text>
        <Button label="View passengers" secondary disabled={pending} onPress={() => {
          void run(async () => {
            setManifest({ ride, passengers: await getPassengers(account, ride.id) });
            revealTop();
          });
        }} />
        {ride.can_cancel && <Button label="Cancel ride" secondary disabled={pending} onPress={() => {
          confirm('Cancel this ride?', 'This will cancel reservations for all passengers on the ride.',
            () => cancel(() => cancelRide(account, ride.id)));
        }} />}
      </View>)}

      <Text accessibilityRole="header" style={styles.section}>My bookings</Text>
      {activity.bookings.length === 0 && <Text style={styles.muted}>You haven’t booked a ride yet.</Text>}
      {activity.bookings.map((booking) => <View style={styles.card} key={booking.id}>
        <Text style={styles.route}>{booking.pickup} → {booking.dropoff}</Text>
        <Text style={styles.muted}>{booking.date} · {booking.time} · {statusLabel(booking.status)}</Text>
        <Text style={styles.muted}>Driver @{booking.driver}</Text>
        <Text style={styles.label}>{booking.seats} seat(s) · {fare(booking.total)}</Text>
        {booking.can_cancel && <Button label="Cancel booking" secondary disabled={pending} onPress={() => {
          confirm('Cancel this booking?', 'Your seats will be released to other passengers.',
            () => cancel(() => cancelBooking(account, booking.id)));
        }} />}
      </View>)}
    </>}
  </>;
}
