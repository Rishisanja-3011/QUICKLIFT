'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import Image from 'next/image';
import { AnimatePresence, motion, MotionConfig } from 'motion/react';
import { ArrowDownUp, ArrowLeft, ArrowRight, ArrowRightLeft, CalendarDays, CarFront, Check, ChevronDown, CircleUserRound,
  Clock3, MapPin, Minus, Navigation, Pause, Play, Plus, Route as RouteIcon, Search, Users, X } from 'lucide-react';
import { cityPlaces, dateInIndia, placeSearchKey, vehicles, type Booking, type FareQuote, type Place, type Ride, type RouteChoice, type User } from '../shared/rides';
import PlaceField from './place-field';
import RideMap from './ride-map';

const featuredRoutes = [
  { from: 'Ahmedabad', to: 'Vadodara', region: 'Gujarat', color: 'blue' },
  { from: 'Mumbai', to: 'Pune', region: 'Maharashtra', color: 'mint' },
  { from: 'Surat', to: 'Ahmedabad', region: 'Gujarat', color: 'sky' },
];
const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2,
  minimumFractionDigits: 0 });
const fare = (paise: number) => rupees.format(paise / 100);
const departureTime = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
const duration = (seconds: number) => {
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
};

async function request<T>(path: string, body?: object): Promise<T> {
  const response = await fetch(`/api${path}`, body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  } : { cache: 'no-store' });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || 'QuickLift could not complete that request. Try again.');
  return data as T;
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return <dialog ref={ref} aria-labelledby={id} onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="dialog-head"><h2 id={id}>{title}</h2><button className="icon-button" aria-label="Close" onClick={onClose}><X /></button></div>
    {children}
  </dialog>;
}

