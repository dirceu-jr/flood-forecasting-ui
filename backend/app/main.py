"""FastAPI application entrypoint for Flood Forecasting South America (GloFAS v5.0)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from backend.app.config import Settings
from backend.app.routers.forecast import router as forecast_router
from backend.app.services.storage import ForecastStore


def create_app(settings: Settings | None = None, r2_bucket: Any | None = None) -> FastAPI:
    resolved_settings = settings or Settings.from_env()

    app = FastAPI(
        title="Flood Forecasting South America (GloFAS v5.0)",
        description="Sparse H3 & heatmap flood risk API powered by Copernicus CEMS GloFAS v5.0.",
        version="0.1.0",
    )

    app.state.settings = resolved_settings
    app.state.store = ForecastStore(data_dir=resolved_settings.data_dir, r2_bucket=r2_bucket)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["GET", "OPTIONS"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def cache_headers_middleware(request: Request, call_next):
        response = await call_next(request)
        if request.url.path.startswith("/api/v1/forecast/"):
            response.headers.setdefault("Cache-Control", "public, max-age=1800, stale-while-revalidate=3600")
        return response

    app.include_router(forecast_router)

    # Serve static Vanilla JS UI locally (in Cloudflare Workers, Static Assets serves ./public directly)
    public_dir = Path(__file__).resolve().parents[2] / "public"
    if public_dir.exists():
        @app.get("/", include_in_schema=False)
        async def serve_index():
            return FileResponse(public_dir / "index.html")

        app.mount("/", StaticFiles(directory=public_dir, html=True), name="static")

    return app


app = create_app()
