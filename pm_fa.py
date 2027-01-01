"""Tiny Persian Handwriting Diffusion Model — Pure-NumPy QAT Trainer, Polish & Sampler.

Faithful Persian adaptation of shaunikm/tiny-handwriting-diffusion (zero PyTorch required!):
  - State D = 76 floats: [slant, width, pen_weight, pen_up, ax_t, ay_t, ax_b, ay_b, P1(24x2), P2(10x2)]
  - Single hidden ReLU MLP (no biases) with weights quantized to integers in [-4, 4] via STE QAT
  - Variance-preserving DDIM velocity diffusion with staggered per-point writing clocks!
  - Pure-NumPy training, integer hill-climbing polish, inference, and ASCII weight packing (2 weights/byte).
"""

from __future__ import annotations

import json
import numpy as np

NG = 8     # leading globals: slant, width, pen_weight, pen_up, ax_t, ay_t, ax_b, ay_b
K1 = 24
K2 = 10
K = K1 + K2
D = NG + 2 * K  # 76


def nscale(nq: float) -> np.ndarray:
    """Start-noise scale per coordinate: 1 for leading globals, nq for pen points."""
    return np.r_[np.ones(NG), nq * np.ones(2 * K)].astype(np.float32)


def clocks(N: int, w: float) -> np.ndarray:
    """Per-point staggered writing clocks [N + 1, D]. Points settle sequentially in pen order!"""
    k = np.r_[np.zeros(NG), np.repeat(np.arange(K), 2)]
    return np.clip(np.arange(N + 1)[:, None] * (1.0 + w) / N - w * k[None] / (K - 1), 0.0, 1.0).astype(np.float32)


class _Adam:
    def __init__(self, params: dict[str, np.ndarray], beta1: float = 0.9, beta2: float = 0.999, eps: float = 1e-8):
        self.m = {k: np.zeros_like(v, dtype=np.float32) for k, v in params.items()}
        self.v = {k: np.zeros_like(v, dtype=np.float32) for k, v in params.items()}
        self.b1, self.b2, self.eps = beta1, beta2, eps
        self.t = 0

    def step(self, params: dict[str, np.ndarray], grads: dict[str, np.ndarray], lr: float) -> None:
        self.t += 1
        bc1 = 1.0 - self.b1 ** self.t
        bc2 = 1.0 - self.b2 ** self.t
        step_size = lr * (bc2 ** 0.5) / bc1
        for k, g in grads.items():
            m = self.m[k] = self.b1 * self.m[k] + (1.0 - self.b1) * g
            v = self.v[k] = self.b2 * self.v[k] + (1.0 - self.b2) * (g * g)
            params[k] -= step_size * m / (np.sqrt(v) + self.eps)


