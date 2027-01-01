"""Phase 4: Generate Handwritten Persian Pages from Pure Random Noise (Pure NumPy Inference!).

Uses the trained quantized weights (`data/weights_fa.npz`) to denoise every Persian letter,
digit, and personal mark (sarkesh, madd, 2-dot, 3-dot) from Gaussian noise in 32 steps,
then stitches connected Persian strokes right-to-left onto warm paper.

Usage:
    .venv/bin/python write_fa.py "سلام دنیا ۱۴۰۵" outputs/demo.png [--seed 7]
    .venv/bin/python write_fa.py --showcase outputs/showcase.png
"""

from __future__ import annotations

import argparse
from pathlib import Path
import numpy as np
from PIL import Image

import pm_fa
from shaper_fa import shape_persian
from spec_fa import BY_KEY


def smooth_subdivide(pts: np.ndarray, sub: int = 8) -> np.ndarray:
    """Quadratic midpoint subdivision matching our smooth canvas pen curve."""
    if len(pts) < 2:
        return pts
    if len(pts) == 2:
        t = np.linspace(0, 1, sub + 1)[:, None]
        return pts[0] * (1 - t) + pts[1] * t
    out = []
    # Build quadratic Bezier segments through midpoints (exact match to canvas quadraticCurveTo)
    mids = (pts[:-1] + pts[1:]) * 0.5
    p0 = pts[0]
    for i in range(1, len(pts) - 1):
        p1 = pts[i]
        p2 = mids[i]
        t = np.linspace(0, 1, sub, endpoint=False)[:, None]
        seg = ((1 - t) ** 2) * p0 + (2 * (1 - t) * t) * p1 + (t ** 2) * p2
        out.append(seg)
        p0 = p2
    t = np.linspace(0, 1, sub + 1)[:, None]
    out.append(p0 * (1 - t) + pts[-1] * t)
    return np.vstack(out)


def compute_joins(strokes: list[np.ndarray], join_r: bool, join_l: bool) -> tuple[np.ndarray, np.ndarray]:
    pts = np.vstack(strokes)
    near = pts[np.abs(pts[:, 1]) <= 0.32]
    pool = near if len(near) >= 3 else pts
    entry = pool[np.argmax(pool[:, 0])] if join_r else pts[0]
    exit_pt = pool[np.argmin(pool[:, 0])] if join_l else pts[-1]
    return entry, exit_pt


def sample_class(ck: dict, cid: int, seed: int, hand: np.ndarray, rng: np.random.Generator, temp: float = 0.62) -> dict:
    """Sample one glyph or mark from Gaussian noise, blending page-level 'hand' style."""
    sd = ck["sigma"] * temp * pm_fa.nscale(ck["nq"])
    j = rng.normal(0.0, sd)
    c_noise = np.random.default_rng([seed, int(cid)]).normal(0.0, sd)
    x = j * 0.72 + c_noise * 0.69
    # Share page-level slant, width, and pen weight across the whole page ("one hand")
    x[0] = x[0] * 0.25 + hand[0] * 0.20
    x[1] = x[1] * 0.80 + hand[1] * 0.12
    x[2] = x[2] * 0.30 + hand[2] * 0.16
    final = pm_fa.denoise(ck, np.array([cid]), x[None])[0]
    return pm_fa.decode_glyph(final, ck["meta"], smooth_passes=3)


