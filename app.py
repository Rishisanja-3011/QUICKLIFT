from flask import Flask, request, redirect, render_template, url_for, session, flash, g, jsonify, send_from_directory
from flask_mail import Mail, Message
import json
import math
import hmac
import secrets
import smtplib
from threading import Lock
from time import monotonic, sleep
from decimal import Decimal, InvalidOperation, ROUND_CEILING, ROUND_FLOOR, ROUND_HALF_UP
try:
    from authlib.integrations.flask_client import OAuth
    from authlib.integrations.base_client.errors import OAuthError
    from authlib.jose.errors import JoseError
except ImportError:
    OAuth = None
import mysql.connector
import os
import requests
from datetime import datetime, date as dt_date, timedelta
from apscheduler.schedulers.background import BackgroundScheduler
import atexit
from dotenv import load_dotenv
from itsdangerous import BadData, URLSafeTimedSerializer
from werkzeug.security import generate_password_hash, check_password_hash
from werkzeug.utils import secure_filename

load_dotenv()

app = Flask(__name__)

# ── Email config ──────────────────────────────────────────────
app.config['MAIL_SERVER']   = os.getenv('MAIL_SERVER', 'smtp.gmail.com')
app.config['MAIL_PORT']     = int(os.getenv('MAIL_PORT', 587))
app.config['MAIL_USE_SSL']  = os.getenv('MAIL_USE_SSL', str(app.config['MAIL_PORT'] == 465)).lower() == 'true'
app.config['MAIL_USE_TLS']  = not app.config['MAIL_USE_SSL'] and os.getenv('MAIL_USE_TLS', 'true').lower() == 'true'
app.config['MAIL_USERNAME'] = os.getenv('MAIL_USERNAME')
app.config['MAIL_PASSWORD'] = os.getenv('MAIL_PASSWORD')
mail = Mail(app)
app.secret_key = os.getenv('FLASK_SECRET_KEY', "Patelbhai_here_3011")
mobile_tokens = URLSafeTimedSerializer(
    os.getenv('MOBILE_TOKEN_SECRET') or secrets.token_urlsafe(32), salt='quicklift-mobile-v1'
)
ride_plan_tokens = URLSafeTimedSerializer(
    os.getenv('FLASK_SECRET_KEY') or secrets.token_urlsafe(32), salt='quicklift-ride-plan'
)
osrm_lock = Lock()
last_osrm_request = 0.0

# ── DB config ─────────────────────────────────────────────────
DB_CONFIG = {
    "host":     os.getenv('DB_HOST', "localhost"),
    "user":     os.getenv('DB_USER', "root"),
    "password": os.getenv('DB_PASSWORD', "Patel_2101"),
    "database": os.getenv('DB_NAME', "quicklift")
}

ROUTE_SAMPLE_EVERY_KM = float(os.getenv("ROUTE_SAMPLE_EVERY_KM", "15"))
MAX_INTERMEDIATE_STOPS = int(os.getenv("MAX_INTERMEDIATE_STOPS", "8"))
GEOCODER_PROVIDER = os.getenv("GEOCODER_PROVIDER", "photon").lower()
ENABLE_NOMINATIM_FALLBACK = os.getenv("ENABLE_NOMINATIM_FALLBACK", "false").lower() == "true"
GEOCODER_TIMEOUT_SECONDS = int(os.getenv("GEOCODER_TIMEOUT_SECONDS", "4"))
GEOCODER_USER_AGENT = os.getenv("GEOCODER_USER_AGENT", "QuickLift/1.0 ride-stop-extractor")

def get_db():
    if 'db' not in g:
        g.db = mysql.connector.connect(**DB_CONFIG)
        g.cursor = g.db.cursor(dictionary=True, buffered=True)
    return g.db, g.cursor

@app.teardown_appcontext
def close_db(exception=None):
    cursor = g.pop('cursor', None)
    db     = g.pop('db', None)
    if cursor: cursor.close()
    if db and db.is_connected(): db.close()

# ── Google OAuth ──────────────────────────────────────────────
google_client_id = os.getenv('GOOGLE_CLIENT_ID')
google_client_secret = os.getenv('GOOGLE_CLIENT_SECRET')
app.config['GOOGLE_SIGN_IN_ENABLED'] = bool(OAuth and google_client_id and google_client_secret)
oauth = OAuth(app) if app.config['GOOGLE_SIGN_IN_ENABLED'] else None
google = oauth.register(
    name='google',
    client_id=google_client_id,
    client_secret=google_client_secret,
    server_metadata_url='https://accounts.google.com/.well-known/openid-configuration',
    client_kwargs={'scope': 'openid email profile'}
) if oauth else None

# ── File uploads ──────────────────────────────────────────────
UPLOAD_FOLDER = "uploads"
os.makedirs(UPLOAD_FOLDER, exist_ok=True)
app.config["UPLOAD_FOLDER"] = UPLOAD_FOLDER

# ── APScheduler ───────────────────────────────────────────────
scheduler = BackgroundScheduler()
scheduler.start()
atexit.register(lambda: scheduler.shutdown())

# ─────────────────────────────────────────────────────────────
# HELPERS
# ─────────────────────────────────────────────────────────────

def get_username():
    user_data = session.get('user')
    if not user_data: return None
    return user_data.get('username') if isinstance(user_data, dict) else user_data[1]

def get_road_distance(lat1, lon1, lat2, lon2):
    url = f"https://router.project-osrm.org/route/v1/driving/{lon1},{lat1};{lon2},{lat2}?overview=false"
    try:
        response = requests.get(url, timeout=5).json()
        return round(response['routes'][0]['distance'] / 1000, 2)
    except Exception as e:
        print(f"Distance calculation error: {e}")
        return 0

def safe_float(value, default=0.0):
    try:
        return float(value)
    except (TypeError, ValueError):
        return default

def add_column_if_missing(cursor, table_name, column_definition):
    try:
        cursor.execute(f"ALTER TABLE {table_name} ADD COLUMN {column_definition}")
    except mysql.connector.Error as err:
        if err.errno != 1060:
            raise


TRIP_COLUMNS = (
    "trip_status VARCHAR(16) NOT NULL DEFAULT 'scheduled'",
    "next_stop_order INT NOT NULL DEFAULT 0",
    "at_stop BOOLEAN NOT NULL DEFAULT FALSE",
    "trip_lat DECIMAL(10,8) NULL",
    "trip_lon DECIMAL(11,8) NULL",
    "trip_position_at DATETIME NULL",
)

