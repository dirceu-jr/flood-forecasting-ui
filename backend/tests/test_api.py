"""Unit and API tests for the GloFAS v5.0 South America Flood Forecasting FastAPI backend."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.app.config import Settings
from backend.app.main import create_app


@pytest.fixture()
def sample_data_dir(tmp_path: Path) -> Path:
    """Create a minimal deterministic GloFAS v5.0 sparse H3 fixture for offline API tests."""
    res4_dir = tmp_path / "res4"
    res4_dir.mkdir(parents=True)

    metadata = {
        "glofas_version": "5.0",
        "dataset": "cems-glofas-forecast",
        "forcing": "ecmwf_ifs",
        "source_mode": "live_ewds",
        "threshold_source": "glofas_v5_return_periods_1980_2025",
        "forecast_date": "2026-12-21",
        "generated_at": "2026-12-21T12:00:00+00:00",
        "available_resolutions": [4],
        "default_resolution": 4,
        "lead_days": [1, 2, 3],
        "bbox": {"north": 13.0, "west": -82.0, "south": -56.0, "east": -34.0},
        "daily_summaries": [
            {
                "day": 1,
                "leadtime_hour": 24,
                "valid_date": "2026-12-22",
                "total_cells": 2,
                "severe_cells": 1,
                "high_cells": 0,
                "moderate_cells": 1,
                "advisory_cells": 0,
                "max_probability": 82.0,
                "peak_discharge_m3s": 42150.5,
            },
            {
                "day": 2,
                "leadtime_hour": 48,
                "valid_date": "2026-12-23",
                "total_cells": 1,
                "severe_cells": 0,
                "high_cells": 1,
                "moderate_cells": 0,
                "advisory_cells": 0,
                "max_probability": 60.0,
                "peak_discharge_m3s": 39100.0,
            },
            {
                "day": 3,
                "leadtime_hour": 72,
                "valid_date": "2026-12-24",
                "total_cells": 1,
                "severe_cells": 0,
                "high_cells": 0,
                "moderate_cells": 1,
                "advisory_cells": 0,
                "max_probability": 35.0,
                "peak_discharge_m3s": 12400.0,
            },
        ],
    }
    (tmp_path / "metadata.json").write_text(json.dumps(metadata), encoding="utf-8")

    day1 = {
        "forecast_date": "2026-12-21",
        "day": 1,
        "leadtime_hour": 24,
        "valid_date": "2026-12-22",
        "resolution": 4,
        "cells": [
            {
                "h3": "8480241ffffffff",
                "lat": -3.12,
                "lon": -60.02,
                "p2": 94.1,
                "p5": 78.4,
                "p20": 41.2,
                "risk_score": 82.0,
                "severity": "severe",
                "discharge_median": 42150.5,
                "discharge_max": 51200.0,
                "threshold_2y": 31000.0,
                "threshold_5y": 38000.0,
                "threshold_20y": 46000.0,
                "basin": "Amazon Basin",
            },
            {
                "h3": "84a8e41ffffffff",
                "lat": -25.28,
                "lon": -57.63,
                "p2": 45.1,
                "p5": 11.8,
                "p20": 0.0,
                "risk_score": 45.1,
                "severity": "moderate",
                "discharge_median": 14800.0,
                "discharge_max": 19200.0,
                "threshold_2y": 13500.0,
                "threshold_5y": 17800.0,
                "threshold_20y": 24000.0,
                "basin": "Paraná–Paraguay Basin",
            },
        ],
    }
    day2 = {
        "forecast_date": "2026-12-21",
        "day": 2,
        "leadtime_hour": 48,
        "valid_date": "2026-12-23",
        "resolution": 4,
        "cells": [
            {
                "h3": "8480241ffffffff",
                "lat": -3.12,
                "lon": -60.02,
                "p2": 80.0,
                "p5": 52.0,
                "p20": 15.0,
                "risk_score": 60.0,
                "severity": "high",
                "discharge_median": 39100.0,
                "discharge_max": 48000.0,
                "threshold_2y": 31000.0,
                "threshold_5y": 38000.0,
                "threshold_20y": 46000.0,
                "basin": "Amazon Basin",
            }
        ],
    }
    day3 = {
        "forecast_date": "2026-12-21",
        "day": 3,
        "leadtime_hour": 72,
        "valid_date": "2026-12-24",
        "resolution": 4,
        "cells": [
            {
                "h3": "84a8e41ffffffff",
                "lat": -25.28,
                "lon": -57.63,
                "p2": 35.0,
                "p5": 5.0,
                "p20": 0.0,
                "risk_score": 35.0,
                "severity": "moderate",
                "discharge_median": 12400.0,
                "discharge_max": 16100.0,
                "threshold_2y": 13500.0,
                "threshold_5y": 17800.0,
                "threshold_20y": 24000.0,
                "basin": "Paraná–Paraguay Basin",
            }
        ],
    }
    (res4_dir / "day_01.json").write_text(json.dumps(day1), encoding="utf-8")
    (res4_dir / "day_02.json").write_text(json.dumps(day2), encoding="utf-8")
    (res4_dir / "day_03.json").write_text(json.dumps(day3), encoding="utf-8")

    timeseries = {
        "forecast_date": "2026-12-21",
        "resolution": 4,
        "cells": {
            "8480241ffffffff": {
                "lat": -3.12,
                "lon": -60.02,
                "basin": "Amazon Basin",
                "threshold_2y": 31000.0,
                "threshold_5y": 38000.0,
                "threshold_20y": 46000.0,
                "series": [
                    {"day": 1, "valid_date": "2026-12-22", "p2": 94.1, "p5": 78.4, "p20": 41.2, "risk_score": 82.0, "severity": "severe", "discharge_median": 42150.5, "discharge_max": 51200.0},
                    {"day": 2, "valid_date": "2026-12-23", "p2": 80.0, "p5": 52.0, "p20": 15.0, "risk_score": 60.0, "severity": "high", "discharge_median": 39100.0, "discharge_max": 48000.0},
                    {"day": 3, "valid_date": "2026-12-24", "p2": 0.0, "p5": 0.0, "p20": 0.0, "risk_score": 0.0, "severity": "advisory", "discharge_median": 0.0, "discharge_max": 0.0},
                ],
            }
        },
    }
    (res4_dir / "timeseries.json").write_text(json.dumps(timeseries), encoding="utf-8")
    return tmp_path


@pytest.fixture()
def client(sample_data_dir: Path) -> TestClient:
    app = create_app(settings=Settings(data_dir=sample_data_dir, glofas_version="5.0", environment="test"))
    return TestClient(app)


def test_health(client: TestClient) -> None:
    res = client.get("/api/v1/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["data_available"] is True
    assert body["glofas_version"] == "5.0"
    assert body["lead_days"] == 3


def test_metadata(client: TestClient) -> None:
    res = client.get("/api/v1/forecast/metadata")
    assert res.status_code == 200
    body = res.json()
    assert body["forecast_date"] == "2026-12-21"
    assert body["lead_days"] == [1, 2, 3]
    assert len(body["daily_summaries"]) == 3
    assert len(body["basins"]) >= 5


def test_risk_single_day_and_filters(client: TestClient) -> None:
    res = client.get("/api/v1/forecast/risk", params={"day": 1, "min_prob": 10})
    assert res.status_code == 200
    body = res.json()
    assert body["total_cells"] == 2
    assert body["cells"][0]["severity"] == "severe"

    # Filter to 20-year return period >= 20%
    res_20y = client.get("/api/v1/forecast/risk", params={"day": 1, "return_period": "20y", "min_prob": 20})
    assert res_20y.status_code == 200
    assert res_20y.json()["total_cells"] == 1
    assert res_20y.json()["cells"][0]["h3"] == "8480241ffffffff"

    # Bbox filter around Paraná only
    res_bbox = client.get("/api/v1/forecast/risk", params={"day": 1, "bbox": "-65,-30,-50,-20"})
    assert res_bbox.status_code == 200
    assert res_bbox.json()["total_cells"] == 1
    assert res_bbox.json()["cells"][0]["basin"] == "Paraná–Paraguay Basin"


def test_risk_multi_day_window(client: TestClient) -> None:
    res = client.get("/api/v1/forecast/risk", params={"window": "1-3d", "min_prob": 10})
    assert res.status_code == 200
    body = res.json()
    assert body["window"] == "1-3d"
    assert body["total_cells"] == 2
    assert body["cells"][0]["p20"] == 41.2


def test_cell_timeseries(client: TestClient) -> None:
    res = client.get("/api/v1/forecast/cell/8480241ffffffff")
    assert res.status_code == 200
    body = res.json()
    assert body["basin"] == "Amazon Basin"
    assert len(body["series"]) == 3
    assert body["series"][0]["p2"] == 94.1

    res_missing = client.get("/api/v1/forecast/cell/84fffffffffffff")
    assert res_missing.status_code == 404


def test_wms_config(client: TestClient) -> None:
    res = client.get("/api/v1/wms/config")
    assert res.status_code == 200
    body = res.json()
    assert "ows.globalfloods.eu" in body["base_url"]
    assert any(layer["id"] == "sumAL41EGE" for layer in body["layers"])