def render_page(
    ck: dict,
    lines: list[str],
    seed: int = 7,
    width: int = 1160,
    scale: float = 52.0,
    line_pitch: float = 128.0,
    temp: float = 0.62,
    paper=(250, 247, 240),
    ink=(24, 28, 56),
) -> np.ndarray:
    """Render one or more Persian text lines from pure diffusion noise -> RGB uint8 array."""
    rng = np.random.default_rng(seed)
    hand = rng.normal(size=6)
    H = int(line_pitch * len(lines) + 88)
    W = int(width)
    margin_x = 64.0
    max_line_w = W - 2.0 * margin_x
    canvas = np.zeros((H, W), dtype=np.float32)

    mark_key_map = {
        "sarkesh1": "mark_sarkesh1",
        "sarkesh2": "mark_sarkesh2",
        "madd": "mark_madd",
        "2t": "mark_2dot",
        "2b": "mark_2dot",
        "3t": "mark_3dot",
        "3b": "mark_3dot",
    }

    all_paths: list[tuple[np.ndarray, float]] = []

    for line_idx, text in enumerate(lines):
        tokens = shape_persian(text)
        base_y = 94.0 + line_idx * line_pitch
        # Build line in local coords starting at x=0 going left, then auto-fit cleanly inside margins!
        pen_x = 0.0
        pen_y = 0.0
        prev_joined_left = False
        line_paths: list[tuple[np.ndarray, float]] = []

        for tok in tokens:
            if tok["type"] == "space":
                pen_x -= scale * (0.72 + 0.07 * hand[4])
                prev_joined_left = False
                continue
            if tok["type"] == "zwnj":
                pen_x -= scale * 0.22
                prev_joined_left = False
                continue
            if tok["type"] != "glyph":
                prev_joined_left = False
                continue

            g = sample_class(ck, tok["class_id"], seed, hand, rng, temp=temp)
            strokes = g["strokes"]
            all_pts = np.vstack(strokes)
            min_x, max_x = float(all_pts[:, 0].min()), float(all_pts[:, 0].max())
            entry_pt, exit_pt = compute_joins(strokes, tok["join_right"], tok["join_left"])

            s_local = scale * (1.0 + 0.035 * hand[5] + 0.035 * rng.normal())
            slope_y = 0.004 * hand[3] * (-pen_x)

            if tok["join_right"] and prev_joined_left:
                dx = pen_x - entry_pt[0] * s_local
                dy = pen_y - entry_pt[1] * s_local
            else:
                dx = pen_x - max_x * s_local
                dy = slope_y + 1.1 * rng.normal()

            rad = float(np.clip(2.05 + 0.28 * g["pen_weight"], 1.55, 2.85))
            for st in strokes:
                dense = smooth_subdivide(st, sub=8)
                px = np.column_stack([dx + dense[:, 0] * s_local, dy + dense[:, 1] * s_local])
                line_paths.append((px, rad))

            # Render dots / sarkesh / madd — using diffusion-sampled personal marks!
            mark = tok.get("mark", "none")
            if mark and mark != "none":
                is_bottom = mark in ("1b", "2b", "3b")
                anc = g["anchor_below"] if is_bottom else g["anchor_above"]
                mx, my = dx + anc[0] * s_local, dy + anc[1] * s_local
                if mark in ("1t", "1b"):
                    line_paths.append((np.array([[mx, my]]), rad * 1.18))
                elif mark in mark_key_map and mark_key_map[mark] in BY_KEY:
                    mcid = BY_KEY[mark_key_map[mark]]["id"]
                    mg = sample_class(ck, mcid, seed, hand, rng, temp=temp * 0.75)
                    m_pts = np.vstack(mg["strokes"])
                    mcx = (m_pts[:, 0].min() + m_pts[:, 0].max()) / 2.0
                    mcy = (m_pts[:, 1].min() + m_pts[:, 1].max()) / 2.0
                    mspan = max(0.18, float(max(np.ptp(m_pts[:, 0]), np.ptp(m_pts[:, 1]))))
                    t_span = (0.62 if "sarkesh" in mark else 0.54 if mark == "madd" else 0.30) * s_local
                    ms = t_span / mspan
                    flip_y = -1.0 if mark == "3b" else 1.0
                    for mst in mg["strokes"]:
                        md = smooth_subdivide(mst, sub=6)
                        mpx = np.column_stack([mx + (md[:, 0] - mcx) * ms, my + (md[:, 1] - mcy) * ms * flip_y])
                        line_paths.append((mpx, rad * 0.92))

            if tok["join_left"]:
                pen_x = dx + exit_pt[0] * s_local
                pen_y = dy + exit_pt[1] * s_local
                prev_joined_left = True
            else:
                pen_x = dx + min_x * s_local - s_local * 0.24
                pen_y = slope_y
                prev_joined_left = False

        if not line_paths:
            continue
        all_line_pts = np.vstack([p for p, _ in line_paths])
        l_min_x, l_max_x = float(all_line_pts[:, 0].min()), float(all_line_pts[:, 0].max())
        span_x = max(1.0, l_max_x - l_min_x)
        fit = min(1.0, max_line_w / span_x)
        right_anchor = W - margin_x
        for p, rad in line_paths:
            shifted = np.column_stack([
                right_anchor - (l_max_x - p[:, 0]) * fit,
                base_y + p[:, 1] * fit,
            ])
            all_paths.append((shifted, max(1.35, rad * (0.35 + 0.65 * fit))))

    # Anti-aliased distance-field rasterizer (exact same look as tiny-handwriting-diffusion!)
    soft = 1.35
    for pts, rad in all_paths:
        x0 = max(0, int(pts[:, 0].min() - rad - 4))
        x1 = min(W, int(pts[:, 0].max() + rad + 5))
        y0 = max(0, int(pts[:, 1].min() - rad - 4))
        y1 = min(H, int(pts[:, 1].max() + rad + 5))
        if x1 <= x0 or y1 <= y0:
            continue
        gx = np.arange(x0, x1, dtype=np.float32)[None, :, None]
        gy = np.arange(y0, y1, dtype=np.float32)[:, None, None]
        px = pts[:, 0].astype(np.float32)[None, None, :]
        py = pts[:, 1].astype(np.float32)[None, None, :]
        dist = np.sqrt(((gx - px) ** 2 + (gy - py) ** 2).min(axis=2))
        alpha = np.clip((rad - dist) / soft, 0.0, 1.0)
        np.maximum(canvas[y0:y1, x0:x1], alpha, out=canvas[y0:y1, x0:x1])

    # Composite ink on warm cream paper
    a = canvas[..., None]
    rgb = np.array(paper, dtype=np.float32) * (1.0 - a) + np.array(ink, dtype=np.float32) * a
    return np.clip(rgb, 0, 255).astype(np.uint8)


