# Nimbus Weather Platform

Nimbus is an advanced weather forecasting and visualization platform. It allows users to explore global atmospheric data via a seamless 2D flat map with real wind vector particle streamlines and an immersive 3D globe powered by CesiumJS.

Nimbus fetches real-time NOAA GFS (Global Forecast System) models natively from `.grib2` outputs, extracts multi-layer atmospheric and soil profiles, and streams interactive layers directly to the client UI.

---

## Features

- **2D Map & 3D Globe Sync:** Search and scan global weather regions on a 2D Leaflet map, then drop a marker to dive into a 3D atmosphere in CesiumJS.
- **Real Wind Vector Streamlines:** Vector field particle animation driven by actual `u10` and `v10` GFS wind vectors with smooth motion trails.
- **Location Profile Side Panel:** Click anywhere on the map to query the nearest GFS grid point for surface weather (temperature, humidity, wind, precipitation) as well as upper-air (500 hPa) and topsoil temperature profiles.
- **Native GRIB2 Processing:** Fast direct parsing of NOAA NOMADS GFS `.grib2` files using `xarray` and `cfgrib`.
- **Glassmorphic UI:** Built with React, Tailwind CSS, TanStack Router, Vite, and Lucide icons.

---

## Repository Structure

- **`frontend/`**: React + Vite client app (2D/3D map components, location profile sidebar, time slider).
- **`backend/`**: FastAPI REST server providing `/forecasts/{model}/global` endpoints, dynamic GRIB data slicing, and WRF model integration routes.
- **`processing/`**: GFS pipeline download scripts (`pipeline.py`) and Conda environment definitions (`environment.yml`).
- **`data/GFS/`**: Local storage for downloaded `.grib2` forecast datasets.

---

## Running Instructions

### 1. Prerequisites & Environment Setup

Because `cfgrib` relies on native C libraries (`eccodes`), the backend and processing pipeline must run in a Conda environment (on Linux/macOS or via **WSL** on Windows).

#### Setting up the Conda Environment
```bash
# Clone the repository
git clone https://github.com/your-repo/sky-globe-3d.git
cd sky-globe-3d

# Create and activate the conda environment
conda env create -f processing/environment.yml -n gfs-eval
conda activate gfs-eval
```

*(Note for Windows users: If running on Windows, execute the Conda / Python commands inside **WSL (Ubuntu)**, e.g. `wsl -d Ubuntu`).*

---

### 2. Processing Pipeline (`processing/`)

Run the data pipeline to fetch the latest 48-hour GFS forecast `.grib2` files from NOAA NOMADS:

```bash
# Activate Conda environment
conda activate gfs-eval

# Run the fetch pipeline
python processing/pipeline.py
```
This downloads 49 GRIB2 timestamp files (`gfs_t00z_f000.grib2` through `f048.grib2`) directly into `data/GFS/`.

---

### 3. Backend (`backend/`)

The FastAPI backend slices the GRIB2 datasets and serves data to the frontend.

```bash
# Navigate to backend directory
cd backend

# Activate Conda environment
conda activate gfs-eval

# Start the FastAPI dev server
uvicorn main:app --reload --port 8000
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

## Summary of Commands Quickstart

| Service | Environment / Directory | Command |
| :--- | :--- | :--- |
| **Pipeline** | `conda activate gfs-eval`<br>`./` | `python processing/pipeline.py` |
| **Backend** | `conda activate gfs-eval`<br>`./backend/` | `uvicorn main:app --reload --port 8000` |
| **Frontend** | Node.js<br>`./frontend/` | `npm run dev` |

---

## Production Build

To build the frontend for production:

```bash
cd frontend
npm run build
```
