"""Pydantic models for the GloFAS v5.0 South America Flood Forecasting API."""

from __future__ import annotations

from typing import Literal
from pydantic import BaseModel, Field

SeverityTier = Literal["advisory", "moderate", "high", "severe"]
ReturnPeriodFilter = Literal["composite", "2y", "5y", "20y"]


class HealthResponse(BaseModel):
    status: str = "ok"
    glofas_version: str = "5.0"
    dataset: str = "cems-glofas-forecast"
    data_available: bool
    forecast_date: str | None = None
    lead_days: int = 0
    source_mode: str = "live_ewds"


class DailySummary(BaseModel):
    day: int = Field(..., ge=1, le=46, description="Lead-time day (1 = next 24h)")
    leadtime_hour: int = Field(..., description="Lead time in hours (24, 48, ...)")
    valid_date: str = Field(..., description="ISO date (YYYY-MM-DD) for this forecast day")
    total_cells: int = Field(..., ge=0, description="Active flood-risk H3 cells")
    severe_cells: int = Field(0, ge=0, description="Cells with >= 20-year return-period risk")
    high_cells: int = Field(0, ge=0, description="Cells with >= 5-year return-period risk")
    moderate_cells: int = Field(0, ge=0, description="Cells with >= 2-year return-period risk")
    advisory_cells: int = Field(0, ge=0, description="Cells with elevated discharge / low exceedance")
    max_probability: float = Field(0.0, ge=0.0, le=100.0)
    peak_discharge_m3s: float = Field(0.0, ge=0.0)


class ForecastMetadataResponse(BaseModel):
    glofas_version: str = "5.0"
    dataset: str = "cems-glofas-forecast"
    forcing: str = "ecmwf_ifs"
    source_mode: str = "live_ewds"
    threshold_source: str = "glofas_v5_return_periods"
    forecast_date: str
    generated_at: str
    available_resolutions: list[int]
    default_resolution: int = 4
    lead_days: list[int]
    bbox: dict[str, float]
    center: dict[str, float]
    basins: list[dict[str, object]]
    daily_summaries: list[DailySummary]


class FloodRiskCell(BaseModel):
    h3: str = Field(..., description="H3 hexagon index")
    lat: float = Field(..., description="Cell centroid latitude")
    lon: float = Field(..., description="Cell centroid longitude")
    p2: float = Field(..., ge=0.0, le=100.0, description="2-year return period exceedance probability (%)")
    p5: float = Field(..., ge=0.0, le=100.0, description="5-year return period exceedance probability (%)")
    p20: float = Field(..., ge=0.0, le=100.0, description="20-year return period exceedance probability (%)")
    risk_score: float = Field(..., ge=0.0, le=100.0, description="Composite flood risk score (0–100)")
    severity: SeverityTier
    discharge_median: float = Field(..., ge=0.0, description="Ensemble median river discharge (m^3/s)")
    discharge_max: float = Field(..., ge=0.0, description="Ensemble max river discharge (m^3/s)")
    threshold_2y: float | None = Field(None, ge=0.0, description="2-year return period discharge threshold (m^3/s)")
    threshold_5y: float | None = Field(None, ge=0.0, description="5-year return period discharge threshold (m^3/s)")
    threshold_20y: float | None = Field(None, ge=0.0, description="20-year return period discharge threshold (m^3/s)")
    basin: str = Field("South America", description="Nearest major river basin")


class ForecastRiskResponse(BaseModel):
    forecast_date: str
    valid_date: str
    day: int | None = None
    window: str | None = None
    resolution: int
    return_period: ReturnPeriodFilter
    min_prob: float
    total_cells: int
    cells: list[FloodRiskCell]


class CellDayPoint(BaseModel):
    day: int
    valid_date: str
    p2: float
    p5: float
    p20: float
    risk_score: float
    severity: SeverityTier
    discharge_median: float
    discharge_max: float


class CellTimeSeriesResponse(BaseModel):
    h3: str
    resolution: int
    lat: float
    lon: float
    basin: str
    forecast_date: str
    threshold_2y: float | None = None
    threshold_5y: float | None = None
    threshold_20y: float | None = None
    series: list[CellDayPoint]


class WmsConfigResponse(BaseModel):
    base_url: str
    version: str = "1.3.0"
    attribution: str
    layers: list[dict[str, object]]
