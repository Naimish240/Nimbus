# Nimbus Weather Platform

Nimbus is a free weather app that shows the forecast as true 3D weather: clouds, rain, wind, lightning and rainbows over real terrain, anywhere on Earth. Pick a place on a 2D Leaflet map, then fly around it or stand on the ground there in a 3D view built on CesiumJS.

The forecasts come from NOAA GFS and ECMWF IFS, read straight from their `.grib2` files. For one place of your choice, the server can also run its own detailed WRF forecast every day.

**[Open the app](https://nimbus.wayhike.com)** · **[Website](https://naimish.cc/Nimbus/)**

<table>
  <tr>
    <td width="33%"><img src=".github/readme/rainbow-stand-here.jpg" alt="Ground-level view near Kilimanjaro with a rainbow across the sky, labelled Rainbow, and a marker pointing left to the sun"></td>
    <td width="33%"><img src=".github/readme/night-sky.jpg" alt="Ground-level night view over Delhi: the full moon inside Gemini, with constellation lines and the stars Pollux, Castor and Betelgeuse named"></td>
    <td width="33%"><img src=".github/readme/storm-demo.jpg" alt="The built-in 3D effects demo: a lightning bolt and wind arrows above fields and a town"></td>
  </tr>
  <tr>
    <td align="center">Stand here, facing a rainbow</td>
    <td align="center">The moon and star chart at night</td>
    <td align="center">Lightning in the built-in 3D demo</td>
  </tr>
  <tr>
    <td width="33%"><img src=".github/readme/forecast.jpg" alt="Forecast panel with current conditions, the next 24 hours, daily highs and lows, wind, humidity, rain and cloud cover"></td>
    <td width="33%"><img src=".github/readme/sky-alerts.jpg" alt="Places and Sky Alerts settings, with three saved places, a switch for each kind of alert, and quiet hours"></td>
    <td width="33%"><img src=".github/readme/horizon-widget.jpg" alt="Six example cards of the Horizon Android widget: tomorrow's weather, rainbow, storm, stars, sunset and sunrise"></td>
  </tr>
  <tr>
    <td align="center">Forecast for a place</td>
    <td align="center">Saved places and sky alerts</td>
    <td align="center">Horizon widget (example cards)</td>
  </tr>
</table>

Satellite imagery in the pictures: see [Credits](#credits).

---

## Features

- **2D Map & 3D Globe:** Search or tap a place on the map, then open it in 3D. Layers include volumetric clouds, rain, wind arrows, temperature and humidity, plus a vertical slice through the air.
- **Rainbows & Lightning:** Worked out from the forecast and drawn in 3D. Rainbows come from the sun's position and where it rains; lightning from instability, rain and cloud. A built-in 3D demo shows the effects at any time.
- **Stand Here:** See the sky from the ground at your pin. Drag to look around, or let the view follow your phone's compass. Labels point to the sun, the moon, rainbows and storms.
- **Night Sky:** In Stand Here, the sun and moon are drawn in their places, the moon with its real phase. After dark a star chart shows bright stars and constellations, as far as twilight, moonlight, hills, and the forecast cloud and fog let you see them.
- **Forecast & Location Profile:** Hourly and daily forecast for any point, and a vertical profile from the soil up through the atmosphere.
- **Saved Places:** Keep up to 8 places. They are stored on your device.
- **Sky Alerts:** The phone app can notify you about rainbows, lightning, vivid sunrises and sunsets (with a hint of golden or pink), valley fog, seas of cloud and clear nights for stars.
- **Best Spot Nearby:** Shows where within 50 km a sky event is clearly likelier than at your pin.
- **Horizon Widget (Android):** Tomorrow's weather and upcoming sky events at your saved places, on the home screen.
- **WRF Forecasts:** Detailed runs with output every 15 minutes, once or repeated daily. Sky alerts and best spots need a WRF run that covers the place; everywhere else the app uses the global models.
- **Tech:** React, Tailwind CSS, TanStack Router, Vite, CesiumJS and Capacitor in front; FastAPI, `xarray` and `cfgrib` behind.

---

## Repository Structure

- **`frontend/`**: React + Vite client app (2D map, 3D view, forecast, alerts settings), with the Capacitor projects in `android/` and `ios/`.
- **`backend/`**: FastAPI REST server: forecasts (`/forecasts`), 3D volumes (`/volume`), WRF runs (`/wrf`), sky events (`/alerts`) and server state (`/status`).
- **`backend/scripts/`**: Download scripts for GFS and IFS (e.g., `download_gfs.py`, `download_ifs.py`).
- **`backend/wrf/`**: The WRF pipeline. Its [README](backend/wrf/README.md) covers runs, limits and deployment in detail.
- **`backend/data/`**: Local storage for downloaded forecasts and WRF output (not in git).

---

## Running Instructions

### 1. Prerequisites & Environment Setup

The backend and data processing pipeline rely on a standard Python virtual environment.

#### Setting up the Python Environment
```bash
# Clone the repository
git clone https://github.com/Naimish240/Nimbus.git
cd Nimbus

# Navigate to backend directory
cd backend

# Create and activate a Python virtual environment
python -m venv env

# On Windows:
env\Scripts\activate
# On macOS/Linux:
source env/bin/activate

# Install dependencies
pip install -r requirements.txt
```

---

### 2. Processing Pipeline (`backend/scripts/`)

The backend downloads GFS and IFS by itself when it starts, and keeps them up to date. To fetch them by hand:

```bash
# Ensure your virtual environment is active in the backend directory
# Run the fetch pipeline for GFS
python scripts/download_gfs.py

# Alternatively, for IFS
python scripts/download_ifs.py
```
This downloads GRIB2 files into `backend/data/`.

---

### 3. Backend (`backend/`)

The backend refuses to start without `WRF_RUN_PASSWORD` (12+ characters; copy `backend/.env.example` to
`backend/.env` and fill it in). Generate one with
`python -c "import secrets; print(secrets.token_urlsafe(32))"`. WRF routes read it from the
`X-WRF-Password` header, never from the URL. CORS only allows the origins in `ALLOWED_ORIGINS`
(plus localhost and Capacitor), and `X-Forwarded-For` is only trusted from the proxies listed in
`TRUSTED_PROXIES`.

On first start the backend also downloads the WRF terrain data in the background (about 365 MB, 4 GB
unpacked). Set `WRF_GEOG_AUTO=0` in `backend/.env` if you don't need WRF.

The FastAPI backend slices the GRIB2 datasets and serves data to the frontend.

```bash
# Navigate to backend directory and ensure virtual environment is active
cd backend

# Start the FastAPI dev server (accessible over the network)
uvicorn main:app --host 0.0.0.0 --port 8000 --reload
```
- **API URL:** `http://localhost:8000`
- **Docs:** `http://localhost:8000/docs`

---

### 4. Frontend (`frontend/`)

The frontend runs locally via Node.js (22.12 or newer) / Vite. It talks to `http://localhost:8000` unless
`VITE_API_URL` says otherwise; the other options are in `frontend/.env.example`. A Cesium ion token
(`VITE_CESIUM_ION_TOKEN`) is optional and only adds 3D buildings.

```bash
# Navigate to frontend directory
cd frontend

# Install Node dependencies
npm install

# Start the Vite development server
npm run dev
```
- Open `http://localhost:5173` in your browser.

---

### 5. Running Over the Network

To access the platform from other devices on your local network (e.g., a phone or tablet):

1. **Find your computer's IP address** (e.g., `192.168.1.4`).
2. **Configure the Frontend API Target:**
   Create a `.env` file in the `frontend/` directory (you can copy `.env.example`) and set the `VITE_API_URL` to point to your computer's IP:
   ```env
   VITE_API_URL=http://192.168.1.4:8000
   ```
3. **Start the Frontend:** The `npm run dev` script already includes the `--host` flag, which automatically exposes the frontend server to your network.
4. **Allow the address:** Add `http://192.168.1.4:5173` (with your IP) to `ALLOWED_ORIGINS` in `backend/.env`, or the browser will block the API calls.
5. **Start the Backend:** Ensure you start the backend with the `--host 0.0.0.0` flag (as shown in Step 3). This tells Uvicorn to listen for external connections.

You can now open `http://192.168.1.4:5173` on any device on your network!

---

## Summary of Commands Quickstart

| Service | Environment / Directory | Command |
| :--- | :--- | :--- |
| **Pipeline** | `backend/env`<br>`./backend/` | `python scripts/download_gfs.py` |
| **Backend** | `backend/env`<br>`./backend/` | `uvicorn main:app --host 0.0.0.0 --port 8000 --reload` |
| **Frontend** | Node.js<br>`./frontend/` | `npm run dev` |

---

## Daily WRF Run & Sky Alerts

WRF runs in its own Docker container, started by the backend. In the app, open **Settings > WRF Downscaling**
and enter the WRF password (`WRF_RUN_PASSWORD`).

- **Daily tab:** choose one place and the server forecasts it every day from the 00Z GFS cycle, starting at
  04:45 UTC. **Turn off** ends it: a queued run is cancelled, and one already running finishes unless you
  cancel it in the **Runs** tab. The API call is `POST /wrf/daily/stop`, with the password in `X-WRF-Password`.
- **New run tab:** a single run over any place, seeded from GFS or IFS.

| Setting (`backend/.env`) | Default | Meaning |
| :--- | :--- | :--- |
| `WRF_OUTPUT_MINUTES` | `15` | Minutes between forecast times: 15, 30 or 60 |
| `WRF_DAILY_HOURS` | `30` | Length of the daily run, capped by `WRF_MAX_HOURS` |
| `WRF_MAX_HOURS` | `30` | Longest run allowed |

The other settings are explained in `backend/.env.example`.

When a run finishes, the server scores it for sky events. Phones fetch the result about twice a day and
schedule their own notifications, so there is no push service such as Firebase, and the server keeps no list
of saved places or devices. Alert requests send
coordinates rounded to about 1 km, never the names of saved places.

Alerts are forecasts, not live observations: follow your local weather service for storm warnings.

---

## Docker Compose Deployment (Backend)

You can spin up the backend API, persist datasets/database, and enable health checks with a single command:

There is no root `docker-compose.yml`; the compose files live in `backend/` and `frontend/`.
In `backend/.env`, set `WRF_RUN_PASSWORD` and `HOST_DATA_DIR` (the absolute path of `backend/data` on the
host); compose stops with an error without them. The API is then on port 8100.

```bash
cd backend
docker compose up --build -d
docker compose logs -f backend
docker compose down
```

The website has its own compose file, on port 3050. Set `NIMBUS_API_URL` to your backend's public address,
or it will use the project's own server, and add the website's address to the backend's `ALLOWED_ORIGINS`:

```bash
cd frontend
NIMBUS_API_URL=https://your-server.example.com docker compose up --build -d
```

---

## Manual Docker Build (Optional)

```bash
# 1. Navigate to the backend directory
cd backend

# 2. Build the Docker image
docker build -t nimbus-backend .

# 3. Run the container
# This maps port 8000 on your host to port 8000 in the container.
# WRF_RUN_PASSWORD is required (see Backend above).
# If you need to add custom CORS origins (e.g., for a deployed web frontend), use ALLOWED_ORIGINS:
docker run -d --name nimbus-api -p 8000:8000 \
  -e WRF_RUN_PASSWORD="your-long-random-password" \
  -e ALLOWED_ORIGINS="https://my-frontend.com" \
  nimbus-backend

# Or, with volumes so that forecasts and the database persist
docker run -d --name nimbus-server \
  -p 8100:8000 \
  -e WRF_RUN_PASSWORD="your-long-random-password" \
  -e DB_PATH=db/forecasts.db \
  -v "$PWD/data:/app/data" \
  -v nimbus_db:/app/db \
  nimbus-backend
```

This serves forecasts only. WRF runs also need access to Docker, which the compose file sets up.

*(Note: Capacitor mobile apps will work out-of-the box without specifying `ALLOWED_ORIGINS` because `http://localhost` is already permitted by default.)*

---

## Production Build

To build the frontend for production:

```bash
cd frontend
npm run build
```

---

## Building the Android App

Nimbus includes Capacitor for native Android deployment. To build the Android app:

1. **Build the Frontend Web App:**
   Make sure you have built the latest static files. Set `VITE_API_URL` first (see above): on a phone,
   `localhost` is the phone itself. It can also be changed later in the app's settings.
   ```bash
   cd frontend
   npm run build
   ```

2. **Sync with Capacitor:**
   This copies the built web assets into the Android project.
   ```bash
   npx cap sync android
   ```

3. **Open Android Studio:**
   This command opens the generated Android project in Android Studio, where you can run it on an emulator or build an APK.
   ```bash
   npx cap open android
   ```

*(Note: Ensure you have Android Studio with JDK 21 and the Android 16 SDK (API 36) installed. The app runs on Android 7 or newer.)*

### Debug and release builds

- **Debug builds** (the default in Android Studio) allow cleartext HTTP and user-installed certificate
  authorities (`android/app/src/debug/res/xml/network_security_config.xml`), and Chrome remote debugging,
  so the app can talk to a LAN server such as `http://192.168.1.4:8000`.
- **Release builds** allow HTTPS only and system certificate authorities only, and have WebView
  debugging off. For a build you hand to anyone else, also restrict navigation to your server host:
  ```bash
  cd frontend
  CAP_RELEASE=1 VITE_API_URL=https://your-server.example.com npm run build
  CAP_RELEASE=1 VITE_API_URL=https://your-server.example.com npx cap sync android
  ```
  Note this serves the app from `https://localhost` instead of `http://localhost`, so the app's saved
  settings (such as a custom API URL) start empty, and the server's `ALLOWED_ORIGINS` must accept
  `https://localhost` (it does by default).

---

## Building the iPhone App

On a Mac with Xcode:

```bash
cd frontend
npm run cap:build:ios
npx cap open ios
```

The iPhone code for sky alerts is written but has not been compiled or tested yet. The Horizon widget is
Android only.

---

## Credits

- **Forecasts:** NOAA / NCEP GFS and ECMWF IFS open data. Detailed runs use the WRF model.
- **Satellite imagery:** [EOxCloudless 2025](https://cloudless.eox.at) by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2025), [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/). These tiles are for non-commercial use; for anything commercial, point `VITE_IMAGERY_URL` at another source.
- **2D map:** © OpenStreetMap contributors.
- **Terrain and roads:** Esri World Elevation 3D and World Transportation.
- **3D engine and buildings:** CesiumJS (Apache 2.0) and Cesium OSM Buildings.
