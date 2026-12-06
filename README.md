# QuickLift

The current web application runs locally with Next.js, React, TypeScript, and Express. MongoDB Atlas stores accounts, sessions, rides, and bookings. The website and API do not need a deployment.

## Run the TypeScript app locally

1. Install Node.js 22.18 or newer and run `npm install` from the repository root.
2. Copy `server/.env.example` to `server/.env.local`. Set `MONGODB_URI` to your Atlas connection string and leave `MONGODB_DB=quicklift` or choose a database name. The local env file is ignored by Git. Configure the Atlas database user and permit your development machine's IP in Atlas network access.
3. Run `npm run dev` and visit [QuickLift on localhost](http://127.0.0.1:3000). The website forwards `/api` requests to the loopback-only Express service at port 3001. The landing page and ride planner can open before Atlas is configured.

The web flow includes email/password accounts, place search, route selection, optional meeting points, adjustable per-seat prices, booking, and cancellations. Leaflet displays OpenStreetMap tiles, Photon looks up city names and landmarks, and OSRM calculates driving routes. Set `PHOTON_URL` or `OSRM_URL` in the API env file to use another instance. Passengers can search by a city or its published meeting points and book the corresponding segment.

The hero uses a still generated with ImageGen and a silent seven-second pan-and-zoom loop derived from it. The poster and video are in `public/images`. Reduced-motion users see the still.

`npm run check` validates TypeScript and `npm run build` builds the website locally. The legacy MySQL data, email/Google sign-in flows, toll reporting, live tracking, and mobile API have not been migrated. The code below describes the legacy application retained for reference.

## Legacy Flask setup

QuickLift is a Flask-based peer-to-peer ride sharing web application. It lets users register with OTP verification, publish upcoming rides, search and reserve available seats, track driver location in real time, and manage ride activity from an insights dashboard.

The project is built as a Python Flask app with MySQL for persistence and HTML/CSS/JavaScript templates for the user interface.

## Features

- User registration with profile photo and ID proof upload
- Email OTP verification for registration and password reset
- Username/password login
- Optional Google OAuth login
- Dashboard with recent rides, ride counts, and estimated CO2 savings
- Ride publishing with city autocomplete, route distance calculation, and automatic price calculation
- Ride search by origin, destination, and optional travel date
- One reservation per account per ride, with a choice of seat count and a live total fare
- Passenger ride cancellation and seat release
- Driver ride cancellation with passenger email notifications
- Live driver location sharing and passenger tracking map
- Ride insights page for bookings and published rides
- Passenger list view for ride publishers
- User profile viewing and editing
- Background scheduler for ride reminder emails

## Tech Stack

| Layer | Technology |
| --- | --- |
| Backend | Python, Flask |
| Database | MySQL |
| Email | Flask-Mail with Gmail SMTP |
| Authentication | Flask sessions, Authlib Google OAuth |
| Scheduling | APScheduler |
| Mapping and location | Browser Geolocation API, Leaflet, OpenStreetMap tiles |
| Route distance | OSRM public route API |
| City search | Nominatim and Photon APIs |
| Frontend | HTML, CSS, JavaScript, Jinja templates |

## Project Structure

```text
QUICKLIFT/
+-- app.py                  # Main Flask application and routes
+-- database/
|   +-- database.py         # MySQL database bootstrap script
+-- static/
|   +-- main.js             # Frontend script experiments/helpers
|   +-- style.css           # Main application styling
+-- templates/
|   +-- dashboard.html
|   +-- findride.html
|   +-- forgot-password.html
|   +-- index.html
|   +-- insights.html
|   +-- login.html
|   +-- otp.html
|   +-- profile.html
|   +-- publish.html
|   +-- register.html
|   +-- reserve.html
|   +-- reset-password.html
|   +-- ride_passengers.html
|   +-- tracking.html
+-- uploads/                # Uploaded profile photos, ID files, and test assets
```

## Prerequisites

Install these before running the project:

- Python 3.10 or newer
- MySQL Server
- A Gmail account with an app password for SMTP email
- Optional: Google Cloud OAuth credentials for Google login

## Python Dependencies

Install the Python dependencies from `requirements.txt`:

```powershell
py -m pip install -r requirements.txt
```

If you prefer using a virtual environment:

```powershell
py -m venv .venv
.\.venv\Scripts\Activate.ps1
py -m pip install -r requirements.txt
```

The dependency file includes Flask, Flask-Mail, Authlib, MySQL Connector, Requests, and APScheduler.

## Configuration

The current code stores configuration directly in `app.py` and `database/database.py`. Before running the project on a new machine, update these values.

### Database Configuration

In `app.py`:

```python
DB_CONFIG = {
    "host": "localhost",
    "user": "root",
    "password": "your_mysql_password",
    "database": "quicklift"
}
```

In `database/database.py`:

```python
db = mysql.connector.connect(
    host="localhost",
    user="root",
    password="your_mysql_password"
)
```

### Email Configuration

Set the Gmail SMTP settings in `.env`:

```dotenv
MAIL_SERVER=smtp.gmail.com
MAIL_PORT=587
MAIL_USE_TLS=true
MAIL_USERNAME=your_email@gmail.com
MAIL_PASSWORD=your_gmail_app_password
```

Use a Gmail app password and restart QuickLift after editing `.env`. For implicit TLS on port 465, set `MAIL_PORT=465`, `MAIL_USE_SSL=true`, and `MAIL_USE_TLS=false`. If delivery fails, check the Flask terminal for the SMTP error type and response code when available.

### Google OAuth Configuration

Google login is optional. Add your Google Cloud OAuth web client credentials to `.env`:

```dotenv
GOOGLE_CLIENT_ID=your_google_client_id
GOOGLE_CLIENT_SECRET=your_google_client_secret
```

For local development, add this redirect URI to your Google OAuth client:

```text
http://127.0.0.1:5000/auth/google/callback
```

Existing users go to the dashboard after Google sign-in. New users complete their QuickLift profile with their Google name and email prefilled. A Google account using an email address outside Gmail or Google Workspace requires a QuickLift email code the first time it is used.

## Database Setup

Run the bootstrap script:

```powershell
py database\database.py
```

The app expects the `quicklift` database and these main tables:

- `userdata`
- `rides`
- `bookings`
- `ride_stops`
- `geocode_cache`

The bootstrap script also upgrades existing tables. Restart the app after updating an existing installation so it can add the trip status, progress, and GPS columns to `rides`.

## Running the Application

Start the Flask server:

```powershell
py app.py
```

Open the app in your browser:

```text
http://127.0.0.1:5000
```

When the app starts:

- Logged-out users are redirected to `/register`
- Logged-in users are redirected to `/dashboard`
- Uploaded files are stored in the `uploads/` folder

## Main Routes

| Route | Method | Purpose |
| --- | --- | --- |
| `/` | GET | Redirects users based on login status |
| `/register` | GET, POST | Creates a new account and sends OTP |
| `/verify-otp` | POST | Verifies registration or reset OTP |
| `/login` | GET, POST | Logs in with username and password |
| `/login/google` | GET | Starts Google OAuth login |
| `/auth/google/callback` | GET | Handles Google OAuth callback |
| `/forgot-password` | GET, POST | Sends reset OTP |
| `/reset-password` | GET, POST | Updates password after OTP verification |
| `/logout` | GET | Ends the session |
| `/dashboard` | GET | Shows account summary and recent rides |
| `/publish` | GET, POST | Publishes a new ride |
| `/find-ride` | GET, POST | Searches available rides |
| `/reserve/<ride_id>` | GET | Shows ride reservation details |
| `/book-ride/<ride_id>` | POST | Books the selected seats in one reservation |
| `/track/<ride_id>` | GET | Shows live driver tracking |
| `/driver/trips/<ride_id>` | GET, POST | Driver controls for starting a trip and managing stops |
| `/update-location` | POST | Accepts the active ride driver's GPS update and checks progress |
| `/get-location/<ride_id>` | GET | Returns trip progress to the driver and booked passengers |
| `/check-ride/<ride_id>` | GET | Checks if a ride still exists |
| `/insights` | GET | Shows bookings and published rides |
| `/unbook/<booking_id>` | POST | Cancels a passenger booking |
| `/cancel-ride/<ride_id>` | POST | Cancels a driver's published ride |
| `/ride-passengers/<ride_id>` | GET | Shows passengers for a published ride |
| `/profile/<username>` | GET | Shows a user's profile |
| `/edit-profile` | POST | Updates profile information |

## How Ride Publishing Works

1. The driver enters origin, destination, date, time, vehicle, and seats.
2. The frontend uses city search APIs to find coordinates.
3. The backend calls OSRM to calculate road distance.
4. The app calculates pricing with:

```text
total_price = 40 + (distance_km * 12)
price_per_seat = total_price / available_seats
```

5. The ride is saved in MySQL and becomes searchable by passengers.

Rides can only be published from the current date up to 15 days ahead.

## Live Tracking

1. The driver opens **Manage trip** from Insights, checks the origin pickup list, and selects **Start trip**. Keep the driver page open and grant browser location permission.
2. A started trip offers seats from the remaining pickup points. When GPS reaches a stop, the driver sees the pickups and drop-offs there. Passing a stop closes it for booking, including when passengers had a reservation there. Use **GPS fallback** for manual arrival or departure if needed.
3. Drop-offs release seats for the rest of the route. The passenger map shows the driver, the booked pickup point, and an approximate time based on the remaining route and its planned duration.
4. The trip completes at the destination and stays in ride history. Confirmed passengers can follow the trip while their booking is active.

The location state is stored for the ride. Serve the app over HTTPS when using browser geolocation outside localhost.

## Email Notifications

Email is used for:

- Registration OTP
- Password reset OTP
- Ride cancellation notifications
- Ride departure reminders

The background scheduler runs every 60 seconds and sends reminder emails for rides departing in about 5 minutes.

## Uploaded Files

User-uploaded profile photos and ID files are stored in:

```text
uploads/
```

The app serves uploaded files through:

```text
/uploads/<filename>
```

For a production app, uploaded filenames should be sanitized and files should be stored in private object storage or a protected folder.

## Security Notes

Before sharing or deploying this project, review these items:

- Move database passwords, Gmail credentials, OAuth secrets, and Flask secret key into environment variables.
- Rotate any credentials that were committed into the repository.
- Hash user passwords instead of storing plain text passwords.
- Validate and sanitize uploaded files and filenames.
- Restrict upload file types and file sizes.
- Add CSRF protection for forms.
- Use HTTPS in production.
- Avoid exposing uploaded ID proof files publicly.
- Replace debug mode with a production WSGI server for deployment.

## Troubleshooting

### Database connection fails

Check that MySQL is running and that `DB_CONFIG` in `app.py` matches your local MySQL username and password.

### Registration fails with an unknown `id_file` column

Add the missing column:

```sql
ALTER TABLE userdata ADD COLUMN id_file VARCHAR(255) AFTER files;
```

### An older ride cannot start GPS tracking

Publish the route again if it was saved before QuickLift stored GPS pickup points.

### OTP email is not sent

Check:

- Gmail SMTP settings
- Gmail app password
- Internet connection
- Whether the Gmail account has security restrictions

### Google login does not work

Check:

- `Authlib` is installed
- Client ID and client secret are correct
- Redirect URI is configured in Google Cloud Console
- The local callback URL is `http://127.0.0.1:5000/auth/google/callback`

## Suggested Future Improvements

- Add a `requirements.txt` file
- Move configuration to `.env` variables
- Add password hashing with Werkzeug or bcrypt
- Add database migrations instead of manual SQL changes
- Add server-side upload validation
- Add tests for authentication, booking, and ride cancellation
- Add admin review for uploaded ID proof files
- Add payment or payment-status support if real ride payments are planned

## License

No license file is currently included in this repository. Add one before distributing or publishing the project.