def train_model_numpy(
    Z: np.ndarray,
    Y: np.ndarray,
    meta: dict,
    C: int,
    H: int = 96,
    L: int = 4,
    sigma: float = 0.2,
    nq: float = 0.5,
    N: int = 32,
    w: float = 4.0,
    steps: int = 12000,
    bs: int = 512,
    lr: float = 0.006,
    seed: int = 1,
    q_range: tuple[float, float] = (0.30, 0.78),
) -> dict:
    """Train the 1-hidden-layer ReLU QAT diffusion MLP directly in NumPy (OpenBLAS)."""
    rng = np.random.default_rng(seed)
    in_dim = D + 1 + C
    params = {
        "W1": (rng.normal(0.0, 1.0 / (in_dim ** 0.5), size=(in_dim, H))).astype(np.float32),
        "W2": (rng.normal(0.0, 1.0 / (H ** 0.5), size=(H, D))).astype(np.float32),
        "s1": np.array(1.0, dtype=np.float32),
        "s2": np.array(1.0, dtype=np.float32),
        "at": np.array(2.0, dtype=np.float32),
        "ac": np.array(2.5, dtype=np.float32),
        "tg": np.array(0.0, dtype=np.float32),
    }
    adam = _Adam(params)
    s1_started = False
    s2_started = False

    Z = Z.astype(np.float32)
    Y = Y.astype(np.int64)
    ns = nscale(nq)
    At = clocks(N, w)
    ar = np.arange(bs)
    X = np.zeros((bs, in_dim), dtype=np.float32)

    for it in range(steps):
        frac = it / max(steps - 1, 1)
        q = float(min(1.0, max(0.0, (frac - q_range[0]) / (q_range[1] - q_range[0]))))
        # Warmup + cosine decay schedule
        if frac < 0.06:
            cur_lr = lr * (0.1 + 0.9 * (frac / 0.06))
        else:
            cur_lr = lr * 0.5 * (1.0 + np.cos(np.pi * (frac - 0.06) / 0.94))

        idx = rng.integers(0, len(Z), size=bs)
        i = rng.integers(0, N, size=bs)
        t = (i / float(N)).astype(np.float32)
        a = At[i]
        b = np.sqrt(1.0 - a * a)
        noise = (sigma * rng.standard_normal((bs, D)).astype(np.float32)) * ns
        x = Z[idx]
        zin = a * x + b * noise
        mv = ((At[i + 1] - a) > 0).astype(np.float32)
        y = Y[idx]

        # Build input matrix [zin, t * at, onehot(y) * ac]
        X[:, :D] = zin
        X[:, D] = t * params["at"]
        X[:, D + 1 :] = 0.0
        X[ar, D + 1 + y] = params["ac"]

        # QLinear STE forward
        W1, W2 = params["W1"], params["W2"]
        if q > 0.0:
            if not s1_started:
                params["s1"] = np.array(2.0 * float(np.abs(W1).mean()) / (L ** 0.5), dtype=np.float32)
                s1_started = True
            if not s2_started:
                params["s2"] = np.array(2.0 * float(np.abs(W2).mean()) / (L ** 0.5), dtype=np.float32)
                s2_started = True
            s1, s2 = float(params["s1"]), float(params["s2"])
            v1 = W1 / (s1 + 1e-8)
            q1 = np.round(np.clip(v1, -L, L))
            W1e = W1 + q * (q1 * s1 - W1)
            v2 = W2 / (s2 + 1e-8)
            q2 = np.round(np.clip(v2, -L, L))
            W2e = W2 + q * (q2 * s2 - W2)
        else:
            W1e, W2e = W1, W2

        pre = X @ W1e
        hid = np.maximum(pre, 0.0)
        raw = hid @ W2e
        gt = (1.0 + params["tg"] * t)[:, None]
        out = raw * gt

        mv_sum = float(mv.sum()) + 1e-8
        res = (b * (out - x) + a * noise) * mv
        loss = float((res * res).sum() / mv_sum)

        # Exact backward pass
        d_out = (2.0 / mv_sum) * res * b
        d_tg = np.array((d_out * raw * t[:, None]).sum(), dtype=np.float32)
        d_raw = d_out * gt
        d_W2e = hid.T @ d_raw
        d_hid = d_raw @ W2e.T
        d_pre = d_hid * (pre > 0.0)
        d_W1e = X.T @ d_pre
        d_X = d_pre @ W1e.T
        d_at = np.array((d_X[:, D] * t).sum(), dtype=np.float32)
        d_ac = np.array(d_X[ar, D + 1 + y].sum(), dtype=np.float32)

        if q > 0.0:
            m1 = (np.abs(v1) <= L).astype(np.float32)
            m2 = (np.abs(v2) <= L).astype(np.float32)
            d_W1 = d_W1e * (1.0 - q + q * m1)
            d_W2 = d_W2e * (1.0 - q + q * m2)
            d_s1 = np.array(q * (d_W1e * (q1 - v1 * m1)).sum(), dtype=np.float32)
            d_s2 = np.array(q * (d_W2e * (q2 - v2 * m2)).sum(), dtype=np.float32)
        else:
            d_W1, d_W2 = d_W1e, d_W2e
            d_s1 = np.array(0.0, dtype=np.float32)
            d_s2 = np.array(0.0, dtype=np.float32)

        adam.step(params, {"W1": d_W1, "W2": d_W2, "s1": d_s1, "s2": d_s2, "at": d_at, "ac": d_ac, "tg": d_tg}, cur_lr)

        if it % 2000 == 0 or it == steps - 1:
            print(f"step {it:5d}/{steps}  q={q:.2f}  lr={cur_lr:.5f}  loss={loss:.5f}", flush=True)

    s1, s2 = float(params["s1"]), float(params["s2"])
    A = (np.round(np.clip(params["W1"] / (s1 + 1e-8), -L, L)) * np.sign(s1)).astype(np.int8)
    B = (np.round(np.clip(params["W2"] / (s2 + 1e-8), -L, L)) * np.sign(s2)).astype(np.int8)
    k = abs(s1 * s2)
    tg = float(params["tg"])
    return dict(
        A=A,
        B=B,
        T=float(params["at"]) / N,
        C=float(params["ac"]),
        K=k / N,
        G=-k * tg / N / N,
        sigma=sigma,
        nq=nq,
        N=N,
        w=w,
        meta=meta,
    )


