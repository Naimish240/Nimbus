# Nimbus — Final Implementation Plan (Split Architecture)

---

## Repository Restructure

To properly separate concerns and support the heavy Python requirements of WRF processing, the repository will be split into two top-level directories:

```
sky-globe-3d-main/
├── frontend/             # TanStack Start (React + Vite)
│   ├── src/              # UI components, routes, styles
│   └── package.json
└── backend/              # Python FastAPI
    ├── requirements.txt
    ├── main.py           # API server
    ├── fetch_cron.py     # Open-Meteo fetching cron
    ├── wrf_executor.py   # WRF runner (WPS → real → wrf)
    └── wrf_ingest.py     # NetCDF to SQLite converter
```

---

## Architecture Overview

```mermaid
graph TB
    subgraph "Frontend — TanStack Start"
        UI["Nimbus UI<br/>2D Map · 3D Globe · WRF Config"]
        SF["Server Functions<br/>(API Proxies)"]
    end

    subgraph "Backend — Python FastAPI"
        API["FastAPI Server"]
        CRON["Open-Meteo Fetch Cron"]
        DB["SQLite: forecasts.db<br/>forecast_grids · wrf_runs"]
        
        WRF_EXEC["WRF Executor<br/>(subprocess / slurm)"]
        INGEST["WRF Ingestion<br/>NetCDF → JSON"]
    end

    subgraph "External"
        OM["Open-Meteo API<br/>10+ Global Models"]
        ION["Cesium Ion<br/>3D Buildings"]
    end

    CRON -->|"Fetch 4×/day"| OM
    CRON -->|"Store"| DB
    SF -->|"Query / Trigger"| API
    UI --> SF
    UI -->|"Tile Stream"| ION
    
    API --> DB
    API -->|"Trigger"| WRF_EXEC
    WRF_EXEC -->|"wrfout_*.nc"| INGEST
    INGEST -->|"Insert"| DB
```

---

## Cesium Ion Token Security

Because CesiumJS runs in the user's browser, the browser makes direct requests to Cesium Ion to stream the 3D tiles. Therefore, **the token must be sent to the client**. There is no way to hide it entirely from someone inspecting the network tab.

**How to secure it:**
You secure the token on the **Cesium Ion Dashboard**, not in the code.
1. Create a new token specifically for Nimbus.
2. **Restrict by URL**: Add your production domain (e.g., `https://nimbus.my-domain.com`). The token will *only* work if the request originates from that URL.
3. **Restrict by Asset**: Limit the token to only allow reading "Cesium OSM Buildings" (Asset ID `96188`).

If someone steals the token, they cannot use it on their own website (URL restriction blocks it) and they cannot use it to access your other private 3D models (asset restriction blocks it).

---

## Phase 0 — Python Backend (The Single Source of Truth)

The Python backend becomes the sole manager of weather data, replacing Node.js server functions for direct fetching.

### 0a. Open-Meteo Fetching & Storage
A scheduled Python script (`backend/fetch_cron.py`) fetches the 11 global models (GFS, IFS, ICON, etc.) and stores the grids and vertical profiles in `forecasts.db`.

### 0b. The WRF Manager & Executor
The FastAPI server handles WRF run orchestration:
1. Receives run config (seed model, domain bbox, namelists).
2. Runs WPS (`geogrid`, `ungrib` downloading the seed model, `metgrid`).
3. Runs `real.exe` and `wrf.exe`.
4. Ingests the output into the same `forecasts.db` so it can be queried just like a global model.

---

## Phase 1 — Frontend: Branding & Glass UI (Completed)

- [x] Move existing React code into `frontend/`.
- [x] Update fonts (Almendra, Inter, JetBrains Mono).
- [x] Apply iOS glassmorphism CSS (`.glass-sheet`, `.glass-panel`).
- [x] Ensure mobile responsiveness (swipe carousel for controls on mobile).
- [x] Restyle error and 404 missing pages with glassmorphism to match app UI.

---

## Phase 2 — 3D Weather Rendering (In Progress)

- [x] Fix GFS pipeline coordinate conflicts (`cfgrib` stepType separation).
- [x] Download 48h of GFS data, serve dynamically via FastAPI using `target_time` offset.
- [x] Add dynamic compass linking to 3D view camera azimuth.
- [x] Synchronize 2D and 3D UI states across the layout.
- [ ] Render 3D wind streamlines from GFS NetCDF using Cesium Particle System or Custom Shaders.
- [ ] Connect side profile panel (Location Profile) to real WRF/GFS vertical sounding data.

---

## Phase 3 — Location Info & Vertical Profiles

Clicking the map fetches data from the FastAPI backend.
- **Tooltip**: Shows surface variables + derived visibility/lightning risk.
- **Profile**: Renders the atmospheric S-curve (Temp/RH/Wind) up to 90km + soil data.

---

## Phase 4 — WRF Configuration GUI (New)

A dedicated interface in the frontend (`/wrf-config`) for meteorologists to trigger custom runs.

### The Configuration Screen

1. **Domain Definition**:
   - Interactive 2D map to draw the domain bounding box.
   - Inputs for Grid Spacing (dx/dy in meters).
   - Support for nested domains (d01, d02).

2. **Initial & Boundary Conditions (Seed Model)**:
   - Dropdown to select the boundary condition source: GFS 0.25°, ECMWF IFS, or ICON.
   - Date/Time picker for the initialization time.

3. **Namelist Editor**:
   - Integrated code editor (e.g., Monaco/VSCode style) for `namelist.wps` and `namelist.input`.
   - The UI generates sensible defaults based on the chosen domain and seed model, which the user can manually override (e.g., tweaking microphysics schemes `mp_physics = 8`).

4. **Run Tracking**:
   - Submission creates a job on the FastAPI backend.
   - A live progress dashboard shows the status: `WPS (geogrid → ungrib → metgrid) → real.exe → wrf.exe → Post-processing`.
   - Once finished, the WRF run appears in the main map's model selector.

---

## Execution Order

| Order | Task | Details |
|-------|------|---------|
| 1 | **Repo Split** | Move code to `frontend/`, scaffold `backend/`. |
| 2 | **Branding & CSS** | Fonts, name change, glass UI tokens. |
| 3 | **3D Fixes** | Implement all visual fixes (rain, lightning, wind, etc.). |
| 4 | **Python Backend** | Build FastAPI, SQLite DB, and Open-Meteo cron. |
| 5 | **Frontend Wiring** | Connect UI to FastAPI (replacing Node.js fetch). |
| 6 | **Profiles & Tooltips** | Build the location info and vertical profile charts. |
| 7 | **WRF GUI** | Build the domain drawer, namelist editor, and job tracker. |