def ensure_multi_stop_schema():
    try:
        schema_db = mysql.connector.connect(**DB_CONFIG)
        schema_cursor = schema_db.cursor()
        add_column_if_missing(schema_cursor, "userdata", "google_sub VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin UNIQUE")
        schema_cursor.execute("""
            CREATE TABLE IF NOT EXISTS ride_stops (
                id INT AUTO_INCREMENT PRIMARY KEY,
                ride_id INT NOT NULL,
                stop_name VARCHAR(255) NOT NULL,
                latitude DECIMAL(10,8),
                longitude DECIMAL(11,8),
                distance_from_start FLOAT NOT NULL DEFAULT 0,
                stop_order INT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_ride_order (ride_id, stop_order),
                INDEX idx_stop_name (stop_name),
                CONSTRAINT fk_ride_stops_ride
                    FOREIGN KEY (ride_id) REFERENCES rides(id) ON DELETE CASCADE
            )
        """)
        schema_cursor.execute("""
            CREATE TABLE IF NOT EXISTS geocode_cache (
                id INT AUTO_INCREMENT PRIMARY KEY,
                cache_key VARCHAR(64) NOT NULL UNIQUE,
                latitude DECIMAL(10,8),
                longitude DECIMAL(11,8),
                place_name VARCHAR(255),
                provider VARCHAR(50),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        add_column_if_missing(schema_cursor, "rides", "route_geojson MEDIUMTEXT NULL")
        add_column_if_missing(schema_cursor, "rides", "duration_minutes INT NULL")
        add_column_if_missing(schema_cursor, "rides", "publish_request_id CHAR(32) CHARACTER SET ascii NULL UNIQUE")
        for column in TRIP_COLUMNS:
            add_column_if_missing(schema_cursor, "rides", column)
        add_column_if_missing(schema_cursor, "bookings", "pickup_stop_id INT NULL")
        add_column_if_missing(schema_cursor, "bookings", "drop_stop_id INT NULL")
        add_column_if_missing(schema_cursor, "bookings", "pickup_name VARCHAR(255) NULL")
        add_column_if_missing(schema_cursor, "bookings", "drop_name VARCHAR(255) NULL")
        add_column_if_missing(schema_cursor, "bookings", "segment_distance_km DECIMAL(10,2) NULL")
        add_column_if_missing(schema_cursor, "bookings", "booked_price DECIMAL(10,2) NULL")
        add_column_if_missing(schema_cursor, "bookings", "seat_count INT UNSIGNED NOT NULL DEFAULT 1")
        schema_db.commit()
        schema_cursor.close()
        schema_db.close()
    except Exception as e:
        print(f"Multi-stop schema check skipped: {e}")

def haversine_km(lat1, lon1, lat2, lon2):
    radius_km = 6371.0
    lat1, lon1, lat2, lon2 = map(math.radians, [lat1, lon1, lat2, lon2])
    dlat = lat2 - lat1
    dlon = lon2 - lon1
    a = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return radius_km * (2 * math.atan2(math.sqrt(a), math.sqrt(1 - a)))

def get_full_route(lat1, lon1, lat2, lon2):
    url = f"https://router.project-osrm.org/route/v1/driving/{lon1},{lat1};{lon2},{lat2}"
    params = {
        "overview": "full",
        "geometries": "geojson"
    }
    try:
        response = requests.get(url, params=params, timeout=10)
        response.raise_for_status()
        data = response.json()
        route = data["routes"][0]
        return {
            "distance_km": round(route.get("distance", 0) / 1000, 2),
            "duration_minutes": round(route.get("duration", 0) / 60),
            "geometry": route.get("geometry") or {"type": "LineString", "coordinates": []}
        }
    except Exception as e:
        print(f"Full route error: {e}")
        return None


def planned_osrm_routes(points, alternatives=False):
    global last_osrm_request
    locations = ';'.join(f"{point['longitude']:.6f},{point['latitude']:.6f}" for point in points)
    with osrm_lock:
        sleep(max(0, 1.05 - (monotonic() - last_osrm_request)))
        last_osrm_request = monotonic()
    try:
        response = requests.get(
            f"https://router.project-osrm.org/route/v1/driving/{locations}",
            params={'overview': 'full', 'geometries': 'geojson', 'annotations': 'nodes',
                    'alternatives': 'true' if alternatives else 'false',
                    'steps': 'true' if alternatives else 'false'},
            headers={'User-Agent': GEOCODER_USER_AGENT}, timeout=12
        )
        response.raise_for_status()
        data = response.json()
        routes, waypoints = data['routes'], data['waypoints']
        if len(waypoints) != len(points) or not all(
            len(_route_coordinates(route.get('geometry'))) >= 2 for route in routes
        ):
            raise ValueError('Incomplete route geometry')
        return routes, waypoints
    except (requests.RequestException, KeyError, ValueError) as error:
        raise ValueError('Could not calculate a driving route. Check the places and try again.') from error


def route_tolls(routes):
    node_lists = [
        [leg.get('annotation', {}).get('nodes', []) for leg in route['legs']]
        for route in routes
    ]
    nodes = sorted({node for legs in node_lists for leg in legs for node in leg})
    unknown = {'status': 'unknown'}
    if not nodes or len(nodes) > 30000:
        return [unknown for route in routes]
    node_ids = ','.join(map(str, nodes))
    query = (
        f'[out:json][timeout:8];node(id:{node_ids})->.routeNodes;'
        '(node.routeNodes["barrier"="toll_booth"];way(bn.routeNodes)["toll"="yes"];'
        'way(bn.routeNodes)["toll:motorcar"="yes"];);out body;'
    )
    try:
        response = requests.post('https://overpass-api.de/api/interpreter', data={'data': query},
                                 headers={'User-Agent': GEOCODER_USER_AGENT}, timeout=10)
        response.raise_for_status()
        data = response.json()
        if data.get('remark'):
            return [unknown for route in routes]
        booths = {element['id'] for element in data['elements'] if element['type'] == 'node'}
        toll_edges = {
            tuple(sorted(pair))
            for element in data['elements'] if element['type'] == 'way'
            and element.get('tags', {}).get('toll:motorcar') != 'no'
            for pair in zip(element['nodes'], element['nodes'][1:])
        }
    except (requests.RequestException, KeyError, ValueError):
        return [unknown for route in routes]
    results = []
    for legs in node_lists:
        found = any(booths.intersection(leg) or any(
            tuple(sorted(pair)) in toll_edges for pair in zip(leg, leg[1:])
        ) for leg in legs)
        results.append({'status': 'detected'} if found else unknown)
    return results


def ride_plan_point(raw):
    try:
        name = ' '.join(raw['name'].split())
        latitude, longitude = float(raw['latitude']), float(raw['longitude'])
        if name and len(name) <= 255 and -90 <= latitude <= 90 and -180 <= longitude <= 180:
            return {'stop_name': name, 'latitude': latitude, 'longitude': longitude}
    except (KeyError, TypeError, ValueError, AttributeError, OverflowError):
        pass
    raise ValueError('Choose a valid place from the search results.')


def ride_route_summary(route, tolls):
    return {
        'distance_km': round(route['distance'] / 1000, 2),
        'duration_minutes': round(route['duration'] / 60),
        'geometry': route['geometry'],
        'tolls': tolls,
    }


def read_ride_plan(token, stage, username):
    try:
        plan = ride_plan_tokens.loads(token, max_age=3600)
        if plan['username'] == username and plan['stage'] == stage:
            return plan
    except (BadData, TypeError):
        pass
    raise ValueError('Your route preview has expired. Choose and review your route again.')


def review_ride_route(plan, selected_stops):
    start, end = plan['start'], plan['end']
    route = plan['route']
    coordinates = _route_coordinates(route['geometry'])
    stops = [ride_plan_point(stop) for stop in selected_stops]
    points = [start, end]
    for stop in stops:
        if any(haversine_km(stop['latitude'], stop['longitude'], point['latitude'], point['longitude'])
               < 0.1 for point in points):
            raise ValueError('Choose distinct meeting points at least 100 metres apart.')
        points.append(stop)

    if stops:
        positioned = [
            (route_position(coordinates, stop['latitude'], stop['longitude'])[0], stop)
            for stop in stops
        ]
        # Keep the selected road through a recalculation by retaining points along it.
        length = _geometry_distance_km(coordinates)
        anchor_count = min(24, max(2, math.ceil(length / 12)))
        waypoints = [(progress, point, True) for progress, point in positioned]
        for index in range(1, anchor_count):
            distance = length * index / anchor_count
            if any(abs(progress - distance) < 0.5 for progress, _ in positioned):
                continue
            lat, lon = _point_at_distance(coordinates, distance)
            waypoints.append((distance, {'latitude': lat, 'longitude': lon}, False))
        waypoints.sort(key=lambda entry: entry[0])
        waypoints = [(0, start, True), *waypoints, (length, end, True)]
        routes, snapped = planned_osrm_routes([point for _, point, _ in waypoints])
        if not routes or len(snapped) != len(waypoints):
            raise ValueError('Could not drive through all selected stops. Check the meeting points.')
        recalculated = routes[0]
        route = ride_route_summary(recalculated, route_tolls([recalculated])[0])
        stops = []
        distance = 0
        for index, (_, point, bookable) in enumerate(waypoints):
            if index:
                distance += recalculated['legs'][index - 1]['distance'] / 1000
            if bookable:
                lon, lat = snapped[index]['location']
                if haversine_km(lat, lon, point['latitude'], point['longitude']) > 0.35:
                    raise ValueError(f"Choose a point closer to a drivable road near {point['stop_name']}.")
                stops.append({**point, 'latitude': lat, 'longitude': lon,
                              'distance_from_start': round(distance, 2)})
    else:
        stops = [{**start, 'distance_from_start': 0}, {**end, 'distance_from_start': route['distance_km']}]
    for order, stop in enumerate(stops):
        stop['stop_order'] = order
    return route, stops

def _route_coordinates(route_geometry):
    if isinstance(route_geometry, str):
        try:
            route_geometry = json.loads(route_geometry)
        except Exception:
            return []
    if not isinstance(route_geometry, dict):
        return []
    coordinates = route_geometry.get("coordinates") or []
    return [coord for coord in coordinates if isinstance(coord, (list, tuple)) and len(coord) >= 2]

def _geometry_distance_km(coordinates):
    total = 0.0
    for index in range(1, len(coordinates)):
        prev_lon, prev_lat = coordinates[index - 1][:2]
        lon, lat = coordinates[index][:2]
        total += haversine_km(safe_float(prev_lat), safe_float(prev_lon), safe_float(lat), safe_float(lon))
    return total

def _point_at_distance(coordinates, target_km):
    if not coordinates:
        return None
    if target_km <= 0:
        lon, lat = coordinates[0][:2]
        return safe_float(lat), safe_float(lon)
    travelled = 0.0
    for index in range(1, len(coordinates)):
        prev_lon, prev_lat = coordinates[index - 1][:2]
        lon, lat = coordinates[index][:2]
        prev_lat = safe_float(prev_lat)
        prev_lon = safe_float(prev_lon)
        lat = safe_float(lat)
        lon = safe_float(lon)
        segment_km = haversine_km(prev_lat, prev_lon, lat, lon)
        if segment_km <= 0:
            continue
        if travelled + segment_km >= target_km:
            ratio = (target_km - travelled) / segment_km
            return (
                prev_lat + ((lat - prev_lat) * ratio),
                prev_lon + ((lon - prev_lon) * ratio)
            )
        travelled += segment_km
    lon, lat = coordinates[-1][:2]
    return safe_float(lat), safe_float(lon)

def _clean_stop_name(name):
    if not name:
        return None
    cleaned = " ".join(str(name).strip().split())
    if not cleaned:
        return None
    lower = cleaned.lower()
    blocked = ("unnamed", "unknown", "national highway", "state highway", "expressway", "motorway")
    if any(item in lower for item in blocked):
        return None
    return cleaned[:255]

def _stop_key(name):
    return "".join(ch for ch in (name or "").lower() if ch.isalnum())

def _pick_photon_place_name(properties):
    if not properties:
        return None
    priority_keys = ("city", "town", "village", "municipality", "locality", "district", "county", "name", "state")
    for key in priority_keys:
        candidate = _clean_stop_name(properties.get(key))
        if candidate:
            return candidate
    return None

def _reverse_geocode_photon(lat, lon):
    url = os.getenv("PHOTON_REVERSE_URL", "https://photon.komoot.io/reverse")
    params = {"lat": lat, "lon": lon, "limit": 3, "lang": "en"}
    response = requests.get(url, params=params, timeout=GEOCODER_TIMEOUT_SECONDS,
                            headers={"User-Agent": GEOCODER_USER_AGENT})
    response.raise_for_status()
    data = response.json()
    for feature in data.get("features", []):
        stop_name = _pick_photon_place_name(feature.get("properties", {}))
        if stop_name:
            return stop_name
    return None

def _reverse_geocode_nominatim(lat, lon):
    url = "https://nominatim.openstreetmap.org/reverse"
    params = {
        "format": "jsonv2",
        "lat": lat,
        "lon": lon,
        "zoom": 10,
        "addressdetails": 1
    }
    response = requests.get(url, params=params, timeout=GEOCODER_TIMEOUT_SECONDS,
                            headers={"User-Agent": GEOCODER_USER_AGENT})
    response.raise_for_status()
    data = response.json()
    address = data.get("address") or {}
    priority_keys = ("city", "town", "village", "municipality", "county", "state")
    for key in priority_keys:
        candidate = _clean_stop_name(address.get(key))
        if candidate:
            return candidate
    return _clean_stop_name(data.get("name") or data.get("display_name"))

def _geocode_cache_key(lat, lon):
    return f"{round(safe_float(lat), 4):.4f},{round(safe_float(lon), 4):.4f}"

def reverse_geocode(lat, lon):
    cache_key = _geocode_cache_key(lat, lon)
    db = cursor = None
    try:
        db, cursor = get_db()
        cursor.execute("SELECT place_name FROM geocode_cache WHERE cache_key = %s", (cache_key,))
        cached = cursor.fetchone()
        if cached and cached.get("place_name"):
            return cached["place_name"]
    except Exception as e:
        print(f"Geocode cache read skipped: {e}")

    providers = [GEOCODER_PROVIDER]
    if GEOCODER_PROVIDER != "photon":
        providers.append("photon")
    if ENABLE_NOMINATIM_FALLBACK and "nominatim" not in providers:
        providers.append("nominatim")

    provider_used = None
    stop_name = None
    for provider in providers:
        try:
            if provider == "photon":
                stop_name = _reverse_geocode_photon(lat, lon)
            elif provider == "nominatim":
                stop_name = _reverse_geocode_nominatim(lat, lon)
            if stop_name:
                provider_used = provider
                break
        except Exception as e:
            print(f"{provider} reverse geocode failed: {e}")

    if stop_name and cursor:
        try:
            cursor.execute("""
                INSERT INTO geocode_cache (cache_key, latitude, longitude, place_name, provider)
                VALUES (%s, %s, %s, %s, %s)
                ON DUPLICATE KEY UPDATE place_name = VALUES(place_name), provider = VALUES(provider)
            """, (cache_key, lat, lon, stop_name, provider_used))
        except Exception as e:
            print(f"Geocode cache write skipped: {e}")
    return stop_name

def extract_stops(route_geometry):
    coordinates = _route_coordinates(route_geometry)
    if len(coordinates) < 2:
        return []

    geometry_km = _geometry_distance_km(coordinates)
    if geometry_km < ROUTE_SAMPLE_EVERY_KM:
        return []

    sample_count = min(MAX_INTERMEDIATE_STOPS, int(geometry_km // ROUTE_SAMPLE_EVERY_KM))
    if sample_count <= 0:
        return []

    spacing_km = geometry_km / (sample_count + 1)
    stops = []
    seen_names = set()
    consecutive_geocode_misses = 0
    for index in range(1, sample_count + 1):
        distance_from_start = round(spacing_km * index, 2)
        point = _point_at_distance(coordinates, distance_from_start)
        if not point:
            continue
        lat, lon = point
        stop_name = reverse_geocode(lat, lon)
        stop_key = _stop_key(stop_name)
        if not stop_name or stop_key in seen_names:
            consecutive_geocode_misses += 1
            if consecutive_geocode_misses >= 3:
                break
            continue
        consecutive_geocode_misses = 0
        seen_names.add(stop_key)
        stops.append({
            "stop_name": stop_name,
            "latitude": round(lat, 8),
            "longitude": round(lon, 8),
            "distance_from_start": distance_from_start
        })
    return stops

def _build_ride_stops(leaving_from, going_to, start_lat, start_lon, dest_lat, dest_lon, distance_km, route_geometry):
    total_distance = max(safe_float(distance_km), 0.0)
    start_stop = {
        "stop_name": _clean_stop_name(leaving_from) or "Start",
        "latitude": round(safe_float(start_lat), 8),
        "longitude": round(safe_float(start_lon), 8),
        "distance_from_start": 0.0
    }
    end_stop = {
        "stop_name": _clean_stop_name(going_to) or "Destination",
        "latitude": round(safe_float(dest_lat), 8),
        "longitude": round(safe_float(dest_lon), 8),
        "distance_from_start": round(total_distance, 2)
    }
    raw_stops = [start_stop] + extract_stops(route_geometry) + [end_stop]
    cleaned = []
    seen = set()
    for index, stop in enumerate(raw_stops):
        is_endpoint = index == 0 or index == len(raw_stops) - 1
        stop_name = _clean_stop_name(stop.get("stop_name"))
        if not stop_name:
            continue
        distance = safe_float(stop.get("distance_from_start"))
        if not is_endpoint:
            if distance < 3 or (total_distance and distance > total_distance - 3):
                continue
            if cleaned and abs(distance - safe_float(cleaned[-1].get("distance_from_start"))) < 5:
                continue
        key = _stop_key(stop_name)
        if key in seen and not is_endpoint:
            continue
        seen.add(key)
        stop["stop_name"] = stop_name
        stop["distance_from_start"] = round(distance, 2)
        cleaned.append(stop)

    if len(cleaned) < 2:
        cleaned = [start_stop, end_stop]
    for order, stop in enumerate(cleaned):
        stop["stop_order"] = order
    return cleaned

def save_stops_to_db(ride_id, stops):
    db, cursor = get_db()
    cursor.execute("DELETE FROM ride_stops WHERE ride_id = %s", (ride_id,))
    for order, stop in enumerate(stops):
        cursor.execute("""
            INSERT INTO ride_stops
                (ride_id, stop_name, latitude, longitude, distance_from_start, stop_order)
            VALUES (%s, %s, %s, %s, %s, %s)
        """, (
            ride_id,
            stop.get("stop_name"),
            stop.get("latitude"),
            stop.get("longitude"),
            stop.get("distance_from_start", 0),
            stop.get("stop_order", order)
        ))

def get_ride_stops(cursor, ride_id):
    try:
        cursor.execute("""
            SELECT id, ride_id, stop_name, latitude, longitude, distance_from_start, stop_order
            FROM ride_stops
            WHERE ride_id = %s
            ORDER BY stop_order ASC
        """, (ride_id,))
        return cursor.fetchall()
    except Exception as e:
        print(f"Ride stops fetch skipped: {e}")
        return []

def attach_stops_to_rides(cursor, rides):
    if not rides:
        return rides
    ride_ids = [ride["id"] for ride in rides if ride.get("id")]
    if not ride_ids:
        return rides
    try:
        placeholders = ",".join(["%s"] * len(ride_ids))
        cursor.execute(f"""
            SELECT ride_id, stop_name, stop_order
            FROM ride_stops
            WHERE ride_id IN ({placeholders})
            ORDER BY ride_id, stop_order
        """, tuple(ride_ids))
        stops_by_ride = {}
        for stop in cursor.fetchall():
            stops_by_ride.setdefault(stop["ride_id"], []).append(stop)
        for ride in rides:
            ride["stops"] = [stop["stop_name"] for stop in stops_by_ride.get(ride.get("id"), [])
                             if stop["stop_order"] >= ride.get("next_stop_order", 0)]
    except Exception as e:
        print(f"Ride stop summary skipped: {e}")
    return rides

def calculate_segment_price(ride, segment_distance_km):
    total_distance = safe_float(ride.get("distance_km"))
    full_seat_price = safe_float(ride.get("price_per_seat") or ride.get("total_price"))
    segment_distance = safe_float(segment_distance_km)
    if total_distance <= 0 or segment_distance <= 0:
        return round(full_seat_price, 2)
    price = Decimal(str(segment_distance)) * Decimal(str(full_seat_price)) / Decimal(str(total_distance))
    return float(max(price, Decimal(0)).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP))

def find_rides_by_stops(start=None, end=None, ride_date=None, exclude_username=None):
    _, cursor = get_db()
    start = (start or "").strip()
    end = (end or "").strip()
    conditions = [
        "r.seats > 0",
        "(r.trip_status = 'in_progress' OR (r.trip_status = 'scheduled' AND TIMESTAMP(r.date, r.time) >= NOW()))",
    ]
    params = []
    if ride_date:
        conditions.append("r.date = %s")
        params.append(ride_date)
    if exclude_username:
        conditions.append("r.username != %s")
        params.append(exclude_username)
    common_filter = " AND ".join(conditions)

    pickup_filter = "pickup.stop_order = r.next_stop_order"
    drop_filter = "dropoff.stop_order = (SELECT MAX(s.stop_order) FROM ride_stops s WHERE s.ride_id = r.id)"
    stop_params = list(params)
    if start:
        pickup_filter = "pickup.stop_order >= r.next_stop_order AND pickup.stop_name LIKE %s"
        stop_params.append(f"%{start}%")
    if end:
        drop_filter = "dropoff.stop_name LIKE %s"
        stop_params.append(f"%{end}%")
    cursor.execute(f"""
        SELECT r.*, pickup.id AS matched_pickup_stop_id, dropoff.id AS matched_drop_stop_id,
               pickup.stop_name AS matched_pickup_name, dropoff.stop_name AS matched_drop_name,
               pickup.stop_order AS matched_pickup_order,
               ROUND(dropoff.distance_from_start - pickup.distance_from_start, 2) AS segment_distance_km
        FROM rides r
        JOIN ride_stops pickup ON pickup.ride_id = r.id
        JOIN ride_stops dropoff ON dropoff.ride_id = r.id AND dropoff.stop_order > pickup.stop_order
        WHERE {common_filter} AND {pickup_filter} AND {drop_filter}
    """, tuple(stop_params))
    rides = cursor.fetchall()
    for ride in rides:
        ride["segment_price"] = calculate_segment_price(ride, ride["segment_distance_km"])

    cursor.execute(f"""
        SELECT r.* FROM rides r
        WHERE {common_filter} AND r.trip_status = 'scheduled'
          AND r.leaving_from LIKE %s AND r.going_to LIKE %s
          AND NOT EXISTS (
            SELECT 1 FROM ride_stops s WHERE s.ride_id = r.id AND s.stop_order > 0
          )
    """, (*params, f"%{start}%", f"%{end}%"))
    rides.extend(cursor.fetchall())
    rides.sort(key=lambda ride: (ride['trip_status'] != 'in_progress', str(ride['date']), str(ride['time']), ride['id']))
    return attach_stops_to_rides(cursor, rides)


def get_segment_from_stops(cursor, ride_id, pickup_stop_id, drop_stop_id):
    if not pickup_stop_id or not drop_stop_id:
        return None
    cursor.execute("""
        SELECT pickup.id AS pickup_stop_id,
               dropoff.id AS drop_stop_id,
               pickup.stop_name AS pickup_name,
               dropoff.stop_name AS drop_name,
               pickup.stop_order AS pickup_order,
               dropoff.stop_order AS drop_order,
               ROUND(dropoff.distance_from_start - pickup.distance_from_start, 2) AS segment_distance_km
        FROM ride_stops pickup
        JOIN ride_stops dropoff ON dropoff.ride_id = pickup.ride_id
        WHERE pickup.ride_id = %s
          AND pickup.id = %s
          AND dropoff.id = %s
          AND pickup.stop_order < dropoff.stop_order
    """, (ride_id, pickup_stop_id, drop_stop_id))
    return cursor.fetchone()

ensure_multi_stop_schema()

def otp_digest(code):
    return hmac.new(app.secret_key.encode(), code.encode(), 'sha256').hexdigest()

def send_otp_email(email, otp):
    try:
        if not app.config['MAIL_USERNAME'] or not app.config['MAIL_PASSWORD']:
            app.logger.error("OTP email requires MAIL_USERNAME and MAIL_PASSWORD")
            return False
        msg = Message("QuickLift OTP Verification",
                      sender=app.config['MAIL_USERNAME'], recipients=[email])
        msg.body = f"<-----------QuickLift---------->\n Your OTP for QuickLift verification is: {otp}"
        mail.send(msg)
        return True
    except smtplib.SMTPResponseException as e:
        app.logger.error("OTP email rejected by SMTP (code %s, %s)", e.smtp_code, type(e).__name__)
    except Exception as e:
        app.logger.error("OTP email failed (%s)", type(e).__name__)
    return False


def start_otp(email, purpose):
    session.pop('otp', None)
    session.pop('otp_digest', None)
    session.pop('otp_expires_at', None)
    session.pop('otp_type', None)
    session.pop('register_data', None)
    session.pop('reset_email', None)
    session.pop('reset_verified', None)
    otp = f"{secrets.randbelow(1_000_000):06d}"
    if not send_otp_email(email, otp):
        return False
    session['otp_digest'] = otp_digest(otp)
    session['otp_expires_at'] = (datetime.now() + timedelta(minutes=10)).timestamp()
    session['otp_type'] = purpose
    return True

# ─────────────────────────────────────────────────────────────
# ROUTES
# ─────────────────────────────────────────────────────────────

@app.route('/')
def index():
    if 'user' in session: return redirect('/dashboard')
    return redirect('/register')

@app.route('/uploads/<filename>')
def uploaded_file(filename):
    return send_from_directory(app.config['UPLOAD_FOLDER'], filename)

# ── Google OAuth ──────────────────────────────────────────────
def google_sign_in_error(message):
    flash(message, 'error')
    return redirect(url_for('login'))


def sign_in_user(user):
    session.clear()
    session['user'] = {'id': user['id'], 'username': user['username']}
    return redirect(url_for('dashboard'))


def finish_google_sign_in(identity, email_confirmed):
    try:
        db, cursor = get_db()
        cursor.execute("SELECT id, username FROM userdata WHERE google_sub = %s", (identity['sub'],))
        linked_user = cursor.fetchone()
        if linked_user:
            return sign_in_user(linked_user)

        if not email_confirmed:
            if not start_otp(identity['email'], 'google_sign_in'):
                return google_sign_in_error("We couldn't send the email code. Try Google sign-in again or use your QuickLift password.")
            session['google_email_check'] = identity
            return render_template('otp.html')

        cursor.execute("SELECT id, username, google_sub FROM userdata WHERE email = %s LIMIT 2", (identity['email'],))
        matches = cursor.fetchall()
        if len(matches) > 1:
            return google_sign_in_error("More than one QuickLift account uses this email. Sign in with your QuickLift username.")
        if matches:
            user = matches[0]
            if user['google_sub'] == identity['sub']:
                return sign_in_user(user)
            if user['google_sub']:
                return google_sign_in_error("This QuickLift account is linked to a different Google account. Try that account or sign in with your username.")
            cursor.execute("UPDATE userdata SET google_sub = %s WHERE id = %s AND google_sub IS NULL",
                           (identity['sub'], user['id']))
            if cursor.rowcount != 1:
                db.rollback()
                return google_sign_in_error("The account changed during sign-in. Please try again.")
            db.commit()
            return sign_in_user(user)
    except mysql.connector.Error as error:
        app.logger.error("Google sign-in database error (code %s)", error.errno)
        return google_sign_in_error("QuickLift couldn't open your account. Please try again.")

    session['google_pending'] = identity | {
        'expires_at': (datetime.now() + timedelta(minutes=30)).timestamp(),
        'form_token': secrets.token_urlsafe(24),
    }
    return redirect(url_for('register'))


@app.route('/login/google')
def google_login():
    if not google:
        return google_sign_in_error("Google sign-in is unavailable. You can still sign in with your username.")
    if 'user' in session:
        return redirect(url_for('dashboard'))
    session.clear()
    try:
        return google.authorize_redirect(url_for('google_callback', _external=True), prompt='select_account')
    except (OAuthError, JoseError, requests.RequestException) as error:
        app.logger.warning("Google authorization could not start (%s)", type(error).__name__)
        return google_sign_in_error("Couldn't reach Google sign-in. Please try again.")

@app.route('/auth/google/callback')
def google_callback():
    if not google:
        return google_sign_in_error("Google sign-in is unavailable.")
    try:
        token = google.authorize_access_token()
    except (OAuthError, JoseError, requests.RequestException) as error:
        app.logger.info("Google sign-in stopped (%s)", type(error).__name__)
        return google_sign_in_error("Google sign-in didn't finish. Please try again.")
    user_info = token.get('userinfo') or {}
    subject = user_info.get('sub')
    email = (user_info.get('email') or '').strip().lower()
    if not token.get('id_token') or not subject or not email or user_info.get('email_verified') is not True:
        return google_sign_in_error("Google didn't provide a verified email address. Please choose another account.")
    if len(email) > 100:
        return google_sign_in_error("This email address is too long for a QuickLift account. Please choose another account.")
    identity = {'sub': subject, 'email': email, 'fullname': (user_info.get('name') or '').strip()}
    email_confirmed = email.endswith('@gmail.com') or bool(user_info.get('hd'))
    return finish_google_sign_in(identity, email_confirmed)

# ── Login ─────────────────────────────────────────────────────
@app.route('/login', methods=['GET', 'POST'])
def login():
    if session.pop('google_pending', None):
        session.pop('registration_uploads', None)
    session.pop('google_email_check', None)
    if request.method == 'POST':
        username = request.form.get('username')
        password = request.form.get('password')
        if not username or not password:
            return render_template('login.html', error="All fields required")
        try:
            user = authenticate_password(username, password)
            if user:
                return sign_in_user(user)
            return render_template('login.html', error="Invalid username or password")
        except Exception as e:
            print(f"Login Error: {e}")
            return render_template('login.html', error="Database error. Please try again.")
    return render_template('login.html')


def authenticate_password(username, password):
    _, cursor = get_db()
    cursor.execute("SELECT id, username, passwords FROM userdata WHERE username=%s", (username,))
    user = cursor.fetchone()
    stored_password = user['passwords'] if user else None
    if not stored_password:
        return None
    if stored_password.startswith(('scrypt:', 'pbkdf2:')):
        valid = check_password_hash(stored_password, password)
    else:
        valid = hmac.compare_digest(stored_password.encode('utf-8'), password.encode('utf-8'))
    return user if valid else None

# ── Register ──────────────────────────────────────────────────
def save_registration_upload(file, previous):
    if not file or not file.filename:
        return previous
    filename = secure_filename(file.filename)
    if not filename:
        return ''
    upload_name = f"{secrets.token_hex(12)}_{filename[-200:]}"
    file.save(os.path.join(app.config['UPLOAD_FOLDER'], upload_name))
    return upload_name


@app.route('/register', methods=['GET', 'POST'])
def register():
    if 'user' in session:
        return redirect(url_for('dashboard'))
    google_info = session.get('google_pending')
    if google_info and google_info.get('expires_at', 0) <= datetime.now().timestamp():
        session.pop('google_pending', None)
        session.pop('registration_uploads', None)
        return google_sign_in_error("Your Google registration session expired. Continue with Google again.")
    is_google = google_info is not None

    if request.method == 'POST':
        form_token = request.form.get('google_form_token', '')
        if is_google and not hmac.compare_digest(form_token, google_info['form_token']):
            return google_sign_in_error("Your registration form expired. Continue with Google again.")
        if form_token and not is_google:
            return google_sign_in_error("Your Google registration session expired. Continue with Google again.")

        fullname = (request.form.get('fullname') or '').strip()
        email = google_info['email'] if is_google else (request.form.get('email') or '').strip()

        username         = (request.form.get('username') or '').strip()
        contact          = (request.form.get('contact') or '').strip()
        city             = (request.form.get('city') or '').strip()
        gender           = (request.form.get('gender') or '').strip()

        uploads = session.get('registration_uploads', {})
        file_path = save_registration_upload(request.files.get('file'), uploads.get('photo', ''))
        id_file_path = save_registration_upload(request.files.get('id_file'), uploads.get('id', ''))
        session['registration_uploads'] = {'photo': file_path, 'id': id_file_path}

        if is_google:
            password = None
            confirm_password = None
            required_fields = [fullname, username, email, contact, city, gender, file_path, id_file_path]
        else:
            password         = request.form.get('password') or ''
            confirm_password = request.form.get('confirm_password') or ''
            required_fields = [fullname, username, email, contact, city,
                               password, confirm_password, gender, file_path, id_file_path]

        form_data = {
            "fullname":         fullname,
            "username":         username,
            "email":            email,
            "contact":          contact,
            "city":             city,
            "gender":           gender,
            "existing_photo":   file_path,
            "existing_id":      id_file_path
        }

        if not all(required_fields):
            return render_template('register.html', error="Please fill in all fields including photo and ID proof",
                                   google_info=google_info, form_data=form_data)
        if any(len(value) > limit for value, limit in ((fullname, 100), (username, 50), (email, 100), (contact, 20), (city, 50))):
            return render_template('register.html', error="One of the profile fields is too long. Check the information and try again.",
                                   google_info=google_info, form_data=form_data)
        if gender not in ('Male', 'Female', 'Other'):
            return render_template('register.html', error="Choose a gender option from the list.",
                                   google_info=google_info, form_data=form_data)

        if not is_google and password != confirm_password:
            return render_template('register.html', error="Passwords do not match",
                                   google_info=google_info, form_data=form_data)

        db, cursor = get_db()
        if is_google:
            cursor.execute("SELECT id, username FROM userdata WHERE google_sub = %s", (google_info['sub'],))
            existing_user = cursor.fetchone()
            if existing_user:
                return sign_in_user(existing_user)

        cursor.execute("SELECT * FROM userdata WHERE username=%s", (username,))
        if cursor.fetchone():
            return render_template("register.html", error="Username already exists. Please choose a different username.",
                                   google_info=google_info, form_data=form_data)

        cursor.execute("SELECT * FROM userdata WHERE email=%s", (email,))
        if cursor.fetchone():
            return render_template("register.html", error="Email address is already registered. Please use a different email or log in.",
                                   google_info=google_info, form_data=form_data)

        if is_google:
            try:
                cursor.execute(
                    """INSERT INTO userdata
                       (fullname, username, email, phnumber, city, gender, files, id_file, passwords, google_sub)
                       VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                    (fullname, username, email, contact, city, gender, file_path, id_file_path,
                     generate_password_hash(secrets.token_hex(32)), google_info['sub'])
                )
                user_id = cursor.lastrowid
                db.commit()
            except mysql.connector.IntegrityError:
                db.rollback()
                return render_template('register.html', error="That username or Google account was just registered. Try again or sign in.",
                                       google_info=google_info, form_data=form_data), 409
            response = sign_in_user({'id': user_id, 'username': username})
            flash("Your QuickLift profile is ready. Welcome!", "success")
            return response

        if not start_otp(email, "register"):
            return render_template("register.html", error="We couldn't send a verification email. Please try again.",
                                   google_info=google_info, form_data=form_data), 503
        hashed_password = generate_password_hash(password)
        session['register_data'] = {
            "fullname":     fullname,
            "username":     username,
            "email":        email,
            "contact":      contact,
            "city":         city,
            "gender":       gender,
            "file_path":    file_path,
            "id_file_path": id_file_path,
            "password_hash": hashed_password
        }
        return render_template("otp.html")
    return render_template('register.html', google_info=google_info)

