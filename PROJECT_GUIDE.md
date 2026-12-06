# QuickLift Project Guide

QuickLift is a peer-to-peer carpooling web app. Drivers publish trips with spare seats, and passengers search for a ride, choose pickup and drop-off points, and reserve seats. A passenger can book part of a driver’s route and follow the driver’s location once the trip starts. A single account can publish rides and book seats on other drivers’ rides.

## How people use QuickLift

| Area | What users can do |
| --- | --- |
| Account | Register with a profile photo and ID proof, verify an email code, sign in, and reset a password. Google sign-in is optional. |
| Dashboard | See available rides and personal activity totals. The displayed CO₂ offset is an estimate of 2.15 kg per booking or published ride counted by the dashboard. |
| Publish a Ride | Select an origin and destination, pick a departure date and time, and specify a vehicle and number of seats. QuickLift computes the route, stops, and fare. |
| Find a Ride | Search by pickup and drop-off names, optionally filter by departure date, and select an available segment. |
| Reserve | Choose how many seats to book, see the total fare, and confirm one reservation per account per ride. |
| My Insights | Review bookings and published trips, cancel eligible bookings or rides, view passenger lists for your rides, and open the driver trip controls. |
| Live Tracking | Drivers share their location from the trip controls. Passengers can see the driver on a map, check their pickup progress, and see an estimated time when enough route and GPS data are available. |
| Profile | View user profiles and edit your own name, username, city, contact number, and profile photo. |

## Architecture

QuickLift is a single Flask application. Jinja renders HTML pages, page-level JavaScript handles interactive controls and GPS polling, and MySQL stores users, routes, reservations, and live trip state. Flask uses sessions for sign-in and pending verification flows. Most user actions submit HTML forms. Driver and passenger tracking pages also exchange JSON with Flask.

| Location | Responsibility |
| --- | --- |
| [`app.py`](app.py) | Flask routes, authentication, booking and trip logic, geocoding, mail, and scheduled jobs. |
| [`database/database.py`](database/database.py) | Creates the MySQL database and tables and adds missing columns to earlier installations. |
| [`database/multi_stop_schema.sql`](database/multi_stop_schema.sql) | SQL for adding the original multi-stop schema to an older installation. The Python bootstrap includes these changes and the newer trip columns. |
| [`templates/`](templates/) | Server-rendered pages and page-specific scripts, including `publish.html`, `reserve.html`, `driver_trip.html`, and `tracking.html`. |
| [`static/`](static/) | Shared CSS and an older JavaScript file. The active ride and tracking scripts are in the templates. |
| `uploads/` | Local storage for profile photos and ID documents. MySQL stores their filenames. |
| [`requirements.txt`](requirements.txt) | Flask, Flask-Mail, Authlib, MySQL Connector/Python, Requests, APScheduler, python-dotenv, and Werkzeug. |

The publish page queries **Photon** for city suggestions within bounds covering India. The backend calls **OSRM** for road distance, route geometry, and travel duration, then uses Photon reverse geocoding to label sampled stops. **Nominatim** is available as an optional fallback for backend reverse geocoding. The passenger map uses **Leaflet** and **OpenStreetMap** tiles. Location readings come from the driver’s browser. **Flask-Mail** sends email through SMTP, **Authlib** handles Google sign-in, and **APScheduler** runs periodic jobs in the application process.

## How the core workflows work

### Registration and sign-in

Standard registration collects account details, a profile photo, and ID proof. QuickLift emails a six-digit one-time password and creates the account after verification. The code expires after 10 minutes. Password reset uses the same email verification flow and opens a separate 10-minute window to set a new password. New and reset passwords use Werkzeug hashes. Sign-in still accepts legacy plaintext password records.

Google sign-in identifies returning users by the linked Google account. A verified first-time Google sign-in can link to an existing QuickLift account with a matching email or open the registration form with name and email prefilled. First-time Google sign-in with an email outside Gmail or Google Workspace requires QuickLift email verification.

### Publishing a route and calculating fares

1. The driver selects two cities, enters trip details, and publishes for today or a date up to 15 days ahead.
2. Flask requests the driving route from OSRM. It stores the route geometry as GeoJSON and the planned duration in minutes. If the full route request fails, it tries a distance-only request and saves the endpoints as a straight line. That fallback can produce a zero distance if both requests fail.
3. For a full route, Flask samples points along the geometry, looks up place names, and filters repeated or closely spaced stops. It saves the origin, accepted intermediate stops, and destination in travel order, each with its distance from the origin.
4. The app calculates fares in Indian rupees. The original seat count determines the full-route per-seat fare, which is stored when the ride is published.

