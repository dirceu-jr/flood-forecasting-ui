"""Cloudflare Python Workers native WorkerEntrypoint (`wrangler.jsonc` -> main: backend/app/worker.py)."""

from __future__ import annotations

import json
from urllib.parse import urlparse

from workers import Response, WorkerEntrypoint

from backend.app.api import handle_api_request
from backend.app.config import Settings
from backend.app.services.storage import ForecastStore

# Reuse the TTL-cached store across requests within the same Cloudflare Worker isolate
_ISOLATE_STORE: ForecastStore | None = None


def _get_isolate_store(env: object) -> tuple[ForecastStore, Settings]:
    global _ISOLATE_STORE
    settings = Settings.from_env(env)
    r2_bucket = getattr(env, "FORECAST_BUCKET", None)
    if _ISOLATE_STORE is None or _ISOLATE_STORE.r2_bucket is not r2_bucket:
        _ISOLATE_STORE = ForecastStore(
            data_dir=settings.data_dir,
            r2_bucket=r2_bucket,
            cache_ttl_seconds=settings.cache_ttl_seconds,
        )
    return _ISOLATE_STORE, settings


class Default(WorkerEntrypoint):
    """Native Cloudflare Python Worker using pure Python stdlib (no ASGI / third-party web framework)."""

    async def fetch(self, request):
        parsed = urlparse(str(request.url))
        method = str(request.method).upper()

        if parsed.path.startswith("/api/"):
            store, settings = _get_isolate_store(self.env)
            result = await handle_api_request(
                method=method,
                path=parsed.path,
                query_string=parsed.query,
                store=store,
                glofas_version=settings.glofas_version,
            )
            if result is not None:
                payload = "" if result.body is None else json.dumps(result.body, ensure_ascii=False)
                return Response(payload, status=result.status, headers=result.headers)
            return Response(
                json.dumps({"detail": "Not found"}),
                status=404,
                headers={"Content-Type": "application/json; charset=utf-8"},
            )

        assets = getattr(self.env, "ASSETS", None)
        if assets is not None:
            return await assets.fetch(request)

        return Response("Not found", status=404)
