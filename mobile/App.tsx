import { useRef, useState } from 'react';
import type { ComponentRef } from 'react';
import { StatusBar } from 'expo-status-bar';
import {
  ActivityIndicator, Pressable, ScrollView,
  Text, TextInput, View,
} from 'react-native';
import { ApiError, findRides, getActivity, reserveSeats, signIn } from './api';
import type { Account, Activity, Booking, Ride } from './api';
import { Button, fare, styles } from './ui';
import { PublishScreen, ActivityScreen } from './RideWorkflows';

const tabs = [
  { id: 'find', label: 'Find rides' },
  { id: 'publish', label: 'Publish' },
  { id: 'activity', label: 'My rides' },
] as const;
type Tab = (typeof tabs)[number]['id'];

export default function App() {
  const [account, setAccount] = useState<Account | null>(null);
  const [tab, setTab] = useState<Tab>('find');
  const [activity, setActivity] = useState<Activity | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [date, setDate] = useState('');
  const [rides, setRides] = useState<Ride[] | null>(null);
  const [selected, setSelected] = useState<Ride | null>(null);
  const [seats, setSeats] = useState(1);
  const [booking, setBooking] = useState<Booking | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);

  function clearSession() {
    setAccount(null);
    setTab('find');
    setActivity(null);
    setPassword('');
    setFrom('');
    setTo('');
    setDate('');
    setRides(null);
    setSelected(null);
    setBooking(null);
  }

  async function run(action: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError('');
    try {
      await action();
    } catch (failure) {
      if (account && failure instanceof ApiError && failure.status === 401) clearSession();
      setError(failure instanceof Error ? failure.message : 'Something went wrong. Try again.');
      scroll.current?.scrollTo({ y: 0, animated: true });
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  function submitLogin() {
    void run(async () => {
      setAccount(await signIn(username.trim(), password));
      setPassword('');
    });
  }

  function search() {
    if (!account) return;
    const travelDate = date.trim();
    if (travelDate && !/^\d{4}-\d{2}-\d{2}$/.test(travelDate)) {
      setError('Use YYYY-MM-DD for the travel date.');
      return;
    }
    void run(async () => {
      const result = await findRides(account, from.trim(), to.trim(), travelDate);
      setRides(result);
      setSelected(null);
      setBooking(null);
    });
  }

  function book() {
    if (!account || !selected) return;
    void run(async () => {
      setBooking(await reserveSeats(account, selected, seats));
      setSelected(null);
      setRides(null);
    });
  }

  function openTab(next: Tab) {
    setTab(next);
    setError('');
    revealTop();
    if (next === 'activity' && account) {
      void run(async () => setActivity(await getActivity(account)));
    }
  }

  function revealTop() {
    scroll.current?.scrollTo({ y: 0, animated: false });
  }

  return (
    <View style={styles.screen}>
      <StatusBar style="light" />
      <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.brand}>Quick<Text style={styles.highlight}>Lift</Text></Text>
          {account && <Button label="Sign out" secondary disabled={pending} onPress={() => {
            clearSession();
            setError('');
          }} />}
        </View>

        {account && <View style={styles.nav} accessibilityRole="tablist">
          {tabs.map(({ id, label }) => (
            <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: tab === id, disabled: pending }}
              disabled={pending} onPress={() => openTab(id)} style={[styles.navItem, tab === id && styles.navSelected]}>
              <Text style={[styles.navLabel, tab === id && styles.highlight]}>{label}</Text>
            </Pressable>
          ))}
        </View>}

        {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
        {pending && <ActivityIndicator accessibilityLabel="Working" color="#00f2fe" />}

        {account && tab === 'publish' && <PublishScreen account={account} pending={pending} run={run}
          revealTop={revealTop} onViewActivity={() => openTab('activity')} />}
        {account && tab === 'activity' && <ActivityScreen account={account} pending={pending} run={run}
          revealTop={revealTop} activity={activity} setActivity={setActivity} />}

        {!account && <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>Sign in</Text>
          <Text style={styles.muted}>Use your existing QuickLift username and password.</Text>
          <Text style={styles.label}>Username</Text>
          <TextInput accessibilityLabel="Username" value={username} onChangeText={setUsername}
            style={styles.input} autoCapitalize="none" autoCorrect={false} autoComplete="username" />
          <Text style={styles.label}>Password</Text>
          <TextInput accessibilityLabel="Password" value={password} onChangeText={setPassword}
            style={styles.input} secureTextEntry autoComplete="current-password" onSubmitEditing={submitLogin} />
          <Button label="Sign in" onPress={submitLogin} disabled={pending || !username.trim() || !password} />
        </View>}

        {account && tab === 'find' && !selected && !booking && <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>Find a ride</Text>
          <Text style={styles.label}>Pickup</Text>
          <TextInput accessibilityLabel="Pickup" value={from} onChangeText={setFrom}
            placeholder="City or stop" placeholderTextColor="#94a3b8" style={styles.input} />
          <Text style={styles.label}>Drop-off</Text>
          <TextInput accessibilityLabel="Drop-off" value={to} onChangeText={setTo}
            placeholder="City or stop" placeholderTextColor="#94a3b8" style={styles.input} />
          <Text style={styles.label}>Travel date (optional)</Text>
          <TextInput accessibilityLabel="Travel date" value={date} onChangeText={setDate}
            placeholder="YYYY-MM-DD" placeholderTextColor="#94a3b8" maxLength={10} style={styles.input} />
          <Button label="Find rides" onPress={search} disabled={pending} />
        </View>}

        {tab === 'find' && selected && <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>Reserve a seat</Text>
          <Text style={styles.route}>{selected.pickup} → {selected.dropoff}</Text>
          <Text style={styles.muted}>{selected.date} · {selected.time}</Text>
          <Text style={styles.muted}>{fare(selected.price_per_seat)} per seat · {selected.seats} available</Text>
          <Text style={styles.label}>Seats</Text>
          <View style={styles.counter}>
            <Button label="Remove seat" secondary disabled={pending || seats === 1} onPress={() => setSeats(seats - 1)} />
            <Text accessibilityLiveRegion="polite" style={styles.label}>{seats}</Text>
            <Button label="Add seat" secondary disabled={pending || seats === selected.seats} onPress={() => setSeats(seats + 1)} />
          </View>
          <Button label={`Book for ${fare(selected.price_per_seat, seats)}`} onPress={book} disabled={pending} />
          <Button label="Back to results" secondary disabled={pending} onPress={() => {
            setSelected(null);
            setError('');
          }} />
        </View>}

        {tab === 'find' && booking && <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>Booking confirmed</Text>
          <Text style={styles.route}>{booking.pickup} → {booking.dropoff}</Text>
          <Text style={styles.muted}>Booking #{booking.id} · {booking.seats} {booking.seats === 1 ? 'seat' : 'seats'}</Text>
          <Text style={styles.label}>Total fare {fare(booking.total)}</Text>
          <Button label="Find another ride" onPress={() => setBooking(null)} />
        </View>}

        {account && tab === 'find' && !selected && !booking && rides?.length === 0 && (
          <Text style={styles.muted}>No rides matched. Try another stop or travel date.</Text>
        )}
        {account && tab === 'find' && !selected && !booking && rides?.map((ride) => (
          <View style={styles.card} key={`${ride.id}-${ride.pickup_stop_id}-${ride.drop_stop_id}`}>
            <Text style={styles.route}>{ride.pickup} → {ride.dropoff}</Text>
            <Text style={styles.muted}>{ride.date} · {ride.time}{ride.status === 'in_progress' ? ' · In progress' : ''}</Text>
            <Text style={styles.muted}>{ride.vehicle ? `${ride.vehicle} · ` : ''}{ride.seats} seats available</Text>
            <Text style={styles.label}>{fare(ride.price_per_seat)} per seat</Text>
            <Button label="Select ride" secondary disabled={pending} onPress={() => {
              setSeats(1);
              setSelected(ride);
              setError('');
              scroll.current?.scrollTo({ y: 0, animated: false });
            }} />
          </View>
        ))}
      </ScrollView>
    </View>
  );
}