function HeroScene() {
  const video = useRef<HTMLVideoElement>(null);
  const [enabled, setEnabled] = useState(false);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setEnabled(!media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  return <>
    <div className="scene">
      <Image src="/images/quicklift-road.webp" alt="A blue car on a sunny winding road through green hills" fill preload sizes="(max-width: 720px) 94vw, 55vw" />
      {enabled && <video ref={video} autoPlay muted loop playsInline poster="/images/quicklift-road.webp" aria-hidden="true"
        src="/images/quicklift-road.mp4" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />}
    </div>
    <div aria-hidden="true" className="scene-glint" />
    <div className="journey-chip" aria-hidden="true"><span className="journey-icon"><RouteIcon size={20} /></span><div><strong>Ahmedabad</strong><span className="journey-line" /><strong>Vadodara</strong></div></div>
    {enabled && <button type="button" className="scene-button" aria-label={playing ? 'Pause road video' : 'Play road video'} onClick={() => {
      if (playing) video.current?.pause();
      else void video.current?.play().catch(() => setPlaying(false));
    }}>{playing ? <Pause size={16} /> : <Play size={16} />}</button>}
  </>;
}

export default function QuickLift() {
  const [user, setUser] = useState<User | null>(null);
  const [mode, setMode] = useState<'search' | 'publish'>('search');
  const [from, setFrom] = useState<Place | null>(null);
  const [to, setTo] = useState<Place | null>(null);
  const [date, setDate] = useState('');
  const [seats, setSeats] = useState(1);
  const [time, setTime] = useState('');
  const [vehicle, setVehicle] = useState<string>(vehicles[0]);
  const [choices, setChoices] = useState<RouteChoice[]>([]);
  const [routeIndex, setRouteIndex] = useState(0);
  const [stage, setStage] = useState<'routes' | 'stops' | 'review'>('routes');
  const [stops, setStops] = useState<Place[]>([]);
  const [stopFieldVersion, setStopFieldVersion] = useState(0);
  const [quote, setQuote] = useState<FareQuote | null>(null);
  const [price, setPrice] = useState('');
  const [auth, setAuth] = useState<'login' | 'register' | null>(null);
  const [authError, setAuthError] = useState('');
  const [bookingRide, setBookingRide] = useState<Ride | null>(null);
  const [booked, setBooked] = useState<Booking | null>(null);
  const [result, setResult] = useState<{ from: string; to: string; seats: number; rides: Ride[] } | null>(null);
  const [activity, setActivity] = useState<{ published: Ride[]; bookings: Booking[] } | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [today, setToday] = useState('');
  const resultsRef = useRef<HTMLElement>(null);
  const plannerRef = useRef<HTMLDivElement>(null);
  const activeRoute = choices[routeIndex];
  const mapRoutes = useMemo(() => quote ? [quote.route] : choices.map(choice => choice.route), [choices, quote]);
  const bookingRoutes = useMemo(() => bookingRide?.route ? [bookingRide.route] : [], [bookingRide]);

  useEffect(() => {
    const current = dateInIndia();
    setToday(current);
    setDate(current);
    void request<{ user: User | null }>('/account').then(data => setUser(data.user)).catch(() => {});
  }, []);

  function resetFeedback() { setError(''); setStatus(''); }
  function resetRoute() { setChoices([]); setStops([]); setRouteIndex(0); setQuote(null); setStage('routes'); }
  function changeMode(next: 'search' | 'publish') {
    if (pending) return;
    setMode(next); resetRoute(); setResult(null); setActivity(null); resetFeedback();
  }

  async function run(action: () => Promise<void>, onError = setError) {
    if (pending) return;
    setPending(true); resetFeedback();
    try { await action(); }
    catch (failure) { onError(failure instanceof Error ? failure.message : 'Try again.'); }
    finally { setPending(false); }
  }

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setResult(null); setActivity(null);
    if (!from || !to) { setError('Select a departure and destination from the place suggestions.'); return; }
    if (placeSearchKey(from) === placeSearchKey(to)) { setError('Choose two different places.'); return; }
    if (mode === 'publish') {
      void run(async () => {
        const data = await request<{ routes: RouteChoice[] }>('/rides/routes', { from, to });
        resetRoute(); setChoices(data.routes);
        requestAnimationFrame(() => plannerRef.current?.scrollIntoView({ block: 'nearest' }));
      });
    } else {
      void run(async () => {
        const params = new URLSearchParams({ from: from.name, to: to.name, pickupKey: placeSearchKey(from),
          dropoffKey: placeSearchKey(to), date, seats: String(seats) });
        const data = await request<{ rides: Ride[] }>(`/rides?${params}`);
        setResult({ ...data, from: from.name, to: to.name, seats });
        requestAnimationFrame(() => resultsRef.current?.scrollIntoView({ block: 'nearest' }));
      });
    }
  }

  function submitAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    setAuthError('');
    void run(async () => {
      const data = await request<{ user: User }>(auth === 'register' ? '/register' : '/login', values);
      setUser(data.user); setAuth(null);
    }, setAuthError);
  }

  function openAccount() { setAuthError(''); setAuth('login'); }

  async function loadActivity() {
    const data = await request<{ published: Ride[]; bookings: Booking[] }>('/activity');
    setActivity(data); setResult(null); resetRoute();
    requestAnimationFrame(() => resultsRef.current?.scrollIntoView({ block: 'nearest' }));
  }

  const amount = /^\d+(\.\d{0,2})?$/.test(price) ? Math.round(Number(price) * 100) : NaN;
  const validFare = quote && amount >= quote.fares.minimum && amount <= quote.fares.maximum;
  function adjustFare(change: number) {
    if (!quote) return;
    const next = Math.min(quote.fares.maximum, Math.max(quote.fares.minimum, (Number.isFinite(amount) ? amount : quote.fares.recommended) + change));
    setPrice((next / 100).toFixed(2));
  }

  function reserve() {
    if (!bookingRide || !result) return;
    if (!user) { openAccount(); return; }
    void run(async () => {
      const data = await request<{ booking: Booking }>(`/rides/${bookingRide.id}/book`, { seats: result.seats, segment: bookingRide.segment });
      setBooked(data.booking);
      setResult({ ...result, rides: result.rides.map(ride => ride.id === bookingRide.id ? data.booking.ride : ride) });
    });
  }

  function selectRoute(index: number) {
    if (pending || stage !== 'routes' || index === routeIndex) return;
    setRouteIndex(index); setStops([]); resetFeedback();
  }

  function addStop(place: Place | null) {
    if (!place || pending) return;
    if ([from, to, ...stops].some(point => point && placeSearchKey(point) === placeSearchKey(place))) {
      setError('That place is already on your stop list.'); return;
    }
    if (stops.length >= 12) { setError('You can add up to 12 meeting points.'); return; }
    resetFeedback(); setStops([...stops, place]); setStopFieldVersion(current => current + 1);
  }

  function reviewStops() {
    if (!activeRoute) return;
    void run(async () => {
      const data = await request<FareQuote>('/rides/quote', { token: activeRoute.token, stops, seats });
      setQuote(data); setPrice((data.fares.recommended / 100).toFixed(2)); setStage('review');
    });
  }

  return <MotionConfig reducedMotion="user">
    <header className="site-header"><div className="shell header-inner">
      <a href="#top" className="brand"><span className="brand-icon"><Navigation size={20} fill="currentColor" /></span> QuickLift<span className="brand-dot">.</span></a>
      <nav aria-label="Main navigation">
        <a href="#ride-form" onClick={() => changeMode('search')}><Search size={17} /> <span>Find a ride</span></a>
        {user && <button aria-label="My rides" disabled={pending} onClick={() => void run(loadActivity)}><CalendarDays size={17} /> <span>My rides</span></button>}
      </nav>
      <div className="header-actions">
        {user ? <button className="account-button" aria-label={`Sign out ${user.name}`} title="Sign out" disabled={pending} onClick={() => void run(async () => {
          await request('/logout', {}); setUser(null); setActivity(null); setStatus('Signed out.');
        })}><CircleUserRound size={19} /><span>{user.name.split(' ')[0]}</span></button> :
          <button className="account-button" aria-label="Sign in" onClick={openAccount}><CircleUserRound size={19} /><span>Sign in</span></button>}
        <a className="button button-primary publish-link" href="#ride-form" onClick={() => changeMode('publish')}><Plus size={17} /><span>Offer a ride</span></a>
      </div>
    </div></header>

    <main id="top">
      <section className="hero">
        <div className="shell hero-grid">
          <motion.div className="hero-copy" initial={{ y: 14 }} animate={{ y: 0 }} transition={{ duration: .5 }}>
            <p className="eyebrow"><span /> THE INTERCITY CARPOOL</p>
            <h1>Good roads.<br /><em>Better together.</em></h1>
            <p className="hero-description">Find a seat for your next trip or share your spare seats with people heading the same way.</p>
            <a href="#ride-form" className="text-link" onClick={() => changeMode('search')}>Find your next ride <ArrowRight size={19} /></a>
          </motion.div>
          <motion.div className="hero-art" initial={{ scale: .98 }} animate={{ scale: 1 }} transition={{ duration: .6 }}>
            <HeroScene />
          </motion.div>
        </div>
      </section>

      <div className="shell main-content">
        <section className="ride-card" id="ride-form" aria-label="Plan your ride">
          <div className="mode-toggle" aria-label="Ride planner mode">
            <button type="button" aria-pressed={mode === 'search'} disabled={pending} onClick={() => changeMode('search')}><Search size={17} /> Find a ride</button>
            <button type="button" aria-pressed={mode === 'publish'} disabled={pending} onClick={() => changeMode('publish')}><CarFront size={18} /> Offer a ride</button>
          </div>
          <form onSubmit={submitSearch}>
            <fieldset className="search-fields" disabled={pending}>
              <PlaceField label="Leaving from" value={from} onChange={value => { setFrom(value); resetRoute(); }} icon={<Navigation size={17} />} />
              <button className="swap-button" aria-label="Swap places" type="button" onClick={() => { setFrom(to); setTo(from); resetRoute(); }}><ArrowRightLeft size={18} /><ArrowDownUp size={18} /></button>
              <PlaceField label="Going to" value={to} onChange={value => { setTo(value); resetRoute(); }} icon={<MapPin size={19} />} />
              <label className="field"><span>{mode === 'search' ? 'Travel date' : 'Departure date'}</span><span className="field-control"><CalendarDays size={17} />
                <input type="date" required min={today} value={date} onChange={event => setDate(event.target.value)} /></span></label>
              <label className="field"><span>{mode === 'search' ? 'Passengers' : 'Available seats'}</span><span className="field-control"><Users size={17} />
                <select value={seats} onChange={event => { setSeats(Number(event.target.value)); if (quote) { setQuote(null); setStage('stops'); } }}>
                  {[1, 2, 3, 4].map(value => <option key={value} value={value}>{value} {value === 1 ? 'seat' : 'seats'}</option>)}
                </select><ChevronDown size={14} /></span></label>
              <button className="button button-primary search-submit" type="submit">{mode === 'search' ? <Search size={18} /> : <RouteIcon size={19} />}
                {pending ? 'Working…' : mode === 'search' ? 'Search rides' : 'Find routes'}</button>
            </fieldset>
          </form>
          {error && !bookingRide && <p className="feedback error" role="alert">{error}</p>}
          {status && <p className="feedback success" role="status"><Check size={17} /> {status}</p>}

          <AnimatePresence>{activeRoute && <motion.div ref={plannerRef} className="quote-panel" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            <div className="map-column">
              <RideMap routes={mapRoutes} selected={quote ? 0 : routeIndex} extraStops={stage === 'stops' ? stops : undefined} onRouteSelect={selectRoute} />
              <div className="map-caption"><strong>{(quote?.route ?? activeRoute.route).from} <ArrowRight size={15} /> {(quote?.route ?? activeRoute.route).to}</strong>
                <span>{((quote?.route ?? activeRoute.route).distanceMeters / 1000).toFixed(1)} km · {duration((quote?.route ?? activeRoute.route).durationSeconds)}</span></div>
            </div>
            <div className="route-controls">
              <ol className="planner-steps" aria-label="Ride planning progress">
                <li aria-current={stage === 'routes' ? 'step' : undefined}>Route</li>
                <li aria-current={stage === 'stops' ? 'step' : undefined}>Meeting points</li>
                <li aria-current={stage === 'review' ? 'step' : undefined}>Fare</li>
              </ol>
              {stage === 'routes' && <>
                <h2>Choose a route</h2>
                <div className="route-choices">{choices.map(({ route, via }, index) => <button type="button" key={index}
                  className="route-choice" aria-pressed={routeIndex === index} disabled={pending} onClick={() => selectRoute(index)}>
                  <RouteIcon size={18} /><span><strong>{via.length ? via.join(' / ') : `Route ${index + 1}`}</strong>
                    <small>{(route.distanceMeters / 1000).toFixed(1)} km · {duration(route.durationSeconds)}</small></span>{routeIndex === index && <Check size={17} />}
                </button>)}</div>
                <button className="button button-primary" disabled={pending} onClick={() => { setStage('stops'); resetFeedback(); }}>Continue to stops <ArrowRight size={17} /></button>
              </>}
              {stage === 'stops' && <>
                <button type="button" className="text-link" disabled={pending} onClick={() => { setStage('routes'); resetFeedback(); }}><ArrowLeft size={16} /> Route options</button>
                <h2>Add meeting points</h2>
                <p className="planner-hint">Optional stops let passengers board or get off along the way.</p>
                <fieldset disabled={pending} className="stop-search"><PlaceField key={stopFieldVersion} label="Find a meeting point" value={null} onChange={addStop} placeholder="Search a landmark, station or address" /></fieldset>
                {activeRoute.suggestions.some(place => !stops.some(stop => stop.id === place.id)) && <div className="suggested-stops">
                  {activeRoute.suggestions.filter(place => !stops.some(stop => stop.id === place.id)).map(place => <button key={place.id} type="button" disabled={pending} onClick={() => addStop(place)}><Plus size={14} /> {place.name}</button>)}
                </div>}
                {stops.length > 0 && <ul className="selected-stops" aria-label="Selected meeting points">{stops.map(stop => <li key={stop.id}><MapPin size={16} />
                  <span>{stop.label}</span><button className="icon-button" disabled={pending} type="button" aria-label={`Remove ${stop.name}`} onClick={() => setStops(stops.filter(item => item.id !== stop.id))}><X size={15} /></button></li>)}</ul>}
                <button className="button button-primary" disabled={pending} onClick={reviewStops}>{pending ? 'Reviewing route…' : 'Review stops and fare'} <ArrowRight size={17} /></button>
              </>}
              {stage === 'review' && quote && <>
              <button type="button" className="text-link" disabled={pending} onClick={() => { setQuote(null); setStage('stops'); resetFeedback(); }}><ArrowLeft size={16} /> Edit meeting points</button>
              <h2>Review route and fare</h2>
              <ol className="reviewed-stops" aria-label="Stops in driving order">{quote.route.stops.map((stop, index) => <li key={stop.id}>
                <span aria-hidden="true">{index === 0 ? 'A' : index === quote.route.stops.length - 1 ? 'B' : index}</span><strong>{stop.label}</strong></li>)}</ol>
              {Math.abs(quote.route.distanceMeters - activeRoute.route.distanceMeters) > 200 && <p className="planner-hint">The distance and fare include your selected stops.</p>}
              <form className="publish-form" onSubmit={event => {
              event.preventDefault();
              if (!user) { openAccount(); return; }
              if (!validFare) return;
              void run(async () => {
                await request('/rides', { token: quote.token, date, time, vehicle, price: amount });
                resetRoute(); setStatus('Your ride is listed in QuickLift.');
              });
            }}>
              <div className="publish-fields"><label className="field"><span>Departure time (IST)</span><input type="time" value={time} required onChange={event => setTime(event.target.value)} /></label>
                <label className="field"><span>Vehicle</span><select value={vehicle} onChange={event => setVehicle(event.target.value)}>{vehicles.map(item => <option key={item}>{item}</option>)}</select></label></div>
              <label className="field" htmlFor="fare-amount"><span>Fare per seat (₹)</span></label>
              <div className="fare-controls"><button className="icon-button" type="button" aria-label="Decrease fare by one rupee" disabled={pending || amount <= quote.fares.minimum} onClick={() => adjustFare(-100)}><Minus size={18} /></button>
                <input id="fare-amount" type="text" inputMode="decimal" value={price} onChange={event => setPrice(event.target.value)} aria-describedby="fare-range" required />
                <button className="icon-button" type="button" aria-label="Increase fare by one rupee" disabled={pending || amount >= quote.fares.maximum} onClick={() => adjustFare(100)}><Plus size={18} /></button></div>
              <p id="fare-range">Recommended {fare(quote.fares.recommended)} · Allowed {fare(quote.fares.minimum)}–{fare(quote.fares.maximum)}</p>
              <button className="button button-primary" type="submit" disabled={pending || !validFare}><CarFront size={18} /> {user ? 'List this ride' : 'Sign in to list this ride'}</button>
              </form></>}
            </div>
          </motion.div>}</AnimatePresence>
        </section>

        {(result || activity) && <section ref={resultsRef} className="results" aria-live="polite">
          {result && <><h2>{result.from} <ArrowRight size={23} /> {result.to}</h2>
            {result.rides.length === 0 && <p className="empty-state">No rides match your date and passenger count. Try another date.</p>}
            {result.rides.map((ride, index) => <motion.article initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(index * .035, .2) }} className="result-card" key={ride.id}>
              <span className="result-icon"><CarFront /></span><div><h3>{ride.from} → {ride.to}</h3><p>{departureTime.format(new Date(ride.departure))} · {ride.driver.name} · {ride.vehicle} · {duration(ride.durationSeconds)}</p></div>
              <div className="result-price"><strong>{fare(ride.price)}</strong><p>per seat</p></div>
              <button className="button button-outline" disabled={ride.remainingSeats < result.seats || user?.id === ride.driver.id} onClick={() => { resetFeedback(); setBooked(null); setBookingRide(ride); }}>View ride <ArrowRight size={16} /></button>
            </motion.article>)}
          </>}
          {activity && <><h2>My rides</h2>
            {activity.published.length === 0 && activity.bookings.length === 0 && <p className="empty-state">Your bookings and rides you offer will appear here.</p>}
            {activity.published.map(ride => <article className="result-card activity-card" key={ride.id}>
              <span className="result-icon"><CarFront /></span><div><h3>{ride.from} → {ride.to}</h3><p>{departureTime.format(new Date(ride.departure))} · {ride.status === 'cancelled' ? 'Cancelled' : `${ride.seats - ride.remainingSeats} of ${ride.seats} seats booked`}</p></div>
              {ride.status !== 'cancelled' && Date.parse(ride.departure) > Date.now() && <button className="button button-outline" disabled={pending} onClick={() => {
                if (window.confirm('Cancel this ride and all its bookings?')) void run(async () => { await request(`/rides/${ride.id}/cancel`, {}); await loadActivity(); });
              }}>Cancel ride</button>}
            </article>)}
            {activity.bookings.map((booking, index) => <article className="result-card activity-card" key={`${booking.ride.id}-${index}`}>
              <span className="result-icon"><Users /></span><div><h3>{booking.ride.from} → {booking.ride.to}</h3><p>{departureTime.format(new Date(booking.ride.departure))} · {booking.seats} seat(s) · {fare(booking.total)}{booking.cancelled ? ' · Cancelled' : ''}</p></div>
              {!booking.cancelled && Date.parse(booking.ride.departure) > Date.now() && <button className="button button-outline" disabled={pending} onClick={() => {
                if (window.confirm('Cancel this booking?')) void run(async () => { await request(`/rides/${booking.ride.id}/cancel-booking`, {}); await loadActivity(); });
              }}>Cancel booking</button>}
            </article>)}
          </>}
        </section>}

        <section className="featured" aria-labelledby="featured-heading">
          <div className="section-heading"><h2 id="featured-heading">Popular routes</h2><p>Pick a route to fill in your search.</p></div>
          <div className="featured-grid">{featuredRoutes.map(item => <button className={`featured-card ${item.color}`} key={item.from} disabled={pending} onClick={() => {
            changeMode('search'); setFrom(cityPlaces.find(place => place.name === item.from) ?? null); setTo(cityPlaces.find(place => place.name === item.to) ?? null);
            document.getElementById('ride-form')?.scrollIntoView({ block: 'start' });
          }}><span className="route-card-icon"><MapPin size={23} /></span><span className="featured-copy"><small>{item.region}</small><strong>{item.from} <ArrowRight size={15} /> {item.to}</strong></span><span className="featured-arrow"><ArrowRight size={18} /></span></button>)}</div>
        </section>
      </div>
    </main>

    <footer><div className="shell footer-inner"><a href="#top" className="brand"><span className="brand-icon"><Navigation size={16} fill="currentColor" /></span> QuickLift<span className="brand-dot">.</span></a><span>Intercity ridesharing</span></div></footer>

    {auth && <Modal title={auth === 'login' ? 'Sign in to QuickLift' : 'Create your account'} onClose={() => setAuth(null)}>
      <form className="account-form" onSubmit={submitAccount}>
        {auth === 'register' && <label className="field"><span>Name</span><input name="name" autoComplete="name" required minLength={2} maxLength={60} /></label>}
        <label className="field"><span>Email</span><input name="email" type="email" autoComplete="email" required /></label>
        <label className="field"><span>Password</span><input name="password" type="password" autoComplete={auth === 'register' ? 'new-password' : 'current-password'} required minLength={8} maxLength={128} /></label>
        {authError && <p className="feedback error" role="alert">{authError}</p>}
        <button className="button button-primary" disabled={pending}>{auth === 'login' ? 'Sign in' : 'Create account'} <ArrowRight size={17} /></button>
        <button className="text-link" type="button" disabled={pending} onClick={() => { setAuthError(''); setAuth(auth === 'login' ? 'register' : 'login'); }}>
          {auth === 'login' ? 'Create a QuickLift account' : 'Already have an account? Sign in'}</button>
      </form>
    </Modal>}
    {bookingRide && !auth && <Modal title={booked ? 'Booking confirmed' : `${bookingRide.from} → ${bookingRide.to}`} onClose={() => { setBookingRide(null); setBooked(null); resetFeedback(); }}>
      {booked ? <motion.div className="booking-summary" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}><div className="success-icon"><Check /></div>
        <p>{booked.seats} seat(s) reserved for {fare(booked.total)}.</p><button className="button button-primary" onClick={() => { setBookingRide(null); setBooked(null); void run(loadActivity); }}>View my rides</button></motion.div> :
        <div className="booking-summary">{bookingRoutes.length > 0 && <RideMap routes={bookingRoutes} selected={0} />}
          <p><MapPin size={17} /> Pickup at {bookingRide.from}</p><p><MapPin size={17} /> Drop-off at {bookingRide.to}</p>
          <p><CalendarDays size={17} /> {departureTime.format(new Date(bookingRide.departure))} IST</p><p><Clock3 size={17} /> {duration(bookingRide.durationSeconds)}</p><p><CarFront size={17} /> {bookingRide.driver.name} · {bookingRide.vehicle}</p>
          <p><Users size={17} /> {bookingRide.remainingSeats} available</p>{error && <p className="feedback error" role="alert">{error}</p>}
          <button className="button button-primary" disabled={pending} onClick={reserve}>{user ? `Book ${result?.seats} seat(s) for ${fare(bookingRide.price * (result?.seats ?? 1))}` : 'Sign in to book'}</button>
        </div>}
    </Modal>}
  </MotionConfig>;
}