```text
Full ride fare = ₹40 + ₹12 × road distance in km
Full-route fare per seat = full ride fare ÷ seats offered at publication
Segment fare per seat = full-route fare per seat × segment distance ÷ full-route distance
Booking total = rounded segment fare per seat × seats reserved
```

For a 100 km route with four seats, the full ride fare is ₹1,240 and a full-route seat costs ₹310. A 40 km segment costs ₹124 per seat, so two seats on that segment cost ₹248. QuickLift records the fare when the passenger books. Payment collection is outside the implemented workflow.

### Searching, reserving, and cancelling

Search checks ordered stop pairs, so the drop-off must come after the pickup on the same route. It lists scheduled rides whose departure time has yet to pass and in-progress rides with seats and eligible pickup points. Older scheduled rides without usable stop data can still match by origin and destination.

Booking locks the ride row in MySQL, validates the stop order and current capacity, inserts the reservation, and subtracts the selected seats in one transaction. QuickLift maintains one shared available-seat count per ride. A booking holds seats immediately even when its pickup is later in the route. The passenger cannot book their own ride or create a second reservation for the same ride.

A passenger can unbook a scheduled trip or an active trip whose booked pickup has yet to be passed. An eligible unbooking deletes the reservation and releases its seats. Driver cancellation retains the ride and booking records, marks the ride and its active bookings as cancelled, and attempts to email affected passengers.

### Trip progress and location sharing

1. The driver opens **Manage trip** from **My Insights**, reviews the origin pickup list, and starts the trip on or after its scheduled date. The driver keeps the page open and allows browser location access.
2. The driver page polls trip state and sends GPS coordinates to Flask. The server checks who owns the ride, records the most recent position, and advances stops when a sufficiently accurate fix indicates arrival or passage. The driver can use the manual arrival and departure controls when GPS is unavailable.
3. Once a stop is passed, it is no longer offered as a pickup. At a drop-off, the corresponding bookings become `Completed` and their seats return to the available pool. Arrival at the destination completes the trip and keeps it in history.
4. Passenger tracking polls every five seconds. A GPS fix older than 30 seconds is marked stale. When enough route information is available, the pickup ETA scales the planned driving duration by the remaining fraction of the route. It is an estimate based on the saved route.

Ride states are `scheduled`, `in_progress`, `completed`, `cancelled`, and `expired`. Booking states are `Booked`, `Completed`, and `Cancelled`. An expired ride is a scheduled trip that remained unstarted for more than a day after departure.

## Data model

| Table | What it stores |
| --- | --- |
| `userdata` | Account and profile data, password hash, upload filenames, and the linked Google account identifier. |
| `rides` | Publisher, endpoints, departure, vehicle, available seats, fares, route geometry and duration, trip progress, latest GPS fix, and reminder status. |
| `ride_stops` | Ordered stops for a ride, including name, coordinates, and cumulative distance. |
| `bookings` | Ride and passenger, selected stops, booking-time stop names and fare, segment distance, seat count, and status. |
| `geocode_cache` | Reverse-geocoding results used to avoid repeating external requests for sampled points. |
| `user_locations` | A table created by the bootstrap for per-user coordinates. The active tracking flow stores the latest GPS fix in `rides`. |

`bookings.ride_id` and `ride_stops.ride_id` reference `rides.id`. The app associates publishers and passengers with users by username. The profile editor can change a username, but existing ride and booking rows keep the original value, which can affect history and ownership lookup.

## Run locally on Windows

Use Python 3.10 or newer, a running MySQL server, and PowerShell from the repository root. SMTP credentials are required for email registration and password reset. Route lookup, city search, map tiles, and email delivery require access to their corresponding external services.

1. Create a virtual environment and install the Python dependencies.

   ```powershell
   python -m venv .venv
   .\.venv\Scripts\python.exe -m pip install -r requirements.txt
   ```

2. Set local values in `.env`. Replace every `replace_with_...` value with your own. Keep your secret values out of shared copies of the project.

   ```dotenv
   FLASK_SECRET_KEY=replace_with_a_long_random_secret
   DB_HOST=localhost
   DB_USER=root
   DB_PASSWORD=replace_with_your_mysql_password
   DB_NAME=quicklift
   MAIL_SERVER=smtp.gmail.com
   MAIL_PORT=587
   MAIL_USE_TLS=true
   MAIL_USE_SSL=false
   MAIL_USERNAME=replace_with_your_gmail_address
   MAIL_PASSWORD=replace_with_your_gmail_app_password
   ```

