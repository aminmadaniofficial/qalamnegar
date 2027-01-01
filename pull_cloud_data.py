"""Download all collected handwriting samples from Cloudflare Worker (D1) into data/cloud_samples.jsonl
and merge cleanly into data/all_samples.jsonl for training.

Reads the private admin token from data/.admin_key (gitignored).
Usage:
    python3 pull_cloud_data.py
"""

from __future__ import annotations

import json
import os
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
KEY_FILE = DATA / ".admin_key"
API_URL = "https://qalamnegar-api.aminmadani112.workers.dev/api/admin/export"


def main() -> None:
    key = os.environ.get("QALAM_ADMIN_KEY") or (KEY_FILE.read_text(encoding="utf-8").strip() if KEY_FILE.exists() else "")
    if not key:
        raise SystemExit(f"Missing admin key in {KEY_FILE} or QALAM_ADMIN_KEY env var.")

    req = urllib.request.Request(API_URL, headers={"Authorization": f"Bearer {key}", "User-Agent": "QalamNegar-CLI/1.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        raw = resp.read().decode("utf-8")

    cloud_recs = [json.loads(line) for line in raw.splitlines() if line.strip()]
    cloud_out = DATA / "cloud_samples.jsonl"
    cloud_out.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in cloud_recs) + ("\n" if cloud_recs else ""), encoding="utf-8")

    # Also organize into data/writers/<writer>__<writer_id>.jsonl and merged data/all_samples.jsonl
    writers_dir = DATA / "writers"
    writers_dir.mkdir(parents=True, exist_ok=True)
    local_file = DATA / "raw_samples.jsonl"
    local_recs = [json.loads(l) for l in local_file.read_text(encoding="utf-8").splitlines() if l.strip()] if local_file.exists() else []

    seen: set[str] = set()
    merged: list[dict] = []
    for r in local_recs + cloud_recs:
        sid = r.get("sample_id")
        if sid and sid in seen:
            continue
        if sid:
            seen.add(sid)
        merged.append(r)

    merged_out = DATA / "all_samples.jsonl"
    merged_out.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in merged) + ("\n" if merged else ""), encoding="utf-8")

    writers = {}
    for r in merged:
        w = f"{r.get('writer', 'user')} ({r.get('writer_id', '?')})"
        writers[w] = writers.get(w, 0) + 1

    print(f"Cloud samples: {len(cloud_recs)} -> {cloud_out}")
    print(f"Total merged:  {len(merged)} -> {merged_out}")
    for w, c in sorted(writers.items(), key=lambda kv: -kv[1]):
        print(f"  - {w}: {c} samples")


if __name__ == "__main__":
    main()
