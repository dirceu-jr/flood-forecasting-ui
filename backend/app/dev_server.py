"""Pure Python stdlib local development server (serves ./public and /api/v1/*)."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from backend.app.api import handle_api_request
from backend.app.config import Settings
from backend.app.services.storage import ForecastStore


def _load_dotenv_if_present(env_path: Path) -> None:
    if not env_path.is_file():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


class LocalDevHandler(SimpleHTTPRequestHandler):
    """Serves static files from ./public and routes /api/v1/* through the stdlib API."""

    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript; charset=utf-8",
        ".mjs": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".svg": "image/svg+xml",
    }

    def __init__(
        self,
        *args,
        directory: str,
        store: ForecastStore,
        glofas_version: str,
        **kwargs,
    ) -> None:
        self._store = store
        self._glofas_version = glofas_version
        super().__init__(*args, directory=directory, **kwargs)

    def _try_api(self, method: str) -> bool:
        parts = urlsplit(self.path)
        if not parts.path.startswith("/api/"):
            return False

        result = asyncio.run(
            handle_api_request(
                method=method,
                path=parts.path,
                query_string=parts.query,
                store=self._store,
                glofas_version=self._glofas_version,
            )
        )
        if result is None:
            payload = json.dumps({"detail": "Not found"}).encode("utf-8")
            self.send_response(404)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return True

        payload = b"" if result.body is None else json.dumps(result.body, ensure_ascii=False).encode("utf-8")
        self.send_response(result.status)
        for header_name, header_value in result.headers.items():
            self.send_header(header_name, header_value)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        if method != "HEAD" and payload:
            self.wfile.write(payload)
        return True

    def do_GET(self) -> None:  # noqa: N802
        if self._try_api("GET"):
            return
        super().do_GET()

    def do_OPTIONS(self) -> None:  # noqa: N802
        if self._try_api("OPTIONS"):
            return
        self.send_response(204)
        self.end_headers()

    def do_POST(self) -> None:  # noqa: N802
        if self._try_api("POST"):
            return
        self.send_error(405, "Method Not Allowed")


def create_server(
    host: str = "127.0.0.1",
    port: int = 8000,
    settings: Settings | None = None,
    public_dir: Path | None = None,
) -> ThreadingHTTPServer:
    project_root = Path(__file__).resolve().parents[2]
    _load_dotenv_if_present(project_root / ".env")
    resolved_settings = settings or Settings.from_env()
    resolved_public = public_dir or (project_root / "public")
    store = ForecastStore(
        data_dir=resolved_settings.data_dir,
        cache_ttl_seconds=resolved_settings.cache_ttl_seconds,
    )
    handler_cls = partial(
        LocalDevHandler,
        directory=str(resolved_public),
        store=store,
        glofas_version=resolved_settings.glofas_version,
    )
    return ThreadingHTTPServer((host, port), handler_cls)


def main() -> None:
    parser = argparse.ArgumentParser(description="Run local stdlib dev server for Flood Forecasting UI.")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8000, help="Bind port (default: 8000)")
    args = parser.parse_args()

    server = create_server(host=args.host, port=args.port)
    print(f"Serving Flood Forecasting UI at http://{args.host}:{args.port} (pure Python stdlib)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
