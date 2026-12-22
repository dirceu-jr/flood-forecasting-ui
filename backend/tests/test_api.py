"""Unit and API tests for the pure Python stdlib GloFAS v5.0 Cloudflare Worker backend."""

from __future__ import annotations

import asyncio
import importlib
import json
import sys
import types
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

import pytest

from backend.app.api import ApiResponse, handle_api_request
from backend.app.services.storage import ForecastStore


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
def store(sample_data_dir: Path) -> ForecastStore:
    return ForecastStore(data_dir=sample_data_dir)


def _call(
    store: ForecastStore,
    path: str,
    params: dict[str, Any] | None = None,
    method: str = "GET",
) -> ApiResponse:
    qs = urlencode(params) if params else ""
    res = asyncio.run(handle_api_request(method=method, path=path, query_string=qs, store=store))
    assert res is not None
    return res


def test_health(store: ForecastStore) -> None:
    res = _call(store, "/api/v1/health")
    assert res.status == 200
    assert res.body is not None
    assert res.body["status"] == "ok"
    assert res.body["data_available"] is True
    assert res.body["glofas_version"] == "5.0"
    assert res.body["lead_days"] == 3


def test_metadata(store: ForecastStore) -> None:
    res = _call(store, "/api/v1/forecast/metadata")
    assert res.status == 200
    assert "Cache-Control" in res.headers
    assert res.body is not None
    assert res.body["forecast_date"] == "2026-12-21"
    assert res.body["lead_days"] == [1, 2, 3]
    assert len(res.body["daily_summaries"]) == 3
    assert len(res.body["basins"]) >= 5


def test_risk_single_day_and_filters(store: ForecastStore) -> None:
    res = _call(store, "/api/v1/forecast/risk", {"day": 1, "min_prob": 10})
    assert res.status == 200
    assert res.body is not None
    assert res.body["total_cells"] == 2
    assert res.body["cells"][0]["severity"] == "severe"

    # Filter to 20-year return period >= 20%
    res_20y = _call(store, "/api/v1/forecast/risk", {"day": 1, "return_period": "20y", "min_prob": 20})
    assert res_20y.status == 200
    assert res_20y.body is not None
    assert res_20y.body["total_cells"] == 1
    assert res_20y.body["cells"][0]["h3"] == "8480241ffffffff"

    # Bbox filter around Paraná only
    res_bbox = _call(store, "/api/v1/forecast/risk", {"day": 1, "bbox": "-65,-30,-50,-20"})
    assert res_bbox.status == 200
    assert res_bbox.body is not None
    assert res_bbox.body["total_cells"] == 1
    assert res_bbox.body["cells"][0]["basin"] == "Paraná–Paraguay Basin"


def test_risk_multi_day_window(store: ForecastStore) -> None:
    res = _call(store, "/api/v1/forecast/risk", {"window": "1-3d", "min_prob": 10})
    assert res.status == 200
    assert res.body is not None
    assert res.body["window"] == "1-3d"
    assert res.body["total_cells"] == 2
    assert res.body["cells"][0]["p20"] == 41.2


def test_cell_timeseries_monolithic_and_sharded(sample_data_dir: Path, store: ForecastStore) -> None:
    res = _call(store, "/api/v1/forecast/cell/8480241ffffffff")
    assert res.status == 200
    assert res.body is not None
    assert res.body["basin"] == "Amazon Basin"
    assert len(res.body["series"]) == 3
    assert res.body["series"][0]["p2"] == 94.1

    res_missing = _call(store, "/api/v1/forecast/cell/84fffffffffffff")
    assert res_missing.status == 404

    # Verify prefix-sharded timeseries lookup works even without monolithic timeseries.json
    (sample_data_dir / "res4" / "timeseries.json").unlink()
    ts_dir = sample_data_dir / "res4" / "ts"
    ts_dir.mkdir(parents=True)
    shard = {
        "8480241ffffffff": {
            "lat": -3.12,
            "lon": -60.02,
            "basin": "Amazon Basin",
            "series": [{"day": 1, "valid_date": "2026-12-22", "p2": 99.0, "p5": 80.0, "p20": 50.0, "risk_score": 90.0, "severity": "severe", "discharge_median": 45000.0, "discharge_max": 52000.0}],
        }
    }
    (ts_dir / "84802.json").write_text(json.dumps(shard), encoding="utf-8")

    fresh_store = ForecastStore(data_dir=sample_data_dir)
    res_sharded = _call(fresh_store, "/api/v1/forecast/cell/8480241ffffffff")
    assert res_sharded.status == 200
    assert res_sharded.body is not None
    assert res_sharded.body["series"][0]["p2"] == 99.0


