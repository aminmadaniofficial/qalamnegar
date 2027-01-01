"""Phase 3: Train the Tiny Persian Handwriting Diffusion Model (Pure NumPy OpenBLAS — Zero PyTorch!).

Usage:
    .venv/bin/python train_fa.py [--data data/pen_paths_fa.npz] [--out data/weights_fa.npz] [--hidden 96] [--steps 14000]
"""

from __future__ import annotations

import argparse
import json
import time
import numpy as np

import pm_fa


def main() -> None:
    ap = argparse.ArgumentParser(description="Train Tiny Persian Handwriting Diffusion Model (Pure NumPy)")
    ap.add_argument("--data", default="data/pen_paths_fa.npz")
    ap.add_argument("--out", default="data/weights_fa.npz")
    ap.add_argument("--hidden", type=int, default=128)
    ap.add_argument("--steps", type=int, default=20000)
    ap.add_argument("--polish", type=int, default=4, help="Integer hill-climbing polish epochs")
    ap.add_argument("--seed", type=int, default=1)
    args = ap.parse_args()

    d = np.load(args.data, allow_pickle=False)
    Z = d["Z"].astype(np.float32)
    Y = d["Y"].astype(np.int64)
    meta = json.loads(str(d["meta"]))
    C = int(meta["C"])
    print(f"Training Tiny Persian Diffusion (Pure NumPy): {len(Z)} paths, C={C} classes, D={Z.shape[1]}, H={args.hidden}", flush=True)

    t0 = time.time()
    ck = pm_fa.train_model_numpy(
        Z, Y, meta=meta, C=C, H=args.hidden,
        sigma=0.2, nq=0.5, N=32, w=4.0,
        steps=args.steps, bs=512, lr=0.006, seed=args.seed,
    )
    if args.polish > 0:
        ck, before, after = pm_fa.polish(ck, Z, Y, epochs=args.polish, n=12288, seed=args.seed)
        print(f"Integer polish: {before:.5f} -> {after:.5f}", flush=True)

    pm_fa.save_ckpt(args.out, ck)
    blob, shape = pm_fa.pack_weights_ascii(ck)
    dt = time.time() - t0
    print(f"Done in {dt:.1f}s! Saved {args.out}")
    print(f"Quantized weights: {ck['A'].size + ck['B'].size:,} ints in [-4, 4] -> {len(blob):,} ASCII bytes ({len(blob)/1024:.1f} KB)!", flush=True)


if __name__ == "__main__":
    main()
