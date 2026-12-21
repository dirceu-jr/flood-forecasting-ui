#!/usr/bin/env python3
"""Upload processed GloFAS v5.0 sparse H3 JSON snapshots from data/processed/ to Cloudflare R2."""

from __future__ import annotations

import os
import sys
from pathlib import Path

import boto3
from dotenv import load_dotenv


def main() -> int:
    project_root = Path(__file__).resolve().parents[1]
    load_dotenv(project_root / ".env")

    account_id = os.environ.get("R2_ACCOUNT_ID", "").strip()
    access_key = os.environ.get("R2_ACCESS_KEY_ID", "").strip()
    secret_key = os.environ.get("R2_SECRET_ACCESS_KEY", "").strip()
    bucket = os.environ.get("R2_BUCKET_NAME", "glofas-south-america-forecasts").strip()

    if not all([account_id, access_key, secret_key, bucket]):
        print("ERROR: Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, and R2_BUCKET_NAME in .env.", file=sys.stderr)
        return 1

    processed_dir = project_root / "data" / "processed"
    json_files = sorted(processed_dir.rglob("*.json"))
    if not json_files:
        print(f"ERROR: No processed JSON files found in {processed_dir}. Run ingest_glofas.py first.", file=sys.stderr)
        return 1

    s3 = boto3.client(
        "s3",
        endpoint_url=f"https://{account_id}.r2.cloudflarestorage.com",
        aws_access_key_id=access_key,
        aws_secret_access_key=secret_key,
        region_name="auto",
    )

    for file_path in json_files:
        key = file_path.relative_to(processed_dir).as_posix()
        s3.upload_file(
            str(file_path),
            bucket,
            key,
            ExtraArgs={
                "ContentType": "application/json",
                "CacheControl": "public, max-age=3600",
            },
        )
        print(f"[r2] Uploaded s3://{bucket}/{key} ({file_path.stat().st_size / 1024:.1f} KB)")

    print(f"[done] Uploaded {len(json_files)} forecast snapshot files to R2 bucket '{bucket}'.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
