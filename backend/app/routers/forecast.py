"""Forecast API router for GloFAS v5.0 South America flood risk."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request

from backend.app.config import (
    GLOFAS_WMS_BASE_URL,
    GLOFAS_WMS_LAYERS,
    SOUTH_AMERICA_BASINS,
    SOUTH_AMERICA_BBOX,
    SOUTH_AMERICA_CENTER,
)
from backend.app.models import (
    CellTimeSeriesResponse,
    ForecastMetadataResponse,
    ForecastRiskResponse,
    HealthResponse,
    ReturnPeriodFilter,
    WmsConfigResponse,
)
from backend.app.services.storage import ForecastStore

router = APIRouter(prefix="/api/v1", tags=["glofas-forecast"])

# GloFAS operational horizon presets (inclusive lead days)
HORIZON_WINDOWS: dict[str, tuple[int, int]] = {
    "24h": (1, 1),
    "1-3d": (1, 3),
    "4-10d": (4, 10),
    "11-15d": (11, 15),
    "11-30d": (11, 30),
}

SEVERITY_RANK = {"advisory": 1, "moderate": 2, "high": 3, "severe": 4}


def _get_store(request: Request) -> ForecastStore:
    store: ForecastStore = request.app.state.store
    return store


def _cell_metric(cell: dict[str, Any], return_period: ReturnPeriodFilter) -> float:
    if return_period == "2y":
        return float(cell.get("p2", 0.0))
    if return_period == "5y":
        return float(cell.get("p5", 0.0))
    if return_period == "20y":
        return float(cell.get("p20", 0.0))
    return float(cell.get("risk_score", 0.0))


def _parse_bbox(bbox: str | None) -> tuple[float, float, float, float] | None:
    if not bbox:
        return None
    parts = [p.strip() for p in bbox.split(",")]
    if len(parts) != 4:
        raise HTTPException(status_code=422, detail="bbox must be 'west,south,east,north'")
    try:
        west, south, east, north = (float(p) for p in parts)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="bbox coordinates must be numeric") from exc
    if west >= east or south >= north:
        raise HTTPException(status_code=422, detail="Invalid bbox bounds")
    return west, south, east, north


@router.get("/health", response_model=HealthResponse)
async def health(request: Request) -> HealthResponse:
    store = _get_store(request)
    metadata = await store.get_metadata()
    if not metadata:
        return HealthResponse(
            status="ok",
            glofas_version=request.app.state.settings.glofas_version,
            data_available=False,
            forecast_date=None,
            lead_days=0,
            source_mode="uninitialized",
        )
    return HealthResponse(
        status="ok",
        glofas_version=metadata.get("glofas_version", "5.0"),
        dataset=metadata.get("dataset", "cems-glofas-forecast"),
        data_available=True,
        forecast_date=metadata.get("forecast_date"),
        lead_days=len(metadata.get("lead_days", [])),
        source_mode=metadata.get("source_mode", "live_ewds"),
    )


@router.get("/forecast/metadata", response_model=ForecastMetadataResponse)
async def forecast_metadata(request: Request) -> ForecastMetadataResponse:
    store = _get_store(request)
    metadata = await store.get_metadata()
    if not metadata:
        raise HTTPException(
            status_code=503,
            detail="No GloFAS v5.0 forecast snapshot available yet. Run pipeline/ingest_glofas.py first.",
        )

    return ForecastMetadataResponse(
        glofas_version=metadata.get("glofas_version", "5.0"),
        dataset=metadata.get("dataset", "cems-glofas-forecast"),
        forcing=metadata.get("forcing", "ecmwf_ifs"),
        source_mode=metadata.get("source_mode", "live_ewds"),
        threshold_source=metadata.get("threshold_source", "glofas_v5_return_periods"),
        forecast_date=metadata["forecast_date"],
        generated_at=metadata["generated_at"],
        available_resolutions=metadata.get("available_resolutions", [4, 5]),
        default_resolution=metadata.get("default_resolution", 4),
        lead_days=metadata.get("lead_days", []),
        bbox=metadata.get("bbox", SOUTH_AMERICA_BBOX),
        center=SOUTH_AMERICA_CENTER,
        basins=SOUTH_AMERICA_BASINS,
        daily_summaries=metadata.get("daily_summaries", []),
    )


@router.get("/forecast/risk", response_model=ForecastRiskResponse)
async def forecast_risk(
    request: Request,
    day: int | None = Query(default=None, ge=1, le=46, description="Single lead-time day (1 = next 24h)"),
    window: str | None = Query(
        default=None,
        description="Optional multi-day operational window: 24h, 1-3d, 4-10d, 11-15d, 11-30d",
    ),
    return_period: ReturnPeriodFilter = Query(default="composite"),
    resolution: int = Query(default=4, ge=3, le=6, description="H3 spatial resolution"),
    min_prob: float = Query(default=10.0, ge=0.0, le=100.0, description="Minimum probability/score filter (%)"),
    bbox: str | None = Query(default=None, description="Optional viewport filter: west,south,east,north"),
) -> ForecastRiskResponse:
    store = _get_store(request)
    metadata = await store.get_metadata()
    if not metadata:
        raise HTTPException(
            status_code=503,
            detail="No GloFAS v5.0 forecast snapshot available yet. Run pipeline/ingest_glofas.py first.",
        )

    available_days: list[int] = metadata.get("lead_days", [])
    if not available_days:
        raise HTTPException(status_code=503, detail="Forecast metadata contains no lead days.")

    available_res: list[int] = metadata.get("available_resolutions", [4])
    if resolution not in available_res:
        resolution = available_res[0]

    parsed_bbox = _parse_bbox(bbox)

    # Determine target days (either single lead day or operational window)
    if window:
        if window not in HORIZON_WINDOWS:
            raise HTTPException(
                status_code=422,
                detail=f"Unsupported window '{window}'. Choose from: {', '.join(HORIZON_WINDOWS)}",
            )
        start_d, end_d = HORIZON_WINDOWS[window]
        target_days = [d for d in available_days if start_d <= d <= end_d]
        if not target_days:
            target_days = [available_days[-1]]
    else:
        chosen_day = day if day is not None else available_days[0]
        if chosen_day not in available_days:
            raise HTTPException(
                status_code=404,
                detail=f"Lead day {chosen_day} not available in current forecast (available: {available_days[0]}..{available_days[-1]}).",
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
                # Aggregate peak risk across the multi-day window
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

    return ForecastRiskResponse(
        forecast_date=metadata["forecast_date"],
        valid_date=valid_date_label,
        day=target_days[0] if not window else None,
        window=window,
        resolution=resolution,
        return_period=return_period,
        min_prob=min_prob,
        total_cells=len(filtered),
        cells=filtered,
    )


@router.get("/forecast/cell/{h3_index}", response_model=CellTimeSeriesResponse)
async def forecast_cell_timeseries(
    request: Request,
    h3_index: str,
    resolution: int = Query(default=4, ge=3, le=6),
) -> CellTimeSeriesResponse:
    store = _get_store(request)
    metadata = await store.get_metadata()
    if not metadata:
        raise HTTPException(status_code=503, detail="No forecast snapshot available.")

    record = await store.get_cell_timeseries(h3_index=h3_index, resolution=resolution)
    if not record:
        raise HTTPException(status_code=404, detail=f"H3 cell '{h3_index}' not found at resolution {resolution}.")

    return CellTimeSeriesResponse(
        h3=h3_index,
        resolution=resolution,
        lat=record["lat"],
        lon=record["lon"],
        basin=record.get("basin", "South America"),
        forecast_date=metadata["forecast_date"],
        threshold_2y=record.get("threshold_2y"),
        threshold_5y=record.get("threshold_5y"),
        threshold_20y=record.get("threshold_20y"),
        series=record["series"],
    )


@router.get("/wms/config", response_model=WmsConfigResponse)
async def wms_config() -> WmsConfigResponse:
    return WmsConfigResponse(
        base_url=GLOFAS_WMS_BASE_URL,
        version="1.3.0",
        attribution="Copernicus Emergency Management Service (CEMS) — GloFAS v5.0 OGC WMS-T",
        layers=GLOFAS_WMS_LAYERS,
    )
