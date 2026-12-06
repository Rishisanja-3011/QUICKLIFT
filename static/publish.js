const byId = id => document.getElementById(id);
const form = byId('rideForm');
const locations = {start: null, end: null};
const suggestedByRoute = new Map();
// Keep common names for these meeting points available during provider outages.
const localLandmarks = [
    {
        osmId: 1072217829,
        aliases: ['maruti solaris', 'maruti solaries', 'maruti solaris anand', 'maruti solaris mall anand'],
        name: 'Maruti Solaris Mall, Anand',
        label: 'Maruti Solaris Mall, Anand, Gujarat',
        latitude: 22.5414081,
        longitude: 72.9466962,
    },
    {
        osmId: 1340566550,
        aliases: ['charusat', 'charusat university', 'charusat changa', 'charotar university',
            'charotar university of science and technology', 'charotar university of science and technology charusat'],
        name: 'CHARUSAT University, Changa',
        label: 'CHARUSAT University, Changa, Gujarat',
        latitude: 22.6012136,
        longitude: 72.8201243,
    },
];
const regionTypes = new Set(['country', 'state', 'county']);
let routes = [];
let selectedRoute = 0;
let stops = [];
let review = null;
let stage = 'places';
let revision = 0;
let map;
let layers;

const currency = new Intl.NumberFormat('en-IN', {style: 'currency', currency: 'INR'});
const duration = minutes => minutes >= 60
    ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
const distance = km => `${km.toLocaleString('en-IN', {maximumFractionDigits: 2})} km`;
const tollLabel = tolls => {
    if (tolls.status === 'detected') return 'Toll detected · price unavailable';
    return 'Toll information unavailable';
};
const routeStats = route => `${distance(route.distance_km)} · ${duration(route.duration_minutes)}`;

function notice(id, message, error = false) {
    const element = byId(id);
    element.textContent = message;
    element.dataset.error = error;
    element.hidden = !message;
}

async function post(url, payload) {
    const response = await fetch(url, {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Accept: 'application/json'},
        body: JSON.stringify(payload),
    });
    if (response.redirected || response.status === 401) {
        throw new Error('Your session has ended. Sign in again to continue.');
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
    return data;
}

function showStage(next) {
    stage = next;
    byId('routeLayout').hidden = next === 'places';
    byId('choosePanel').hidden = next !== 'routes';
    byId('stopsPanel').hidden = next !== 'stops';
    byId('reviewPanel').hidden = next !== 'review';
    byId('publishDetails').hidden = next !== 'review';
    byId('ride_date').disabled = next !== 'review';
    byId('ride_time').disabled = next !== 'review';
    byId('seatPrice').disabled = next !== 'review';
}

function redrawMap() {
    if (!window.L) {
        notice('routeNotice', 'The map could not load. Route details and stops can still be reviewed.', true);
        return;
    }
    if (!map) {
        map = L.map('routeMap');
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · Routing by OSRM',
        }).addTo(map);
        layers = L.featureGroup().addTo(map);
    }
    layers.clearLayers();
    if (stage === 'routes') {
        routes.forEach((route, index) => {
            const active = index === selectedRoute;
            const layer = L.geoJSON(route.geometry, {
                style: {color: active ? '#087fd1' : '#697986', weight: active ? 7 : 5, opacity: active ? 1 : .72},
            }).addTo(layers);
            layer.on('click', () => chooseRoute(index));
        });
        layers.getLayers()[selectedRoute].bringToFront();
    } else {
        const current = stage === 'review' ? review.route : routes[selectedRoute];
        if (stage === 'review' && stops.length) {
            L.geoJSON(routes[selectedRoute].geometry, {
                style: {color: '#667784', weight: 6, dashArray: '6 8', opacity: .8},
            }).addTo(layers);
        }
        L.geoJSON(current.geometry, {style: {color: '#087fd1', weight: 6}}).addTo(layers);
    }
    const route = stage === 'review' ? review.route : routes[selectedRoute];
    const coordinates = route.geometry.coordinates;
    const first = coordinates[0];
    const last = coordinates[coordinates.length - 1];
    const points = stage === 'review' ? review.stops : [
        {...locations.start, latitude: first[1], longitude: first[0]},
        ...(stage === 'stops' ? stops : []),
        {...locations.end, latitude: last[1], longitude: last[0]},
    ];
    points.forEach((point, index) => {
        const label = document.createElement('span');
        label.textContent = point.stop_name || point.name;
        const endpoint = index === 0 || index === points.length - 1;
        L.circleMarker([point.latitude, point.longitude], {
            radius: endpoint ? 7 : 6, color: '#fff', fillColor: endpoint ? '#145b84' : '#af5710', fillOpacity: 1,
        }).bindTooltip(label).addTo(layers);
    });
    map.invalidateSize();
    map.fitBounds(layers.getBounds(), {padding: [25, 25], maxZoom: 14});
}

