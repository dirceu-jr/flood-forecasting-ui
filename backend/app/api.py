"""Pure Python stdlib HTTP router & handlers for the GloFAS v5.0 South America API."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from urllib.parse import parse_qs, unquote

from backend.app.config import (
    GLOFAS_WMS_BASE_URL,
    GLOFAS_WMS_LAYERS,
    SOUTH_AMERICA_BASINS,
    SOUTH_AMERICA_BBOX,
    SOUTH_AMERICA_CENTER,
)
from backend.app.services.storage import ForecastStore

API_PREFIX = "/api/v1"

# GloFAS operational horizon presets (inclusive lead days)
HORIZON_WINDOWS: dict[str, tuple[int, int]] = {
    "24h": (1, 1),
    "1-3d": (1, 3),
    "4-10d": (4, 10),
    "11-15d": (11, 15),
    "11-30d": (11, 30),
}

VALID_RETURN_PERIODS = frozenset({"composite", "2y", "5y", "20y"})
SEVERITY_RANK = {"advisory": 1, "moderate": 2, "high": 3, "severe": 4}

CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "*",
}

FORECAST_CACHE_CONTROL = "public, max-age=1800, stale-while-revalidate=3600"


@dataclass(frozen=True)
class ApiResponse:
    status: int
    body: dict[str, Any] | None
    headers: dict[str, str]


class ApiError(Exception):
    def __init__(self, status: int, detail: str) -> None:
        super().__init__(detail)
        self.status = status
        self.detail = detail


def _json_response(
    body: dict[str, Any],
    status: int = 200,
    extra_headers: dict[str, str] | None = None,
) -> ApiResponse:
    headers = {
        "Content-Type": "application/json; charset=utf-8",
        **CORS_HEADERS,
    }
    if extra_headers:
        headers.update(extra_headers)
    return ApiResponse(status=status, body=body, headers=headers)


def _first_param(params: dict[str, list[str]], name: str) -> str | None:
    values = params.get(name)
    if not values:
        return None
    return values[0]


def _parse_int_param(
    params: dict[str, list[str]],
    name: str,
    default: int | None,
    min_value: int,
    max_value: int,
) -> int | None:
    raw = _first_param(params, name)
    if raw is None or raw == "":
        return default
    try:
        value = int(raw)
    except ValueError as exc:
        raise ApiError(422, f"Query parameter '{name}' must be an integer") from exc
    if not (min_value <= value <= max_value):
        raise ApiError(422, f"Query parameter '{name}' must be between {min_value} and {max_value}")
    return value


def _parse_float_param(
    params: dict[str, list[str]],
    name: str,
    default: float,
    min_value: float,
    max_value: float,
) -> float:
    raw = _first_param(params, name)
    if raw is None or raw == "":
        return default
    try:
        value = float(raw)
    except ValueError as exc:
        raise ApiError(422, f"Query parameter '{name}' must be a number") from exc
    if not (min_value <= value <= max_value):
        raise ApiError(422, f"Query parameter '{name}' must be between {min_value} and {max_value}")
    return value


def _parse_bbox(bbox: str | None) -> tuple[float, float, float, float] | None:
    if not bbox:
        return None
    parts = [p.strip() for p in bbox.split(",")]
    if len(parts) != 4:
        raise ApiError(422, "bbox must be 'west,south,east,north'")
    try:
        west, south, east, north = (float(p) for p in parts)
    except ValueError as exc:
        raise ApiError(422, "bbox coordinates must be numeric") from exc
    if west >= east or south >= north:
        raise ApiError(422, "Invalid bbox bounds")
    return west, south, east, north


def _cell_metric(cell: dict[str, Any], return_period: str) -> float:
    if return_period == "2y":
        return float(cell.get("p2", 0.0))
    if return_period == "5y":
        return float(cell.get("p5", 0.0))
    if return_period == "20y":
        return float(cell.get("p20", 0.0))
    return float(cell.get("risk_score", 0.0))


async def _handle_health(store: ForecastStore, glofas_version: str) -> ApiResponse:
    metadata = await store.get_metadata()
    if not metadata:
        return _json_response(
            {
                "status": "ok",
                "glofas_version": glofas_version,
                "dataset": "cems-glofas-forecast",
                "data_available": False,
                "forecast_date": None,
                "lead_days": 0,
                "source_mode": "uninitialized",
            }
        )
    return _json_response(
        {
            "status": "ok",
            "glofas_version": metadata.get("glofas_version", "5.0"),
            "dataset": metadata.get("dataset", "cems-glofas-forecast"),
            "data_available": True,
            "forecast_date": metadata.get("forecast_date"),
            "lead_days": len(metadata.get("lead_days", [])),
            "source_mode": metadata.get("source_mode", "live_ewds"),
        }
    )


async def _handle_metadata(store: ForecastStore) -> ApiResponse:
    metadata = await store.get_metadata()
    if not metadata:
        raise ApiError(
            503,
            "No GloFAS v5.0 forecast snapshot available yet. Run pipeline/ingest_glofas.py first.",
        )

    return _json_response(
        {
            "glofas_version": metadata.get("glofas_version", "5.0"),
            "dataset": metadata.get("dataset", "cems-glofas-forecast"),
            "forcing": metadata.get("forcing", "ecmwf_ifs"),
            "source_mode": metadata.get("source_mode", "live_ewds"),
            "threshold_source": metadata.get("threshold_source", "glofas_v5_return_periods"),
            "forecast_date": metadata["forecast_date"],
            "generated_at": metadata["generated_at"],
            "available_resolutions": metadata.get("available_resolutions", [4, 5]),
            "default_resolution": metadata.get("default_resolution", 4),
            "lead_days": metadata.get("lead_days", []),
            "bbox": metadata.get("bbox", SOUTH_AMERICA_BBOX),
            "center": SOUTH_AMERICA_CENTER,
            "basins": SOUTH_AMERICA_BASINS,
            "daily_summaries": metadata.get("daily_summaries", []),
        },
        extra_headers={"Cache-Control": FORECAST_CACHE_CONTROL},
    )


async def _handle_risk(store: ForecastStore, params: dict[str, list[str]]) -> ApiResponse:
    day = _parse_int_param(params, "day", default=None, min_value=1, max_value=46)
    window = _first_param(params, "window") or None
    return_period = _first_param(params, "return_period") or "composite"
    if return_period not in VALID_RETURN_PERIODS:
        raise ApiError(
            422,
            f"Unsupported return_period '{return_period}'. Choose from: composite, 2y, 5y, 20y",
        )
    resolution = _parse_int_param(params, "resolution", default=4, min_value=3, max_value=6)
    assert resolution is not None
    min_prob = _parse_float_param(params, "min_prob", default=10.0, min_value=0.0, max_value=100.0)
    parsed_bbox = _parse_bbox(_first_param(params, "bbox"))

    metadata = await store.get_metadata()
    if not metadata:
        raise ApiError(
            503,
            "No GloFAS v5.0 forecast snapshot available yet. Run pipeline/ingest_glofas.py first.",
        )

    available_days: list[int] = metadata.get("lead_days", [])
    if not available_days:
        raise ApiError(503, "Forecast metadata contains no lead days.")

    available_res: list[int] = metadata.get("available_resolutions", [4])
    if resolution not in available_res:
        resolution = available_res[0]

    # Determine target days (either single lead day or operational window)
    if window:
        if window not in HORIZON_WINDOWS:
            raise ApiError(
                422,
                f"Unsupported window '{window}'. Choose from: {', '.join(HORIZON_WINDOWS)}",
            )
        start_d, end_d = HORIZON_WINDOWS[window]
        target_days = [d for d in available_days if start_d <= d <= end_d]
        if not target_days:
            target_days = [available_days[-1]]
    else:
        chosen_day = day if day is not None else available_days[0]
        if chosen_day not in available_days:
            raise ApiError(
                404,
                f"Lead day {chosen_day} not available in current forecast "
                f"(available: {available_days[0]}..{available_days[-1]}).",
            )
        target_days = [chosen_day]

    # Merge across target days (for multi-day windows, keep peak risk per H3 hex)
    merged: dict[str, dict[str, Any]] = {}
    valid_dates: list[str] = []

    for d in target_days:
        payload = await store.get_day_cells(day=d, resolution=resolution)
        if not payload:
            continue
        if payload.get("valid_date"):
            valid_dates.append(payload["valid_date"])
        for cell in payload.get("cells", []):
            h3_id = cell["h3"]
            existing = merged.get(h3_id)
            if existing is None:
                merged[h3_id] = dict(cell)
            else:
                existing["p2"] = max(existing["p2"], cell["p2"])
                existing["p5"] = max(existing["p5"], cell["p5"])
                existing["p20"] = max(existing["p20"], cell["p20"])
                existing["risk_score"] = max(existing["risk_score"], cell["risk_score"])
                existing["discharge_median"] = max(existing["discharge_median"], cell["discharge_median"])
                existing["discharge_max"] = max(existing["discharge_max"], cell["discharge_max"])
                if SEVERITY_RANK.get(cell["severity"], 0) > SEVERITY_RANK.get(existing["severity"], 0):
                    existing["severity"] = cell["severity"]

    # Sparse filtering: only return H3 cells exceeding the selected risk threshold (and optional bbox)
    filtered: list[dict[str, Any]] = []
    for cell in merged.values():
        metric = _cell_metric(cell, return_period)
        if metric < min_prob:
            continue
        if parsed_bbox is not None:
            west, south, east, north = parsed_bbox
            if not (west <= cell["lon"] <= east and south <= cell["lat"] <= north):
                continue
        filtered.append(cell)

    filtered.sort(key=lambda c: _cell_metric(c, return_period), reverse=True)

    valid_date_label = (
        valid_dates[0]
        if len(valid_dates) == 1
        else (f"{valid_dates[0]} to {valid_dates[-1]}" if valid_dates else metadata["forecast_date"])
    )

    return _json_response(
        {
            "forecast_date": metadata["forecast_date"],
            "valid_date": valid_date_label,
            "day": target_days[0] if not window else None,
            "window": window,
            "resolution": resolution,
            "return_period": return_period,
            "min_prob": min_prob,
            "total_cells": len(filtered),
            "cells": filtered,
        },
        extra_headers={"Cache-Control": FORECAST_CACHE_CONTROL},
    )


async def _handle_cell_timeseries(
    store: ForecastStore,
    h3_index: str,
    params: dict[str, list[str]],
) -> ApiResponse:
    resolution = _parse_int_param(params, "resolution", default=4, min_value=3, max_value=6)
    assert resolution is not None

    metadata = await store.get_metadata()
    if not metadata:
        raise ApiError(503, "No forecast snapshot available.")

    record = await store.get_cell_timeseries(h3_index=h3_index, resolution=resolution)
    if not record:
        raise ApiError(404, f"H3 cell '{h3_index}' not found at resolution {resolution}.")

    return _json_response(
        {
            "h3": h3_index,
            "resolution": resolution,
            "lat": record["lat"],
            "lon": record["lon"],
            "basin": record.get("basin", "South America"),
            "forecast_date": metadata["forecast_date"],
            "threshold_2y": record.get("threshold_2y"),
            "threshold_5y": record.get("threshold_5y"),
            "threshold_20y": record.get("threshold_20y"),
            "series": record["series"],
        },
        extra_headers={"Cache-Control": FORECAST_CACHE_CONTROL},
    )


def _handle_wms_config() -> ApiResponse:
    return _json_response(
        {
            "base_url": GLOFAS_WMS_BASE_URL,
            "version": "1.3.0",
            "attribution": "Copernicus Emergency Management Service (CEMS) — GloFAS v5.0 OGC WMS-T",
            "layers": GLOFAS_WMS_LAYERS,
        }
    )


async def handle_api_request(
    method: str,
    path: str,
    query_string: str,
    store: ForecastStore,
    glofas_version: str = "5.0",
) -> ApiResponse | None:
    """Dispatch `/api/v1/*` requests using pure Python stdlib.

    Returns `None` for non-API paths so callers can fall through to static assets.
    """
    normalized_path = path.rstrip("/") or "/"
    if not normalized_path.startswith(API_PREFIX):
        return None

    upper_method = method.upper()
    if upper_method == "OPTIONS":
        return ApiResponse(status=204, body=None, headers=dict(CORS_HEADERS))

    if upper_method != "GET":
        return _json_response({"detail": "Method not allowed"}, status=405)

    subpath = normalized_path[len(API_PREFIX):]
    params = parse_qs(query_string, keep_blank_values=False)

    try:
        if subpath == "/health":
            return await _handle_health(store, glofas_version)
        if subpath == "/forecast/metadata":
            return await _handle_metadata(store)
        if subpath == "/forecast/risk":
            return await _handle_risk(store, params)
        if subpath.startswith("/forecast/cell/"):
            raw_h3 = subpath[len("/forecast/cell/"):]
            if "/" in raw_h3 or not raw_h3:
                return _json_response({"detail": "Not found"}, status=404)
            return await _handle_cell_timeseries(store, unquote(raw_h3), params)
        if subpath == "/wms/config":
            return _handle_wms_config()
    except ApiError as exc:
        return _json_response({"detail": exc.detail}, status=exc.status)

    return _json_response({"detail": "Not found"}, status=404)