def test_wms_config(store: ForecastStore) -> None:
    res = _call(store, "/api/v1/wms/config")
    assert res.status == 200
    assert res.body is not None
    assert "ows.globalfloods.eu" in res.body["base_url"]
    assert any(layer["id"] == "sumAL41EGE" for layer in res.body["layers"])


def test_validation_cors_and_methods(store: ForecastStore) -> None:
    assert _call(store, "/api/v1/forecast/risk", {"day": "abc"}).status == 422
    assert _call(store, "/api/v1/forecast/risk", {"window": "99d"}).status == 422
    assert _call(store, "/api/v1/forecast/risk", {"return_period": "100y"}).status == 422
    assert _call(store, "/api/v1/forecast/risk", {"bbox": "10,20,5,30"}).status == 422
    assert _call(store, "/api/v1/forecast/risk", method="POST").status == 405

    opt = _call(store, "/api/v1/forecast/risk", method="OPTIONS")
    assert opt.status == 204
    assert opt.headers["Access-Control-Allow-Origin"] == "*"

    # Non-API path returns None so callers delegate to static assets
    non_api = asyncio.run(handle_api_request("GET", "/index.html", "", store))
    assert non_api is None


def test_worker_entrypoint_r2_and_assets(sample_data_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify Cloudflare native WorkerEntrypoint with mocked workers SDK, R2, and ASSETS."""

    class FakeResponse:
        def __init__(self, body: Any, status: int = 200, headers: dict[str, str] | None = None) -> None:
            self.body = body
            self.status = status
            self.headers = headers or {}

    class FakeWorkerEntrypoint:
        def __init__(self, env: Any) -> None:
            self.env = env

    fake_workers = types.ModuleType("workers")
    fake_workers.Response = FakeResponse  # type: ignore[attr-defined]
    fake_workers.WorkerEntrypoint = FakeWorkerEntrypoint  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "workers", fake_workers)
    sys.modules.pop("backend.app.worker", None)

    worker_mod = importlib.import_module("backend.app.worker")
    worker_mod._ISOLATE_STORE = None

    class FakeR2Object:
        def __init__(self, text_value: str) -> None:
            self._text = text_value

        async def text(self) -> str:
            return self._text

    class FakeR2Bucket:
        async def get(self, key: str) -> FakeR2Object | None:
            p = sample_data_dir / key
            if not p.exists():
                return None
            return FakeR2Object(p.read_text(encoding="utf-8"))

    class FakeAssets:
        async def fetch(self, request: Any) -> FakeResponse:
            return FakeResponse(f"ASSET:{request.url}", status=200)

    class FakeEnv:
        FORECAST_BUCKET = FakeR2Bucket()
        ASSETS = FakeAssets()
        GLOFAS_VERSION = "5.0"

    class FakeRequest:
        def __init__(self, url: str, method: str = "GET") -> None:
            self.url = url
            self.method = method

    worker = worker_mod.Default(FakeEnv())

    api_res = asyncio.run(worker.fetch(FakeRequest("https://example.workers.dev/api/v1/health")))
    assert api_res.status == 200
    assert json.loads(api_res.body)["data_available"] is True

    risk_res = asyncio.run(
        worker.fetch(FakeRequest("https://example.workers.dev/api/v1/forecast/risk?day=1&min_prob=10"))
    )
    assert risk_res.status == 200
    assert json.loads(risk_res.body)["total_cells"] == 2

    asset_res = asyncio.run(worker.fetch(FakeRequest("https://example.workers.dev/js/app.js")))
    assert asset_res.status == 200
    assert asset_res.body == "ASSET:https://example.workers.dev/js/app.js"