function chooseRoute(index) {
    if (index !== selectedRoute) {
        stops = [];
        byId('customStop').value = '';
    }
    selectedRoute = index;
    Array.from(byId('routeChoices').children).forEach((choice, number) => {
        choice.setAttribute('aria-pressed', number === index);
    });
    redrawMap();
}

function placeChanged(key, point) {
    locations[key] = point;
    revision++;
    routes = [];
    stops = [];
    review = null;
    showStage('places');
    notice('routeNotice', '');
    byId('findRoutes').hidden = !(locations.start && locations.end);
    byId('findRoutes').disabled = false;
    if (locations.start && locations.end) loadRoutes();
}

async function loadRoutes() {
    const requestRevision = ++revision;
    byId('findRoutes').disabled = true;
    notice('routeNotice', 'Finding driving routes and checking mapped tolls…');
    try {
        const data = await post(form.dataset.routes, locations);
        if (requestRevision !== revision) return;
        routes = data.routes;
        byId('routeChoices').replaceChildren(...routes.map((route, index) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'route-option';
            const title = document.createElement('strong');
            title.textContent = index === 0 ? 'Recommended route' : `Alternative ${index}`;
            const details = document.createElement('span');
            details.textContent = routeStats(route);
            const tolls = document.createElement('span');
            tolls.textContent = tollLabel(route.tolls);
            button.append(title, details, tolls);
            if (route.via.length) {
                const via = document.createElement('span');
                via.textContent = `Via ${route.via.join(' and ')}`;
                button.append(via);
            }
            button.addEventListener('click', () => chooseRoute(index));
            return button;
        }));
        byId('findRoutes').hidden = true;
        showStage('routes');
        notice('routeNotice', '');
        chooseRoute(0);
    } catch (error) {
        if (requestRevision === revision) notice('routeNotice', error.message, true);
    } finally {
        if (requestRevision === revision) byId('findRoutes').disabled = false;
    }
}

function placeSearchResult(feature) {
    const place = feature.properties;
    if (regionTypes.has(place.type)) return null;
    const landmark = localLandmarks.find(point => place.osm_type === 'W' && place.osm_id === point.osmId);
    if (landmark) return landmark;

    const placeName = place.name || place.city;
    const [longitude, latitude] = feature.geometry?.coordinates || [];
    if (!placeName || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    const locality = place.city || place.town || place.village;
    const name = [...new Set([placeName, locality].filter(Boolean))].join(', ');
    const label = [...new Set([name, place.state].filter(Boolean))].join(', ');
    return {name, label, latitude, longitude};
}

function bindPlaceSearch(inputId, resultsId, onSelect, onInput = () => {}) {
    const input = byId(inputId);
    const results = byId(resultsId);
    let timer;
    let sequence = 0;

    function close() {
        clearTimeout(timer);
        sequence++;
        results.style.display = 'none';
        results.replaceChildren();
    }

    function showResults(places) {
        for (const {name, label, latitude, longitude} of places) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'sugg-item';
            button.textContent = label;
            button.addEventListener('click', () => {
                input.value = inputId === 'customStop' ? '' : label;
                input.setCustomValidity('');
                close();
                onSelect({name, latitude, longitude});
            });
            results.append(button);
        }
        if (!results.children.length) results.textContent = 'No matching places. Try a nearby road, station or landmark.';
        results.style.display = 'block';
    }

    input.addEventListener('input', () => {
        close();
        onInput();
        const query = input.value.trim();
        if (query.length < 3) return;
        const normalized = [...new Set(query.toLowerCase().match(/[a-z0-9]+/g))].join(' ');
        const landmark = localLandmarks.find(place => place.aliases.includes(normalized)
            || [place.name, place.label].some(label => label.toLowerCase().replaceAll(',', '') === normalized));
        if (landmark) showResults([landmark]);
        const requestSequence = sequence;
        timer = setTimeout(async () => {
            try {
                const url = new URL('https://photon.komoot.io/api/');
                url.search = new URLSearchParams({q: query, limit: 8, countrycode: 'IN'});
                const response = await fetch(url);
                if (!response.ok) throw new Error('Place search is unavailable.');
                const data = await response.json();
                if (requestSequence !== sequence) return;
                const places = data.features.map(placeSearchResult).filter(place => place && place !== landmark);
                showResults(places);
            } catch (error) {
                if (requestSequence !== sequence || landmark) return;
                results.textContent = 'Place search is temporarily unavailable. Try again.';
                results.style.display = 'block';
            }
        }, 350);
    });
    input.addEventListener('keydown', event => {
        if (event.key === 'Escape') close();
    });
    results.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            close();
            input.focus();
        }
    });
    document.addEventListener('click', event => {
        if (!input.parentElement.contains(event.target)) close();
    });
}

