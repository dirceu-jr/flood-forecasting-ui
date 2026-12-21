# Flood Forecasting South America User Interface (GloFAS v5.0)

Interactive flood-risk forecasting web application for **South America** powered by the **Copernicus Emergency Management Service (CEMS) Global Flood Awareness System (GloFAS) v5.0** operational ensemble (`cems-glofas-forecast`, `version_5_0`).

## Features

- **Sparse Flood-Risk Visualization (Leaflet + Vanilla JS, zero UI framework):**
  - **H3 Hex Tiles (Default):** Canvas-rendered `h3-js` hexagons displayed **only over forecasted flood-risk zones** (Res 4 & Res 5), colored by return-period alert tier (Advisory, Moderate 2-yr, High 5-yr, Severe 20-yr).
  - **Heatmap Layer:** Optional `leaflet.heat` intensity overlay over the same sparse flood-risk areas.
  - **Official GloFAS OGC WMS-T Overlay:** Toggleable live raster layers directly from `https://ows.globalfloods.eu/glofas-ows/ows.py` (Days 1–3, Days 4–10, Days 11–15, 5-yr/20-yr exceedances, Reporting Points, Major River Basins).
- **Forecast Horizon Scrubber:** Step day-by-day from **Day 1 (Next 24h)** through **Day 15** (`+360h`), switch to GloFAS operational windows (**Next 24h**, **Days 1–3**, **Days 4–10**, **Days 11–15**), or animate flood-wave propagation with Play/Pause and the daily risk sparkline.
- **Click-to-Inspect Cell Drawer:** Click any H3 hexagon to view river basin, ensemble median/peak river discharge ($\text{m}^3/\text{s}$) vs. GloFAS v5.0 2y/5y/20y return-period thresholds, and a 15-day exceedance probability chart.
- **Python + FastAPI Backend (Cloudflare Workers Ready):** Runs locally with `uvicorn` and deploys to **Cloudflare Python Workers** (`workers.asgi`) with **Workers Static Assets** (`./public`) and **Cloudflare R2** storage.

## Project Layout

```text
├── backend/app/            # FastAPI app, routes, storage abstraction, Cloudflare Worker ASGI entrypoint
├── backend/tests/          # pytest + TestClient API tests
├── pipeline/               # Copernicus EWDS GloFAS v5.0 downloader, threshold exceedance & H3 aggregator, R2 uploader
├── public/                 # Zero-build Vanilla JS + HTML + CSS Leaflet frontend
├── data/                   # Local thresholds cache & processed sparse H3 JSON snapshots
├── wrangler.jsonc          # Cloudflare Workers (Python ASGI + Static Assets + Observability)
└── .github/workflows/      # Daily scheduled GloFAS v5.0 ingestion workflow
```

## Quick Start (Local Development)

### 1. Configure Copernicus EWDS Credentials

Copy `.env.example` to `.env` and set your Copernicus EWDS API key (free account at [ewds.climate.copernicus.eu](https://ewds.climate.copernicus.eu/)):

```bash
cp .env.example .env
```

> **One-time licence step:** Make sure you have accepted the CEMS-Flood dataset licence while logged in to EWDS:
> https://ewds.climate.copernicus.eu/datasets/cems-glofas-forecast?tab=download#manage-licences

### 2. Ingest Live GloFAS v5.0 Forecast Data

```bash
uv sync --project pipeline
uv run --project pipeline python pipeline/ingest_glofas.py --days 15
```

This downloads and caches the official GloFAS v5.0 return-period threshold grids (`2y`, `5y`, `20y`) and upstream area mask (`>= 250 km²`) cropped to South America (`[13, -82, -56, -34]`), fetches the latest 51-member ECMWF IFS forecast from EWDS, and generates sparse H3 JSON snapshots in `data/processed/`.

### 3. Run the FastAPI Backend & UI

```bash
uv sync --group dev
uv run uvicorn backend.app.main:app --reload --port 8000
```

Open [http://localhost:8000](http://localhost:8000) in your browser.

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
3. Deploy the Python FastAPI Worker + `./public` static frontend:
   ```bash
   uv run --group workers pywrangler deploy
   ```
4. Configure GitHub Actions secrets (`EWDS_API_KEY`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`) to automate daily ingestion via `.github/workflows/ingest-glofas.yml`.
