"""Application configuration for the GloFAS v5.0 South America Flood Forecasting backend."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

# South America bounding box: [North, West, South, East]
SOUTH_AMERICA_BBOX = {
    "north": 13.0,
    "west": -82.0,
    "south": -56.0,
    "east": -34.0,
}

# Default map viewport centered on South America
SOUTH_AMERICA_CENTER = {"lat": -15.5, "lon": -58.5, "zoom": 4}

# Official Copernicus CEMS GloFAS public OGC WMS-T endpoint & operational layers
GLOFAS_WMS_BASE_URL = "https://ows.globalfloods.eu/glofas-ows/ows.py"
GLOFAS_WMS_LAYERS = [
    {
        "id": "sumAL41EGE",
        "title": "Flood Summary — Days 1–3",
        "description": "Combined GloFAS operational flood exceedance alert summary for Days 1–3.",
        "default": True,
    },
    {
        "id": "sumAL42EGE",
        "title": "Flood Summary — Days 4–10",
        "description": "Combined GloFAS operational flood exceedance alert summary for Days 4–10.",
        "default": False,
    },
    {
        "id": "sumAL43EGE",
        "title": "Flood Summary — Days 11–15",
        "description": "Combined GloFAS operational flood exceedance alert summary for Days 11–15.",
        "default": False,
    },
    {
        "id": "sumALHEGE",
        "title": "5-Year Return Period Exceedance",
        "description": "Probability of exceeding the 5-year return period river discharge threshold.",
        "default": False,
    },
    {
        "id": "sumALEEGE",
        "title": "20-Year Return Period Exceedance",
        "description": "Probability of exceeding the 20-year return period river discharge threshold.",
        "default": False,
    },
    {
        "id": "reportingPoints",
        "title": "GloFAS Reporting Points",
        "description": "Operational GloFAS river monitoring & alert reporting stations.",
        "default": False,
    },
    {
        "id": "MajorRiverBasins",
        "title": "Major River Basins",
        "description": "Major continental hydrological river basin boundaries.",
        "default": False,
    },
]

# Quick-jump major South American river basins for UI navigation
SOUTH_AMERICA_BASINS = [
    {"id": "continent", "name": "All South America", "lat": -15.5, "lon": -58.5, "zoom": 4},
    {"id": "amazon", "name": "Amazon Basin", "lat": -3.5, "lon": -62.0, "zoom": 6},
    {"id": "parana", "name": "Paraná–Paraguay", "lat": -25.5, "lon": -57.5, "zoom": 6},
    {"id": "orinoco", "name": "Orinoco Basin", "lat": 7.5, "lon": -66.0, "zoom": 6},
    {"id": "sao_francisco", "name": "São Francisco", "lat": -12.5, "lon": -43.5, "zoom": 6},
    {"id": "magdalena", "name": "Magdalena–Cauca", "lat": 7.0, "lon": -74.5, "zoom": 7},
    {"id": "tocantins", "name": "Tocantins–Araguaia", "lat": -8.5, "lon": -49.0, "zoom": 6},
    {"id": "uruguay_plata", "name": "Uruguay & Río de la Plata", "lat": -31.5, "lon": -56.5, "zoom": 6},
]


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    glofas_version: str
    environment: str
    cache_ttl_seconds: float = 600.0

    @classmethod
    def from_env(cls, env: object | None = None) -> "Settings":
        def _get(key: str, default: str) -> str:
            if env is not None:
                val = getattr(env, key, None)
                if val is not None and str(val) != "":
                    return str(val)
            return os.environ.get(key, default)

        project_root = Path(__file__).resolve().parents[2]
        raw_dir = _get("FORECAST_DATA_DIR", "data/processed")
        data_dir = Path(raw_dir)
        if not data_dir.is_absolute():
            data_dir = project_root / data_dir

        raw_ttl = _get("CACHE_TTL_SECONDS", "600")
        try:
            cache_ttl = max(0.0, float(raw_ttl))
        except ValueError:
            cache_ttl = 600.0

        return cls(
            data_dir=data_dir,
            glofas_version=_get("GLOFAS_VERSION", "5.0"),
            environment=_get("ENVIRONMENT", "development"),
            cache_ttl_seconds=cache_ttl,
        )
