# Flood Forecasting South America User Interface (GloFAS v5.0)

Interactive flood-risk forecasting web application for **South America** powered by the **Copernicus Emergency Management Service (CEMS) Global Flood Awareness System (GloFAS) v5.0** operational ensemble (`cems-glofas-forecast`, `version_5_0`).

## Features

- **Sparse Flood-Risk Visualization (Leaflet + Vanilla JS, zero UI framework):**
  - **H3 Hex Tiles (Default):** Canvas-rendered `h3-js` hexagons displayed **only over forecasted flood-risk zones** with automatic zoom-based detail (`Auto (Zoom)` switches from Res 4 `~22 km` to Res 5 `~8.5 km`, with manual overrides), colored by return-period alert tier (Advisory, Moderate 2-yr, High 5-yr, Severe 20-yr).
  - **Flood Zones Layer:** Optional geographic-scale canvas risk wash that merges adjacent flooded river cells seamlessly across zoom levels.
  - **Official GloFAS OGC WMS-T Overlay:** Toggleable live global raster layers directly from `https://ows.globalfloods.eu/glofas-ows/ows.py` (Days 1–3, Days 4–10, Days 11–15, 5-yr/20-yr exceedances, Reporting Points, Major River Basins).
  - **Multiple Basemaps & Unrestricted Panning:** Opens centered on South America with unrestricted global panning and a selector for **CARTO Voyager**, **OpenStreetMap**, **Esri Terrain & Topo**, **Esri Satellite + Labels**, and **CARTO Minimal (Auto Theme)**.
- **Forecast Horizon Scrubber:** Step day-by-day from **Day 1 (Next 24h)** through **Day 15** (`+360h`), switch to GloFAS operational windows (**Next 24h**, **Days 1–3**, **Days 4–10**, **Days 11–15**), or animate flood-wave propagation with Play/Pause.
- **Click-to-Inspect Cell Drawer:** Click any H3 hexagon to view river basin, ensemble median/peak river discharge (m³/s) vs. GloFAS v5.0 2y/5y/20y return-period thresholds, and a 15-day exceedance probability chart.
- **Optimized GRIB2 Ingestion Pipeline:** Downloads native **zipped GRIB2** forecasts from EWDS (`cfgrib` + `eccodes` / `eccodeslib`), streams **one lead day at a time** (~150–250 MB peak RAM), and caches the static South America river-pixel → H3 lookup table alongside the GloFAS v5.0 thresholds.
- **Zero-Dependency Python Worker (Cloudflare Workers Native):** Runs directly on Cloudflare's native `WorkerEntrypoint` interface using **pure Python stdlib** (no ASGI, FastAPI, or third-party runtime packages), with **Workers Static Assets** (`./public`) and **Cloudflare R2** storage.

## Project Layout

```text
├── backend/app/            # Pure Python stdlib API router, storage abstraction, Cloudflare WorkerEntrypoint & local dev server
├── backend/tests/          # pytest API & WorkerEntrypoint tests
├── pipeline/               # EWDS GloFAS v5.0 GRIB2 downloader, streaming H3 aggregator, R2 uploader
├── public/                 # Zero-build Vanilla JS + HTML + CSS Leaflet frontend (with EN/PT/ES i18n)
├── data/                   # Local thresholds/H3-lookup cache & processed sparse H3 JSON snapshots
├── wrangler.jsonc          # Cloudflare Workers (Pure Python stdlib WorkerEntrypoint + Static Assets + Observability)
└── .github/workflows/      # Daily scheduled GloFAS v5.0 GRIB2 ingestion workflow (with threshold/H3 cache)
```

## Quick Start (Local Development)

Requires **Python 3.12+** and [`uv`](https://docs.astral.sh/uv/).

### 1. Configure Copernicus EWDS Credentials

Copy `.env.example` to `.env` and set your Copernicus EWDS API key (free account at [ewds.climate.copernicus.eu](https://ewds.climate.copernicus.eu/)):

```bash
cp .env.example .env
```

> **One-time licence step:** Make sure you have accepted the CEMS-Flood dataset licence while logged in to EWDS:
> https://ewds.climate.copernicus.eu/datasets/cems-glofas-forecast?tab=download#manage-licences

### 2. Ingest Live GloFAS v5.0 Forecast Data (GRIB2)

```bash
uv sync --project pipeline
uv run --project pipeline python pipeline/ingest_glofas.py --days 15
```

This script:
1. Downloads and caches the official GloFAS v5.0 return-period threshold grids (`2y`, `5y`, `20y`) and upstream area mask (`>= 250 km²`) cropped to South America (`[13, -82, -56, -34]`) in `data/thresholds/` (NetCDF-4 static files).
2. Downloads the latest 51-member ECMWF IFS operational forecast from EWDS as **zipped native GRIB2** (`data_format: "grib"`, `download_format: "zip"`), decoded via self-contained `cfgrib` + `eccodes` / `eccodeslib` wheels.
3. Builds and caches a static South America river-pixel → H3 lookup table (`data/thresholds/sa_glofas_v5_river_h3_lookup_r4_5.npz`), then streams **one lead day at a time** to write sparse H3 JSON snapshots in `data/processed/`.

### 3. Run the Local Dev Server & UI

```bash
python3 -m backend.app.dev_server --port 8000
```

Open [http://127.0.0.1:8000](http://127.0.0.1:8000) in your browser. (Or run `wrangler dev` for local Cloudflare Workers emulation.)

### 4. Run Automated Tests

```bash
uv run pytest
```

## Deploying to Cloudflare Workers + Static Assets + R2

1. Create an R2 bucket for daily GloFAS snapshots and uncomment `r2_buckets` in `wrangler.jsonc`:
   ```bash
   cf r2 bucket create glofas-south-america-forecasts
   ```
2. Upload the processed sparse H3 JSON snapshots to R2:
   ```bash
   uv run --project pipeline python pipeline/upload_r2.py
   ```
3. Deploy the pure-stdlib Python Worker + `./public` static frontend:
   ```bash
   wrangler deploy
   ```
4. Configure GitHub Actions secrets (`EWDS_API_KEY`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`) to automate daily ingestion via `.github/workflows/ingest-glofas.yml` (which also caches `data/thresholds/` across runs).
