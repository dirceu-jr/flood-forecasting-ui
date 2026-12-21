"""Cloudflare Python Workers ASGI entrypoint (`wrangler.jsonc` -> main: backend/app/worker.py)."""

from __future__ import annotations

from workers import WorkerEntrypoint, asgi

from backend.app.config import Settings
from backend.app.main import create_app


class Default(WorkerEntrypoint):
    """Bridges Cloudflare Workers fetch events (with R2 binding) to FastAPI via workers.asgi."""

    async def fetch(self, request):
        r2_bucket = getattr(self.env, "FORECAST_BUCKET", None)
        app = create_app(settings=Settings.from_env(), r2_bucket=r2_bucket)
        return await asgi.fetch(app, request, self.env)
