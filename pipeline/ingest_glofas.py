#!/usr/bin/env python3
"""Live Copernicus CEMS GloFAS v5.0 ingestion & sparse H3 flood-risk aggregation pipeline.

Downloads operational GloFAS v5.0 river discharge ensemble forecasts (ECMWF IFS,
51 ensemble members: 1 control + 50 perturbed) for South America from the Early
Warning Data Store (EWDS), compares against official GloFAS v5.0 return period
thresholds (2-year, 5-year, 20-year) and upstream drainage mask (>= 250 km^2),
and outputs sparse H3 hexagon JSON snapshots (only forecasted flood-risk areas).
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
import zipfile
from collections import defaultdict
from pathlib import Path
from typing import Any

import cdsapi
import h3
import numpy as np
import requests
import xarray as xr
from dotenv import load_dotenv

# South America bounding box: [North, West, South, East]
SA_AREA = [13.0, -82.0, -56.0, -34.0]
SA_BBOX_DICT = {"north": 13.0, "west": -82.0, "south": -56.0, "east": -34.0}

# Official ECMWF / Copernicus GloFAS v5.0 auxiliary return-period threshold & uparea URLs
THRESHOLD_URLS: dict[str, str] = {
    "rl_2": (
        "https://confluence.ecmwf.int/download/attachments/242067380/"
        "flood_threshold_glofas_v5_rl_2.0.nc?version=1&modificationDate=1796755477938&api=v2"
    ),
    "rl_5": (
        "https://confluence.ecmwf.int/download/attachments/242067380/"
        "flood_threshold_glofas_v5_rl_5.0.nc?version=1&modificationDate=1796755445018&api=v2"
    ),
    "rl_20": (
        "https://confluence.ecmwf.int/download/attachments/242067380/"
        "flood_threshold_glofas_v5_rl_20.0.nc?version=1&modificationDate=1796755455102&api=v2"
    ),
    "uparea": "http://cemsdata.data.compute.cci2.ecmwf.int/ancillary/glofas/uparea_5.0.nc",
}

# Minimum upstream drainage area (250 km^2 = 2.5e8 m^2) and minimum 2y threshold (0.1 m^3/s),
# matching operational CEMS GloFAS v5.0 web-mapping masking criteria.
MIN_UPAREA_M2 = 2.5e8
MIN_RL2_M3S = 0.1
MIN_ACTIVE_PROB_PCT = 5.0

# Major South American hydrological basins (approximate bounding boxes for labeling)
BASIN_REGIONS: list[tuple[str, float, float, float, float]] = [
    ("Magdalena–Cauca Basin", 2.0, -76.5, 11.5, -72.0),
    ("Pacific & Andean Rivers", -18.0, -82.0, 6.0, -76.5),
    ("Orinoco Basin", 2.5, -73.5, 10.5, -59.5),
    ("Amazon Basin", -17.5, -76.5, 2.5, -48.0),
    ("Tocantins–Araguaia Basin", -17.5, -52.5, -1.0, -45.5),
    ("São Francisco Basin", -21.0, -47.0, -7.0, -36.0),
    ("Paraná–Paraguay Basin", -34.5, -66.5, -14.0, -44.5),
    ("Uruguay & Río de la Plata", -38.5, -61.5, -26.5, -51.0),
    ("Northeast Brazil Rivers", -12.0, -45.5, -1.5, -34.5),
    ("Pacific & Andean Rivers", -42.0, -76.5, -18.0, -68.0),
    ("Patagonia Basin", -56.0, -76.0, -38.5, -62.0),
]


def label_basin(lat: float, lon: float) -> str:
    for name, south, west, north, east in BASIN_REGIONS:
        if south <= lat <= north and west <= lon <= east:
            return name
    return "South America"


def classify_severity(p2: float, p5: float, p20: float) -> tuple[str, float]:
    """Return (severity_tier, composite_risk_score 0..100) ordered so 20y > 5y > 2y > advisory."""
    if p20 >= 20.0 or (p20 >= 10.0 and p5 >= 50.0):
        score = round(min(100.0, 75.0 + 0.25 * p20), 1)
        return "severe", score
    if p5 >= 20.0 or p20 >= 5.0:
        score = round(min(74.9, 50.0 + 0.20 * p5 + 0.05 * p20), 1)
        return "high", score
    if p2 >= 30.0 or p5 >= 5.0:
        score = round(min(49.9, 25.0 + 0.22 * p2 + 0.03 * p5), 1)
        return "moderate", score
    return "advisory", round(min(24.9, p2), 1)


def _crop_to_south_america(da: xr.DataArray) -> xr.DataArray:
    lat_name = "latitude" if "latitude" in da.coords else "lat"
    lon_name = "longitude" if "longitude" in da.coords else "lon"
    lats = da[lat_name].values
    lat_slice = slice(SA_AREA[0] + 0.2, SA_AREA[2] - 0.2) if lats[0] > lats[-1] else slice(SA_AREA[2] - 0.2, SA_AREA[0] + 0.2)
    lon_slice = slice(SA_AREA[1] - 0.2, SA_AREA[3] + 0.2)
    cropped = da.sel({lat_name: lat_slice, lon_name: lon_slice})
    rename_map = {}
    if lat_name != "latitude":
        rename_map[lat_name] = "latitude"
    if lon_name != "longitude":
        rename_map[lon_name] = "longitude"
    if rename_map:
        cropped = cropped.rename(rename_map)
    return cropped


def _first_data_var(ds: xr.Dataset) -> xr.DataArray:
    for var_name in ds.data_vars:
        if ds[var_name].ndim >= 2:
            return ds[var_name]
    raise RuntimeError(f"No 2D+ data variable found in dataset: {list(ds.data_vars)}")


def ensure_thresholds(thresholds_dir: Path) -> dict[str, Path]:
    """Download global GloFAS v5.0 thresholds once, crop immediately to South America, and cache."""
    thresholds_dir.mkdir(parents=True, exist_ok=True)
    cached_paths: dict[str, Path] = {}

    for key, url in THRESHOLD_URLS.items():
        cropped_file = thresholds_dir / f"sa_glofas_v5_{key}.nc"
        if cropped_file.exists() and cropped_file.stat().st_size > 10_000:
            print(f"[thresholds] Using cached South America grid: {cropped_file.name}")
            cached_paths[key] = cropped_file
            continue

        tmp_global = thresholds_dir / f"_global_{key}.nc"
        print(f"[thresholds] Downloading official GloFAS v5.0 {key} from {url} ...")
        with requests.get(url, stream=True, timeout=180) as resp:
            resp.raise_for_status()
            with tmp_global.open("wb") as fh:
                for chunk in resp.iter_content(chunk_size=1024 * 1024):
                    if chunk:
                        fh.write(chunk)

        print(f"[thresholds] Cropping {key} to South America bounding box {SA_AREA} ...")
        with xr.open_dataset(tmp_global) as ds:
            da = _first_data_var(ds)
            cropped = _crop_to_south_america(da).load()
            cropped.to_dataset(name=key).to_netcdf(cropped_file)

        tmp_global.unlink(missing_ok=True)
        print(f"[thresholds] Saved cropped {cropped_file.name} ({cropped_file.stat().st_size / 1e6:.2f} MB)")
        cached_paths[key] = cropped_file

    return cached_paths


def detect_latest_forecast_date() -> dt.date:
    """Query EWDS collection metadata to determine the latest published GloFAS v5.0 forecast date."""
    try:
        resp = requests.get(
            "https://ewds.climate.copernicus.eu/api/catalogue/v1/collections/cems-glofas-forecast",
            timeout=20,
        )
        resp.raise_for_status()
        interval = resp.json().get("extent", {}).get("temporal", {}).get("interval", [[None, None]])[0]
        if interval and interval[1]:
            return dt.date.fromisoformat(interval[1][:10])
    except Exception as exc:
        print(f"[warn] Could not query EWDS latest temporal extent ({exc}); falling back to UTC today.")
    return dt.datetime.now(dt.timezone.utc).date()


def download_glofas_forecast(
    forecast_date: dt.date,
    raw_dir: Path,
    lead_days: int,
    api_url: str,
    api_key: str,
    include_ensemble: bool = True,
) -> list[Path]:
    """Download GloFAS v5.0 forecast NetCDF files for South America from EWDS."""
    raw_dir.mkdir(parents=True, exist_ok=True)
    date_slug = forecast_date.strftime("%Y%m%d")
    extract_dir = raw_dir / f"glofas_v5_{date_slug}_d{lead_days}"
    existing_ncs = sorted(extract_dir.glob("*.nc")) if extract_dir.exists() else []
    if existing_ncs:
        print(f"[ewds] Reusing cached forecast NetCDF files in {extract_dir} ({len(existing_ncs)} files)")
        return existing_ncs

    leadtime_hours = [str(d * 24) for d in range(1, lead_days + 1)]
    product_types = ["control_forecast", "ensemble_perturbed_forecasts"] if include_ensemble else ["control_forecast"]

    request_payload = {
        "system_version": ["version_5_0"],
        "forcing": ["ecmwf_ifs"],
        "product_type": product_types,
        "timespan": ["time_mean"],
        "variable": ["average_river_discharge_in_the_last_24_hours"],
        "year": [f"{forecast_date.year:04d}"],
        "month": [f"{forecast_date.month:02d}"],
        "day": [f"{forecast_date.day:02d}"],
        "leadtime_hour": leadtime_hours,
        "data_format": "netcdf",
        "download_format": "zip",
        "area": SA_AREA,
    }

    print(f"[ewds] Requesting GloFAS v5.0 forecast for {forecast_date.isoformat()} (Days 1–{lead_days}, products={product_types}) ...")
    client = cdsapi.Client(url=api_url, key=api_key, quiet=False)
    zip_path = raw_dir / f"glofas_v5_{date_slug}_d{lead_days}.zip"
    client.retrieve("cems-glofas-forecast", request_payload, str(zip_path))

    extract_dir.mkdir(parents=True, exist_ok=True)
    if zipfile.is_zipfile(zip_path):
        with zipfile.ZipFile(zip_path, "r") as zf:
            zf.extractall(extract_dir)
        zip_path.unlink(missing_ok=True)
    else:
        # Unarchived single NetCDF returned
        target_nc = extract_dir / f"glofas_v5_{date_slug}.nc"
        zip_path.rename(target_nc)

    nc_files = sorted(extract_dir.glob("*.nc"))
    if not nc_files:
        raise RuntimeError(f"No .nc files found after extracting EWDS archive into {extract_dir}")
    print(f"[ewds] Downloaded {len(nc_files)} NetCDF file(s): {[p.name for p in nc_files]}")
    return nc_files


def load_ensemble_discharge(nc_files: list[Path]) -> tuple[np.ndarray, np.ndarray, np.ndarray, list[int]]:
    """Load control + perturbed NetCDF files into unified array shape (member, step, lat, lon)."""
    member_arrays: list[np.ndarray] = []
    lats: np.ndarray | None = None
    lons: np.ndarray | None = None
    step_days: list[int] | None = None

    for nc_path in nc_files:
        with xr.open_dataset(nc_path, decode_timedelta=False) as ds:
            var_name = (
                "avg_dis"
                if "avg_dis" in ds.data_vars
                else ("dis24" if "dis24" in ds.data_vars else _first_data_var(ds).name)
            )
            da = ds[var_name]
            print(f"[parse] {nc_path.name}: var={var_name}, dims={da.dims}, shape={da.shape}")

            # Squeeze singleton forecast_reference_time / time dimensions if present
            for dim in list(da.dims):
                if (
                    dim not in ("number", "forecast_period", "step", "latitude", "longitude", "lat", "lon")
                    and da.sizes[dim] == 1
                ):
                    da = da.squeeze(dim, drop=True)

            lat_dim = "latitude" if "latitude" in da.dims else "lat"
            lon_dim = "longitude" if "longitude" in da.dims else "lon"
            if "forecast_period" in da.dims:
                step_dim = "forecast_period"
            elif "step" in da.dims:
                step_dim = "step"
            elif "time" in da.dims:
                step_dim = "time"
            else:
                step_dim = "valid_time"

            if lats is None:
                lats = da[lat_dim].values.astype(np.float64)
                raw_lons = da[lon_dim].values.astype(np.float64)
                # Normalize 0..360 longitudes (ECMWF GRIB->NetCDF convention) to -180..180
                lons = ((raw_lons + 180.0) % 360.0) - 180.0
                raw_steps = da[step_dim].values
                if np.issubdtype(raw_steps.dtype, np.timedelta64):
                    hours = (raw_steps / np.timedelta64(1, "h")).astype(int)
                    step_days = [max(1, int(round(h / 24))) for h in hours]
                elif np.issubdtype(raw_steps.dtype, np.floating) or np.issubdtype(raw_steps.dtype, np.integer):
                    # forecast_period is in hours (24, 48, ..., 360)
                    step_days = [max(1, int(round(float(h) / 24.0))) for h in raw_steps]
                else:
                    step_days = list(range(1, len(raw_steps) + 1))

            if "number" in da.dims:
                arr = da.transpose("number", step_dim, lat_dim, lon_dim).values.astype(np.float32)
            else:
                arr = da.transpose(step_dim, lat_dim, lon_dim).values.astype(np.float32)[np.newaxis, ...]

            member_arrays.append(arr)

    assert lats is not None and lons is not None and step_days is not None
    ensemble = np.concatenate(member_arrays, axis=0)  # (N_members, N_steps, N_lat, N_lon)
    print(f"[parse] Combined ensemble shape: {ensemble.shape} (members={ensemble.shape[0]}, days={ensemble.shape[1]})")
    return ensemble, lats, lons, step_days


def align_threshold_grid(nc_path: Path, target_lats: np.ndarray, target_lons: np.ndarray) -> np.ndarray:
    """Align a cropped GloFAS v5.0 threshold/uparea raster onto the exact forecast (lat, lon) grid."""
    with xr.open_dataset(nc_path) as ds:
        da = _first_data_var(ds)
        aligned = da.reindex(
            latitude=target_lats,
            longitude=target_lons,
            method="nearest",
            tolerance=0.04,
        ).transpose("latitude", "longitude")
        return aligned.values.astype(np.float32)


def build_sparse_h3_snapshots(
    ensemble: np.ndarray,
    lats: np.ndarray,
    lons: np.ndarray,
    step_days: list[int],
    rl2: np.ndarray,
    rl5: np.ndarray,
    rl20: np.ndarray,
    uparea: np.ndarray,
    forecast_date: dt.date,
    output_dir: Path,
    resolutions: list[int],
) -> None:
    """Compute exceedance probabilities and aggregate active flood-risk pixels into sparse H3 JSON files."""
    n_members, n_steps, n_lat, n_lon = ensemble.shape

    # Operational GloFAS masking: valid return periods + river catchment >= 250 km^2
    valid_mask = (
        np.isfinite(rl2)
        & np.isfinite(rl5)
        & np.isfinite(rl20)
        & (rl2 >= MIN_RL2_M3S)
        & (rl5 >= rl2)
        & (rl20 >= rl5)
        & np.isfinite(uparea)
        & (uparea >= MIN_UPAREA_M2)
    )
    valid_count = int(valid_mask.sum())
    print(f"[process] Valid river grid cells in South America (>=250 km^2): {valid_count:,} / {n_lat * n_lon:,}")

    # Precompute valid pixel coordinates & H3 indices per resolution
    valid_rows, valid_cols = np.where(valid_mask)
    valid_lats = lats[valid_rows]
    valid_lons = lons[valid_cols]
    valid_rl2 = rl2[valid_rows, valid_cols]
    valid_rl5 = rl5[valid_rows, valid_cols]
    valid_rl20 = rl20[valid_rows, valid_cols]

    h3_by_res: dict[int, list[str]] = {}
    for res in resolutions:
        print(f"[process] Mapping {valid_count:,} river pixels to H3 resolution {res} ...")
        h3_by_res[res] = [
            h3.latlng_to_cell(float(la), float(lo), res)
            for la, lo in zip(valid_lats, valid_lons)
        ]

    # Prepare output directories
    output_dir.mkdir(parents=True, exist_ok=True)
    for res in resolutions:
        (output_dir / f"res{res}").mkdir(parents=True, exist_ok=True)

    # Track per-resolution cell 15-day time series & daily summaries (for default resolution)
    default_res = resolutions[0]
    timeseries_by_res: dict[int, dict[str, dict[str, Any]]] = {res: {} for res in resolutions}
    daily_summaries: list[dict[str, Any]] = []

    for step_idx, lead_day in enumerate(step_days):
        valid_date = (forecast_date + dt.timedelta(days=lead_day)).isoformat()
        # Extract (n_members, valid_count)
        step_slice = ensemble[:, step_idx, valid_rows, valid_cols]

        # Exceedance probabilities across ensemble members (%)
        p2_arr = (np.sum(step_slice > valid_rl2[np.newaxis, :], axis=0) / n_members) * 100.0
        p5_arr = (np.sum(step_slice > valid_rl5[np.newaxis, :], axis=0) / n_members) * 100.0
        p20_arr = (np.sum(step_slice > valid_rl20[np.newaxis, :], axis=0) / n_members) * 100.0

        # Sparse selection: ONLY pixels with forecasted flood exceedance >= MIN_ACTIVE_PROB_PCT
        active_indices = np.where(p2_arr >= MIN_ACTIVE_PROB_PCT)[0]

        if len(active_indices) > 0:
            active_slice = step_slice[:, active_indices]
            med_dis = np.nanmedian(active_slice, axis=0)
            max_dis = np.nanmax(active_slice, axis=0)
        else:
            med_dis = np.array([], dtype=np.float32)
            max_dis = np.array([], dtype=np.float32)

        for res in resolutions:
            h3_lookup = h3_by_res[res]
            # Group active river pixels by H3 cell, retaining peak flood signal per hex
            buckets: dict[str, dict[str, Any]] = {}
            for local_i, pix_i in enumerate(active_indices):
                cell_id = h3_lookup[pix_i]
                p2_val = round(float(p2_arr[pix_i]), 1)
                p5_val = round(float(p5_arr[pix_i]), 1)
                p20_val = round(float(p20_arr[pix_i]), 1)
                med_val = round(float(med_dis[local_i]), 1)
                max_val = round(float(max_dis[local_i]), 1)
                severity, risk_score = classify_severity(p2_val, p5_val, p20_val)

                existing = buckets.get(cell_id)
                if existing is None or (risk_score, p20_val, p5_val, p2_val, med_val) > (
                    existing["risk_score"],
                    existing["p20"],
                    existing["p5"],
                    existing["p2"],
                    existing["discharge_median"],
                ):
                    c_lat, c_lon = h3.cell_to_latlng(cell_id)
                    buckets[cell_id] = {
                        "h3": cell_id,
                        "lat": round(c_lat, 4),
                        "lon": round(c_lon, 4),
                        "p2": p2_val,
                        "p5": p5_val,
                        "p20": p20_val,
                        "risk_score": risk_score,
                        "severity": severity,
                        "discharge_median": med_val,
                        "discharge_max": max_val,
                        "threshold_2y": round(float(valid_rl2[pix_i]), 1),
                        "threshold_5y": round(float(valid_rl5[pix_i]), 1),
                        "threshold_20y": round(float(valid_rl20[pix_i]), 1),
                        "basin": label_basin(c_lat, c_lon),
                    }

            day_cells = sorted(buckets.values(), key=lambda c: c["risk_score"], reverse=True)
            day_payload = {
                "forecast_date": forecast_date.isoformat(),
                "day": lead_day,
                "leadtime_hour": lead_day * 24,
                "valid_date": valid_date,
                "resolution": res,
                "cells": day_cells,
            }
            (output_dir / f"res{res}" / f"day_{lead_day:02d}.json").write_text(
                json.dumps(day_payload, separators=(",", ":")),
                encoding="utf-8",
            )

            # Accumulate per-cell time series
            ts_store = timeseries_by_res[res]
            for cell in day_cells:
                cid = cell["h3"]
                if cid not in ts_store:
                    ts_store[cid] = {
                        "lat": cell["lat"],
                        "lon": cell["lon"],
                        "basin": cell["basin"],
                        "threshold_2y": cell["threshold_2y"],
                        "threshold_5y": cell["threshold_5y"],
                        "threshold_20y": cell["threshold_20y"],
                        "by_day": {},
                    }
                ts_store[cid]["by_day"][lead_day] = {
                    "day": lead_day,
                    "valid_date": valid_date,
                    "p2": cell["p2"],
                    "p5": cell["p5"],
                    "p20": cell["p20"],
                    "risk_score": cell["risk_score"],
                    "severity": cell["severity"],
                    "discharge_median": cell["discharge_median"],
                    "discharge_max": cell["discharge_max"],
                }

            if res == default_res:
                counts = defaultdict(int)
                for c in day_cells:
                    counts[c["severity"]] += 1
                daily_summaries.append(
                    {
                        "day": lead_day,
                        "leadtime_hour": lead_day * 24,
                        "valid_date": valid_date,
                        "total_cells": len(day_cells),
                        "severe_cells": counts["severe"],
                        "high_cells": counts["high"],
                        "moderate_cells": counts["moderate"],
                        "advisory_cells": counts["advisory"],
                        "max_probability": max((c["risk_score"] for c in day_cells), default=0.0),
                        "peak_discharge_m3s": max((c["discharge_median"] for c in day_cells), default=0.0),
                    }
                )

        print(
            f"  Day {lead_day:02d} ({valid_date}): "
            f"{len(active_indices):,} active river pixels -> "
            f"{daily_summaries[-1]['total_cells']:,} H3-res{default_res} hexes "
            f"(severe={daily_summaries[-1]['severe_cells']}, high={daily_summaries[-1]['high_cells']}, "
            f"moderate={daily_summaries[-1]['moderate_cells']})"
        )

    # Finalize complete dense-in-time series per active H3 cell (fills 0% on non-flood days)
    for res in resolutions:
        finalized_cells: dict[str, Any] = {}
        for cid, rec in timeseries_by_res[res].items():
            series = []
            for d in step_days:
                vdate = (forecast_date + dt.timedelta(days=d)).isoformat()
                pt = rec["by_day"].get(d)
                if pt:
                    series.append(pt)
                else:
                    series.append(
                        {
                            "day": d,
                            "valid_date": vdate,
                            "p2": 0.0,
                            "p5": 0.0,
                            "p20": 0.0,
                            "risk_score": 0.0,
                            "severity": "advisory",
                            "discharge_median": 0.0,
                            "discharge_max": 0.0,
                        }
                    )
            finalized_cells[cid] = {
                "lat": rec["lat"],
                "lon": rec["lon"],
                "basin": rec["basin"],
                "threshold_2y": rec["threshold_2y"],
                "threshold_5y": rec["threshold_5y"],
                "threshold_20y": rec["threshold_20y"],
                "series": series,
            }
        (output_dir / f"res{res}" / "timeseries.json").write_text(
            json.dumps({"forecast_date": forecast_date.isoformat(), "resolution": res, "cells": finalized_cells}, separators=(",", ":")),
            encoding="utf-8",
        )

    metadata = {
        "glofas_version": "5.0",
        "dataset": "cems-glofas-forecast",
        "forcing": "ecmwf_ifs",
        "ensemble_members": int(n_members),
        "source_mode": "live_ewds",
        "threshold_source": "glofas_v5_return_periods_1980_2025",
        "forecast_date": forecast_date.isoformat(),
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "available_resolutions": resolutions,
        "default_resolution": default_res,
        "lead_days": step_days,
        "bbox": SA_BBOX_DICT,
        "daily_summaries": daily_summaries,
    }
    (output_dir / "metadata.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    print(f"[done] Wrote GloFAS v5.0 sparse H3 snapshots to {output_dir}")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Ingest live GloFAS v5.0 forecasts for South America into sparse H3 JSON.")
    parser.add_argument("--date", type=str, default=None, help="Forecast initialization date YYYY-MM-DD (default: latest available)")
    parser.add_argument("--days", type=int, default=15, choices=range(1, 16), metavar="1..15", help="Number of lead days (default: 15)")
    parser.add_argument("--resolutions", type=int, nargs="+", default=[4, 5], help="H3 resolutions to compute (default: 4 5)")
    parser.add_argument("--control-only", action="store_true", help="Only download control forecast (faster testing)")
    return parser.parse_args()


def main() -> int:
    project_root = Path(__file__).resolve().parents[1]
    load_dotenv(project_root / ".env")

    api_url = os.environ.get("EWDS_API_URL", "https://ewds.climate.copernicus.eu/api")
    api_key = os.environ.get("EWDS_API_KEY", "").strip()
    if not api_key:
        print("ERROR: EWDS_API_KEY is not set in .env or environment.", file=sys.stderr)
        return 1

    args = parse_args()
    forecast_date = dt.date.fromisoformat(args.date) if args.date else detect_latest_forecast_date()

    thresholds_dir = project_root / "data" / "thresholds"
    raw_dir = project_root / "data" / "raw"
    output_dir = project_root / "data" / "processed"

    print(f"=== GloFAS v5.0 South America Ingestion | Run Date: {forecast_date.isoformat()} | Days: 1–{args.days} ===")

    # 1. Ensure official GloFAS v5.0 return-period threshold & upstream area rasters
    threshold_files = ensure_thresholds(thresholds_dir)

    # 2. Download operational GloFAS v5.0 ensemble forecast from EWDS (try latest date, fall back 1 day if needed)
    nc_files: list[Path] | None = None
    for offset in (0, 1, 2):
        candidate = forecast_date - dt.timedelta(days=offset)
        try:
            nc_files = download_glofas_forecast(
                forecast_date=candidate,
                raw_dir=raw_dir,
                lead_days=args.days,
                api_url=api_url,
                api_key=api_key,
                include_ensemble=not args.control_only,
            )
            forecast_date = candidate
            break
        except Exception as exc:
            err_msg = str(exc)
            if "required licences not accepted" in err_msg.lower() or "403" in err_msg:
                print(
                    "\nERROR: Copernicus EWDS requires accepting the CEMS-Flood dataset licence once in your account:\n"
                    "  https://ewds.climate.copernicus.eu/datasets/cems-glofas-forecast?tab=download#manage-licences\n"
                    "After clicking 'Accept', re-run this script.",
                    file=sys.stderr,
                )
                return 2
            if args.date is not None or offset == 2:
                raise
            print(f"[warn] Forecast for {candidate.isoformat()} unavailable ({exc}); trying previous day...")

    assert nc_files is not None

    # 3. Load ensemble discharge & align static v5.0 return period thresholds
    ensemble, lats, lons, step_days = load_ensemble_discharge(nc_files)
    rl2 = align_threshold_grid(threshold_files["rl_2"], lats, lons)
    rl5 = align_threshold_grid(threshold_files["rl_5"], lats, lons)
    rl20 = align_threshold_grid(threshold_files["rl_20"], lats, lons)
    uparea = align_threshold_grid(threshold_files["uparea"], lats, lons)

    # 4. Aggregate ONLY forecasted flood-risk cells into sparse H3 hex JSON snapshots
    build_sparse_h3_snapshots(
        ensemble=ensemble,
        lats=lats,
        lons=lons,
        step_days=step_days,
        rl2=rl2,
        rl5=rl5,
        rl20=rl20,
        uparea=uparea,
        forecast_date=forecast_date,
        output_dir=output_dir,
        resolutions=args.resolutions,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