function pointProgress(point) {
    const coordinates = routes[selectedRoute].geometry.coordinates;
    const scale = Math.cos(point.latitude * Math.PI / 180);
    let nearest = Infinity;
    let progress = 0;
    for (let index = 1; index < coordinates.length; index++) {
        const [lon, lat] = coordinates[index - 1];
        const [endLon, endLat] = coordinates[index];
        const x = (lon - point.longitude) * scale;
        const y = lat - point.latitude;
        const dx = (endLon - lon) * scale;
        const dy = endLat - lat;
        const lengthSquared = dx * dx + dy * dy;
        if (!lengthSquared) continue;
        const fraction = Math.max(0, Math.min(1, -(x * dx + y * dy) / lengthSquared));
        const offset = (x + fraction * dx) ** 2 + (y + fraction * dy) ** 2;
        if (offset < nearest) {
            nearest = offset;
            progress = index - 1 + fraction;
        }
    }
    return progress;
}

function samePlace(a, b) {
    return Math.hypot(a.latitude - b.latitude, a.longitude - b.longitude) < .001;
}

function stopRow(stop, action, onClick) {
    const row = document.createElement('div');
    row.className = 'route-stop-row';
    const name = document.createElement('span');
    name.textContent = stop.name;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-outline';
    button.textContent = action;
    button.setAttribute('aria-label', `${action} ${stop.name}`);
    button.addEventListener('click', onClick);
    row.append(name, button);
    return row;
}

function renderStops() {
    const selected = byId('addedStops');
    selected.replaceChildren();
    const heading = document.createElement('strong');
    heading.textContent = stops.length ? 'Added stops' : 'Direct ride · no intermediate stops';
    selected.append(heading, ...stops.map(stop => stopRow(stop, 'Remove', () => {
        revision++;
        stops = stops.filter(item => item !== stop);
        notice('routeNotice', '');
        renderStops();
        redrawMap();
    })));

    const suggestions = byId('suggestedStops');
    suggestions.replaceChildren();
    const available = suggestedByRoute.get(routes[selectedRoute].token);
    const list = available?.filter(stop => !stops.some(added => samePlace(added, stop)));
    const label = document.createElement(list?.length ? 'strong' : 'span');
    label.textContent = list?.length ? 'Suggested stops along this route'
        : available ? 'Search above to add another meeting point.' : 'Finding suggested stops…';
    if (!list?.length) label.className = 'route-muted';
    suggestions.append(label, ...(list || []).map(stop => stopRow(stop, 'Add', () => addStop(stop))));
}

function addStop(stop) {
    if (stops.length >= 12 || [locations.start, locations.end, ...stops].some(added => samePlace(added, stop))) {
        notice('routeNotice', 'Choose a different meeting point. You can add up to 12 stops.', true);
        return;
    }
    revision++;
    const progress = pointProgress(stop);
    stops = [...stops, {...stop, progress}].sort((left, right) => left.progress - right.progress);
    notice('routeNotice', '');
    renderStops();
    redrawMap();
}

async function showStops() {
    revision++;
    showStage('stops');
    byId('reviewRoute').disabled = false;
    notice('routeNotice', '');
    renderStops();
    redrawMap();
    const {token} = routes[selectedRoute];
    if (suggestedByRoute.has(token)) return;
    try {
        const data = await post(form.dataset.suggestions, {token});
        suggestedByRoute.set(token, data.stops);
        if (stage === 'stops' && routes[selectedRoute]?.token === token) renderStops();
    } catch (error) {
        if (stage === 'stops' && routes[selectedRoute]?.token === token) {
            byId('suggestedStops').textContent = 'Suggestions are unavailable. You can search for a meeting point.';
        }
    }
}

const seatPrice = byId('seatPrice');

function updateFareButtons() {
    const current = seatPrice.valueAsNumber;
    byId('decreaseFare').disabled = seatPrice.disabled || current <= Number(seatPrice.min);
    byId('increaseFare').disabled = seatPrice.disabled || current >= Number(seatPrice.max);
}