def polish(ck: dict, Z: np.ndarray, Y: np.ndarray, epochs: int = 3, n: int = 12288, seed: int = 42) -> tuple[dict, float, float]:
    """Integer hill-climbing directly on the quantized [-4, 4] weights."""
    A = ck["A"].astype(np.float32)
    B = ck["B"].astype(np.float32)
    N = int(ck["N"])
    C = len(A) - D - 1
    H = B.shape[0]
    L = 4

    rng = np.random.default_rng(seed)
    cl = clocks(N, ck["w"])
    idx = rng.integers(0, len(Z), size=n)
    i = rng.integers(0, N, size=n)
    a = cl[i]
    b = np.sqrt(1.0 - a * a)
    nz = ck["sigma"] * rng.normal(size=(n, D)).astype(np.float32) * nscale(ck["nq"])
    x = Z[idx]
    zin = (a * x + b * nz).astype(np.float32)
    mv = ((cl[i + 1] - a) > 0).astype(np.float32)

    gain = (ck["K"] - ck["G"] * i)[:, None].astype(np.float32) * N
    W = (b * mv).astype(np.float32) * gain
    T = ((b * x - a * nz) * mv).astype(np.float32)

    onehot = np.zeros((n, C), dtype=np.float32)
    onehot[np.arange(n), Y[idx]] = ck["C"]
    U = np.asfortranarray(np.column_stack([zin, (i * ck["T"]).astype(np.float32), onehot]).astype(np.float32))
    cnt = float(mv.sum())
    G = np.asfortranarray(U @ A)
    Hh = np.maximum(G, 0.0)
    R = (Hh @ B) * W - T
    W2 = W * W
    first = float((R ** 2).sum() / cnt)
    print(f"polish init loss = {first:.5f}", flush=True)

    for ep in range(epochs):
        edits = 0
        for c in rng.permutation(H):
            v = B[c]
            r = (R * W) @ v
            norm = W2 @ (v * v)
            for j in rng.permutation(len(A)):
                best = 0.0
                sign = 0
                diff = None
                for step in (-1.0, 1.0):
                    if abs(A[j, c] + step) > L:
                        continue
                    delta = np.maximum(G[:, c] + step * U[:, j], 0.0) - Hh[:, c]
                    err = float(2.0 * (delta @ r) + (delta * delta) @ norm)
                    if err < best:
                        best, sign, diff = err, int(step), delta
                if best < 0.0:
                    edits += 1
                    G[:, c] += sign * U[:, j]
                    Hh[:, c] += diff
                    A[j, c] += sign
                    r += norm * diff
                    R += (diff[:, None] * v) * W
            col = Hh[:, c : c + 1] * W
            shift = np.clip(np.round(-(col * R).sum(0) / ((col * col).sum(0) + 1e-12)), -L - B[c], L - B[c])
            B[c] += shift
            R += col * shift
            edits += int(np.count_nonzero(shift))
        cur = float((R ** 2).sum() / cnt)
        print(f"polish epoch {ep + 1}/{epochs}  edits={edits}  loss={cur:.5f}", flush=True)
        if not edits:
            break

    out = dict(ck)
    out["A"] = A.astype(np.int8)
    out["B"] = B.astype(np.int8)
    return out, first, float((R ** 2).sum() / cnt)


