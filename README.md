# Nimbus Weather Platform

Nimbus is an advanced weather forecasting and visualization platform. It allows users to explore global atmospheric data via a 2D Leaflet map and an immersive 3D globe powered by CesiumJS.

Nimbus fetches real-time NOAA GFS (Global Forecast System) models natively from `.grib2` outputs, extracts multi-layer atmospheric and soil profiles, and streams interactive layers directly to the client UI.

---

## Features

- **2D Map & 3D Globe Sync:** Search and scan global weather regions on a 2D Leaflet map, then drop a marker to dive into a 3D atmosphere in CesiumJS.
- **3D Wind Arrows:** The 3D view draws wind arrows from GFS pressure-level winds. (2D wind streamlines are not implemented yet.)
- **Location Profile Side Panel:** Click anywhere on the map to query the nearest GFS grid point for surface weather (temperature, humidity, wind, precipitation) as well as upper-air (500 hPa) and topsoil temperature profiles.
- **Native GRIB2 Processing:** Fast direct parsing of NOAA NOMADS GFS `.grib2` files using `xarray` and `cfgrib`.
- **Glassmorphic UI:** Built with React, Tailwind CSS, TanStack Router, Vite, and Lucide icons.

---

## Repository Structure

- **`frontend/`**: React + Vite client app (2D/3D map components, location profile sidebar, time slider).
- **`backend/`**: FastAPI REST server providing `/forecasts/{model}/global` endpoints, dynamic GRIB data slicing, and WRF model integration routes.
- **`backend/scripts/`**: Pipeline download scripts (e.g., `download_gfs.py`, `download_ifs.py`).
- **`backend/data/`**: Local storage for downloaded `.grib2` forecast datasets.

---

## Running Instructions

### 1. Prerequisites & Environment Setup

The backend and data processing pipeline rely on a standard Python virtual environment.

#### Setting up the Python Environment
```bash
# Clone the repository
git clone https://github.com/your-repo/nimbus.git
cd nimbus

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

Run the data pipeline to fetch the latest GFS or IFS forecast `.grib2` files:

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

The frontend runs locally via Node.js / Vite.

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
4. **Start the Backend:** Ensure you start the backend with the `--host 0.0.0.0` flag (as shown in Step 3). This tells Uvicorn to listen for external connections.

You can now open `http://192.168.1.4:5173` on any device on your network!

---

## Summary of Commands Quickstart

| Service | Environment / Directory | Command |
| :--- | :--- | :--- |
| **Pipeline** | `backend/env`<br>`./backend/` | `python scripts/download_gfs.py` |
| **Backend** | `backend/env`<br>`./backend/` | `uvicorn main:app --host 0.0.0.0 --port 8000 --reload` |
| **Frontend** | Node.js<br>`./frontend/` | `npm run dev` |

---

## Docker Compose Deployment (Backend)

You can spin up the backend API, persist datasets/database, and enable health checks with a single command:

There is no root `docker-compose.yml`; the compose files live in `backend/` and `frontend/`.

```bash
cd backend
docker compose up --build -d
docker compose logs -f backend
docker compose down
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
# If you need to add custom CORS origins (e.g., for a deployed web frontend), use the -e flag:
docker run -d --name nimbus-api -p 8000:8000 -e ALLOWED_ORIGINS="https://my-frontend.com" nimbus-backend

# Volume mapping for data persistence
docker run -d --name nimbus-server \
  -p 8100:8000 \
  -v ./data:/app/data \
  -v ./forecasts.db:/app/forecasts.db \
  nimbus-backend

```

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
   Make sure you have built the latest static files.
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

*(Note: Ensure you have Android Studio installed and configured on your system.)*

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
