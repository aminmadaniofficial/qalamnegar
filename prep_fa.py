"""Phase 2: Convert recorded Persian pen paths (JSONL) into zero-ringing diffusion training data (NPZ).

Uses curvature-weighted direct curve resampling (zero Gibbs ringing on sharp Persian teeth!):
  - Stroke 1 (main/longest stroke): K1 = 24 points directly ON the stroke (excess flat tails trimmed)
  - Stroke 2 (optional secondary stroke, e.g. ط، لا، ـحـ، گ): K2 = 10 points

State vector (D = 76 floats):
    0: slant (shear * gain)
    1: width ((spread - b0) * gain)
    2: pen_weight
    3: pen_up (+1.0 if second stroke exists, -1.0 if single stroke)
    4..5: anchor_above (dx, dy) relative to horizontal center & baseline y=0
    6..7: anchor_below (dx, dy) relative to horizontal center & baseline y=0
    8..55:  Stroke 1 points (24 x 2) with slant removed and x divided by spread
    56..75: Stroke 2 points (10 x 2; zeros when pen_up < 0)

Usage:
    .venv/bin/python prep_fa.py [--in data/all_samples.jsonl] [--out data/pen_paths_fa.npz] [--augment 24]
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import numpy as np

from spec_fa import BY_ID, CLASSES

K1 = 24
K2 = 10
GAIN = 2.0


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
    if len(stroke) < 2:
        return 0.0
    pts = np.array([[p["x"], p["y"]] for p in stroke], dtype=np.float64)
    return float(np.hypot(*np.diff(pts, axis=0).T).sum())


def trim_flat_tails(stroke: list[dict], join_r: bool, join_l: bool, keep_r: float = 0.05, keep_l: float = 0.14) -> list[dict]:
    """Trim excess stretched flat baseline tails so letters keep natural Persian spacing."""
    if len(stroke) < 6 or (not join_r and not join_l):
        return stroke
    xs = [p["x"] for p in stroke]
    min_x, max_x = min(xs), max(xs)
    start_idx = 0
    if join_r and (max_x - stroke[0]["x"]) < 0.16 and abs(stroke[0]["y"]) < 0.25:
        y0 = stroke[0]["y"]
        k = 0
        while k + 1 < len(stroke) - 3:
            dx = stroke[k]["x"] - stroke[k + 1]["x"]
            dy = abs(stroke[k + 1]["y"] - stroke[k]["y"])
            if abs(stroke[k + 1]["y"] - y0) < 0.11 and dx >= -0.015 and (dy / max(abs(dx), 1e-4) < 0.32 or abs(dx) < 0.012):
                k += 1
            else:
                break
        target_x = stroke[k]["x"] + keep_r
        while start_idx < k and stroke[start_idx]["x"] > target_x:
            start_idx += 1

    end_idx = len(stroke) - 1
    if join_l and (stroke[-1]["x"] - min_x) < 0.16 and abs(stroke[-1]["y"]) < 0.25:
        ye = stroke[-1]["y"]
        k = len(stroke) - 1
        while k - 1 > start_idx + 2:
            dx = stroke[k - 1]["x"] - stroke[k]["x"]
            dy = abs(stroke[k - 1]["y"] - stroke[k]["y"])
            if abs(stroke[k - 1]["y"] - ye) < 0.11 and dx >= -0.015 and (dy / max(abs(dx), 1e-4) < 0.32 or abs(dx) < 0.012):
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


def resolve_anchors(rec: dict, P1: np.ndarray, P2: np.ndarray | None, cls: dict) -> tuple[np.ndarray, np.ndarray]:
    """Always return clean (anchor_above, anchor_below) relative to the stroke."""
    all_pts = P1 if P2 is None else np.vstack([P1, P2])
    min_x, max_x = float(all_pts[:, 0].min()), float(all_pts[:, 0].max())
    min_y, max_y = float(all_pts[:, 1].min()), float(all_pts[:, 1].max())
    cx = (min_x + max_x) / 2.0
    mid_y = (min_y + max_y) / 2.0
    w, h = max_x - min_x, max_y - min_y

    key = cls.get("key", "")
    hint = cls.get("mark_hint", "none")
    if key in ("nun_iso", "nun_fin"):
        auto_above = np.array([cx, min_y + 0.16 * h])
    else:
        auto_above = np.array([cx + (0.10 if hint == "sarkesh" else 0.0), min_y - (0.12 if hint == "sarkesh" else 0.30)])

    if key in ("hah_iso", "hah_fin"):
        # Inside-belly dot for ج / چ on isolated & final ح
        auto_below = np.array([cx + 0.06 * w, min_y + 0.66 * h])
    else:
        auto_below = np.array([cx, max_y + 0.30])

    anc = rec.get("anchors") or {}
    a_above = np.array(anc["above"], dtype=np.float64) if anc.get("above") else None
    a_below = np.array(anc["below"], dtype=np.float64) if anc.get("below") else None

    # Auto-repair earlier hah_iso/hah_fin samples whose default anchor was placed outside below max_y
    if key in ("hah_iso", "hah_fin") and a_below is not None and a_below[1] > max_y + 0.12:
        a_below = auto_below

    if rec.get("anchor"):
        leg = np.array(rec["anchor"], dtype=np.float64)
        if leg[1] < mid_y and a_above is None:
            a_above = leg
        elif leg[1] >= mid_y and a_below is None:
            a_below = leg

    return (a_above if a_above is not None else auto_above), (a_below if a_below is not None else auto_below)


def augment_strokes(P1: np.ndarray, P2: np.ndarray | None, a_above: np.ndarray, a_below: np.ndarray, rng: np.random.Generator):
    shear = rng.normal(0.0, 0.14)
    sx = np.clip(rng.normal(1.0, 0.11), 0.78, 1.25)
    sy = np.clip(rng.normal(1.0, 0.09), 0.82, 1.22)

    def xform(pts: np.ndarray) -> np.ndarray:
        return np.column_stack([pts[:, 0] * sx + pts[:, 1] * shear, pts[:, 1] * sy])

    # Smooth low-frequency organic wobble (looks like real hand variation, not jagged noise!)
    t1 = np.linspace(0, np.pi, len(P1))
    wobble1 = np.column_stack([
        rng.normal(0, 0.018) * np.sin(t1) + rng.normal(0, 0.010) * np.sin(2 * t1),
        rng.normal(0, 0.016) * np.sin(t1) + rng.normal(0, 0.009) * np.sin(2 * t1),
    ])
    p1_a = xform(P1) + wobble1 + rng.normal(0.0, 0.004, size=P1.shape)

    p2_a = None
    if P2 is not None:
        t2 = np.linspace(0, np.pi, len(P2))
        wobble2 = np.column_stack([
            rng.normal(0, 0.015) * np.sin(t2),
            rng.normal(0, 0.015) * np.sin(t2),
        ])
        p2_a = xform(P2) + wobble2 + rng.normal(0.0, 0.004, size=P2.shape)

    aa = xform(a_above[None])[0] + rng.normal(0.0, 0.015, size=2)
    ab = xform(a_below[None])[0] + rng.normal(0.0, 0.015, size=2)
    return p1_a, p2_a, aa, ab


def compute_raw_features(P1: np.ndarray, P2: np.ndarray | None, a_above: np.ndarray, a_below: np.ndarray, pen_weight: float):
    all_pts = P1 if P2 is None else np.vstack([P1, P2])
    cx = float(all_pts[:, 0].mean())
    x_all = all_pts[:, 0] - cx
    y_all = all_pts[:, 1]

    slant = float(np.clip((x_all * y_all).sum() / (float((y_all * y_all).sum()) + 1e-3), -0.65, 0.65))
    u_all = x_all - slant * y_all
    spread = float(np.clip(np.sqrt((u_all * u_all).mean()), 0.14, 1.4))

    def norm_pts(P: np.ndarray) -> np.ndarray:
        u = ((P[:, 0] - cx) - slant * P[:, 1]) / spread
        return np.stack([u, P[:, 1]], axis=-1).reshape(-1)

    p1_flat = norm_pts(P1)
    if P2 is not None:
        p2_flat = norm_pts(P2)
        pen_up = 1.0
    else:
        p2_flat = np.zeros(2 * K2, dtype=np.float64)
        pen_up = -1.0

    # Anchor offsets relative to horizontal center & baseline
    at = np.array([a_above[0] - cx, a_above[1]], dtype=np.float64)
    ab = np.array([a_below[0] - cx, a_below[1]], dtype=np.float64)
    return slant, spread, pen_weight, pen_up, at, ab, p1_flat, p2_flat


def main() -> None:
    ap = argparse.ArgumentParser(description="Prepare faithful Persian pen_paths_fa.npz")
    ap.add_argument("--in", dest="inp", default="data/all_samples.jsonl")
    ap.add_argument("--out", default="data/pen_paths_fa.npz")
    ap.add_argument("--augment", type=int, default=24)
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()

    inp = Path(args.inp)
    if not inp.exists():
        inp = Path("data/raw_samples.jsonl")
    if not inp.exists():
        raise SystemExit(f"Input file not found: {inp}")

    rng = np.random.default_rng(args.seed)
    items = []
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
            cls = BY_ID[cid]
            P1, P2 = extract_two_strokes(rec, cls)
            a_above, a_below = resolve_anchors(rec, P1, P2, cls)
            pw = float(rec.get("pen_width", 1.0)) - 1.0

            per_class[cid] += 1
            items.append((cid, compute_raw_features(P1, P2, a_above, a_below, pw)))
            for _ in range(args.augment):
                p1_a, p2_a, aa, ab = augment_strokes(P1, P2, a_above, a_below, rng)
                items.append((cid, compute_raw_features(p1_a, p2_a, aa, ab, pw + float(rng.normal(0.0, 0.25)))))

    if not items:
        raise SystemExit("No samples found in input JSONL.")

    spreads = np.array([it[1][1] for it in items], dtype=np.float64)
    b0 = float(np.round(spreads.mean(), 3))

    states, labels = [], []
    for cid, (slant, spread, pw, pen_up, at, ab, p1_f, p2_f) in items:
        z = np.concatenate([
            [slant * GAIN, (spread - b0) * GAIN, pw, pen_up, at[0], at[1], ab[0], ab[1]],
            p1_f,
            p2_f,
        ]).astype(np.float32)
        states.append(z)
        labels.append(cid)

    Z = np.stack(states)
    Y = np.array(labels, dtype=np.int64)
    meta = dict(
        b0=b0,
        gain=GAIN,
        K1=K1,
        K2=K2,
        D=int(Z.shape[1]),
        C=len(CLASSES),
        lim=[0.65, 1.45],
        sd=[float(v) for v in Z[:, :3].std(0)],
    )

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    np.savez(out, Z=Z, Y=Y, meta=json.dumps(meta))
    covered = sum(1 for v in per_class.values() if v > 0)
    print(f"Saved {out}: {len(Z)} states (D={Z.shape[1]}, {covered}/{len(CLASSES)} classes, b0={b0}, augment={args.augment}x)")


if __name__ == "__main__":
    main()
