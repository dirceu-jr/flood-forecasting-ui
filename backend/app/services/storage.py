"""Storage abstraction supporting both local JSON snapshots and Cloudflare R2 bindings."""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any


class ForecastStore:
    """Reads pre-processed sparse GloFAS v5.0 H3 snapshots from local disk or Cloudflare R2."""

    def __init__(
        self,
        data_dir: Path,
        r2_bucket: Any | None = None,
        cache_ttl_seconds: float = 600.0,
    ) -> None:
        self._data_dir = data_dir
        self._r2_bucket = r2_bucket
        self._cache_ttl_seconds = max(0.0, float(cache_ttl_seconds))
        self._memory_cache: dict[str, tuple[float, dict[str, Any]]] = {}

    @property
    def r2_bucket(self) -> Any | None:
        return self._r2_bucket

    async def _read_json(self, relative_key: str) -> dict[str, Any] | None:
        now = time.monotonic()
        cached = self._memory_cache.get(relative_key)
        if cached is not None:
            expires_at, payload = cached
            if self._cache_ttl_seconds > 0 and now < expires_at:
                return payload
            self._memory_cache.pop(relative_key, None)

        data: dict[str, Any] | None = None

        # 1. Cloudflare Workers R2 binding (when deployed on Cloudflare Workers)
        if self._r2_bucket is not None:
            obj = await self._r2_bucket.get(relative_key)
            if obj is not None:
                raw_text = await obj.text()
                data = json.loads(raw_text)
        else:
            # 2. Local filesystem (development & CI tests)
            path = self._data_dir / relative_key
            if path.exists():
                data = json.loads(path.read_text(encoding="utf-8"))

        if data is not None and self._cache_ttl_seconds > 0:
            self._memory_cache[relative_key] = (now + self._cache_ttl_seconds, data)

        return data

    def clear_cache(self) -> None:
        self._memory_cache.clear()

    async def get_metadata(self) -> dict[str, Any] | None:
        return await self._read_json("metadata.json")

    async def get_day_cells(self, day: int, resolution: int = 4) -> dict[str, Any] | None:
        return await self._read_json(f"res{resolution}/day_{day:02d}.json")

    async def get_cell_timeseries(self, h3_index: str, resolution: int = 4) -> dict[str, Any] | None:
        # Prefer prefix-sharded timeseries when available (keeps Workers RAM well under 128 MB)
        if len(h3_index) >= 5:
            shard = await self._read_json(f"res{resolution}/ts/{h3_index[:5]}.json")
            if shard is not None:
                cells = shard.get("cells") if isinstance(shard.get("cells"), dict) else shard
                if h3_index in cells:
                    return cells[h3_index]

        # Fallback to monolithic timeseries snapshot
        all_series = await self._read_json(f"res{resolution}/timeseries.json")
        if not all_series:
            return None
        return all_series.get("cells", {}).get(h3_index)