# ── Verify OTP ────────────────────────────────────────────────
@app.route('/verify-otp', methods=['POST'])
def verify_otp():
    user_otp = request.form.get('otp', '').strip()
    if not hmac.compare_digest(otp_digest(user_otp), session.get('otp_digest', '')):
        return render_template("otp.html", error="Invalid OTP")
    if session.get('otp_expires_at', 0) <= datetime.now().timestamp():
        return render_template("otp.html", error="This code expired. Request a new verification email.")

    session.pop('otp_digest', None)
    session.pop('otp_expires_at', None)
    purpose = session.pop('otp_type', None)
    if purpose == "register":
        data = session.pop('register_data')
        if data.get('is_google'):
            return google_sign_in_error("Continue with Google again to finish your profile.")
        db, cursor = get_db()
        cursor.execute(
            """INSERT INTO userdata
               (fullname, username, email, phnumber, city, gender, files, id_file, passwords)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
            (data['fullname'], data['username'], data['email'], data['contact'],
             data['city'], data['gender'], data['file_path'],
             data['id_file_path'], data['password_hash'])
        )
        db.commit()
        session.pop('registration_uploads', None)
        flash("Registration successful. Please log in.", "success")
        return redirect('/login')
    if purpose == 'google_sign_in':
        identity = session.pop('google_email_check', None)
        if identity:
            return finish_google_sign_in(identity, email_confirmed=True)
        return google_sign_in_error("Continue with Google again to verify your email.")
    if purpose == "reset":
        session['reset_verified'] = (datetime.now() + timedelta(minutes=10)).timestamp()
        return redirect('/reset-password')
    return render_template("otp.html", error="Request a new verification email.")

# ── Forgot / Reset Password ───────────────────────────────────
@app.route('/forgot-password', methods=['GET', 'POST'])
def forgot_password():
    if request.method == 'POST':
        email = request.form.get('email')
        db, cursor = get_db()
        cursor.execute("SELECT * FROM userdata WHERE email=%s", (email,))
        if not cursor.fetchone():
            return render_template("forgot-password.html", error="Email not found")
        if not start_otp(email, "reset"):
            return render_template("forgot-password.html", error="We couldn't send a verification email. Please try again."), 503
        session['reset_email'] = email
        return render_template("otp.html")
    return render_template("forgot-password.html")

@app.route('/reset-password', methods=['GET', 'POST'])
def reset_password():
    email = session.get('reset_email')
    if not email or session.get('reset_verified', 0) <= datetime.now().timestamp():
        return redirect('/forgot-password')
    if request.method == 'POST':
        new_password = request.form.get('password')
        if not new_password:
            return render_template("reset-password.html", error="Enter a new password."), 400
        hashed_password = generate_password_hash(new_password)
        db, cursor = get_db()
        cursor.execute("UPDATE userdata SET passwords=%s WHERE email=%s", (hashed_password, email))
        db.commit()
        session.pop('reset_email', None)
        session.pop('reset_verified', None)
        flash("Password updated successfully")
        return redirect('/login')
    return render_template("reset-password.html")

@app.route('/logout')
def logout():
    session.pop('user', None)
    return redirect('/login')

# ── Dashboard ─────────────────────────────────────────────────
@app.route('/dashboard')
def dashboard():
    if 'user' not in session: return redirect('/login')
    user_name  = get_username()
    db, cursor = get_db()
    recent_rides = find_rides_by_stops(exclude_username=user_name)[:3]
    cursor.execute("SELECT COUNT(*) as total FROM bookings WHERE passenger_username = %s", (user_name,))
    booking_count = cursor.fetchone()['total']
    cursor.execute("SELECT COUNT(*) as total FROM rides WHERE username = %s", (user_name,))
    published_count = cursor.fetchone()['total']
    stats = {
        'co2_saved':      round((booking_count + published_count) * 2.15, 1),
        'network_status': "Active" if recent_rides else "Searching",
        'total_rides':    booking_count + published_count
    }
    return render_template('dashboard.html', user=session['user'], recent_rides=recent_rides, stats=stats)

# ── Publish Ride ──────────────────────────────────────────────
@app.route('/publish', methods=['GET', 'POST'])
def publish():
    if 'user' not in session: return redirect('/login')
    if request.method == 'POST':
        fields = request.get_json(silent=True)
        if not isinstance(fields, dict):
            return jsonify(error='Review a route before publishing.'), 400
        try:
            plan = read_ride_plan(fields.get('plan_token'), 'review', get_username())
            ride = publish_ride(get_username(), fields, plan=plan)
        except ValueError as error:
            return jsonify(error=str(error)), 400
        except Exception:
            app.logger.exception('Ride publication failed')
            return jsonify(error='Ride could not be published. Please try again.'), 500
        return jsonify(ride=ride, manage_url=url_for('driver_trip', ride_id=ride['id'])), 201
    return render_template('publish.html', user=session['user'])


@app.post('/publish/routes')
def publish_route_options():
    if not get_username():
        return jsonify(error='Sign in again to continue.'), 401
    fields = request.get_json(silent=True)
    if not isinstance(fields, dict):
        return jsonify(error='Choose a departure and destination.'), 400
    try:
        start, end = (ride_plan_point(fields.get(key)) for key in ('start', 'end'))
        if haversine_km(start['latitude'], start['longitude'], end['latitude'], end['longitude']) < 0.1:
            raise ValueError('Choose different departure and destination points.')
        routes, snapped = planned_osrm_routes([start, end], alternatives=True)
        if not routes:
            raise ValueError('No driving route was found between these places.')
        for point, waypoint in zip((start, end), snapped):
            lon, lat = waypoint['location']
            if haversine_km(lat, lon, point['latitude'], point['longitude']) > 0.35:
                raise ValueError(f"Choose a point closer to a drivable road near {point['stop_name']}.")
            point.update(latitude=lat, longitude=lon)
        routes = routes[:3]
        choices = []
        for raw, tolls in zip(routes, route_tolls(routes)):
            summary = ride_route_summary(raw, tolls)
            roads = {}
            for leg in raw['legs']:
                for step in leg.get('steps', []):
                    label = step.get('ref') or step.get('name')
                    if label:
                        roads[label] = roads.get(label, 0) + step['distance']
            via = sorted(roads, key=roads.get, reverse=True)[:2]
            token = ride_plan_tokens.dumps({
                'username': get_username(), 'stage': 'route', 'route': summary, 'start': start, 'end': end,
            })
            choices.append({**summary, 'via': via, 'token': token})
        return jsonify(routes=choices)
    except ValueError as error:
        return jsonify(error=str(error)), 400


@app.post('/publish/stop-suggestions')
def publish_stop_suggestions():
    if not get_username():
        return jsonify(error='Sign in again to continue.'), 401
    fields = request.get_json(silent=True)
    if not isinstance(fields, dict):
        return jsonify(error='Choose a route first.'), 400
    try:
        plan = read_ride_plan(fields.get('token'), 'route', get_username())
        excluded = {_stop_key(plan[key]['stop_name']) for key in ('start', 'end')}
        stops = [
            {'name': stop['stop_name'], 'latitude': stop['latitude'], 'longitude': stop['longitude']}
            for stop in extract_stops(plan['route']['geometry'])
            if _stop_key(stop['stop_name']) not in excluded
        ]
        return jsonify(stops=stops)
    except ValueError as error:
        return jsonify(error=str(error)), 400


@app.post('/publish/review-route')
def publish_review_route():
    if not get_username():
        return jsonify(error='Sign in again to continue.'), 401
    fields = request.get_json(silent=True)
    if not isinstance(fields, dict):
        return jsonify(error='Choose a route first.'), 400
    selected_stops = fields.get('stops')
    if not isinstance(selected_stops, list) or len(selected_stops) > 12:
        return jsonify(error='Choose up to 12 intermediate stops.'), 400
    try:
        plan = read_ride_plan(fields.get('token'), 'route', get_username())
        route, stops = review_ride_route(plan, selected_stops)
        return jsonify(route=route, stops=stops, **publish_fare_review(get_username(), 'review', route, stops))
    except ValueError as error:
        return jsonify(error=str(error)), 400


FARE_ADJUSTMENT = Decimal('0.10')
PAISA = Decimal('0.01')


def seat_fare_range(km, seats):
    total = 40 + Decimal(str(km)) * 12
    recommended = (total / seats).quantize(PAISA, rounding=ROUND_HALF_UP)
    minimum = (recommended * (1 - FARE_ADJUSTMENT)).quantize(PAISA, rounding=ROUND_CEILING)
    maximum = (recommended * (1 + FARE_ADJUSTMENT)).quantize(PAISA, rounding=ROUND_FLOOR)
    return {'recommended': recommended, 'minimum': minimum, 'maximum': maximum}


def seat_fare_options(km):
    return {seats: seat_fare_range(km, seats) for seats in range(1, 5)}


def publish_fare_review(username, stage, route, stops):
    token = ride_plan_tokens.dumps({
        'username': username, 'stage': stage, 'route': route, 'stops': stops,
        'request_id': secrets.token_hex(16),
    })
    return {'token': token, 'seat_fares': seat_fare_options(route['distance_km'])}


def choose_seat_fare(km, seats, requested):
    fares = seat_fare_range(km, seats)
    if requested is None:
        return fares['recommended']
    try:
        price = Decimal(str(requested))
    except InvalidOperation:
        raise ValueError('Enter a valid fare per seat.') from None
    if not price.is_finite():
        raise ValueError('Enter a valid fare per seat.')
    if not fares['minimum'] <= price <= fares['maximum']:
        raise ValueError(f"Enter a fare between ₹{fares['minimum']:,.2f} and ₹{fares['maximum']:,.2f} per seat.")
    rounded = price.quantize(PAISA)
    if price != rounded:
        raise ValueError('Enter a fare with at most two decimal places.')
    return rounded


def prepare_publish_route(fields):
    names = [fields.get(key) for key in ('leaving_from', 'going_to')]
    if any(not isinstance(value, str) or not value.strip() for value in names):
        raise ValueError('Choose a start city and destination city.')
    leaving_from, going_to = (value.strip() for value in names)
    if max(len(leaving_from), len(going_to)) > 255:
        raise ValueError('A city name is too long.')
    try:
        start_lat, start_lon, dest_lat, dest_lon = (
            float(fields.get(key)) for key in ('start_lat', 'start_lon', 'dest_lat', 'dest_lon')
        )
    except (TypeError, ValueError, OverflowError):
        raise ValueError('Select valid start and destination cities.') from None
    if not (-90 <= start_lat <= 90 and -180 <= start_lon <= 180
            and -90 <= dest_lat <= 90 and -180 <= dest_lon <= 180):
        raise ValueError('Select valid start and destination cities.')
    if _stop_key(leaving_from) == _stop_key(going_to) or (start_lat, start_lon) == (dest_lat, dest_lon):
        raise ValueError('Choose two different cities.')
    route = get_full_route(start_lat, start_lon, dest_lat, dest_lon)
    if route is None:
        route = {
            'distance_km': get_road_distance(start_lat, start_lon, dest_lat, dest_lon),
            'geometry': {'type': 'LineString', 'coordinates': [[start_lon, start_lat], [dest_lon, dest_lat]]},
            'duration_minutes': None,
        }
    if route['distance_km'] <= 0:
        raise ValueError('Could not calculate the route distance. Try again when the routing service is available.')
    stops = _build_ride_stops(leaving_from, going_to, start_lat, start_lon, dest_lat, dest_lon,
                              route['distance_km'], route['geometry'] if route['duration_minutes'] is not None else None)
    return route, stops


def publish_ride(username, fields, plan=None):
    vehicle = fields.get('vehicle')
    if not isinstance(vehicle, str) or not vehicle.strip():
        raise ValueError('Choose a vehicle.')
    vehicle = vehicle.strip()
    if len(vehicle) > 100:
        raise ValueError('The vehicle name is too long.')
    try:
        departure = datetime.strptime(f"{fields.get('date')} {fields.get('time')}", '%Y-%m-%d %H:%M')
    except ValueError:
        raise ValueError('Enter the departure date and time as YYYY-MM-DD and HH:MM.') from None
    if departure.date() < dt_date.today():
        raise ValueError('Cannot publish rides in the past.')
    if departure.date() > dt_date.today() + timedelta(days=15):
        raise ValueError('Cannot publish rides more than 15 days in advance.')
    seats = fields.get('seats', '1')
    if str(seats) not in ('1', '2', '3', '4'):
        raise ValueError('Select one to four seats.')
    seats = int(seats)

    if plan:
        route, stops = plan['route'], plan['stops']
        leaving_from, going_to = (stop['stop_name'] for stop in (stops[0], stops[-1]))
    else:
        route, stops = prepare_publish_route(fields)
        leaving_from, going_to = fields['leaving_from'].strip(), fields['going_to'].strip()
    km = route['distance_km']
    price_per_seat = choose_seat_fare(km, seats, fields.get('price_per_seat'))
    total_price = price_per_seat * seats
    db, cursor = get_db()
    try:
        columns = ('username, leaving_from, going_to, date, time, seats, vehicle, '
                   'distance_km, price_per_seat, total_price, route_geojson, duration_minutes')
        values = (username, leaving_from, going_to, departure.date(), departure.strftime('%H:%M'), seats,
                  vehicle, km, price_per_seat, total_price, json.dumps(route['geometry']), route['duration_minutes'])
        if plan:
            columns += ', publish_request_id'
            values += (plan['request_id'],)
        placeholders = ','.join(['%s'] * len(values))
        cursor.execute(f'INSERT INTO rides ({columns}) VALUES ({placeholders})', values)
        ride_id = cursor.lastrowid
        save_stops_to_db(ride_id, stops)
        db.commit()
    except mysql.connector.IntegrityError as error:
        db.rollback()
        if not plan or error.errno != 1062:
            raise
        cursor.execute('SELECT * FROM rides WHERE publish_request_id = %s AND username = %s',
                       (plan['request_id'], username))
        existing = cursor.fetchone()
        if not existing:
            raise
        return {'id': existing['id'], 'distance_km': float(existing['distance_km']),
                'total_price': float(existing['total_price']), 'price_per_seat': float(existing['price_per_seat']),
                'stop_count': len(stops)}
    except Exception:
        db.rollback()
        raise
    return {'id': ride_id, 'distance_km': km, 'total_price': float(total_price),
            'price_per_seat': float(price_per_seat), 'stop_count': len(stops)}


# ── Find Ride ─────────────────────────────────────────────────
@app.route('/find-ride', methods=['GET', 'POST'])
def find_ride():
    if 'user' not in session: return redirect('/login')
    if request.method == 'POST':
        leaving_from = request.form.get('from')
        going_to     = request.form.get('to')
        ride_date    = request.form.get('date')
        rides = find_rides_by_stops(leaving_from, going_to, ride_date)
    else:
        rides = find_rides_by_stops()
    return render_template('findride.html', user=session['user'], rides=rides)

# ── Reserve & Book ────────────────────────────────────────────
@app.route('/reserve/<int:ride_id>')
def reserve_page(ride_id):
    if 'user' not in session: return redirect('/login')
    db, cursor = get_db()
    cursor.execute("SELECT *, TIMESTAMP(date, time) >= NOW() AS before_departure FROM rides WHERE id = %s", (ride_id,))
    ride = cursor.fetchone()
    if not ride or not (ride['trip_status'] == 'in_progress' or
                        (ride['trip_status'] == 'scheduled' and ride['before_departure'])):
        flash("This ride is no longer accepting bookings.", "error"); return redirect('/find-ride')
    cursor.execute("SELECT id FROM bookings WHERE ride_id = %s AND passenger_username = %s LIMIT 1",
                   (ride_id, get_username()))
    if cursor.fetchone():
        flash("You've already booked this ride. You can manage it below.", "error")
        return redirect('/insights')
    stops = [stop for stop in get_ride_stops(cursor, ride_id) if stop['stop_order'] >= ride['next_stop_order']]
    if ride['trip_status'] == 'in_progress' and len(stops) < 2:
        flash("There are no more pickups on this trip.", "error"); return redirect('/find-ride')
    selected_pickup_id = request.args.get('pickup_stop_id', type=int)
    selected_drop_id = request.args.get('drop_stop_id', type=int)
    selected_segment = get_segment_from_stops(cursor, ride_id, selected_pickup_id, selected_drop_id) if len(stops) >= 2 else None
    if len(stops) >= 2 and (not selected_segment or selected_segment['pickup_order'] < ride['next_stop_order']):
        selected_pickup_id = stops[0]["id"]
        selected_drop_id = stops[-1]["id"]
        selected_segment = get_segment_from_stops(cursor, ride_id, selected_pickup_id, selected_drop_id)
    segment_price = calculate_segment_price(ride, selected_segment["segment_distance_km"] if selected_segment else 0)
    return render_template('reserve.html', user=session['user'], ride=ride, stops=stops,
                           selected_pickup_id=selected_pickup_id,
                           selected_drop_id=selected_drop_id,
                           selected_segment=selected_segment,
                           segment_price=segment_price)

@app.route('/book-ride/<int:ride_id>', methods=['GET', 'POST'])
def book_ride(ride_id):
    if 'user' not in session: return redirect('/login')
    if request.method == 'GET':
        return redirect(url_for('reserve_page', ride_id=ride_id))

    pickup_stop_id = request.form.get('pickup_stop_id', type=int)
    drop_stop_id = request.form.get('drop_stop_id', type=int)
    seat_count = request.form.get('seat_count', type=int) if 'seat_count' in request.form else 1
    try:
        book_seats(ride_id, get_username(), pickup_stop_id, drop_stop_id, seat_count)
    except BookingRejected as error:
        flash(str(error), error.category)
        if error.target == 'reserve_page':
            selection = {'pickup_stop_id': pickup_stop_id, 'drop_stop_id': drop_stop_id} if error.keep_selection else {}
            return redirect(url_for(error.target, ride_id=ride_id, **selection))
        return redirect(url_for(error.target))
    except Exception:
        app.logger.exception('Booking failed for ride %s', ride_id)
        return 'Database Sync Error', 500
    flash('Booking Successful! Track your driver below.', 'success')
    return redirect(url_for('track_ride', ride_id=ride_id))


class BookingRejected(Exception):
    def __init__(self, message, target, *, status=409, category='error', keep_selection=True):
        super().__init__(message)
        self.target = target
        self.status = status
        self.category = category
        self.keep_selection = keep_selection


def book_seats(ride_id, username, pickup_stop_id, drop_stop_id, seat_count):
    db, cursor = get_db()
    try:
        cursor.execute("SELECT *, TIMESTAMP(date, time) >= NOW() AS before_departure FROM rides WHERE id = %s FOR UPDATE", (ride_id,))
        ride = cursor.fetchone()
        if not ride or not (ride['trip_status'] == 'in_progress' or
                            (ride['trip_status'] == 'scheduled' and ride['before_departure'])):
            raise BookingRejected('This ride is no longer accepting bookings.', 'find_ride')
        if ride['username'] == username:
            raise BookingRejected('You cannot book your own ride.', 'find_ride', category='message')

        cursor.execute("""
            SELECT id FROM bookings WHERE ride_id = %s AND passenger_username = %s LIMIT 1
        """, (ride_id, username))
        if cursor.fetchone():
            raise BookingRejected("You've already booked this ride. You can manage it below.", 'insights')

        if seat_count is None or seat_count < 1 or seat_count > ride['seats']:
            raise BookingRejected(f"Select a valid number of seats. {ride['seats']} available.", 'reserve_page')
        ride_stops = get_ride_stops(cursor, ride_id)
        segment = get_segment_from_stops(cursor, ride_id, pickup_stop_id, drop_stop_id)
        if ride['trip_status'] == 'in_progress' and (not segment or segment['pickup_order'] < ride['next_stop_order']):
            raise BookingRejected('That pickup is no longer available. Choose a remaining stop.',
                                  'reserve_page', keep_selection=False)
        if len(ride_stops) > 1 and (not pickup_stop_id or not drop_stop_id):
            raise BookingRejected('Please choose a pickup and drop point.', 'reserve_page', status=400)
        if (pickup_stop_id or drop_stop_id) and not segment:
            raise BookingRejected('Please choose a valid pickup and drop point.', 'reserve_page', status=400)

        pickup_name = segment['pickup_name'] if segment else ride['leaving_from']
        drop_name = segment['drop_name'] if segment else ride['going_to']
        segment_distance_km = segment['segment_distance_km'] if segment else ride.get('distance_km')
        seat_price = calculate_segment_price(ride, segment_distance_km if segment else 0)
        booked_price = Decimal(str(seat_price)) * seat_count
        cursor.execute("UPDATE rides SET seats = seats - %s WHERE id = %s", (seat_count, ride_id))
        cursor.execute("""
            INSERT INTO bookings
                (ride_id, passenger_username, pickup_stop_id, drop_stop_id,
                 pickup_name, drop_name, segment_distance_km, booked_price, seat_count)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
        """, (
            ride_id, username,
            segment["pickup_stop_id"] if segment else None,
            segment["drop_stop_id"] if segment else None,
            pickup_name, drop_name, segment_distance_km, booked_price, seat_count
        ))
        booking = {
            'id': cursor.lastrowid, 'ride_id': ride_id, 'seats': seat_count,
            'pickup': pickup_name, 'dropoff': drop_name, 'total': f'{booked_price:.2f}',
        }
        db.commit()
        return booking
    except Exception:
        db.rollback()
        raise


def get_mobile_username():
    authorization = request.authorization
    if not authorization or authorization.type != 'bearer' or not authorization.token:
        return None
    try:
        user_id = mobile_tokens.loads(authorization.token, max_age=3600)
    except BadData:
        return None
    db, cursor = get_db()
    cursor.execute('SELECT username FROM userdata WHERE id = %s', (user_id,))
    user = cursor.fetchone()
    # End the read snapshot before a booking takes the ride lock.
    db.rollback()
    return user['username'] if user else None


@app.post('/api/mobile/v1/login')
def mobile_login():
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return jsonify(error='Send a username and password.'), 400
    username, password = body.get('username'), body.get('password')
    if not isinstance(username, str) or not username.strip() or not isinstance(password, str) or not password:
        return jsonify(error='Enter your username and password.'), 400
    user = authenticate_password(username.strip(), password)
    if not user:
        return jsonify(error='Invalid username or password.'), 401
    response = jsonify(token=mobile_tokens.dumps(user['id']), username=user['username'])
    response.headers['Cache-Control'] = 'no-store'
    return response


@app.get('/api/mobile/v1/rides')
def mobile_find_rides():
    username = get_mobile_username()
    if not username:
        return jsonify(error='Sign in again to continue.'), 401
    ride_date = request.args.get('date', '').strip()
    if ride_date:
        try:
            ride_date = dt_date.fromisoformat(ride_date).isoformat()
        except ValueError:
            return jsonify(error='Use YYYY-MM-DD for the travel date.'), 400
    rides = find_rides_by_stops(request.args.get('from'), request.args.get('to'), ride_date,
                                exclude_username=username)
    return jsonify(rides=[{
        'id': ride['id'], 'pickup': ride.get('matched_pickup_name', ride['leaving_from']),
        'dropoff': ride.get('matched_drop_name', ride['going_to']),
        'pickup_stop_id': ride.get('matched_pickup_stop_id'), 'drop_stop_id': ride.get('matched_drop_stop_id'),
        'date': str(ride['date']), 'time': str(ride['time']), 'seats': ride['seats'],
        'vehicle': ride['vehicle'], 'status': ride['trip_status'],
        'price_per_seat': f"{(ride['segment_price'] if 'segment_price' in ride else calculate_segment_price(ride, 0)):.2f}",
    } for ride in rides])


@app.post('/api/mobile/v1/rides/<int:ride_id>/bookings')
def mobile_book_ride(ride_id):
    username = get_mobile_username()
    if not username:
        return jsonify(error='Sign in again to continue.'), 401
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return jsonify(error='Send the selected stops and number of seats.'), 400
    seat_count = body.get('seat_count')
    pickup_stop_id, drop_stop_id = body.get('pickup_stop_id'), body.get('drop_stop_id')
    if type(seat_count) is not int or seat_count < 1:
        return jsonify(error='Enter a valid number of seats.'), 400
    if any(value is not None and (type(value) is not int or value < 1) for value in (pickup_stop_id, drop_stop_id)):
        return jsonify(error='Choose valid pickup and drop-off stops.'), 400
    try:
        booking = book_seats(ride_id, username, pickup_stop_id, drop_stop_id, seat_count)
    except BookingRejected as error:
        return jsonify(error=str(error)), error.status
    return jsonify(booking=booking), 201


@app.get('/api/mobile/v1/cities')
def mobile_cities():
    if not get_mobile_username():
        return jsonify(error='Sign in again to continue.'), 401
    query = request.args.get('q', '').strip()
    if not 3 <= len(query) <= 100:
        return jsonify(error='Enter 3 to 100 characters for the city name.'), 400
    try:
        response = requests.get('https://photon.komoot.io/api/', params={
            'q': query, 'limit': 6, 'bbox': '68.1,7.9,97.4,35.5',
        }, headers={'User-Agent': GEOCODER_USER_AGENT}, timeout=6)
        response.raise_for_status()
        features = response.json().get('features', [])
    except (requests.RequestException, ValueError):
        return jsonify(error='City lookup is unavailable. Try again shortly.'), 502
    cities = []
    for feature in features:
        properties = feature.get('properties', {})
        name = properties.get('name') or properties.get('city')
        coordinates = feature.get('geometry', {}).get('coordinates', [])
        if not name or len(coordinates) < 2:
            continue
        longitude, latitude = coordinates[:2]
        cities.append({'name': name, 'state': properties.get('state'), 'latitude': latitude, 'longitude': longitude})
    return jsonify(cities=cities)


@app.post('/api/mobile/v1/rides/review-fare')
def mobile_review_fare():
    username = get_mobile_username()
    if not username:
        return jsonify(error='Sign in again to continue.'), 401
    fields = request.get_json(silent=True)
    if not isinstance(fields, dict):
        return jsonify(error='Choose a start city and destination city.'), 400
    try:
        route, stops = prepare_publish_route(fields)
        return jsonify(**publish_fare_review(username, 'mobile-review', route, stops))
    except ValueError as error:
        return jsonify(error=str(error)), 400


@app.post('/api/mobile/v1/rides')
def mobile_publish_ride():
    username = get_mobile_username()
    if not username:
        return jsonify(error='Sign in again to continue.'), 401
    fields = request.get_json(silent=True)
    if not isinstance(fields, dict):
        return jsonify(error='Send the ride details.'), 400
    try:
        token = fields.get('plan_token')
        plan = read_ride_plan(token, 'mobile-review', username) if token is not None else None
        return jsonify(ride=publish_ride(username, fields, plan=plan)), 201
    except ValueError as error:
        return jsonify(error=str(error)), 400


@app.get('/api/mobile/v1/activity')
def mobile_activity():
    username = get_mobile_username()
    if not username:
        return jsonify(error='Sign in again to continue.'), 401
    bookings, published = ride_activity(username)
    return jsonify(
        bookings=[{
            'id': item['booking_id'], 'ride_id': item['ride_id'], 'pickup': item['booking_from'],
            'dropoff': item['booking_to'], 'date': str(item['date']), 'time': str(item['time']),
            'status': item['status'], 'seats': item['seat_count'], 'driver': item['driver_username'],
            'total': f"{(item['booked_price'] or 0):.2f}", 'can_cancel': bool(item['can_unbook']),
        } for item in bookings],
        published=[{
            'id': item['id'], 'from': item['leaving_from'], 'to': item['going_to'],
            'date': str(item['date']), 'time': str(item['time']), 'status': item['trip_status'],
            'seats': item['seats'], 'booked_seats': int(item['passenger_count']), 'vehicle': item['vehicle'],
            'can_cancel': item['trip_status'] in ('scheduled', 'in_progress'),
        } for item in published],
    )


@app.get('/api/mobile/v1/rides/<int:ride_id>/passengers')
def mobile_ride_passengers(ride_id):
    username = get_mobile_username()
    if not username:
        return jsonify(error='Sign in again to continue.'), 401
    try:
        _, passengers = published_ride_passengers(ride_id, username)
    except BookingRejected as error:
        return jsonify(error=str(error)), error.status
    return jsonify(passengers=[{
        'id': item['booking_id'], 'name': item['fullname'] or item['username'], 'username': item['username'],
        'phone': item['phnumber'], 'pickup': item['pickup_name'], 'dropoff': item['drop_name'],
        'seats': item['seat_count'], 'status': item['status'],
    } for item in passengers])


@app.post('/api/mobile/v1/bookings/<int:booking_id>/cancel')
def mobile_cancel_booking(booking_id):
    username = get_mobile_username()
    if not username:
        return jsonify(error='Sign in again to continue.'), 401
    try:
        release_booking(booking_id, username)
    except BookingRejected as error:
        return jsonify(error=str(error)), error.status
    return jsonify(message='Booking cancelled. Your seats have been released.')


@app.post('/api/mobile/v1/rides/<int:ride_id>/cancel')
def mobile_cancel_ride(ride_id):
    username = get_mobile_username()
    if not username:
        return jsonify(error='Sign in again to continue.'), 401
    try:
        cancel_published_ride(ride_id, username)
    except BookingRejected as error:
        return jsonify(error=str(error)), error.status
    return jsonify(message='Ride cancelled.')

# ── Live Location ─────────────────────────────────────────────
STOP_ARRIVAL_KM = 0.4
STOP_PASSED_KM = 0.7
LIVE_POSITION_MAX_AGE_SECONDS = 30


def route_position(coordinates, lat, lon):
    """Return progress, distance from the nearest route segment, and route length in km."""
    x_scale = math.cos(math.radians(lat)) * 111.2
    points = [((x - lon) * x_scale, (y - lat) * 111.2) for x, y, *_ in coordinates]
    travelled = 0
    nearest = (0, math.inf)
    for (x, y), (end_x, end_y) in zip(points, points[1:]):
        dx, dy = end_x - x, end_y - y
        length = math.hypot(dx, dy)
        if not length:
            continue
        fraction = max(0, min(1, -(x * dx + y * dy) / (length * length)))
        offset = math.hypot(x + fraction * dx, y + fraction * dy)
        if offset < nearest[1]:
            nearest = (travelled + fraction * length, offset)
        travelled += length
    return (*nearest, travelled)


def current_trip_stop(cursor, ride):
    cursor.execute("""
        SELECT *, NOT EXISTS (
            SELECT 1 FROM ride_stops later WHERE later.ride_id = s.ride_id AND later.stop_order > s.stop_order
        ) AS is_destination
        FROM ride_stops s WHERE s.ride_id = %s AND s.stop_order = %s
    """, (ride['id'], ride['next_stop_order']))
    return cursor.fetchone()


def stop_manifest(cursor, ride_id, stop):
    cursor.execute("""
        SELECT b.id, b.seat_count, b.status, b.pickup_stop_id, b.drop_stop_id,
               COALESCE(u.fullname, b.passenger_username) AS passenger,
               (b.pickup_stop_id = %s OR (%s = 0 AND b.pickup_stop_id IS NULL)) AS is_pickup,
               (b.drop_stop_id = %s OR (%s AND b.drop_stop_id IS NULL)) AS is_dropoff
        FROM bookings b LEFT JOIN userdata u ON b.passenger_username = u.username
        WHERE b.ride_id = %s AND b.status IN ('Booked', 'Completed')
        HAVING is_pickup OR is_dropoff
        ORDER BY b.id
    """, (stop['id'], stop['stop_order'], stop['id'], stop['is_destination'], ride_id))
    bookings = cursor.fetchall()
    return {
        'pickups': [row for row in bookings if row['is_pickup'] and row['status'] == 'Booked'],
        'dropoffs': [row for row in bookings if row['is_dropoff']],
    }


def arrive_at_stop(cursor, ride, stop, manifest):
    dropoffs = [row for row in manifest['dropoffs'] if row['status'] == 'Booked']
    for row in dropoffs:
        cursor.execute("UPDATE bookings SET status = 'Completed' WHERE id = %s", (row['id'],))
    ride['seats'] += sum(row['seat_count'] for row in dropoffs)
    ride['at_stop'] = True
    if stop['is_destination']:
        ride['trip_status'] = 'completed'


def driver_trip_state(cursor, ride):
    stop = current_trip_stop(cursor, ride)
    manifest = stop_manifest(cursor, ride['id'], stop) if stop else {'pickups': [], 'dropoffs': []}
    return {
        'status': ride['trip_status'], 'seats': ride['seats'], 'at_stop': bool(ride['at_stop']),
        'can_start': bool(ride['can_start']),
        'stop_id': stop['id'] if stop else None, 'stop_name': stop['stop_name'] if stop else None,
        'is_destination': bool(stop and stop['is_destination']),
        'stop_coordinates': [float(stop['latitude']), float(stop['longitude'])]
                            if stop and stop['latitude'] is not None and stop['longitude'] is not None else None,
        **manifest,
    }


def save_trip_state(cursor, ride):
    cursor.execute("""
        UPDATE rides SET trip_status = %s, next_stop_order = %s, at_stop = %s, seats = %s WHERE id = %s
    """, (ride['trip_status'], ride['next_stop_order'], ride['at_stop'], ride['seats'], ride['id']))


def owned_trip(cursor, ride_id, lock=False):
    query = "SELECT *, (date = CURDATE()) AS can_start FROM rides WHERE id = %s AND username = %s"
    cursor.execute(query + (" FOR UPDATE" if lock else ""), (ride_id, get_username()))
    return cursor.fetchone()


@app.route('/driver/trips/<int:ride_id>', methods=['GET', 'POST'])
def driver_trip(ride_id):
    if not get_username():
        return redirect('/login')
    db, cursor = get_db()
    ride = owned_trip(cursor, ride_id, lock=request.method == 'POST')
    if not ride:
        return "Trip not found", 404

    if request.method == 'POST':
        form_token = request.form.get('form_token', '')
        if not form_token or not hmac.compare_digest(form_token, session.get('trip_form_token', '')):
            return "Refresh the trip page and try again.", 400
        action = request.form.get('action')
        stop = current_trip_stop(cursor, ride)
        manifest = stop_manifest(cursor, ride_id, stop) if stop else {'pickups': []}
        expected = ','.join(str(row['id']) for row in manifest['pickups'])
        if action in ('start', 'depart') and request.form.get('expected_pickups') != expected:
            flash("The pickup list changed. Review the bookings before leaving.", "error")
        elif action == 'start' and ride['trip_status'] == 'scheduled' and ride['can_start'] and stop and not stop['is_destination']:
            ride.update(trip_status='in_progress', next_stop_order=stop['stop_order'] + 1)
        elif (ride['trip_status'] == 'in_progress' and stop and
              stop['id'] == request.form.get('stop_id', type=int)):
            if action == 'arrive' and not ride['at_stop']:
                arrive_at_stop(cursor, ride, stop, manifest)
            elif action == 'depart' and ride['at_stop'] and not stop['is_destination']:
                ride.update(next_stop_order=stop['stop_order'] + 1, at_stop=False)
            else:
                flash("That stop has already been updated.", "error")
        else:
            flash("This action is unavailable for the current trip or stop.", "error")
        save_trip_state(cursor, ride)
        db.commit()
        return redirect(url_for('driver_trip', ride_id=ride_id))

    if 'trip_form_token' not in session:
        session['trip_form_token'] = secrets.token_urlsafe(24)
    return render_template('driver_trip.html', ride=ride, trip=driver_trip_state(cursor, ride))


@app.route('/driver/trips/<int:ride_id>/state')
def driver_trip_status(ride_id):
    if not get_username():
        return jsonify(error='Sign in to view this trip'), 401
    _, cursor = get_db()
    ride = owned_trip(cursor, ride_id)
    if not ride:
        return jsonify(error='Trip not found'), 404
    return jsonify(driver_trip_state(cursor, ride))


@app.route('/update-location', methods=['POST'])
def update_location():
    if not get_username():
        return jsonify(error='Sign in to share location'), 401
    data = request.get_json(silent=True)
    try:
        ride_id = int(data['ride_id'])
        lat, lon = float(data['lat']), float(data['lon'])
        accuracy = float(data.get('accuracy', 0))
    except (KeyError, TypeError, ValueError, OverflowError):
        return jsonify(error='A trip and valid coordinates are required'), 400
    if not -90 <= lat <= 90 or not -180 <= lon <= 180 or not 0 <= accuracy <= 300:
        return jsonify(error='Waiting for a more accurate GPS reading'), 400

    db, cursor = get_db()
    ride = owned_trip(cursor, ride_id, lock=True)
    if not ride or ride['trip_status'] != 'in_progress':
        return jsonify(error='Start your trip to share location'), 403

    stop = current_trip_stop(cursor, ride)
    geometry = _route_coordinates(ride['route_geojson']) if ride['duration_minutes'] else []
    progress, offset, _ = route_position(geometry, lat, lon)
    uncertainty_km = accuracy / 1000
    while stop and stop['latitude'] is not None and stop['longitude'] is not None:
        stop_lat, stop_lon = float(stop['latitude']), float(stop['longitude'])
        distance = haversine_km(lat, lon, stop_lat, stop_lon)
        if distance + uncertainty_km <= STOP_ARRIVAL_KM:
            if not ride['at_stop']:
                arrive_at_stop(cursor, ride, stop, stop_manifest(cursor, ride_id, stop))
            break
        stop_progress, stop_offset, _ = route_position(geometry, stop_lat, stop_lon)
        if (stop['is_destination'] or offset + uncertainty_km > STOP_ARRIVAL_KM or
                stop_offset > STOP_ARRIVAL_KM or progress - uncertainty_km <= stop_progress + STOP_PASSED_KM):
            break
        if not ride['at_stop']:
            # A fix on the route beyond the stop also advances the trip if no fix was taken inside the stop.
            arrive_at_stop(cursor, ride, stop, stop_manifest(cursor, ride_id, stop))
        ride.update(next_stop_order=stop['stop_order'] + 1, at_stop=False)
        stop = current_trip_stop(cursor, ride)

    save_trip_state(cursor, ride)
    cursor.execute("""
        UPDATE rides SET trip_lat = %s, trip_lon = %s, trip_position_at = UTC_TIMESTAMP() WHERE id = %s
    """, (lat, lon, ride_id))
    state = driver_trip_state(cursor, ride)
    db.commit()
    return jsonify(state)


def tracking_booking(cursor, ride):
    cursor.execute("""
        SELECT COALESCE(b.pickup_name, pickup.stop_name, %s) AS pickup_name, b.drop_name,
               COALESCE(b.segment_distance_km, %s) AS segment_distance_km,
               COALESCE(b.booked_price, %s) AS booked_price, b.seat_count, b.status,
               COALESCE(pickup.stop_order, 0) AS pickup_order,
               pickup.latitude AS pickup_lat, pickup.longitude AS pickup_lon
        FROM bookings b
        LEFT JOIN ride_stops pickup ON pickup.id = b.pickup_stop_id AND pickup.ride_id = b.ride_id
        WHERE b.ride_id = %s AND b.passenger_username = %s
        ORDER BY b.id DESC LIMIT 1
    """, (ride['leaving_from'], ride['distance_km'], ride['price_per_seat'], ride['id'], get_username()))
    return cursor.fetchone()


def pickup_tracking(ride, booking, fresh_position):
    pickup = {'name': booking['pickup_name']}
    if booking['pickup_lat'] is not None and booking['pickup_lon'] is not None:
        pickup.update(lat=float(booking['pickup_lat']), lon=float(booking['pickup_lon']))
    if booking['pickup_order'] < ride['next_stop_order']:
        pickup['status'] = 'passed'
    elif booking['pickup_order'] == ride['next_stop_order'] and ride['at_stop']:
        pickup['status'] = 'arrived'
    else:
        pickup['status'] = 'ahead'
    if not fresh_position:
        return pickup
    if pickup['status'] == 'arrived':
        pickup['eta_minutes'] = 0
    elif (pickup['status'] == 'ahead' and ride['duration_minutes'] and 'lat' in pickup and
          ride['trip_lat'] is not None and ride['trip_lon'] is not None):
        geometry = _route_coordinates(ride['route_geojson'])
        progress, offset, length = route_position(geometry, float(ride['trip_lat']), float(ride['trip_lon']))
        stop_progress, stop_offset, _ = route_position(geometry, pickup['lat'], pickup['lon'])
        if length and offset <= STOP_ARRIVAL_KM and stop_offset <= STOP_ARRIVAL_KM:
            remaining_ratio = max(0, stop_progress - progress) / length
            pickup['eta_minutes'] = max(1, math.ceil(remaining_ratio * ride['duration_minutes']))
    return pickup


@app.route('/get-location/<int:ride_id>')
def get_location(ride_id):
    if not get_username():
        return jsonify(error='Sign in to track a ride'), 401
    _, cursor = get_db()
    cursor.execute("SELECT * FROM rides WHERE id = %s", (ride_id,))
    ride = cursor.fetchone()
    if not ride:
        return jsonify(status='cancelled'), 404
    booking = tracking_booking(cursor, ride)
    if ride['username'] != get_username() and not booking:
        return jsonify(error='Tracking is for the driver and booked passengers'), 403
    status = ride['trip_status']
    if booking and booking['status'] != 'Booked':
        status = 'completed' if booking['status'] == 'Completed' else 'cancelled'
    payload = {'status': status}
    position_at = ride['trip_position_at']
    fresh_position = bool(position_at and
                          (datetime.utcnow() - position_at).total_seconds() <= LIVE_POSITION_MAX_AGE_SECONDS)
    if booking and status in ('scheduled', 'in_progress'):
        payload['pickup'] = pickup_tracking(ride, booking, fresh_position)
    if status == 'in_progress':
        stop = current_trip_stop(cursor, ride)
        payload.update(next_stop=stop['stop_name'] if stop else None, at_stop=bool(ride['at_stop']))
        if position_at and ride['trip_lat'] is not None and ride['trip_lon'] is not None:
            payload.update(lat=float(ride['trip_lat']), lon=float(ride['trip_lon']),
                           updated_at=position_at.isoformat() + 'Z', position_stale=not fresh_position)
    return jsonify(payload)


@app.route('/track/<int:ride_id>')
def track_ride(ride_id):
    if 'user' not in session: return redirect('/login')
    db, cursor = get_db()
    cursor.execute("SELECT * FROM rides WHERE id = %s", (ride_id,))
    ride = cursor.fetchone()
    if not ride:
        flash("Ride not found."); return redirect('/insights')
    booking = tracking_booking(cursor, ride)
    if ride['username'] != get_username() and not booking:
        return "Tracking is for the driver and booked passengers", 403
    cursor.execute("SELECT phnumber, fullname FROM userdata WHERE username = %s", (ride['username'],))
    driver = cursor.fetchone()
    stops = get_ride_stops(cursor, ride_id)
    return render_template('tracking.html', user=session['user'], ride=ride, driver=driver,
                           ride_id=ride_id, booking=booking, stops=stops)

@app.route('/check-ride/<int:ride_id>')
def check_ride(ride_id):
    if 'user' not in session: return jsonify({'error': 'unauthorized'}), 401
    db, cursor = get_db()
    cursor.execute("SELECT * FROM rides WHERE id = %s", (ride_id,))
    ride = cursor.fetchone()
    if ride and ride['username'] != get_username() and not tracking_booking(cursor, ride):
        return jsonify(error='Tracking is for the driver and booked passengers'), 403
    return jsonify(exists=bool(ride and ride['trip_status'] not in ('cancelled', 'expired')))

# ── Insights ──────────────────────────────────────────────────
@app.route('/insights')
def insights():
    if 'user' not in session: return redirect('/login')
    user_name  = get_username()
    bookings, published = ride_activity(user_name)
    stats = {
        'carbon_saved': round(len(bookings) * 2.15, 2),
        'total_rides':  len(bookings) + len(published)
    }
    return render_template('insights.html', user=session['user'],
                           bookings=bookings, published=published, stats=stats)


def ride_activity(user_name):
    db, cursor = get_db()
    cursor.execute("""
        SELECT r.id as ride_id, r.leaving_from, r.going_to, r.date, r.time,
               r.price_per_seat, r.vehicle, r.username as driver_username,
               b.id as booking_id, b.status, b.booking_date, b.seat_count, r.trip_status,
               (b.status = 'Booked' AND (r.trip_status = 'scheduled' OR
                (r.trip_status = 'in_progress' AND pickup.stop_order >= r.next_stop_order))) AS can_unbook,
               COALESCE(b.pickup_name, r.leaving_from) AS booking_from,
               COALESCE(b.drop_name, r.going_to) AS booking_to,
               COALESCE(b.segment_distance_km, r.distance_km) AS booked_distance_km,
               COALESCE(b.booked_price, r.price_per_seat) AS booked_price
        FROM bookings b JOIN rides r ON b.ride_id = r.id
        LEFT JOIN ride_stops pickup ON pickup.id = b.pickup_stop_id
        WHERE b.passenger_username = %s ORDER BY b.booking_date DESC
    """, (user_name,))
    bookings = cursor.fetchall()
    cursor.execute("""
        SELECT r.*, COALESCE(SUM(CASE WHEN b.status = 'Booked' THEN b.seat_count END), 0) as passenger_count
        FROM rides r LEFT JOIN bookings b ON b.ride_id = r.id
        WHERE r.username = %s GROUP BY r.id ORDER BY r.date ASC
    """, (user_name,))
    published = cursor.fetchall()
    return bookings, published

# ── Unbook ────────────────────────────────────────────────────
@app.route('/unbook/<int:booking_id>', methods=['POST'])
def unbook_ride(booking_id):
    if 'user' not in session: return redirect('/login')
    try:
        release_booking(booking_id, get_username())
        flash('Booking cancelled. Your seats have been released.', 'success')
    except BookingRejected as error:
        flash(str(error), 'error')
    except Exception:
        app.logger.exception('Could not cancel booking %s', booking_id)
        flash('Something went wrong.', 'error')
    return redirect(url_for('insights'))


def release_booking(booking_id, username):
    db, cursor = get_db()
    try:
        cursor.execute('SELECT ride_id, seat_count FROM bookings WHERE id = %s AND passenger_username = %s',
                       (booking_id, username))
        booking = cursor.fetchone()
        if not booking:
            raise BookingRejected('Booking not found or unauthorized.', 'insights', status=404)
        cursor.execute('SELECT trip_status, next_stop_order FROM rides WHERE id = %s FOR UPDATE',
                       (booking['ride_id'],))
        ride = cursor.fetchone()
        if not ride or ride['trip_status'] not in ('scheduled', 'in_progress'):
            raise BookingRejected('This trip can no longer be unbooked.', 'insights')
        cursor.execute('''
            DELETE b FROM bookings b LEFT JOIN ride_stops pickup ON pickup.id = b.pickup_stop_id
            WHERE b.id = %s AND b.passenger_username = %s AND b.status = 'Booked'
              AND (%s = 'scheduled' OR pickup.stop_order >= %s)
        ''', (booking_id, username, ride['trip_status'], ride['next_stop_order']))
        if cursor.rowcount != 1:
            raise BookingRejected('This booking is no longer eligible for cancellation.', 'insights')
        cursor.execute('UPDATE rides SET seats = seats + %s WHERE id = %s',
                       (booking['seat_count'], booking['ride_id']))
        db.commit()
    except Exception:
        db.rollback()
        raise


# ── Cancel Ride ───────────────────────────────────────────────
@app.route('/cancel-ride/<int:ride_id>', methods=['POST'])
def cancel_ride(ride_id):
    if 'user' not in session: return redirect('/login')
    try:
        notified = cancel_published_ride(ride_id, get_username())
        flash(f'Ride cancelled. {notified} passenger(s) notified by email.', 'success')
    except BookingRejected as error:
        flash(str(error), 'error')
    except Exception:
        app.logger.exception('Could not cancel ride %s', ride_id)
        flash('Something went wrong.', 'error')
    return redirect(url_for('insights'))


def cancel_published_ride(ride_id, username):
    db, cursor = get_db()
    try:
        cursor.execute("SELECT * FROM rides WHERE id = %s AND username = %s FOR UPDATE", (ride_id, username))
        ride = cursor.fetchone()
        if not ride or ride['trip_status'] not in ('scheduled', 'in_progress'):
            raise BookingRejected('Ride not found or no longer eligible for cancellation.', 'insights', status=404)
        cursor.execute("""
            SELECT DISTINCT u.email, u.fullname FROM bookings b
            JOIN userdata u ON b.passenger_username = u.username WHERE b.ride_id = %s AND b.status = 'Booked'
        """, (ride_id,))
        passengers = cursor.fetchall()
        cursor.execute("UPDATE bookings SET status = 'Cancelled' WHERE ride_id = %s AND status = 'Booked'", (ride_id,))
        cursor.execute("UPDATE rides SET trip_status = 'cancelled' WHERE id = %s", (ride_id,))
        db.commit()
    except Exception:
        db.rollback()
        raise
    notified = 0
    for passenger in passengers:
        try:
            msg = Message(subject="⚠️ QuickLift — Your ride has been cancelled",
                          sender=app.config['MAIL_USERNAME'], recipients=[passenger['email']])
            msg.body = f"<----------- QuickLift ----------->\n\nHi {passenger['fullname']},\n\nYour upcoming ride has been cancelled by the driver.\n\nCANCELLED RIDE:\n  From  : {ride['leaving_from']}\n  To    : {ride['going_to']}\n  Date  : {ride['date']} at {ride['time']}\n  Driver: @{ride['username']}\n\nPlease find another ride:\n  http://127.0.0.1:5000/find-ride\n\n— QuickLift Team"
            mail.send(msg)
            notified += 1
        except Exception as e:
            print(f"Email error for {passenger['email']}: {e}")
    return notified

# ── Ride Passengers ───────────────────────────────────────────
@app.route('/ride-passengers/<int:ride_id>')
def ride_passengers(ride_id):
    if 'user' not in session: return redirect('/login')
    try:
        ride, passengers = published_ride_passengers(ride_id, get_username())
    except BookingRejected as error:
        flash(str(error))
        return redirect(url_for('insights'))
    return render_template('ride_passengers.html', user=session['user'], ride=ride, passengers=passengers)


def published_ride_passengers(ride_id, username):
    db, cursor = get_db()
    cursor.execute("SELECT * FROM rides WHERE id = %s AND username = %s", (ride_id, username))
    ride = cursor.fetchone()
    if not ride:
        raise BookingRejected('Ride not found or unauthorized.', 'insights', status=404)
    cursor.execute("""
        SELECT COALESCE(NULLIF(u.fullname, ''), u.username) AS fullname,
               u.username, u.phnumber, u.city, u.gender, u.files,
               b.id as booking_id, b.booking_date, b.seat_count, b.status,
               COALESCE(b.pickup_name, %s) AS pickup_name,
               COALESCE(b.drop_name, %s) AS drop_name,
               b.segment_distance_km,
               COALESCE(b.booked_price, %s) AS booked_price
        FROM bookings b JOIN userdata u ON b.passenger_username = u.username
        WHERE b.ride_id = %s ORDER BY b.booking_date ASC
    """, (ride['leaving_from'], ride['going_to'], ride['price_per_seat'], ride_id))
    passengers = cursor.fetchall()
    return ride, passengers

# ── Profile — view ────────────────────────────────────────────
@app.route('/profile/<username>')
def profile(username):
    if 'user' not in session: return redirect('/login')
    db, cursor = get_db()
    cursor.execute("SELECT * FROM userdata WHERE username = %s", (username,))
    profile_user = cursor.fetchone()
    if not profile_user:
        flash("User not found."); return redirect('/dashboard')
    cursor.execute("SELECT COUNT(*) as total FROM rides WHERE username = %s", (username,))
    rides_published = cursor.fetchone()['total']
    cursor.execute("SELECT COUNT(*) as total FROM bookings WHERE passenger_username = %s", (username,))
    rides_taken = cursor.fetchone()['total']
    stats = {
        'rides_published': rides_published,
        'rides_taken':     rides_taken,
        'co2_saved':       round((rides_published + rides_taken) * 2.15, 1)
    }
    return render_template('profile.html', user=session['user'], profile=profile_user,
                           stats=stats, current_user=get_username())

# ── Profile — edit ────────────────────────────────────────────
@app.route('/edit-profile', methods=['POST'])
def edit_profile():
    if 'user' not in session: return redirect('/login')
    user_name    = get_username()
    db, cursor   = get_db()
    fullname     = request.form.get('fullname')
    new_username = request.form.get('username')
    city         = request.form.get('city')
    phnumber     = request.form.get('phnumber')
    photo        = request.files.get('photo')

    # Check new username not taken by someone else
    if new_username != user_name:
        cursor.execute("SELECT id FROM userdata WHERE username = %s", (new_username,))
        if cursor.fetchone():
            flash("Username already taken.", "error")
            return redirect(f'/profile/{user_name}')
    try:
        if photo and photo.filename:
            file_path = photo.filename
            photo.save(os.path.join(app.config['UPLOAD_FOLDER'], file_path))
            cursor.execute(
                "UPDATE userdata SET fullname=%s, username=%s, city=%s, phnumber=%s, files=%s WHERE username=%s",
                (fullname, new_username, city, phnumber, file_path, user_name)
            )
        else:
            cursor.execute(
                "UPDATE userdata SET fullname=%s, username=%s, city=%s, phnumber=%s WHERE username=%s",
                (fullname, new_username, city, phnumber, user_name)
            )
        db.commit()
        # Refresh session
        cursor.execute("SELECT * FROM userdata WHERE username = %s", (new_username,))
        session['user'] = cursor.fetchone()
        flash("Profile updated successfully!", "success")
        return redirect(f'/profile/{new_username}')
    except Exception as e:
        db.rollback(); print(f"Edit profile error: {e}")
        flash("Something went wrong. Please try again.", "error")
        return redirect(f'/profile/{user_name}')

# ── Scheduler ─────────────────────────────────────────────────
def send_ride_notifications():
    try:
        notif_db     = mysql.connector.connect(**DB_CONFIG)
        notif_cursor = notif_db.cursor(dictionary=True)
        notif_cursor.execute("""
            SELECT r.id, r.username, r.leaving_from, r.going_to, r.date, r.time,
                   u.phnumber, u.fullname
            FROM rides r JOIN userdata u ON r.username = u.username
            WHERE TIMESTAMP(r.date, r.time) > NOW()
              AND TIMESTAMP(r.date, r.time) <= DATE_ADD(NOW(), INTERVAL 5 MINUTE)
              AND r.reminder_sent = 0
              AND r.trip_status = 'scheduled'
        """)
        upcoming_rides = notif_cursor.fetchall()
        for ride in upcoming_rides:
            notif_cursor.execute("""
                SELECT b.passenger_username, u.email, u.fullname,
                       COALESCE(b.pickup_name, %s) AS pickup_name,
                       COALESCE(b.drop_name, %s) AS drop_name
                FROM bookings b
                JOIN userdata u ON b.passenger_username = u.username
                WHERE b.ride_id = %s AND b.status = 'Booked'
            """, (ride['leaving_from'], ride['going_to'], ride['id']))
            passengers = notif_cursor.fetchall()
            location_text = "Driver location will be available once the trip starts."
            for passenger in passengers:
                try:
                    msg = Message(subject="🚗 QuickLift — Your ride departs in 5 minutes!",
                                  sender=app.config['MAIL_USERNAME'], recipients=[passenger['email']])
                    msg.body = f"<----------- QuickLift ----------->\n\nHi {passenger['fullname']},\n\nYour ride departs in ~5 minutes!\n\nFrom: {passenger['pickup_name']}\nTo  : {passenger['drop_name']}\nDriver: {ride['fullname']} (@{ride['username']})\nPhone : {ride['phnumber']}\n\n{location_text}\n\nTrack live: http://127.0.0.1:5000/track/{ride['id']}\n\nSafe travels!\n— QuickLift Team"
                    with app.app_context(): mail.send(msg)
                except Exception as e:
                    print(f"Email error for {passenger['email']}: {e}")
            notif_cursor.execute("UPDATE rides SET reminder_sent = 1 WHERE id = %s", (ride['id'],))
            notif_db.commit()
        notif_cursor.close(); notif_db.close()
    except Exception as e:
        print(f"Scheduler error: {e}")

def cleanup_expired_rides():
    try:
        with mysql.connector.connect(**DB_CONFIG) as cleanup_db:
            with cleanup_db.cursor() as cleanup_cursor:
                cleanup_cursor.execute("""
                    DELETE FROM rides
                    WHERE trip_status IN ('scheduled', 'expired') AND date < CURDATE()
                """)
            cleanup_db.commit()
    except mysql.connector.Error:
        app.logger.exception('Ride cleanup failed')

scheduler.add_job(func=send_ride_notifications, trigger='interval', seconds=60,
                  id='ride_notification_job', replace_existing=True)
scheduler.add_job(func=cleanup_expired_rides, trigger='interval', seconds=60,
                  id='expired_ride_cleanup_job', replace_existing=True)

if __name__ == "__main__":
    app.run(debug=True)