3. Set the connection values in [`database/database.py`](database/database.py) to match your local MySQL server before running it. The bootstrap currently reads those values directly from the script and creates a database named `quicklift`. The Flask app reads the `DB_*` values from the environment. Use a MySQL account with permission to create the database and tables and apply schema updates.

   ```powershell
   .\.venv\Scripts\python.exe database\database.py
   ```

4. Start Flask and open `http://127.0.0.1:5000`. The root route sends signed-out users to registration and signed-in users to the dashboard.

   ```powershell
   .\.venv\Scripts\python.exe app.py
   ```

For optional Google sign-in, add `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` to `.env`, and register `http://127.0.0.1:5000/auth/google/callback` as an authorized redirect URI for the Google OAuth web client.

Route extraction defaults to one sample slot per 15 km, capped at eight before filtering. Configure these limits with `ROUTE_SAMPLE_EVERY_KM` and `MAX_INTERMEDIATE_STOPS`. The backend also reads `GEOCODER_PROVIDER`, `ENABLE_NOMINATIM_FALLBACK`, `GEOCODER_TIMEOUT_SECONDS`, `GEOCODER_USER_AGENT`, and `PHOTON_REVERSE_URL` for reverse-geocoding behavior.

## Route reference

| Method | URL | Purpose |
| --- | --- | --- |
| GET | `/` | Redirect to registration or the dashboard. |
| GET, POST | `/register`, `/login` | Display and submit account forms. |
| POST | `/verify-otp` | Verify an email code. |
| GET, POST | `/forgot-password`, `/reset-password` | Request a reset code and set a new password. |
| GET | `/login/google`, `/auth/google/callback`, `/logout` | Start Google login, receive its callback, or sign out. |
| GET | `/dashboard`, `/insights` | Show ride activity and management views. |
| GET, POST | `/publish`, `/find-ride` | Publish rides and search for available segments. |
| GET | `/reserve/<ride_id>` | Show reservation choices. |
| GET, POST | `/book-ride/<ride_id>` | Redirect a GET to the reservation page or create a booking on POST. |
| POST | `/unbook/<booking_id>`, `/cancel-ride/<ride_id>` | Cancel a booking or a published ride. |
| GET | `/ride-passengers/<ride_id>` | Show the publisher the passenger list. |
| GET, POST | `/driver/trips/<ride_id>` | Open driver controls or submit a start, arrival, or departure action. |
| GET | `/driver/trips/<ride_id>/state` | Return trip state and the current stop manifest to the driver. |
| POST | `/update-location` | Accept GPS coordinates from the driver of an active trip. |
| GET | `/track/<ride_id>`, `/get-location/<ride_id>` | Open the passenger map or retrieve live tracking state. |
| GET | `/check-ride/<ride_id>` | Check whether the ride exists and is neither cancelled nor expired. |
| GET | `/profile/<username>` | Display a user profile. |
| POST | `/edit-profile` | Update the signed-in user’s profile. |
| GET | `/uploads/<filename>` | Serve a stored upload. |

## Background jobs and troubleshooting

APScheduler runs two jobs every 60 seconds. One attempts to email booked passengers when a scheduled ride is within five minutes of departure and marks the reminder as sent. The other marks scheduled rides as expired once they are more than a day past departure. Driver cancellations send their own email notifications when the cancellation is processed.

| Symptom | What to check |
| --- | --- |
| MySQL connection or missing-table error | Confirm MySQL is running and the Flask app and bootstrap use the same credentials and database. Run the bootstrap to create tables or add missing columns such as `userdata.id_file`. |
| OTP or reminder email does not arrive | Check the SMTP account and app password, the SMTP port and TLS settings, and the Flask terminal for mail errors. |
| City suggestions are missing | Check whether the browser can reach Photon. Select a result to populate the coordinates used to publish the route. |
| Only origin and destination are listed | The route may be too short to yield intermediate stops, reverse geocoding may return few suitable names, or OSRM may have fallen back to endpoint geometry. |
| Live tracking is unavailable | Keep the driver’s trip page open, start the trip, and allow location access. Use localhost or an HTTPS origin. Rides published before route stops were stored may need to be published again to use trip controls. |

## Deployment considerations

The current entry point starts Flask in debug mode, the scheduler starts in the application process, and reminder and cancellation emails contain localhost links. Deploying beyond local development requires a production WSGI server, HTTPS, a scheduler configuration that avoids duplicate job runners, and links that use the deployed host.

The checkout tracks `.env` and files in `uploads/`, and `/uploads/<filename>` serves files without requiring sign-in. Before sharing or deploying the repository, rotate any committed credentials, move real identity documents out of public uploads and version control, and require authorization to access private documents. Use dedicated upload validation and size limits, apply consistent form CSRF protection, keep session data minimal, and migrate any remaining plaintext password records.