function showSeatPrice() {
    if (!review) return;
    const {recommended, minimum, maximum} = review.seat_fares[byId('seats').value];
    seatPrice.min = minimum;
    seatPrice.max = maximum;
    seatPrice.value = recommended;
    byId('fareRange').textContent = `Recommended ${currency.format(recommended)} · Allowed ${currency.format(minimum)} to ${currency.format(maximum)}`;
    updateFareButtons();
}

function adjustFare(amount) {
    const {recommended, minimum, maximum} = review.seat_fares[byId('seats').value];
    const current = seatPrice.valueAsNumber;
    const price = Number.isFinite(current) ? current : Number(recommended);
    seatPrice.value = Math.min(Number(maximum), Math.max(Number(minimum), price + amount)).toFixed(2);
    updateFareButtons();
}

async function loadReview() {
    const requestRevision = ++revision;
    const original = routes[selectedRoute];
    byId('reviewRoute').disabled = true;
    notice('routeNotice', 'Checking the route through your meeting points…');
    try {
        const result = await post(form.dataset.review, {token: original.token, stops});
        if (requestRevision !== revision) return;
        review = result;
        showStage('review');
        notice('routeNotice', '');
        notice('publishNotice', '');
        byId('reviewStats').textContent = `${routeStats(review.route)} · ${tollLabel(review.route.tolls)}`;
        const changeKm = review.route.distance_km - original.distance_km;
        const changeMinutes = review.route.duration_minutes - original.duration_minutes;
        const changes = [];
        if (Math.abs(changeKm) >= .01) {
            changes.push(`${distance(Math.abs(changeKm))} ${changeKm > 0 ? 'farther' : 'shorter'}`);
        }
        if (changeMinutes) changes.push(`${duration(Math.abs(changeMinutes))} ${changeMinutes > 0 ? 'longer' : 'quicker'}`);
        byId('routeChange').textContent = changes.length
            ? `With your selected stops: ${changes.join(' · ')} than the original route.` : '';
        byId('routeMapLegend').hidden = !stops.length;
        byId('confirmedStops').replaceChildren(...review.stops.map(stop => {
            const item = document.createElement('li');
            item.textContent = stop.stop_name;
            return item;
        }));
        showSeatPrice();
        redrawMap();
    } catch (error) {
        if (requestRevision === revision) notice('routeNotice', error.message, true);
    } finally {
        byId('reviewRoute').disabled = false;
    }
}

bindPlaceSearch('from_city', 'from-results', point => placeChanged('start', point), () => placeChanged('start', null));
bindPlaceSearch('to_city', 'to-results', point => placeChanged('end', point), () => placeChanged('end', null));
bindPlaceSearch('customStop', 'stop-results', addStop);
byId('findRoutes').addEventListener('click', loadRoutes);
byId('chooseRoute').addEventListener('click', showStops);
byId('reviewRoute').addEventListener('click', loadReview);
byId('editStops').addEventListener('click', showStops);
byId('backToRoutes').addEventListener('click', () => {
    revision++;
    notice('routeNotice', '');
    showStage('routes');
    redrawMap();
});
byId('seats').addEventListener('change', showSeatPrice);
seatPrice.addEventListener('input', updateFareButtons);
byId('decreaseFare').addEventListener('click', () => adjustFare(-1));
byId('increaseFare').addEventListener('click', () => adjustFare(1));
showStage('places');

const today = new Date();
const lastDate = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 15);
function localDate(value) {
    const pad = number => String(number).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}
byId('ride_date').min = localDate(today);
byId('ride_date').max = localDate(lastDate);

form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = byId('submitBtn');
    if (stage !== 'review' || !review || button.disabled) return;
    const fields = Object.fromEntries(new FormData(form));
    fields.plan_token = review.token;
    const controls = ['from_city', 'to_city', 'ride_date', 'ride_time', 'vehicle', 'seats', 'seatPrice', 'editStops', 'submitBtn'];
    controls.forEach(id => { byId(id).disabled = true; });
    updateFareButtons();
    notice('publishNotice', 'Publishing your ride…');
    try {
        const result = await post(form.action, fields);
        notice('publishNotice', 'Your ride is published.');
        const link = byId('manageRide');
        link.href = result.manage_url;
        link.hidden = false;
        link.focus();
    } catch (error) {
        notice('publishNotice', error.message, true);
        controls.forEach(id => { byId(id).disabled = false; });
        updateFareButtons();
    }
});