def save_ckpt(path: str, ck: dict) -> None:
    np.savez(path, **dict(ck, meta=json.dumps(ck["meta"])))


def load_ckpt(path: str) -> dict:
    ck = dict(np.load(path, allow_pickle=False))
    ck["meta"] = json.loads(str(ck["meta"]))
    for k in ("T", "C", "K", "G", "sigma", "nq", "w"):
        ck[k] = float(ck[k])
    ck["N"] = int(ck["N"])
    return ck


def start_noise(ck: dict, seed: int, temp: float = 1.0) -> np.ndarray:
    sd = ck["sigma"] * temp * nscale(ck["nq"])
    return np.random.default_rng(int(seed)).normal(0.0, sd)


def denoise(ck: dict, labels: np.ndarray, x: np.ndarray, trace: bool = False):
    """Run N-step deterministic DDIM diffusion with staggered per-point writing clocks."""
    A = ck["A"].astype(np.float64)
    B = ck["B"].astype(np.float64)
    N = int(ck["N"])
    cl = clocks(N, ck["w"])
    x = np.array(x, dtype=np.float64)
    out = [x.copy()]
    for i in range(N):
        h = x @ A[:D] + A[D] * (i * ck["T"]) + A[D + 1 :][labels] * ck["C"]
        step_gain = (ck["K"] - ck["G"] * i) * (cl[i + 1] - cl[i]) * N
        x = x + np.maximum(h, 0.0) @ B * step_gain
        if trace:
            out.append(x.copy())
    return out if trace else x


def _smooth_stroke(pts: np.ndarray, passes: int = 2) -> np.ndarray:
    """Endpoint-preserving light Gaussian-like filter to remove [-4, 4] quantization micro-wiggles."""
    if len(pts) < 4 or passes <= 0:
        return pts
    out = pts.copy()
    for _ in range(passes):
        nxt = out.copy()
        nxt[1:-1] = 0.25 * out[:-2] + 0.50 * out[1:-1] + 0.25 * out[2:]
        out = nxt
    return out


def decode_glyph(state: np.ndarray, meta: dict, smooth_passes: int = 2) -> dict:
    """Decode one 76-d state vector -> {strokes: [P1, (P2)], anchor_above, anchor_below, pen_weight}."""
    g = float(meta["gain"])
    b0 = float(meta["b0"])
    slant = float(np.clip(state[0] / g, -0.55, 0.55))
    spread = float(np.clip(state[1] / g + b0, 0.14, 1.35))
    pen_w = float(np.clip(state[2], -0.6, 1.2))
    has_second = float(state[3]) > 0.0

    a_above = np.array([state[4], state[5]], dtype=np.float64)
    a_below = np.array([state[6], state[7]], dtype=np.float64)

    def unpack(vec: np.ndarray) -> np.ndarray:
        u = vec[0::2]
        y = vec[1::2]
        x = u * spread + slant * y
        return _smooth_stroke(np.column_stack([x, y]), passes=smooth_passes)

    p1 = unpack(state[NG : NG + 2 * K1])
    strokes = [p1]
    if has_second:
        p2 = unpack(state[NG + 2 * K1 : NG + 2 * K])
        if np.linalg.norm(p2[-1] - p2[0]) > 0.03 or np.ptp(p2, axis=0).max() > 0.03:
            strokes.append(p2)

    return {
        "strokes": strokes,
        "anchor_above": a_above,
        "anchor_below": a_below,
        "pen_weight": pen_w,
    }


def pack_weights_ascii(ck: dict) -> tuple[str, tuple[int, int]]:
    """Pack integer weights in [-4, 4] at 2 weights per printable ASCII character."""
    W = np.vstack([ck["A"], ck["B"].T]).astype(int)
    w = np.r_[W.ravel(), np.zeros(-W.size % 2, int)]
    v = (w + 4).reshape(2, len(w) // 2).T @ np.array([1, 9])
    s = bytes((45 + (v - 45) % 81).tolist()).decode("ascii")
    return s, W.shape
