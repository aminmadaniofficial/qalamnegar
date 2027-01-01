"""Phase 2: Convert recorded Persian pen paths (JSONL) into zero-ringing diffusion training data (NPZ).

Uses curvature-weighted direct curve resampling (NO least-squares B-spline inversion ->
zero Gibbs ringing, zero backward loops on sharp Persian teeth like س / ش / ح / ع!):
  - Stroke 1 (main/longest stroke): K1 = 24 curvature-weighted points directly ON the stroke
  - Stroke 2 (optional secondary stroke, e.g. stem of ط or slash of لا): K2 = 10 points

Diffusion state vector (78 floats):
    0: slant (shear)
    1: width (horizontal spread)
    2: pen_weight
    3: pen_up (+1.0 if second stroke exists, -1.0 if single stroke)
    4..5: anchor_above (dx, dy)
    6..7: anchor_below (dx, dy)
    8..55:  Stroke 1 points (24 x 2)
    56..75: Stroke 2 points (10 x 2; zeros when pen_up < 0)
    (Total = 76 floats -> still fits in a tiny ~10-15 KB quantized diffusion MLP!)

Usage:
    uv run --with numpy python3 prep_fa.py [--in data/raw_samples.jsonl] [--out data/pen_paths_fa.npz] [--augment 8]
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import numpy as np

from spec_fa import BY_ID, CLASSES

K1 = 24
K2 = 10


def resample_curvature(stroke: list[dict], k: int) -> np.ndarray:
    pts = np.array([[p["x"], p["y"]] for p in stroke], dtype=np.float64)
    if len(pts) == 1:
        return np.repeat(pts, k, axis=0)
    diffs = np.diff(pts, axis=0)
    ds = np.hypot(diffs[:, 0], diffs[:, 1])
    turns = np.zeros(len(ds), dtype=np.float64)
    for i in range(len(ds) - 1):
        if ds[i] > 1e-6 and ds[i + 1] > 1e-6:
            cos = np.clip(np.dot(diffs[i], diffs[i + 1]) / (ds[i] * ds[i + 1]), -1.0, 1.0)
            turns[i] = float(np.arccos(cos))
    w = np.concatenate([[0.0], np.cumsum(ds + 0.055 * turns)])
    total = w[-1]
    if total < 1e-6:
        return np.repeat(pts[:1], k, axis=0)
    targets = np.linspace(0.0, total, k)
    return np.column_stack([np.interp(targets, w, pts[:, 0]), np.interp(targets, w, pts[:, 1])])


def _stroke_len(stroke: list[dict]) -> float:
    pts = np.array([[p["x"], p["y"]] for p in stroke], dtype=np.float64)
    return float(np.hypot(*np.diff(pts, axis=0).T).sum())


def trim_flat_tails(stroke: list[dict], join_r: bool, join_l: bool, keep_r: float = 0.05, keep_l: float = 0.14) -> list[dict]:
    """Trim excess stretched flat baseline tails so letters keep natural Persian spacing."""
    if len(stroke) < 6 or (not join_r and not join_l):
        return stroke
    xs = [p["x"] for p in stroke]
    min_x, max_x = min(xs), max(xs)
    start_idx = 0
    if join_r and (max_x - stroke[0]["x"]) < 0.14 and abs(stroke[0]["y"]) < 0.24:
        y0 = stroke[0]["y"]
        k = 0
        while k + 1 < len(stroke) - 3:
            dx = stroke[k]["x"] - stroke[k + 1]["x"]
            dy = abs(stroke[k + 1]["y"] - stroke[k]["y"])
            if abs(stroke[k + 1]["y"] - y0) < 0.10 and dx >= -0.015 and (dy / max(abs(dx), 1e-4) < 0.30 or abs(dx) < 0.01):
                k += 1
            else:
                break
        target_x = stroke[k]["x"] + keep_r
        while start_idx < k and stroke[start_idx]["x"] > target_x:
            start_idx += 1

    end_idx = len(stroke) - 1
    if join_l and (stroke[-1]["x"] - min_x) < 0.14 and abs(stroke[-1]["y"]) < 0.24:
        ye = stroke[-1]["y"]
        k = len(stroke) - 1
        while k - 1 > start_idx + 2:
            dx = stroke[k - 1]["x"] - stroke[k]["x"]
            dy = abs(stroke[k - 1]["y"] - stroke[k]["y"])
            if abs(stroke[k - 1]["y"] - ye) < 0.10 and dx >= -0.015 and (dy / max(abs(dx), 1e-4) < 0.30 or abs(dx) < 0.01):
                k -= 1
            else:
                break
        target_x = stroke[k]["x"] - keep_l
        while end_idx > k and stroke[end_idx]["x"] < target_x:
            end_idx -= 1

    if end_idx - start_idx < 3:
        return stroke
    return stroke[start_idx : end_idx + 1]


def extract_two_strokes(rec: dict, cls: dict) -> tuple[np.ndarray, np.ndarray | None]:
    raw_strokes = [s for s in rec.get("strokes", []) if len(s) >= 2]
    if not raw_strokes:
        raise ValueError("Sample has no valid strokes")
    if len(raw_strokes) == 1:
        s0 = trim_flat_tails(raw_strokes[0], cls["connect_right"], cls["connect_left"])
        return resample_curvature(s0, K1), None
    ranked = sorted(raw_strokes, key=_stroke_len, reverse=True)
    s0 = trim_flat_tails(ranked[0], cls["connect_right"], cls["connect_left"])
    p1 = resample_curvature(s0, K1)
    s2 = ranked[1] if len(ranked) == 2 else [pt for st in ranked[1:] for pt in st]
    p2 = resample_curvature(s2, K2)
    return p1, p2


def augment_strokes(
    P1: np.ndarray,
    P2: np.ndarray | None,
    a_above: np.ndarray | None,
    a_below: np.ndarray | None,
    rng: np.random.Generator,
):
    shear = rng.normal(0.0, 0.13)
    sx = np.clip(rng.normal(1.0, 0.10), 0.78, 1.25)
    sy = np.clip(rng.normal(1.0, 0.08), 0.82, 1.22)

    def xform(pts: np.ndarray) -> np.ndarray:
        return np.column_stack([pts[:, 0] * sx + pts[:, 1] * shear, pts[:, 1] * sy])

    p1_a = xform(P1) + rng.normal(0.0, 0.012, size=P1.shape)
    p2_a = (xform(P2) + rng.normal(0.0, 0.012, size=P2.shape)) if P2 is not None else None
    aa = (xform(a_above[None])[0] + rng.normal(0.0, 0.015, size=2)) if a_above is not None else None
    ab = (xform(a_below[None])[0] + rng.normal(0.0, 0.015, size=2)) if a_below is not None else None
    return p1_a, p2_a, aa, ab


def encode_state(
    P1: np.ndarray,
    P2: np.ndarray | None,
    a_above: np.ndarray | None,
    a_below: np.ndarray | None,
    pen_weight: float = 0.0,
) -> np.ndarray:
    all_pts = P1 if P2 is None else np.vstack([P1, P2])
    cx = float(all_pts[:, 0].mean())
    x_all = all_pts[:, 0] - cx
    y_all = all_pts[:, 1]

    slant = float(np.clip((x_all * y_all).sum() / (float((y_all * y_all).sum()) + 1e-4), -0.8, 0.8))
    u_all = x_all - slant * y_all
    width = float(np.clip(np.sqrt((u_all * u_all).mean()), 0.15, 1.8))

    def pack(P: np.ndarray) -> np.ndarray:
        u = ((P[:, 0] - cx) - slant * P[:, 1]) / width
        return np.stack([u, P[:, 1]], axis=-1).reshape(-1)

    p1_flat = pack(P1)
    if P2 is not None:
        p2_flat = pack(P2)
        pen_up = 1.0
    else:
        p2_flat = np.zeros(2 * K2, dtype=np.float64)
        pen_up = -1.0

    ax_t, ay_t = (float(a_above[0] - cx), float(a_above[1])) if a_above is not None else (0.0, 0.0)
    ax_b, ay_b = (float(a_below[0] - cx), float(a_below[1])) if a_below is not None else (0.0, 0.0)
    return np.concatenate([[slant, width, pen_weight, pen_up, ax_t, ay_t, ax_b, ay_b], p1_flat, p2_flat]).astype(np.float32)


def main() -> None:
    ap = argparse.ArgumentParser(description="Prepare faithful Persian pen_paths_fa.npz")
    ap.add_argument("--in", dest="inp", default="data/raw_samples.jsonl")
    ap.add_argument("--out", default="data/pen_paths_fa.npz")
    ap.add_argument("--augment", type=int, default=8)
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()

    inp = Path(args.inp)
    if not inp.exists():
        raise SystemExit(f"Input file not found: {inp}")

    rng = np.random.default_rng(args.seed)
    states, labels = [], []
    per_class = {c["id"]: 0 for c in CLASSES}

    with inp.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            cid = int(rec["class_id"])
            if cid not in BY_ID:
                continue
            P1, P2 = extract_two_strokes(rec, BY_ID[cid])
            anc = rec.get("anchors") or {}
            a_above = np.array(anc["above"], dtype=np.float64) if anc.get("above") else None
            a_below = np.array(anc["below"], dtype=np.float64) if anc.get("below") else None
            pw = float(rec.get("pen_width", 1.0)) - 1.0

            per_class[cid] += 1
            states.append(encode_state(P1, P2, a_above, a_below, pw))
            labels.append(cid)

            for _ in range(args.augment):
                p1_a, p2_a, aa, ab = augment_strokes(P1, P2, a_above, a_below, rng)
                states.append(encode_state(p1_a, p2_a, aa, ab, pw + float(rng.normal(0.0, 0.22))))
                labels.append(cid)

    if not states:
        raise SystemExit("No samples found in input JSONL yet.")

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    np.savez(out, Z=np.stack(states), Y=np.array(labels, dtype=np.int64), K1=K1, K2=K2, num_classes=len(CLASSES))
    covered = sum(1 for v in per_class.values() if v > 0)
    print(f"Saved {out}: {len(states)} states (dim={states[0].shape[0]}, {covered}/{len(CLASSES)} classes, augment={args.augment}x)")


if __name__ == "__main__":
    main()