def render_noise_progression(ck: dict, keys: list[str], out_path: str, seed: int = 11) -> None:
    """Visual strip showing pure Gaussian noise -> Persian letters over 32 diffusion steps!"""
    steps_to_show = [0, 6, 12, 18, 24, 32]
    cell = 112
    pad = 14
    rows = len(keys)
    cols = len(steps_to_show)
    H = rows * cell + (rows + 1) * pad
    W = cols * cell + (cols + 1) * pad
    img = np.full((H, W, 3), (250, 247, 240), dtype=np.uint8)

    for r, key in enumerate(keys):
        cid = BY_KEY[key]["id"]
        x0 = pm_fa.start_noise(ck, seed + r * 17, temp=0.85)
        trace = pm_fa.denoise(ck, np.array([cid]), x0[None], trace=True)
        for c, st_idx in enumerate(steps_to_show):
            g = pm_fa.decode_glyph(trace[st_idx][0], ck["meta"], smooth_passes=3 if st_idx == ck["N"] else 0)
            sub = np.zeros((cell, cell), dtype=np.float32)
            ox, oy, sc = cell * 0.5, cell * 0.62, cell * 0.34
            for st in g["strokes"]:
                dense = smooth_subdivide(st, sub=6)
                px = ox + dense[:, 0] * sc
                py = oy + dense[:, 1] * sc
                gx = np.arange(cell, dtype=np.float32)[None, :, None]
                gy = np.arange(cell, dtype=np.float32)[:, None, None]
                dist = np.sqrt(((gx - px[None, None, :]) ** 2 + (gy - py[None, None, :]) ** 2).min(axis=2))
                np.maximum(sub, np.clip((2.0 - dist) / 1.2, 0.0, 1.0), out=sub)
            y_top = pad + r * (cell + pad)
            x_left = pad + c * (cell + pad)
            a = sub[..., None]
            tile = np.array((255, 255, 255), np.float32) * (1 - a) + np.array((24, 28, 56), np.float32) * a
            img[y_top : y_top + cell, x_left : x_left + cell] = tile.astype(np.uint8)

    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(img).save(out_path)
    print(f"Saved noise-to-letter progression -> {out_path}")


def main() -> None:
    ap = argparse.ArgumentParser(description="Generate Persian handwriting with Tiny Diffusion")
    ap.add_argument("text", nargs="?", default=None)
    ap.add_argument("out", nargs="?", default=None)
    ap.add_argument("--weights", default="data/weights_fa.npz")
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--temp", type=float, default=0.62)
    ap.add_argument("--width", type=int, default=1160)
    ap.add_argument("--out", dest="out_flag", default=None)
    ap.add_argument("--showcase", action="store_true", help="Generate multi-seed showcase + noise strip")
    args = ap.parse_args()

    ck = pm_fa.load_ckpt(args.weights)

    if args.showcase:
        out_path = args.out_flag or args.out or (args.text if args.text and args.text.endswith(".png") else "outputs/persian_diffusion_showcase.png")
        Path(out_path).parent.mkdir(parents=True, exist_ok=True)
        lines1 = [
            "سلام دنیا ۱۴۰۵",
            "قلم‌نگار فارسی با دیفیوژن",
            "باران بهاری و آزادی زندگی",
            "من با دستخط واقعی خودم می‌نویسم",
        ]
        lines2 = [
            "سلام دنیا ۱۴۰۵ نمونه دوم",
            "گنجشک روی شاخه درخت نشست",
        ]
        p1 = render_page(ck, lines1, seed=7, width=args.width, temp=args.temp)
        p2 = render_page(ck, lines2, seed=42, width=args.width, temp=args.temp)
        sep = np.full((10, p1.shape[1], 3), (232, 228, 220), dtype=np.uint8)
        combo = np.vstack([p1, sep, p2])
        Image.fromarray(combo).save(out_path)
        print(f"Saved showcase -> {out_path}")
        render_noise_progression(ck, ["sin_iso", "hah_med", "qaf_iso", "d_5"], str(Path(out_path).with_name("noise_to_persian.png")))
    else:
        text = args.text or "سلام دنیا ۱۴۰۵"
        out_path = args.out_flag or args.out or "outputs/sample_fa.png"
        Path(out_path).parent.mkdir(parents=True, exist_ok=True)
        img = render_page(ck, text.split("\\n"), seed=args.seed, width=args.width, temp=args.temp)
        Image.fromarray(img).save(out_path)
        print(f"Saved {out_path} (seed={args.seed})")


if __name__ == "__main__":
    main()
