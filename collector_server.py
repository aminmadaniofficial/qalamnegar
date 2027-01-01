"""Zero-dependency HTTP server for the Persian Pen-Path Collector Studio.

Per-user isolated architecture:
  - Every browser has its own unique `writer_id` + display `writer` name.
  - Every recorded stroke is stored step-by-step on the server in BOTH:
      1. data/raw_samples.jsonl                  (master training dataset)
      2. data/writers/<safe_name>__<writer_id>.jsonl (per-person file)
  - /api/stats?writer_id=... and /api/samples?writer_id=... strictly return ONLY
    that individual user's own samples and progress (never leaking other users!).

Usage:
    python3 collector_server.py [--host 0.0.0.0] [--port 8765]
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import re
import socket
import time
import uuid
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from shaper_fa import shape_persian
from spec_fa import BY_ID, CLASSES, GROUPS_FA

ROOT = Path(__file__).resolve().parent
WEB_DIR = ROOT / "web"
DATA_DIR = ROOT / "data"
WRITERS_DIR = DATA_DIR / "writers"
SAMPLES_FILE = DATA_DIR / "raw_samples.jsonl"


def ensure_data_dir() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    WRITERS_DIR.mkdir(parents=True, exist_ok=True)
    if not SAMPLES_FILE.exists():
        SAMPLES_FILE.touch()


def safe_slug(text: str, fallback: str = "writer") -> str:
    cleaned = re.sub(r"[^\w\u0600-\u06FF-]+", "_", text.strip())[:32].strip("_")
    return cleaned or fallback


def safe_writer_id(raw_id: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "", str(raw_id or "").strip())[:40]
    return cleaned


def load_all_samples() -> list[dict]:
    ensure_data_dir()
    samples: list[dict] = []
    with SAMPLES_FILE.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                samples.append(json.loads(line))
            except json.JSONDecodeError:
                continue
    return samples


def append_sample(record: dict) -> None:
    ensure_data_dir()
    line = json.dumps(record, ensure_ascii=False) + "\n"
    with SAMPLES_FILE.open("a", encoding="utf-8") as f:
        f.write(line)
    # Also persist into per-writer file so every person's handwriting is cleanly grouped on server
    w_slug = safe_slug(record.get("writer", "writer"))
    wid = safe_writer_id(record.get("writer_id", "anon")) or "anon"
    writer_file = WRITERS_DIR / f"{w_slug}__{wid}.jsonl"
    with writer_file.open("a", encoding="utf-8") as f:
        f.write(line)


def delete_sample_by_id(sample_id: str, writer_id: str) -> bool:
    if not writer_id:
        return False
    samples = load_all_samples()
    kept = [
        s for s in samples
        if not (s.get("sample_id") == sample_id and s.get("writer_id") == writer_id)
    ]
    if len(kept) == len(samples):
        return False
    tmp = SAMPLES_FILE.with_suffix(".jsonl.tmp")
    with tmp.open("w", encoding="utf-8") as f:
        for s in kept:
            f.write(json.dumps(s, ensure_ascii=False) + "\n")
    tmp.replace(SAMPLES_FILE)
    # Sync per-writer file if present
    for wf in WRITERS_DIR.glob(f"*__{writer_id}.jsonl"):
        w_kept = [s for s in kept if s.get("writer_id") == writer_id]
        wt = wf.with_suffix(".jsonl.tmp")
        with wt.open("w", encoding="utf-8") as f:
            for s in w_kept:
                f.write(json.dumps(s, ensure_ascii=False) + "\n")
        wt.replace(wf)
    return True


def get_lan_ips() -> list[str]:
    ips: list[str] = []
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        if ip and not ip.startswith("127."):
            ips.append(ip)
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            addr = info[4][0]
            if addr and not addr.startswith("127.") and addr not in ips:
                ips.append(addr)
    except OSError:
        pass
    return ips


class CollectorHandler(BaseHTTPRequestHandler):
    server_port: int = 8765

    def log_message(self, fmt: str, *args) -> None:
        print(f"[{time.strftime('%H:%M:%S')}] {self.address_string()} - {fmt % args}", flush=True)

    def _send_json(self, payload: dict | list, status: int = HTTPStatus.OK) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> dict | None:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 2_000_000:
            return None
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return None

    def _serve_static(self, rel_path: str) -> None:
        if rel_path in ("", "/"):
            rel_path = "index.html"
        else:
            rel_path = rel_path.lstrip("/")
        target = (WEB_DIR / rel_path).resolve()
        if not str(target).startswith(str(WEB_DIR.resolve())) or not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return
        mime, _ = mimetypes.guess_type(str(target))
        if target.suffix == ".ttf":
            mime = "font/ttf"
        elif target.suffix == ".woff2":
            mime = "font/woff2"
        content = target.read_bytes()
        is_text = bool(mime and (mime.startswith("text/") or mime in ("application/javascript", "application/json", "image/svg+xml")))
        content_type = f"{mime or 'application/octet-stream'}; charset=utf-8" if is_text else (mime or "application/octet-stream")
        cache_hdr = "public, max-age=86400" if target.suffix in (".ttf", ".woff2") else "no-cache"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", cache_hdr)
        self.end_headers()
        self.wfile.write(content)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        if path == "/api/spec":
            lan_urls = [f"http://{ip}:{self.server_port}" for ip in get_lan_ips()]
            self._send_json({
                "classes": CLASSES,
                "groups": GROUPS_FA,
                "total_classes": len(CLASSES),
                "lan_urls": lan_urls,
                "local_url": f"http://127.0.0.1:{self.server_port}",
            })
            return

        if path == "/api/global-counts":
            counts_by_id: dict[str, int] = {str(c["id"]): 0 for c in CLASSES}
            for s in load_all_samples():
                cid = str(s.get("class_id", ""))
                if cid in counts_by_id:
                    counts_by_id[cid] += 1
            self._send_json({"counts": counts_by_id, "total_classes": len(CLASSES)})
            return

        if path == "/api/stats":
            # STRICTLY SCOPED PER USER (writer_id): never leak other users' handwriting or counts!
            writer_id = safe_writer_id(qs.get("writer_id", [""])[0])
            counts_by_id: dict[str, int] = {str(c["id"]): 0 for c in CLASSES}
            latest_by_id: dict[str, dict] = {}
            samples_by_class: dict[str, list[dict]] = {str(c["id"]): [] for c in CLASSES}
            user_samples: list[dict] = []

            if writer_id:
                for s in load_all_samples():
                    if s.get("writer_id") != writer_id:
                        continue
                    user_samples.append(s)
                    cid = str(s.get("class_id", ""))
                    if cid in counts_by_id:
                        counts_by_id[cid] += 1
                        raw_compact = [
                            [[round(p["x"], 4), round(p["y"], 4)] for p in st]
                            for st in (s.get("strokes") or [])
                            if len(st) >= 1
                        ]
                        compact_sample = {
                            "sample_id": s.get("sample_id"),
                            "ts": s.get("ts", 0),
                            "raw_strokes": raw_compact,
                            "ctrl": s.get("ctrl"),
                            "ctrl_strokes": s.get("ctrl_strokes"),
                            "joins": s.get("joins"),
                            "anchor": s.get("anchor"),
                            "anchors": s.get("anchors"),
                            "pen_width": s.get("pen_width", 1.0),
                        }
                        latest_by_id[cid] = compact_sample
                        samples_by_class[cid].append(compact_sample)

            covered = sum(1 for v in counts_by_id.values() if v > 0)
            target_per_class = 1
            ready_classes = sum(1 for v in counts_by_id.values() if v >= target_per_class)
            self._send_json({
                "writer_id": writer_id,
                "total_samples": len(user_samples),
                "covered_classes": covered,
                "ready_classes": ready_classes,
                "target_per_class": target_per_class,
                "total_classes": len(CLASSES),
                "counts": counts_by_id,
                "latest": latest_by_id,
                "samples_by_class": samples_by_class,
            })
            return

        if path == "/api/samples":
            writer_id = safe_writer_id(qs.get("writer_id", [""])[0])
            if not writer_id:
                self._send_json({"samples": []})
                return
            samples = [s for s in load_all_samples() if s.get("writer_id") == writer_id]
            if "class_id" in qs:
                try:
                    cid = int(qs["class_id"][0])
                    samples = [s for s in samples if s.get("class_id") == cid]
                except ValueError:
                    pass
            limit = int(qs.get("limit", ["200"])[0])
            self._send_json({"samples": samples[-limit:]})
            return

        self._serve_static(path)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/samples":
            body = self._read_json_body()
            if not body:
                self._send_json({"error": "Invalid JSON payload"}, HTTPStatus.BAD_REQUEST)
                return
            cid = body.get("class_id")
            if not isinstance(cid, int) or cid not in BY_ID:
                self._send_json({"error": "Invalid class_id"}, HTTPStatus.BAD_REQUEST)
                return
            strokes = body.get("strokes")
            if not isinstance(strokes, list) or len(strokes) == 0:
                self._send_json({"error": "At least one stroke is required"}, HTTPStatus.BAD_REQUEST)
                return

            writer_id = safe_writer_id(body.get("writer_id", "")) or f"u_{uuid.uuid4().hex[:12]}"
            writer_name = str(body.get("writer", "")).strip()[:32] or "کاربر"
            cls = BY_ID[cid]
            record = {
                "sample_id": uuid.uuid4().hex[:12],
                "ts": round(time.time(), 3),
                "writer_id": writer_id,
                "writer": writer_name,
                "class_id": cid,
                "key": cls["key"],
                "strokes": strokes,
                "ctrl": body.get("ctrl"),
                "ctrl_strokes": body.get("ctrl_strokes"),
                "joins": body.get("joins"),
                "anchor": body.get("anchor"),
                "anchors": body.get("anchors"),
                "pen_width": float(body.get("pen_width", 1.0)),
                "pointer": str(body.get("pointer", "mouse")),
            }
            append_sample(record)
            self._send_json({"ok": True, "sample_id": record["sample_id"], "writer_id": writer_id}, HTTPStatus.CREATED)
            return

        if path == "/api/shape":
            body = self._read_json_body()
            if not body or not isinstance(body.get("text"), str):
                self._send_json({"error": "Missing text"}, HTTPStatus.BAD_REQUEST)
                return
            tokens = shape_persian(body["text"])
            self._send_json({"tokens": tokens})
            return

        self._send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)

    def do_DELETE(self) -> None:
        parsed = urlparse(self.path)
        qs = parse_qs(parsed.query)
        if parsed.path.startswith("/api/samples/"):
            sample_id = parsed.path.split("/api/samples/", 1)[1].strip("/")
            writer_id = safe_writer_id(qs.get("writer_id", [""])[0])
            ok = delete_sample_by_id(sample_id, writer_id)
            if ok:
                self._send_json({"ok": True, "deleted": sample_id})
            else:
                self._send_json({"error": "Sample not found"}, HTTPStatus.NOT_FOUND)
            return
        self._send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)


def main() -> None:
    parser = argparse.ArgumentParser(description="Persian Pen-Path Collector Server")
    parser.add_argument("--host", default="0.0.0.0", help="Bind address (0.0.0.0 allows phone/LAN access)")
    parser.add_argument("--port", type=int, default=8765, help="Port to listen on")
    args = parser.parse_args()

    ensure_data_dir()
    CollectorHandler.server_port = args.port
    httpd = ThreadingHTTPServer((args.host, args.port), CollectorHandler)
    print(f"Persian Pen-Path Studio running on:")
    print(f"  Local:   http://127.0.0.1:{args.port}")
    for ip in get_lan_ips():
        print(f"  Network: http://{ip}:{args.port}  (open on phone/tablet)")
    print(f"  Master:  {SAMPLES_FILE}")
    print(f"  Writers: {WRITERS_DIR}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping server.")
        httpd.server_close()


if __name__ == "__main__":
    main()
