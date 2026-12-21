"""Storage abstraction supporting both local JSON snapshots and Cloudflare R2 bindings."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any


class ForecastStore:
    """Reads pre-processed sparse GloFAS v5.0 H3 snapshots from local disk or Cloudflare R2."""

    def __init__(self, data_dir: Path, r2_bucket: Any | None = None) -> None:
        self._data_dir = data_dir
        self._r2_bucket = r2_bucket
        self._memory_cache: dict[str, dict[str, Any]] = {}

    async def _read_json(self, relative_key: str) -> dict[str, Any] | None:
        if relative_key in self._memory_cache:
            return self._memory_cache[relative_key]

        # 1. Cloudflare Workers R2 binding (when deployed on Cloudflare Workers)
        if self._r2_bucket is not None:
            obj = await self._r2_bucket.get(relative_key)
            if obj is not None:
                raw_text = await obj.text()
                data = json.loads(raw_text)
                self._memory_cache[relative_key] = data
                return data
            return None

        # 2. Local filesystem (development & CI tests)
        path = self._data_dir / relative_key
        if not path.exists():
            return None
        data = json.loads(path.read_text(encoding="utf-8"))
        self._memory_cache[relative_key] = data
        return data

    def clear_cache(self) -> None:
        self._memory_cache.clear()

    async def get_metadata(self) -> dict[str, Any] | None:
        return await self._read_json("metadata.json")

    async def get_day_cells(self, day: int, resolution: int = 4) -> dict[str, Any] | None:
        return await self._read_json(f"res{resolution}/day_{day:02d}.json")

    async def get_cell_timeseries(self, h3_index: str, resolution: int = 4) -> dict[str, Any] | None:
        all_series = await self._read_json(f"res{resolution}/timeseries.json")
        if not all_series:
            return None
        return all_series.get("cells", {}).get(h3_index)
