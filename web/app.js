/*
 * QalamNegar — Apple Light Studio (Dastkhat)
 * Features:
 *   - First-visit Apple "Hello" 4-step onboarding + Returning-user "Welcome Back" screen
 *   - Auto-fading ghost guide on pointerdown (no accidental tracing!)
 *   - Dual dot anchors (above + below) for shared Persian skeletons (ب/پ/ت/ث/ن/ی, ح/ج/چ/خ)
 *   - Multi-stroke endpoint-constrained K=12 B-Spline fitting (preserves sharp corners & pen lifts)
 *   - Scannable QR Code, Social Share, and 1080x1350 Apple-style Shareable Handwriting Postcard
 */

(() => {
  "use strict";

  const K_MAIN = 28;
  const K_STUB = 12;
  const BASELINE_Y = 0.62;
  const UNIT_SCALE = 0.28;
  // Compact natural Persian letter width guides (prevents stretching tails across the screen!)
  const ENTRY_X = 0.58;
  const EXIT_X = 0.42;
  const PERSIAN_DIGITS = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"];

  const $ = (id) => document.getElementById(id);
  const toFaNum = (n) => String(n).replace(/\d/g, (d) => PERSIAN_DIGITS[Number(d)]);

  // Theme-aware Canvas Palette (Light Apple Studio vs Obsidian Dark Video Palette)
  function isDarkTheme() {
    return document.documentElement.getAttribute("data-theme") === "dark";
  }

  function getCanvasPalette() {
    if (isDarkTheme()) {
      return {
        ink: "#f5f6f8",
        guideDash: "rgba(255, 255, 255, 0.08)",
        baseline: "rgba(255, 255, 255, 0.18)",
        baselineLabel: "rgba(255, 255, 255, 0.44)",
        ghostRgb: "252, 252, 252",
        ghostAlpha: 0.11,
        ghostMarkAlpha: 0.14,
        entryDot: "#38d66b",
        entryText: "#4ade80",
        entryGrad0: "rgba(74, 222, 128, 0)",
        entryGrad1: "rgba(74, 222, 128, 0.34)",
        exitDot: "#5aa9ff",
        exitText: "#78b8ff",
        aboveRing: "#ffae42",
        aboveText: "#ffb347",
        belowRing: "#38d9eb",
        belowText: "#38d9eb",
        stitchGhost: "rgba(252, 252, 252, 0.20)",
        stitchBase: "rgba(255, 255, 255, 0.14)",
        miniBase: "rgba(255, 255, 255, 0.13)",
        cardOuter: "#12141a",
        cardBg: "#181a20",
        cardBorder: "#30333c",
        cardStageBg: "#1e2128",
        cardAccent: "#78b8ff",
        cardInk: "#fcfcfc",
        cardInk2: "#9a9ea8",
      };
    }
    return {
      ink: "#1d1d1f",
      guideDash: "rgba(29, 29, 31, 0.08)",
      baseline: "rgba(29, 29, 31, 0.18)",
      baselineLabel: "rgba(29, 29, 31, 0.42)",
      ghostRgb: "29, 29, 31",
      ghostAlpha: 0.082,
      ghostMarkAlpha: 0.11,
      entryDot: "#34c759",
      entryText: "#197a32",
      entryGrad0: "rgba(25, 122, 50, 0)",
      entryGrad1: "rgba(25, 122, 50, 0.30)",
      exitDot: "#0071ec",
      exitText: "#0062ce",
      aboveRing: "#ff9500",
      aboveText: "#b54700",
      belowRing: "#009fb3",
      belowText: "#006c7a",
      stitchGhost: "rgba(29, 29, 31, 0.18)",
      stitchBase: "rgba(29, 29, 31, 0.14)",
      miniBase: "rgba(29, 29, 31, 0.12)",
      cardOuter: "#f5f5f7",
      cardBg: "#ffffff",
      cardBorder: "#e5e5ea",
      cardStageBg: "#fafafc",
      cardAccent: "#0062ce",
      cardInk: "#1d1d1f",
      cardInk2: "#59595e",
    };
  }

  function redrawAllThemeCanvases() {
    if (state.inStudio) {
      renderDrawCanvas();
      renderRecordedTray();
    }
    const sheetOpen = !$("sheet-backdrop").hidden;
    if (sheetOpen) {
      if (!$("sheet-panel-menu").hidden) renderMatrix();
      if (!$("sheet-panel-share").hidden) renderShareCardCanvas();
      if (!$("sheet-panel-stitch").hidden) renderStitchedText();
    }
    if (!$("confirm-backdrop").hidden && state.pendingDelete) {
      renderMiniGlyphCanvas($("confirm-preview-canvas"), state.pendingDelete.sampleObj, {
        width: 132, height: 86, lineWidth: 3.1, padX: 16, padY: 12,
      });
    }
  }

  function syncThemeToggleButtons() {
    const dark = isDarkTheme();
    document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(dark));
      btn.setAttribute("aria-label", dark ? "تغییر به حالت روز" : "تغییر به حالت شب");
      btn.title = dark ? "تغییر به حالت روز" : "تغییر به حالت شب";
    });
  }

  function toggleTheme() {
    const next = isDarkTheme() ? "light" : "dark";
    const apply = () => {
      document.documentElement.setAttribute("data-theme", next);
      try { localStorage.setItem("qalam_theme", next); } catch { /* ignore */ }
      syncThemeToggleButtons();
      redrawAllThemeCanvases();
    };
    if (document.startViewTransition && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      document.startViewTransition(apply);
    } else {
      apply();
    }
  }

  const state = {
    spec: null,
    byKey: {},
    stats: null,
    apiBase: null,         // null = pure static mode (GitHub Pages); string = live collector API base
    writerId: null,        // Unique per-browser ID: isolates every person's handwriting!
    onbStep: 0,
    inStudio: false,

    currentIndex: 0,
    order: [],             // Personalized 75-class sequence (rarest globally first!)
    orderFromServer: false,
    showGhost: true,
    ghostOpacity: 1,       // Smoothly fades to 0 as soon as drawing starts!
    ghostAnimId: null,
    showSpline: true,
    anchorMode: null,      // null | "above" | "below"

    rawStrokes: [],
    activeStroke: null,
    fittedStrokes: [],
    joins: null,           // { entry: [x,y]|null, exit: [x,y]|null }
    anchors: { above: null, below: null },
    pointerType: "mouse",
    pendingDelete: null,   // { classId, sampleId, sampleObj, cls }
  };

  // ---------------------------------------------------------------------------
  // Faithful Zero-Ringing Curve Resampling (Preserves Sharp Teeth like س & ح!)
  // ---------------------------------------------------------------------------

  function resampleCurvature(pts, K = K_MAIN) {
    // Curvature-weighted resampling: points ALWAYS lie directly on the user's real stroke!
    // Zero least-squares inversion -> zero Gibbs ringing, zero backward loops, 100% faithful.
    if (!pts || pts.length === 0) return [];
    const arr = pts.map((p) => (Array.isArray(p) ? p : [p.x, p.y]));
    if (arr.length === 1) return Array.from({ length: K }, () => [arr[0][0], arr[0][1]]);

    const w = [0];
    for (let i = 1; i < arr.length; i++) {
      const dx = arr[i][0] - arr[i - 1][0];
      const dy = arr[i][1] - arr[i - 1][1];
      const ds = Math.hypot(dx, dy);
      let turn = 0;
      if (i < arr.length - 1) {
        const dx2 = arr[i + 1][0] - arr[i][0];
        const dy2 = arr[i + 1][1] - arr[i][1];
        const ds2 = Math.hypot(dx2, dy2);
        if (ds > 1e-6 && ds2 > 1e-6) {
          const cos = Math.max(-1, Math.min(1, (dx * dx2 + dy * dy2) / (ds * ds2)));
          turn = Math.acos(cos);
        }
      }
      w.push(w[i - 1] + ds + 0.055 * turn);
    }

    const total = w[w.length - 1];
    if (total < 1e-6) return Array.from({ length: K }, () => [arr[0][0], arr[0][1]]);

    const out = [];
    let j = 0;
    for (let i = 0; i < K; i++) {
      const target = (i / (K - 1)) * total;
      while (j < w.length - 2 && w[j + 1] < target) j++;
      const span = Math.max(w[j + 1] - w[j], 1e-9);
      const t = (target - w[j]) / span;
      out.push([
        Number((arr[j][0] + t * (arr[j + 1][0] - arr[j][0])).toFixed(4)),
        Number((arr[j][1] + t * (arr[j + 1][1] - arr[j][1])).toFixed(4)),
      ]);
    }
    return out;
  }

  function strokeArcLength(stroke) {
    let len = 0;
    for (let i = 1; i < stroke.length; i++) {
      len += Math.hypot(stroke[i].x - stroke[i - 1].x, stroke[i].y - stroke[i - 1].y);
    }
    return len;
  }

  function fitAllStrokes(rawStrokes) {
    return rawStrokes
      .filter((s) => s.length >= 2)
      .map((s) => resampleCurvature(s, strokeArcLength(s) < 0.30 ? K_STUB : K_MAIN))
      .filter((c) => c.length >= 2);
  }

  function computeJoinPoints(fittedStrokes, cls) {
    if (!fittedStrokes || fittedStrokes.length === 0) return null;
    const pts = fittedStrokes.flat();
    if (!pts.length) return null;

    const nearBase = pts.filter((p) => Math.abs(p[1]) <= 0.32);
    const pool = nearBase.length >= 3 ? nearBase : pts;

    let entry = null;
    let exit = null;
    if (cls.connect_right) {
      let best = pool[0];
      for (const p of pool) if (p[0] > best[0]) best = p;
      entry = [Number(best[0].toFixed(4)), Number(best[1].toFixed(4))];
    }
    if (cls.connect_left) {
      let best = pool[0];
      for (const p of pool) if (p[0] < best[0]) best = p;
      exit = [Number(best[0].toFixed(4)), Number(best[1].toFixed(4))];
    }
    return { entry, exit };
  }

  function trimConnectorTails(strokePolys, joinRight, joinLeft, tightness = 0.78) {
    // Principled flat-tail trimming: strips excess horizontal baseline runway added when
    // writing letters in isolation, restoring natural compact Persian cursive spacing!
    if (!strokePolys || strokePolys.length === 0 || (!joinRight && !joinLeft) || tightness <= 0.02) {
      return strokePolys;
    }
    // At tightness=0.78: keepRight ~ 0.05, keepLeft ~ 0.14; at tightness=0: untouched
    const keepR = 0.03 + (1 - tightness) * 0.35;
    const keepL = 0.10 + (1 - tightness) * 0.35;

    // Trim the longest stroke (main body touching baseline)
    let bestIdx = 0;
    let bestLen = -1;
    strokePolys.forEach((poly, idx) => {
      let l = 0;
      for (let i = 1; i < poly.length; i++) l += Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]);
      if (l > bestLen) { bestLen = l; bestIdx = idx; }
    });

    return strokePolys.map((poly, idx) => {
      if (idx !== bestIdx || poly.length < 6) return poly;
      const xs = poly.map((p) => p[0]);
      const minX = Math.min(...xs), maxX = Math.max(...xs);
      let startIdx = 0;
      if (joinRight && (maxX - poly[0][0]) < 0.16 && Math.abs(poly[0][1]) < 0.25) {
        const y0 = poly[0][1];
        let k = 0;
        while (k + 1 < poly.length - 3) {
          const dx = poly[k][0] - poly[k + 1][0];
          const dy = Math.abs(poly[k + 1][1] - poly[k][1]);
          if (Math.abs(poly[k + 1][1] - y0) < 0.11 && dx >= -0.015 && (dy / Math.max(Math.abs(dx), 1e-4) < 0.32 || Math.abs(dx) < 0.012)) {
            k++;
          } else break;
        }
        const targetX = poly[k][0] + keepR;
        while (startIdx < k && poly[startIdx][0] > targetX) startIdx++;
      }

      let endIdx = poly.length - 1;
      if (joinLeft && (poly[endIdx][0] - minX) < 0.16 && Math.abs(poly[endIdx][1]) < 0.25) {
        const ye = poly[endIdx][1];
        let k = endIdx;
        while (k - 1 > startIdx + 2) {
          const dx = poly[k - 1][0] - poly[k][0];
          const dy = Math.abs(poly[k - 1][1] - poly[k][1]);
          if (Math.abs(poly[k - 1][1] - ye) < 0.11 && dx >= -0.015 && (dy / Math.max(Math.abs(dx), 1e-4) < 0.32 || Math.abs(dx) < 0.012)) {
            k--;
          } else break;
        }
        const targetX = poly[k][0] - keepL;
        while (endIdx > k && poly[endIdx][0] < targetX) endIdx--;
      }

      if (endIdx - startIdx < 3) return poly;
      return poly.slice(startIdx, endIdx + 1);
    });
  }

  function strokeSmoothPolyline(ctx, pts, mapPt) {
    if (!pts || pts.length === 0) return;
    if (pts.length === 1) {
      const [px, py] = mapPt(pts[0][0], pts[0][1]);
      ctx.beginPath();
      ctx.arc(px, py, Math.max(2, ctx.lineWidth * 0.5), 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.beginPath();
    const [sx, sy] = mapPt(pts[0][0], pts[0][1]);
    ctx.moveTo(sx, sy);
    for (let i = 1; i < pts.length - 1; i++) {
      const [x1, y1] = mapPt(pts[i][0], pts[i][1]);
      const [x2, y2] = mapPt(pts[i + 1][0], pts[i + 1][1]);
      ctx.quadraticCurveTo(x1, y1, (x1 + x2) * 0.5, (y1 + y2) * 0.5);
    }
    const last = pts[pts.length - 1];
    const [lx, ly] = mapPt(last[0], last[1]);
    ctx.lineTo(lx, ly);
    ctx.stroke();
  }

  function estimateDualAnchors(fittedStrokes, hint, clsKey = "") {
    if (!fittedStrokes || fittedStrokes.length === 0 || hint === "none") {
      return { above: null, below: null };
    }
    const flat = fittedStrokes.flat();
    const xs = flat.map((p) => p[0]);
    const ys = flat.map((p) => p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    const cx = (minX + maxX) / 2;
    const w = maxX - minX;
    const h = maxY - minY;

    let abovePt = hint === "sarkesh"
      ? [Number((cx + 0.10).toFixed(4)), Number((minY - 0.12).toFixed(4))]
      : [Number(cx.toFixed(4)), Number((minY - 0.30).toFixed(4))];
    let belowPt = [Number(cx.toFixed(4)), Number((maxY + 0.30).toFixed(4))];

    // Inside-bowl Persian dots:
    // - ح / ج / چ (hah_iso, hah_fin): lower dot sits INSIDE the belly/bowl of ح!
    // - ن / ـن (nun_iso, nun_fin): dot sits neatly inside the upper opening of the bowl!
    if (clsKey === "hah_iso" || clsKey === "hah_fin") {
      belowPt = [Number((cx + 0.06 * w).toFixed(4)), Number((minY + 0.66 * h).toFixed(4))];
    } else if (clsKey === "nun_iso" || clsKey === "nun_fin") {
      abovePt = [Number(cx.toFixed(4)), Number((minY + 0.16 * h).toFixed(4))];
    }

    if (hint === "dot_both") return { above: abovePt, below: belowPt };
    if (hint === "dot_below") return { above: null, below: belowPt };
    return { above: abovePt, below: null };
  }

  function resolveRenderAnchor(sampleObj, strokeCtrls, mark, clsKey = "") {
    // CRITICAL: top marks ALWAYS use an above-stroke anchor; bottom marks ALWAYS use below-stroke!
    const isBottom = mark === "1b" || mark === "2b" || mark === "3b";
    const isSarkesh = mark === "sarkesh1" || mark === "sarkesh2";
    const auto = estimateDualAnchors(strokeCtrls, isSarkesh ? "sarkesh" : "dot_both", clsKey);

    if (sampleObj && sampleObj.anchors) {
      if (isBottom && sampleObj.anchors.below) return sampleObj.anchors.below;
      if (!isBottom && sampleObj.anchors.above) return sampleObj.anchors.above;
    }

    // Legacy single-anchor fallback: ONLY accept it if it sits on the correct side of the stroke!
    if (sampleObj && sampleObj.anchor) {
      const flat = strokeCtrls.flat();
      const midY = (Math.min(...flat.map((p) => p[1])) + Math.max(...flat.map((p) => p[1]))) / 2;
      const ay = sampleObj.anchor[1];
      if (isBottom && ay > midY) return sampleObj.anchor;
      if (!isBottom && ay < midY) return sampleObj.anchor;
    }

    return isBottom ? auto.below : auto.above;
  }

  // ---------------------------------------------------------------------------
  // Smooth Ghost Guide Fade Animation (vanishes the instant you start drawing)
  // ---------------------------------------------------------------------------

  function animateGhostTo(targetOpacity) {
    if (state.ghostAnimId) cancelAnimationFrame(state.ghostAnimId);
    const start = state.ghostOpacity;
    if (Math.abs(start - targetOpacity) < 0.01) {
      state.ghostOpacity = targetOpacity;
      renderDrawCanvas();
      return;
    }
    const t0 = performance.now();
    const dur = targetOpacity === 0 ? 110 : 220;
    const step = (now) => {
      const p = Math.min(1, (now - t0) / dur);
      const eased = 1 - (1 - p) * (1 - p);
      state.ghostOpacity = start + (targetOpacity - start) * eased;
      renderDrawCanvas();
      if (p < 1) state.ghostAnimId = requestAnimationFrame(step);
      else state.ghostAnimId = null;
    };
    state.ghostAnimId = requestAnimationFrame(step);
  }

  // ---------------------------------------------------------------------------
  // Onboarding & Returning "Welcome Back" Flows
  // ---------------------------------------------------------------------------

  function setOnbStep(targetStep) {
    const slides = document.querySelectorAll(".onb-slide");
    const dots = document.querySelectorAll(".page-dot");
    const clamped = Math.max(0, Math.min(slides.length - 1, targetStep));
    state.onbStep = clamped;

    slides.forEach((slide, idx) => {
      slide.classList.toggle("is-active", idx === clamped);
      slide.classList.toggle("is-past", idx < clamped);
      slide.setAttribute("aria-hidden", String(idx !== clamped));
    });
    dots.forEach((dot, idx) => {
      const active = idx === clamped;
      dot.classList.toggle("is-active", active);
      dot.setAttribute("aria-selected", String(active));
    });
    if (clamped === 3) setTimeout(() => $("onb-writer-input").focus(), 320);
  }

  function showWelcomeBackScreen() {
    const wb = $("welcome-back-shell");
    const writer = localStorage.getItem("qalam_writer") || "دوست من";
    const covered = state.stats ? state.stats.covered_classes : 0;
    const total = state.spec ? state.spec.total_classes : 70;

    $("wb-title").textContent = "همه چی آماده‌ست، بریم؟";
    $("wb-subtitle").textContent = covered > 0
      ? `خوش برگشتی ${writer} · تا الان ${toFaNum(covered)} از ${toFaNum(total)} رسم ثبت شده — از ادامه مسیر شروع می‌کنیم.`
      : `خوش برگشتی ${writer} · هر وقت آماده‌ای، شروع کنیم به نوشتن!`;

    wb.classList.remove("is-hidden", "is-leaving");
    $("onboarding-shell").classList.add("is-hidden");
    $("studio-shell").classList.add("is-hidden");
  }

  function openOnboardingFromWelcome() {
    const wb = $("welcome-back-shell");
    const onb = $("onboarding-shell");
    wb.classList.add("is-leaving");
    setTimeout(() => {
      wb.classList.add("is-hidden");
      wb.classList.remove("is-leaving");
      onb.classList.remove("is-hidden", "is-leaving");
      setOnbStep(0);
    }, 220);
  }

  const DEFAULT_CLOUD_API = "https://qalamnegar-api.aminmadani112.workers.dev";

  function resolveConfiguredApiBase() {
    const param = new URLSearchParams(window.location.search).get("api");
    if (param) return param.replace(/\/+$/, "");
    if (window.QALAM_API_URL) return String(window.QALAM_API_URL).replace(/\/+$/, "");
    // On GitHub Pages -> connect directly to live Cloudflare Worker + D1 collector!
    const host = window.location.hostname;
    if (host.endsWith(".github.io")) return DEFAULT_CLOUD_API;
    return "";
  }

  function buildEmptyStats(spec) {
    const counts = {};
    const samplesByClass = {};
    for (const c of spec.classes) {
      counts[String(c.id)] = 0;
      samplesByClass[String(c.id)] = [];
    }
    return {
      writer_id: state.writerId,
      total_samples: 0,
      covered_classes: 0,
      ready_classes: 0,
      target_per_class: 1,
      total_classes: spec.total_classes,
      counts,
      latest: {},
      samples_by_class: samplesByClass,
    };
  }

  function getOrCreateWriterId() {
    let wid = localStorage.getItem("qalam_writer_id");
    if (wid) return wid;
    // Seamless migration ONLY for the original browser that already completed onboarding as "amin"
    if (localStorage.getItem("qalam_onb_done") === "1" && localStorage.getItem("qalam_writer") === "amin") {
      wid = "owner_amin";
    } else {
      const arr = new Uint8Array(6);
      if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(arr);
      else for (let i = 0; i < 6; i++) arr[i] = Math.floor(Math.random() * 256);
      wid = "u_" + Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
    }
    localStorage.setItem("qalam_writer_id", wid);
    return wid;
  }

  function orderStoreKey() {
    return `qalam_order_${state.writerId}`;
  }

  function loadSavedOrder(total) {
    try {
      const raw = localStorage.getItem(orderStoreKey());
      if (!raw) return null;
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length === total && new Set(arr).size === total) {
        return arr.map(Number);
      }
    } catch { /* ignore */ }
    return null;
  }

  function saveOrder(order) {
    try {
      localStorage.setItem(orderStoreKey(), JSON.stringify(order));
    } catch { /* ignore */ }
  }

  function buildBalancedOrder(total, globalCounts = null) {
    const ids = Array.from({ length: total }, (_, i) => i);
    // Jitter spreads simultaneous visitors across the rarest glyphs instead of all hitting the same 1 letter
    const scored = ids.map((id) => {
      const base = globalCounts ? Number(globalCounts[String(id)] || 0) : 0;
      const jitter = globalCounts ? Math.random() * 1.8 : Math.random() * 100;
      return { id, score: base + jitter };
    });
    scored.sort((a, b) => a.score - b.score);
    return scored.map((x) => x.id);
  }

  function stepInOrder(delta) {
    if (!state.spec) return;
    const order = state.order && state.order.length === state.spec.total_classes
      ? state.order
      : state.spec.classes.map((c) => c.id);
    const pos = order.indexOf(state.currentIndex);
    const nextPos = (((pos >= 0 ? pos : 0) + delta) % order.length + order.length) % order.length;
    selectClassAnimated(order[nextPos], true);
  }

  function localStoreKey() {
    return `qalam_my_samples_${state.writerId}`;
  }

  function pendingQueueKey() {
    return `qalam_pending_sync_${state.writerId}`;
  }

  function loadPendingQueue() {
    try {
      const raw = localStorage.getItem(pendingQueueKey());
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function savePendingQueue(queue) {
    try {
      localStorage.setItem(pendingQueueKey(), JSON.stringify(queue.slice(-150)));
    } catch { /* ignore quota errors */ }
  }

  function enqueuePendingUpload(localId, payload) {
    const queue = loadPendingQueue();
    queue.push({ local_id: localId, payload });
    savePendingQueue(queue);
  }

  function removePendingUpload(localId) {
    if (!localId) return;
    const queue = loadPendingQueue();
    const next = queue.filter((item) => item.local_id !== localId);
    if (next.length !== queue.length) savePendingQueue(next);
  }

  function promoteLocalSampleId(cid, localId, serverSampleId) {
    if (!serverSampleId) return;
    const k = String(cid);
    const cache = loadLocalCache();
    const list = Array.isArray(cache.samples_by_class[k]) ? cache.samples_by_class[k] : [];
    for (const item of list) {
      if (item.sample_id === localId) item.sample_id = serverSampleId;
    }
    if (cache.latest[k] && cache.latest[k].sample_id === localId) {
      cache.latest[k].sample_id = serverSampleId;
    }
    persistLocalCache(cache);

    // Promote in-memory state.stats silently (zero canvas/UI disruption!)
    if (state.stats && state.stats.samples_by_class && Array.isArray(state.stats.samples_by_class[k])) {
      for (const item of state.stats.samples_by_class[k]) {
        if (item.sample_id === localId) item.sample_id = serverSampleId;
      }
      if (state.stats.latest && state.stats.latest[k] && state.stats.latest[k].sample_id === localId) {
        state.stats.latest[k].sample_id = serverSampleId;
      }
    }
  }

  let syncingPending = false;
  let retryTimer = null;
  async function flushPendingUploads() {
    if (syncingPending || state.apiBase === null) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    if (loadPendingQueue().length === 0) return;

    syncingPending = true;
    clearTimeout(retryTimer);

    try {
      while (true) {
        const queue = loadPendingQueue();
        if (queue.length === 0) break;
        const head = queue[0];
        const bodyStr = JSON.stringify(head.payload);

        try {
          const res = await fetch(`${state.apiBase}/api/samples`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: bodyStr,
            keepalive: bodyStr.length < 48000,
          });
          if (!res.ok) throw new Error(`HTTP_${res.status}`);
          const savedData = await res.json().catch(() => ({}));
          removePendingUpload(head.local_id);
          if (savedData.sample_id) {
            promoteLocalSampleId(head.payload.class_id, head.local_id, savedData.sample_id);
          }
        } catch {
          // Network hiccup: pause cleanly and retry automatically in background
          retryTimer = setTimeout(() => { flushPendingUploads(); }, 8000);
          break;
        }
      }
    } finally {
      syncingPending = false;
    }
  }

  function makeLocalSampleId() {
    return "loc_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
  }

  function normalizeSampleItem(item) {
    if (!item || typeof item !== "object") return null;
    if (!item.sample_id) item.sample_id = makeLocalSampleId();
    return item;
  }

  function loadLocalCache() {
    try {
      const raw = localStorage.getItem(localStoreKey());
      const parsed = raw ? JSON.parse(raw) : { counts: {}, latest: {}, samples_by_class: {}, total_samples: 0 };
      if (!parsed.samples_by_class || typeof parsed.samples_by_class !== "object") {
        parsed.samples_by_class = {};
        // One-time migration from legacy latest-only cache
        for (const [k, obj] of Object.entries(parsed.latest || {})) {
          if (obj) parsed.samples_by_class[k] = [normalizeSampleItem({ ...obj })];
        }
      }
      return parsed;
    } catch {
      return { counts: {}, latest: {}, samples_by_class: {}, total_samples: 0 };
    }
  }

  function persistLocalCache(cache) {
    try {
      localStorage.setItem(localStoreKey(), JSON.stringify(cache));
    } catch {
      // Ignore quota errors if localStorage is full; server still has full copy
    }
  }

  function saveLocalSample(cid, sampleObj) {
    const cache = loadLocalCache();
    const k = String(cid);
    const item = normalizeSampleItem({ ...sampleObj });
    if (!Array.isArray(cache.samples_by_class[k])) cache.samples_by_class[k] = [];
    // Avoid duplicates if same sample_id already exists
    const idx = cache.samples_by_class[k].findIndex((s) => s.sample_id === item.sample_id);
    if (idx >= 0) cache.samples_by_class[k][idx] = item;
    else cache.samples_by_class[k].push(item);

    cache.counts[k] = cache.samples_by_class[k].length;
    cache.latest[k] = cache.samples_by_class[k][cache.samples_by_class[k].length - 1];
    cache.total_samples = Object.values(cache.counts).reduce((a, b) => a + b, 0);
    persistLocalCache(cache);
    return item;
  }

  function deleteLocalSample(cid, sampleId) {
    const cache = loadLocalCache();
    const k = String(cid);
    const list = Array.isArray(cache.samples_by_class[k]) ? cache.samples_by_class[k] : [];
    const next = list.filter((s) => s.sample_id !== sampleId);
    cache.samples_by_class[k] = next;
    cache.counts[k] = next.length;
    if (next.length > 0) cache.latest[k] = next[next.length - 1];
    else delete cache.latest[k];
    cache.total_samples = Object.values(cache.counts).reduce((a, b) => a + b, 0);
    persistLocalCache(cache);
  }

  function mergeStatsWithLocal(serverStats, serverAuthoritative = false) {
    const cache = loadLocalCache();
    const mergedSamples = {};
    const mergedCounts = {};
    const mergedLatest = {};

    const classIds = state.spec ? state.spec.classes.map((c) => String(c.id)) : Object.keys(serverStats.counts || {});
    for (const k of classIds) {
      let list = [];
      if (serverAuthoritative && serverStats.samples_by_class && Array.isArray(serverStats.samples_by_class[k])) {
        // Server is authoritative for synced samples; keep only unsynced offline `loc_*` items
        const serverList = serverStats.samples_by_class[k].map((s) => normalizeSampleItem({ ...s }));
        const offlineOnly = (cache.samples_by_class[k] || []).filter((s) => String(s.sample_id || "").startsWith("loc_"));
        list = [...serverList, ...offlineOnly];
      } else {
        const serverList = (serverStats.samples_by_class && Array.isArray(serverStats.samples_by_class[k]))
          ? serverStats.samples_by_class[k].map((s) => normalizeSampleItem({ ...s }))
          : (serverStats.latest && serverStats.latest[k] ? [normalizeSampleItem({ ...serverStats.latest[k] })] : []);
        const localList = Array.isArray(cache.samples_by_class[k])
          ? cache.samples_by_class[k].map((s) => normalizeSampleItem({ ...s }))
          : [];
        const byId = new Map();
        for (const s of serverList) byId.set(s.sample_id, s);
        for (const s of localList) if (!byId.has(s.sample_id)) byId.set(s.sample_id, s);
        list = Array.from(byId.values());
      }
      mergedSamples[k] = list;
      mergedCounts[k] = list.length;
      if (list.length > 0) mergedLatest[k] = list[list.length - 1];
    }

    const covered = Object.values(mergedCounts).filter((v) => v > 0).length;
    const total = Object.values(mergedCounts).reduce((a, b) => a + b, 0);

    // Keep local cache cleanly synchronized when server responded
    if (serverAuthoritative) {
      persistLocalCache({
        counts: mergedCounts,
        latest: mergedLatest,
        samples_by_class: mergedSamples,
        total_samples: total,
      });
    }

    return {
      ...serverStats,
      counts: mergedCounts,
      latest: mergedLatest,
      samples_by_class: mergedSamples,
      covered_classes: covered,
      total_samples: total,
    };
  }

  function enterStudio(fromElement) {
    const inputName = ($("onb-writer-input").value || "").trim();
    const saved = localStorage.getItem("qalam_writer");
    const name = (fromElement === "onb" ? inputName : (saved || inputName)) || "دوست من";
    localStorage.setItem("qalam_writer", name);
    localStorage.setItem("qalam_onb_done", "1");
    $("sheet-writer-input").value = name;
    $("onb-writer-input").value = name;

    const leavingEl = fromElement === "wb" ? $("welcome-back-shell") : $("onboarding-shell");
    const studio = $("studio-shell");
    state.inStudio = true;

    leavingEl.classList.add("is-leaving");
    studio.classList.remove("is-hidden");
    studio.classList.add("is-entering");

    requestAnimationFrame(() => {
      resizeCanvas($("draw-canvas"));
      renderDrawCanvas();
      requestAnimationFrame(() => studio.classList.remove("is-entering"));
    });

    setTimeout(() => {
      leavingEl.classList.add("is-hidden");
      leavingEl.classList.remove("is-leaving");
    }, 380);
  }

  // ---------------------------------------------------------------------------
  // Writing Canvas Rendering
  // ---------------------------------------------------------------------------

  function canvasMetrics(canvas) {
    const rect = canvas.getBoundingClientRect();
    const w = rect.width || 680;
    const h = rect.height || 380;
    return { w, h, ox: w * 0.5, oy: h * BASELINE_Y, scale: h * UNIT_SCALE };
  }

  function pxToNorm(canvas, clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const m = canvasMetrics(canvas);
    return {
      x: Number(((clientX - rect.left - m.ox) / m.scale).toFixed(4)),
      y: Number(((clientY - rect.top - m.oy) / m.scale).toFixed(4)),
    };
  }

  function normToPx(m, nx, ny) {
    return [m.ox + nx * m.scale, m.oy + ny * m.scale];
  }

  function resizeCanvas(canvas) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function renderDrawCanvas() {
    const canvas = $("draw-canvas");
    if (!canvas || !state.spec) return;
    const m = canvasMetrics(canvas);
    const ctx = canvas.getContext("2d");
    const cls = state.spec.classes[state.currentIndex];
    const pal = getCanvasPalette();

    ctx.clearRect(0, 0, m.w, m.h);

    // Subtle ascender / descender guides
    ctx.save();
    ctx.setLineDash([4, 7]);
    ctx.strokeStyle = pal.guideDash;
    ctx.lineWidth = 1;
    const yAsc = m.oy - m.scale * 1.15;
    const yDesc = m.oy + m.scale * 0.62;
    ctx.beginPath();
    ctx.moveTo(28, yAsc); ctx.lineTo(m.w - 28, yAsc);
    ctx.moveTo(28, yDesc); ctx.lineTo(m.w - 28, yDesc);
    ctx.stroke();
    ctx.restore();

    // Primary Baseline Hairline
    ctx.strokeStyle = pal.baseline;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(28, m.oy);
    ctx.lineTo(m.w - 28, m.oy);
    ctx.stroke();

    ctx.fillStyle = pal.baselineLabel;
    ctx.font = '13px "Dastkhat", "Noto Sans Arabic", sans-serif';
    ctx.textAlign = "right";
    ctx.fillText("خط کرسی", m.w - 30, m.oy - 8);

    // Ghost Glyph Guide: ALWAYS dotless & sarkeshless, and fades to 0 the instant drawing starts!
    if (state.showGhost && state.ghostOpacity > 0.005) {
      drawCleanGhostGlyph(ctx, cls, m, state.ghostOpacity, pal);
    }

    // Compact Connection Cues (close to center so writers don't stretch letters!)
    if (cls.connect_right) {
      const ex = m.w * ENTRY_X;
      ctx.save();
      const grad = ctx.createLinearGradient(ex + 54, m.oy, ex, m.oy);
      grad.addColorStop(0, pal.entryGrad0);
      grad.addColorStop(1, pal.entryGrad1);
      ctx.strokeStyle = grad;
      ctx.lineWidth = 3.5;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(Math.min(m.w - 32, ex + 52), m.oy);
      ctx.lineTo(ex, m.oy);
      ctx.stroke();
      ctx.restore();
      drawAnchor(ctx, ex, m.oy, pal.entryDot, pal.entryText, "از راست");
    }
    if (cls.connect_left) {
      drawAnchor(ctx, m.w * EXIT_X, m.oy, pal.exitDot, pal.exitText, "به چپ");
    }

    // Always render the user's EXACT smooth pen strokes (supports single-dot taps for mark_2dot/3dot!)
    const allStrokes = state.activeStroke ? [...state.rawStrokes, state.activeStroke] : state.rawStrokes;
    ctx.save();
    ctx.strokeStyle = pal.ink;
    ctx.fillStyle = pal.ink;
    ctx.lineWidth = 5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const stroke of allStrokes) {
      if (stroke.length < 1) continue;
      strokeSmoothPolyline(ctx, stroke.map((p) => [p.x, p.y]), (nx, ny) => normToPx(m, nx, ny));
    }
    if (!state.activeStroke && state.joins) {
      if (state.joins.entry) {
        const [jx, jy] = normToPx(m, state.joins.entry[0], state.joins.entry[1]);
        ctx.fillStyle = pal.entryDot;
        ctx.beginPath(); ctx.arc(jx, jy, 4, 0, Math.PI * 2); ctx.fill();
      }
      if (state.joins.exit) {
        const [jx, jy] = normToPx(m, state.joins.exit[0], state.joins.exit[1]);
        ctx.fillStyle = pal.exitDot;
        ctx.beginPath(); ctx.arc(jx, jy, 4, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.restore();

    // Dual Dot/Sarkesh Anchors (Above & Below/Inside shown independently!)
    if (state.fittedStrokes.length > 0 && cls.mark_hint !== "none") {
      const est = estimateDualAnchors(state.fittedStrokes, cls.mark_hint, cls.key);
      const above = state.anchors.above || est.above;
      const below = state.anchors.below || est.below;
      const isHahBowl = cls.key === "hah_iso" || cls.key === "hah_fin";
      if (above) {
        drawMarkPin(ctx, ...normToPx(m, above[0], above[1]), pal.aboveRing, pal.aboveText, cls.mark_hint === "sarkesh" ? "سرکش" : "نقطه بالا", -12);
      }
      if (below) {
        drawMarkPin(ctx, ...normToPx(m, below[0], below[1]), pal.belowRing, pal.belowText, isHahBowl ? "نقطه داخل" : "نقطه پایین", 20);
      }
    }

    $("paper-hint").classList.toggle("is-hidden", allStrokes.length > 0);
  }

  function drawCleanGhostGlyph(ctx, cls, m, opacity, pal = getCanvasPalette()) {
    ctx.save();
    const alpha = pal.ghostAlpha * opacity;

    // Custom clean vector ghosts for personal marks (sarkesh, double sarkesh, madd, 2-dot, 3-dot)
    if (cls.group === "marks") {
      ctx.strokeStyle = `rgba(${pal.ghostRgb}, ${(pal.ghostMarkAlpha * opacity).toFixed(4)})`;
      ctx.fillStyle = `rgba(${pal.ghostRgb}, ${(pal.ghostMarkAlpha * opacity).toFixed(4)})`;
      ctx.lineWidth = Math.max(8, m.scale * 0.11);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      const pt = (nx, ny) => normToPx(m, nx, ny);
      if (cls.key === "mark_sarkesh1" || cls.key === "mark_sarkesh2") {
        ctx.beginPath();
        ctx.moveTo(...pt(0.42, -0.58));
        ctx.lineTo(...pt(-0.36, -0.10));
        if (cls.key === "mark_sarkesh2") {
          ctx.moveTo(...pt(0.42, -0.88));
          ctx.lineTo(...pt(-0.32, -0.42));
        }
        ctx.stroke();
      } else if (cls.key === "mark_madd") {
        ctx.beginPath();
        ctx.moveTo(...pt(-0.46, -0.30));
        ctx.quadraticCurveTo(...pt(-0.16, -0.62), ...pt(0.0, -0.34));
        ctx.quadraticCurveTo(...pt(0.18, -0.06), ...pt(0.46, -0.38));
        ctx.stroke();
      } else if (cls.key === "mark_2dot") {
        ctx.beginPath(); ctx.arc(...pt(-0.18, -0.35), m.scale * 0.09, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(...pt(0.18, -0.35), m.scale * 0.09, 0, Math.PI * 2); ctx.fill();
      } else if (cls.key === "mark_3dot") {
        ctx.beginPath(); ctx.arc(...pt(-0.22, -0.22), m.scale * 0.085, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(...pt(0.22, -0.22), m.scale * 0.085, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(...pt(0.0, -0.50), m.scale * 0.085, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
      return;
    }

    // For ک/گ (sarkeshless), draw clean vector ghost bodies with ZERO sarkesh!
    if (cls.key && cls.key.startsWith("kaf_")) {
      ctx.strokeStyle = `rgba(${pal.ghostRgb}, ${alpha.toFixed(4)})`;
      ctx.lineWidth = Math.max(10, m.scale * 0.13);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      const pt = (nx, ny) => normToPx(m, nx, ny);
      ctx.beginPath();
      if (cls.key === "kaf_iso") {
        // Vertical stem on right -> flat bowl on baseline -> gentle upturn on left (no sarkesh!)
        ctx.moveTo(...pt(0.52, -0.95));
        ctx.lineTo(...pt(0.52, -0.04));
        ctx.quadraticCurveTo(...pt(0.50, 0.04), ...pt(0.32, 0.04));
        ctx.lineTo(...pt(-0.42, 0.04));
        ctx.quadraticCurveTo(...pt(-0.66, 0.02), ...pt(-0.66, -0.26));
      } else if (cls.key === "kaf_init") {
        // Slanted initial kaf body -> joins baseline going left (no sarkesh!)
        ctx.moveTo(...pt(0.28, -0.82));
        ctx.quadraticCurveTo(...pt(0.38, -0.35), ...pt(0.18, -0.02));
        ctx.lineTo(...pt(-0.62, 0.0));
      } else if (cls.key === "kaf_med") {
        // Right join -> up-right stem -> smooth return onto left baseline (no sarkesh!)
        ctx.moveTo(...pt(0.68, 0.0));
        ctx.lineTo(...pt(0.18, 0.0));
        ctx.lineTo(...pt(0.34, -0.80));
        ctx.moveTo(...pt(0.34, -0.80));
        ctx.quadraticCurveTo(...pt(0.18, -0.32), ...pt(0.02, 0.0));
        ctx.lineTo(...pt(-0.68, 0.0));
      } else if (cls.key === "kaf_fin") {
        // Right join -> vertical stem up -> back down into wide bowl (no sarkesh!)
        ctx.moveTo(...pt(0.76, 0.0));
        ctx.lineTo(...pt(0.46, 0.0));
        ctx.lineTo(...pt(0.46, -0.95));
        ctx.moveTo(...pt(0.46, -0.04));
        ctx.lineTo(...pt(-0.46, 0.02));
        ctx.quadraticCurveTo(...pt(-0.70, 0.0), ...pt(-0.70, -0.28));
      }
      ctx.stroke();
      ctx.restore();
      return;
    }

    // For all other rasms, render the dotless canonical Unicode glyph (`cls.display`: ٮ, ڡ, ٯ, ں, ح, س, ...)
    ctx.fillStyle = `rgba(${pal.ghostRgb}, ${alpha.toFixed(4)})`;
    ctx.font = `400 ${Math.round(m.scale * 1.55)}px "Dastkhat", "Noto Naskh Arabic", serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(cls.display, m.ox, m.oy + m.scale * 0.04);
    ctx.restore();
  }

  function detectAccidentalMark(stroke, cls) {
    // If the user already drew the base body and then by muscle memory puts a dot, 2-dot dash,
    // 3-dot caret, sarkesh (ک/گ), or madd (آ), automatically strip it from the body and store
    // its exact position as the dot/sarkesh anchor!
    if (state.rawStrokes.length === 0 || !cls || cls.mark_hint === "none") return null;

    const bodyPts = state.rawStrokes.flat();
    const bXs = bodyPts.map((p) => p.x), bYs = bodyPts.map((p) => p.y);
    const bMinY = Math.min(...bYs), bMaxY = Math.max(...bYs);
    const bMidY = (bMinY + bMaxY) / 2;

    const sXs = stroke.map((p) => p.x), sYs = stroke.map((p) => p.y);
    const sW = Math.max(...sXs) - Math.min(...sXs);
    const sH = Math.max(...sYs) - Math.min(...sYs);
    const cx = Number(((Math.min(...sXs) + Math.max(...sXs)) / 2).toFixed(4));
    const cy = Number(((Math.min(...sYs) + Math.max(...sYs)) / 2).toFixed(4));
    const sLen = strokeArcLength(stroke);

    // Minimum Euclidean distance between new stroke and existing body
    let minDist = Infinity;
    for (const p of stroke) {
      for (const b of bodyPts) {
        const d = Math.hypot(p.x - b.x, p.y - b.y);
        if (d < minDist) minDist = d;
      }
    }

    // 1. Accidental Sarkesh on ک / گ
    if (cls.mark_hint === "sarkesh") {
      const inUpperZone = cy < bMinY + (bMaxY - bMinY) * 0.55;
      const isShortDiag = sLen < 1.05 && sH < 0.72;
      if (inUpperZone && isShortDiag) {
        return { side: "above", pt: [cx, cy], msg: "سرکش خودکار جدا شد و جایش ثبت شد" };
      }
      return null;
    }

    // 2. Accidental Madd (~) on آ
    if (cls.key === "alef_iso" && cy < bMinY + 0.14 && sW > sH * 1.15 && sLen < 0.9) {
      return { side: "above", pt: [cx, cy], msg: "کلاه «آ» خودکار جدا شد و جایش ثبت شد" };
    }

    // 3. Single tap or tiny dot / 2-dot dash / 3-dot caret (^)
    const isTap = stroke.length <= 2 || sLen < 0.08;
    const isSmallFloatingMark = sLen < 0.48 && Math.max(sW, sH) < 0.38 && (minDist > 0.07 || cy < bMinY - 0.04 || cy > bMaxY + 0.04);
    if (!isTap && !isSmallFloatingMark) return null;

    const isAbove = cy < bMidY;
    if (cls.mark_hint === "dot_above" && (isAbove || isTap)) {
      return { side: "above", pt: [cx, cy], msg: "نقطه خودکار جدا شد و محل نقطه بالا ثبت شد" };
    }
    if (cls.mark_hint === "dot_below" && (!isAbove || isTap)) {
      return { side: "below", pt: [cx, cy], msg: "نقطه خودکار جدا شد و محل نقطه پایین ثبت شد" };
    }
    if (cls.mark_hint === "dot_both") {
      return isAbove
        ? { side: "above", pt: [cx, cy], msg: "نقطه خودکار جدا شد و محل نقطه بالا ثبت شد" }
        : { side: "below", pt: [cx, cy], msg: "نقطه خودکار جدا شد و محل نقطه پایین ثبت شد" };
    }
    return null;
  }

  function drawAnchor(ctx, x, y, dotColor, textColor, label) {
    ctx.save();
    ctx.fillStyle = dotColor;
    ctx.globalAlpha = 0.14;
    ctx.beginPath(); ctx.arc(x, y, 13, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath(); ctx.arc(x, y, 4.5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = textColor;
    ctx.font = '12px "Dastkhat", "Noto Sans Arabic", sans-serif';
    ctx.textAlign = "center";
    ctx.fillText(label, x, y + 24);
    ctx.restore();
  }

  function drawMarkPin(ctx, x, y, ringColor, textColor, label, labelDy) {
    ctx.save();
    ctx.strokeStyle = ringColor;
    ctx.fillStyle = textColor;
    ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.arc(x, y, 7.5, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(x, y, 2.7, 0, Math.PI * 2); ctx.fill();
    ctx.font = '12px "Dastkhat", "Noto Sans Arabic", sans-serif';
    ctx.textAlign = "center";
    ctx.fillText(label, x, y + labelDy);
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // Pointer Events (Mouse + Touch + Stylus)
  // ---------------------------------------------------------------------------

  function bindCanvasEvents() {
    const canvas = $("draw-canvas");

    canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      state.pointerType = e.pointerType || "mouse";
      const pt = pxToNorm(canvas, e.clientX, e.clientY);

      if (state.anchorMode === "above" || state.anchorMode === "below") {
        state.anchors[state.anchorMode] = [pt.x, pt.y];
        const msg = state.anchorMode === "above" ? "محل نقطه بالا ثبت شد" : "محل نقطه پایین ثبت شد";
        setAnchorMode(null);
        renderDrawCanvas();
        showToast(msg);
        return;
      }

      // Immediately fade out ghost reference so writer draws naturally without tracing!
      animateGhostTo(0);
      state.activeStroke = [{ x: pt.x, y: pt.y, t: Math.round(e.timeStamp), p: Number((e.pressure || 0.5).toFixed(3)) }];
      renderDrawCanvas();
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!state.activeStroke) return;
      e.preventDefault();
      const events = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [e];
      for (const ev of events) {
        const pt = pxToNorm(canvas, ev.clientX, ev.clientY);
        const last = state.activeStroke[state.activeStroke.length - 1];
        if (Math.hypot(pt.x - last.x, pt.y - last.y) >= 0.011) {
          state.activeStroke.push({ x: pt.x, y: pt.y, t: Math.round(ev.timeStamp), p: Number((ev.pressure || 0.5).toFixed(3)) });
        }
      }
      renderDrawCanvas();
    });

    const endStroke = () => {
      if (!state.activeStroke) return;
      const cls = state.spec.classes[state.currentIndex];
      const autoMark = detectAccidentalMark(state.activeStroke, cls);
      const allowDotTap = cls.key === "mark_2dot" || cls.key === "mark_3dot";
      if (autoMark) {
        state.anchors[autoMark.side] = autoMark.pt;
        showToast(autoMark.msg);
      } else if (state.activeStroke.length >= 2 || allowDotTap) {
        // Duplicate single tap point so downstream 2-point handlers treat it cleanly as a dot
        const st = state.activeStroke.length === 1
          ? [state.activeStroke[0], { ...state.activeStroke[0], x: Number((state.activeStroke[0].x + 0.004).toFixed(4)) }]
          : state.activeStroke;
        state.rawStrokes.push(st);
        state.fittedStrokes = fitAllStrokes(state.rawStrokes);
        state.joins = computeJoinPoints(state.fittedStrokes, cls);
        updateDockState();
      } else if (state.rawStrokes.length === 0) {
        animateGhostTo(1);
      }
      state.activeStroke = null;
      renderDrawCanvas();
    };

    canvas.addEventListener("pointerup", endStroke);
    canvas.addEventListener("pointercancel", endStroke);
  }

  function clearCanvas() {
    state.rawStrokes = [];
    state.activeStroke = null;
    state.fittedStrokes = [];
    state.joins = null;
    state.anchors = { above: null, below: null };
    setAnchorMode(null);
    updateDockState();
    animateGhostTo(1);
  }

  function undoLastStroke() {
    if (state.rawStrokes.length === 0) return;
    state.rawStrokes.pop();
    const cls = state.spec.classes[state.currentIndex];
    state.fittedStrokes = fitAllStrokes(state.rawStrokes);
    state.joins = computeJoinPoints(state.fittedStrokes, cls);
    updateDockState();
    if (state.rawStrokes.length === 0) animateGhostTo(1);
    else renderDrawCanvas();
  }

  function setAnchorMode(mode) {
    state.anchorMode = mode;
    $("paper-stage").classList.toggle("is-anchor-mode", Boolean(mode));
    const btnA = $("btn-anchor-above");
    const btnB = $("btn-anchor-below");
    btnA.classList.toggle("is-armed", mode === "above");
    btnA.setAttribute("aria-pressed", String(mode === "above"));
    btnB.classList.toggle("is-armed-teal", mode === "below");
    btnB.setAttribute("aria-pressed", String(mode === "below"));

    const cls = state.spec && state.spec.classes[state.currentIndex];
    const isHahBowl = cls && (cls.key === "hah_iso" || cls.key === "hah_fin");
    const aboveBase = cls && cls.mark_hint === "sarkesh" ? "سرکش" : (cls && cls.mark_hint === "dot_both" ? "نقطه بالا" : "نقطه");
    $("btn-anchor-above-text").textContent = mode === "above" ? "روی بوم بزن" : aboveBase;
    $("btn-anchor-below-text").textContent = mode === "below" ? "روی بوم بزن" : (isHahBowl ? "نقطه داخل" : "نقطه پایین");
  }

  // ---------------------------------------------------------------------------
  // Studio Prompts & Saving
  // ---------------------------------------------------------------------------

  function buildPromptCopy(cls) {
    const glyph = cls.display_alt || cls.display;
    if (cls.group === "digits") return `رقم «${glyph}» را بنویس`;
    if (cls.group === "marks") return `${cls.title_fa} را بکش`;
    const dotNote = cls.mark_hint === "sarkesh" ? " بدون سرکش" : cls.mark_hint !== "none" ? " بدون نقطه" : "";
    return `حرف «${glyph}» را${dotNote} بکش`;
  }

  function updateStudioPrompt() {
    if (!state.spec) return;
    const cls = state.spec.classes[state.currentIndex];
    const cnt = state.stats ? (state.stats.counts[String(cls.id)] || 0) : 0;

    const order = state.order && state.order.length === state.spec.total_classes ? state.order : null;
    const stepPos = order ? Math.max(0, order.indexOf(cls.id)) : cls.id;
    $("step-counter").textContent = `${toFaNum(stepPos + 1)} از ${toFaNum(state.spec.total_classes)}`;
    $("prompt-kicker").textContent = `${cls.title_fa} · ${cnt > 0 ? `${toFaNum(cnt)} نمونه ثبت شده` : "هنوز ثبت نشده"}`;
    $("prompt-heading").textContent = buildPromptCopy(cls);

    const cues = [];
    if (cls.examples && cls.examples.length) cues.push(`<span>مثل: ${cls.examples.join(" · ")}</span>`);
    if (cls.connect_right) cues.push('<span class="cue-pill"><span class="dot-ind dot-green"></span>از راست وصل</span>');
    if (cls.connect_left) cues.push('<span class="cue-pill"><span class="dot-ind dot-blue"></span>به چپ وصل</span>');
    $("prompt-sub").innerHTML = cues.join("");

    // Show appropriate anchor buttons (above, below, or both!) + wrapper pill
    const showAbove = cls.mark_hint === "dot_above" || cls.mark_hint === "dot_both" || cls.mark_hint === "sarkesh";
    const showBelow = cls.mark_hint === "dot_below" || cls.mark_hint === "dot_both";
    $("btn-anchor-above").hidden = !showAbove;
    $("btn-anchor-below").hidden = !showBelow;
    if ($("dock-anchors")) $("dock-anchors").hidden = !(showAbove || showBelow);
    setAnchorMode(null);

    const covered = state.stats ? state.stats.covered_classes : 0;
    const frac = Math.max((stepPos + 1) / state.spec.total_classes, covered / state.spec.total_classes);
    $("top-progress-bar").style.transform = `scaleX(${Math.min(1, frac)})`;

    $("paper-hint").textContent = cls.group === "marks"
      ? "فقط همین علامت را وسط بوم با سبک دستخط خودت بکش"
      : cls.connect_right || cls.connect_left
      ? "به اندازه طبیعی خودت بنویس — نیازی نیست خط اتصال را خیلی بکشی"
      : "با دستخط خودت بکش (با شروع نوشتن الگو محو می‌شود)";

    updateDockState();
    renderRecordedTray();
  }

  // ---------------------------------------------------------------------------
  // Recorded Samples Preview Tray & In-App Apple Delete Confirmation
  // ---------------------------------------------------------------------------

  function getSamplePolys(sampleObj) {
    if (!sampleObj) return [];
    if (Array.isArray(sampleObj.raw_strokes) && sampleObj.raw_strokes.length) return sampleObj.raw_strokes;
    if (Array.isArray(sampleObj.ctrl_strokes) && sampleObj.ctrl_strokes.length) return sampleObj.ctrl_strokes;
    if (Array.isArray(sampleObj.ctrl) && sampleObj.ctrl.length) return [sampleObj.ctrl];
    return [];
  }

  function renderMiniGlyphCanvas(canvas, sampleObj, opts = {}) {
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const w = opts.width || canvas.clientWidth || 96;
    const h = opts.height || canvas.clientHeight || 72;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const polys = getSamplePolys(sampleObj);
    if (!polys.length) return;
    const flat = polys.flat();
    if (!flat.length) return;

    const xs = flat.map((p) => p[0]);
    const ys = flat.map((p) => p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys, -0.35), maxY = Math.max(...ys, 0.25);
    const padX = opts.padX || 12;
    const padY = opts.padY || 11;
    const spanX = Math.max(0.45, maxX - minX);
    const spanY = Math.max(0.45, maxY - minY);
    const scale = Math.min((w - padX * 2) / spanX, (h - padY * 2) / spanY);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const mapPt = (nx, ny) => [w / 2 + (nx - cx) * scale, h / 2 + (ny - cy) * scale];

    // Subtle baseline hairline (y = 0)
    const pal = getCanvasPalette();
    const baseY = h / 2 + (0 - cy) * scale;
    if (baseY > 6 && baseY < h - 6) {
      ctx.save();
      ctx.strokeStyle = pal.miniBase;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(8, baseY);
      ctx.lineTo(w - 8, baseY);
      ctx.stroke();
      ctx.restore();
    }

    // Crisp handwritten stroke
    ctx.save();
    ctx.strokeStyle = pal.ink;
    ctx.fillStyle = pal.ink;
    ctx.lineWidth = opts.lineWidth || 2.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const poly of polys) {
      strokeSmoothPolyline(ctx, poly, mapPt);
    }
    ctx.restore();
  }

  function renderRecordedTray() {
    const tray = $("recorded-tray");
    const strip = $("recorded-strip");
    if (!tray || !strip || !state.spec || !state.stats) return;

    const cls = state.spec.classes[state.currentIndex];
    const samples = (state.stats.samples_by_class && state.stats.samples_by_class[String(cls.id)]) || [];

    const wasHidden = tray.hidden;
    if (samples.length === 0) {
      tray.hidden = true;
      strip.innerHTML = "";
      if (!wasHidden && state.inStudio) {
        requestAnimationFrame(() => { resizeCanvas($("draw-canvas")); renderDrawCanvas(); });
      }
      return;
    }

    tray.hidden = false;
    if (wasHidden && state.inStudio) {
      requestAnimationFrame(() => { resizeCanvas($("draw-canvas")); renderDrawCanvas(); });
    }
    $("recorded-count-pill").textContent = `${toFaNum(samples.length)} نمونه`;
    strip.innerHTML = "";

    samples.forEach((sampleObj, idx) => {
      const chip = document.createElement("div");
      chip.className = "recorded-chip";
      chip.style.animationDelay = `${Math.min(idx * 45, 240)}ms`;
      chip.dataset.sampleId = sampleObj.sample_id || "";

      const cvs = document.createElement("canvas");
      cvs.className = "recorded-chip-canvas";
      cvs.setAttribute("aria-label", `نمونه ${toFaNum(idx + 1)} از ${cls.title_fa}`);

      const num = document.createElement("span");
      num.className = "recorded-chip-num";
      num.textContent = `#${toFaNum(idx + 1)}`;

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "recorded-del-btn";
      delBtn.setAttribute("aria-label", `حذف نمونه ${toFaNum(idx + 1)}`);
      delBtn.title = "حذف این نمونه";
      delBtn.innerHTML = '<svg width="11" height="11" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M208.49 191.51a12 12 0 0 1-17 17L128 145l-63.51 63.49a12 12 0 0 1-17-17L111 128L47.51 64.49a12 12 0 0 1 17-17L128 111l63.51-63.52a12 12 0 0 1 17 17L145 128Z"/></svg>';
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        openDeleteConfirm(cls, sampleObj, idx);
      });

      chip.appendChild(cvs);
      chip.appendChild(num);
      chip.appendChild(delBtn);
      strip.appendChild(chip);

      renderMiniGlyphCanvas(cvs, sampleObj, { width: 96, height: 72, lineWidth: 2.4 });
    });
  }

  function openDeleteConfirm(cls, sampleObj, idx) {
    state.pendingDelete = { classId: cls.id, sampleId: sampleObj.sample_id, sampleObj, cls };
    const glyphLabel = cls.display_alt || cls.display || cls.title_fa;
    $("confirm-title").textContent = "آیا مطمئنی می‌خوای حذف کنی؟";
    $("confirm-desc").textContent = `نمونه #${toFaNum(idx + 1)} از «${glyphLabel}» (${cls.form_fa}) حذف می‌شه و بعدش می‌تونی نمونه جدید بکشی.`;

    const backdrop = $("confirm-backdrop");
    backdrop.hidden = false;
    $("btn-confirm-yes").disabled = false;
    renderMiniGlyphCanvas($("confirm-preview-canvas"), sampleObj, { width: 132, height: 86, lineWidth: 3.1, padX: 16, padY: 12 });

    requestAnimationFrame(() => {
      backdrop.classList.add("is-open");
      $("btn-confirm-no").focus();
    });
  }

  function closeDeleteConfirm() {
    const backdrop = $("confirm-backdrop");
    if (backdrop.hidden) return;
    backdrop.classList.remove("is-open");
    state.pendingDelete = null;
    setTimeout(() => { backdrop.hidden = true; }, 220);
  }

  async function executeDeleteSample() {
    if (!state.pendingDelete) return;
    const { classId, sampleId } = state.pendingDelete;

    // 1. Instant optimistic local delete + cancel pending upload if still queued
    deleteLocalSample(classId, sampleId);
    removePendingUpload(sampleId);
    state.stats = mergeStatsWithLocal(buildEmptyStats(state.spec), false);

    closeDeleteConfirm();
    updateStudioPrompt();
    if (!$("sheet-backdrop").hidden && !$("sheet-panel-menu").hidden) {
      renderMatrix();
    }
    showToast("نمونه حذف شد — می‌تونی جدید بکشی");

    // 2. Fire-and-forget background DELETE to server if synced
    if (state.apiBase !== null && sampleId && !String(sampleId).startsWith("loc_")) {
      fetch(
        `${state.apiBase}/api/samples/${encodeURIComponent(sampleId)}?writer_id=${encodeURIComponent(state.writerId)}`,
        { method: "DELETE", keepalive: true }
      ).catch(() => {});
    }
  }

  function updateDockState() {
    const hasInk = state.fittedStrokes.length > 0 && state.rawStrokes.length > 0;
    $("btn-clear").disabled = !hasInk;
    $("btn-next-label").textContent = hasInk ? "ذخیره و بعدی" : "بعدی";
  }

  function selectClassAnimated(newIndex, animate = true) {
    const n = state.spec.classes.length;
    const target = ((newIndex % n) + n) % n;
    if (!animate) {
      state.currentIndex = target;
      clearCanvas();
      updateStudioPrompt();
      return;
    }

    const prompt = $("prompt-block");
    const paper = $("paper-stage");
    prompt.classList.add("is-swapping-out");
    paper.classList.add("is-swapping-out");

    setTimeout(() => {
      state.currentIndex = target;
      clearCanvas();
      updateStudioPrompt();
      prompt.classList.remove("is-swapping-out");
      paper.classList.remove("is-swapping-out");
      prompt.classList.add("is-swapping-in");
      paper.classList.add("is-swapping-in");

      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          prompt.classList.remove("is-swapping-in");
          paper.classList.remove("is-swapping-in");
        });
      });
    }, 155);
  }

  function openCelebrateModal() {
    const backdrop = $("celebrate-backdrop");
    if (!backdrop) return;
    backdrop.hidden = false;
    requestAnimationFrame(() => backdrop.classList.add("is-open"));
  }

  function closeCelebrateModal() {
    const backdrop = $("celebrate-backdrop");
    if (!backdrop || backdrop.hidden) return;
    backdrop.classList.remove("is-open");
    setTimeout(() => { backdrop.hidden = true; }, 240);
  }

  function maybeCelebrateCompletion(prevCovered) {
    if (!state.spec || !state.stats) return;
    const total = state.spec.total_classes || 75;
    const nowCovered = state.stats.covered_classes || 0;
    const key = `qalam_celebrated_75_${state.writerId}`;
    if (nowCovered >= total && prevCovered < total && localStorage.getItem(key) !== "1") {
      try { localStorage.setItem(key, "1"); } catch { /* ignore */ }
      setTimeout(() => openCelebrateModal(), 340);
    }
  }

  let savingAdvanceLock = false;
  function handleNextOrSave() {
    if (savingAdvanceLock) return;
    if (state.fittedStrokes.length === 0 || state.rawStrokes.length === 0) {
      stepInOrder(1);
      return;
    }

    savingAdvanceLock = true;
    const prevCovered = state.stats ? state.stats.covered_classes : 0;
    const cls = state.spec.classes[state.currentIndex];
    const writer = ($("sheet-writer-input").value || localStorage.getItem("qalam_writer") || "کاربر").trim();
    const est = estimateDualAnchors(state.fittedStrokes, cls.mark_hint, cls.key);
    const anchors = {
      above: state.anchors.above || est.above,
      below: state.anchors.below || est.below,
    };

    const compactRaw = state.rawStrokes.map((st) => st.map((p) => [p.x, p.y]));
    const localSample = {
      sample_id: makeLocalSampleId(),
      ts: Date.now() / 1000,
      raw_strokes: compactRaw,
      ctrl: state.fittedStrokes[0],
      ctrl_strokes: state.fittedStrokes,
      joins: state.joins,
      anchor: anchors.above || anchors.below,
      anchors,
      pen_width: 1.0,
    };

    const uploadPayload = {
      writer_id: state.writerId,
      class_id: cls.id,
      key: cls.key,
      writer,
      strokes: state.rawStrokes,
      ctrl: state.fittedStrokes[0],
      ctrl_strokes: state.fittedStrokes,
      joins: state.joins,
      anchor: anchors.above || anchors.below,
      anchors,
      pen_width: 1.0,
      pointer: state.pointerType,
    };

    // 1. Instant 0ms Local-First Cache + Persistent Background Upload Queue!
    saveLocalSample(cls.id, localSample);
    enqueuePendingUpload(localSample.sample_id, uploadPayload);
    state.stats = mergeStatsWithLocal(state.stats || buildEmptyStats(state.spec), false);

    // 2. Kick off non-blocking background upload immediately (ZERO network wait for the user!)
    flushPendingUploads();

    // 3. Snappy checkmark feedback -> immediately glide to next glyph
    const flash = $("saved-flash");
    flash.classList.add("is-shown");
    setTimeout(() => {
      flash.classList.remove("is-shown");
      savingAdvanceLock = false;
      stepInOrder(1);
      maybeCelebrateCompletion(prevCovered);
    }, 150);
  }

  // ---------------------------------------------------------------------------
  // Apple Sheet: 70 Rasms / Share & QR Card / Live Stitcher
  // ---------------------------------------------------------------------------

  function getShareUrl() {
    const loc = window.location;
    if ((loc.hostname === "127.0.0.1" || loc.hostname === "localhost") && state.spec && state.spec.lan_urls && state.spec.lan_urls.length) {
      return state.spec.lan_urls[0];
    }
    return loc.origin + loc.pathname;
  }

  function setSheetTab(tab) {
    const panels = {
      menu: $("sheet-panel-menu"),
      share: $("sheet-panel-share"),
      stitch: $("sheet-panel-stitch"),
    };
    Object.entries(panels).forEach(([k, el]) => {
      el.hidden = k !== tab;
      el.classList.remove("is-velvet-in");
    });
    const activePanel = panels[tab];
    if (activePanel) {
      void activePanel.offsetWidth;
      activePanel.classList.add("is-velvet-in");
    }

    const showSeg = tab === "menu" || tab === "share";
    $("sheet-seg-wrap").hidden = !showSeg;
    document.querySelectorAll("[data-sheet-tab]").forEach((b) => {
      const sel = b.dataset.sheetTab === tab;
      b.classList.toggle("is-selected", sel);
      b.setAttribute("aria-selected", String(sel));
    });

    const titles = { menu: "فهرست ۷۵ رسم و علامت", share: "اشتراک‌گذاری و کارت دستخط", stitch: "آزمایش اتصال کلمات" };
    $("sheet-title").textContent = titles[tab];

    if (tab === "menu") renderMatrix();
    else if (tab === "share") renderSharePanel();
    else setTimeout(() => renderStitchedText(), 100);
  }

  function openSheet(tab) {
    const backdrop = $("sheet-backdrop");
    setSheetTab(tab);
    backdrop.hidden = false;
    requestAnimationFrame(() => backdrop.classList.add("is-open"));
  }

  function closeSheet() {
    const backdrop = $("sheet-backdrop");
    backdrop.classList.remove("is-open");
    setTimeout(() => { backdrop.hidden = true; }, 280);
  }

  function renderMatrix() {
    if (!state.spec || !state.stats) return;
    $("sheet-total-samples").textContent = `${toFaNum(state.stats.total_samples)} نمونه ثبت‌شده`;
    $("sheet-covered-text").textContent = `${toFaNum(state.stats.covered_classes)} از ${toFaNum(state.spec.total_classes)} رسم پوشش داده شده`;

    const grid = $("matrix-grid");
    grid.innerHTML = "";
    for (const cls of state.spec.classes) {
      const cnt = state.stats.counts[String(cls.id)] || 0;
      const latest = state.stats.latest[String(cls.id)];
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = `matrix-cell${cls.id === state.currentIndex ? " is-current" : ""}${cnt > 0 ? " is-recorded" : ""}`;
      if (cnt > 0 && latest) {
        cell.innerHTML = `
          <canvas class="matrix-preview-canvas" aria-hidden="true"></canvas>
          <span class="matrix-label">${cls.display_alt || cls.display} · ${cls.form_fa}</span>
          <span class="matrix-count">${toFaNum(cnt)} نمونه</span>
        `;
        renderMiniGlyphCanvas(cell.querySelector(".matrix-preview-canvas"), latest, { width: 66, height: 44, lineWidth: 2.0, padX: 8, padY: 6 });
      } else {
        cell.innerHTML = `
          <span class="matrix-glyph">${cls.display_alt || cls.display}</span>
          <span class="matrix-label">${cls.form_fa}</span>
          <span class="matrix-count">ثبت‌نشده</span>
        `;
      }
      cell.onclick = () => { closeSheet(); selectClassAnimated(cls.id, false); };
      grid.appendChild(cell);
    }
  }

  function renderSharePanel() {
    const url = getShareUrl();
    const shareText = "بیا با دستخط خودت به آموزش هوش مصنوعی دستخط فارسی در قلم‌نگار کمک کن!";
    $("share-url-text").textContent = url;

    if (window.QalamQR) {
      window.QalamQR.drawQRToCanvas($("share-qr-canvas"), url, { size: 152, fg: "#1d1d1f", bg: "#ffffff", quiet: 2 });
    }

    $("link-share-tg").href = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(shareText)}`;
    $("link-share-wa").href = `https://wa.me/?text=${encodeURIComponent(shareText + "\n" + url)}`;
    $("link-share-x").href = `https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(url)}`;

    renderShareCardCanvas();
  }

  // Shared Persian Word Stitcher Core (used by both Live Stitcher AND Shareable Card!)
  async function drawStitchedPhraseOnCtx(ctx, text, box, opts = {}) {
    const { inkColor = "#1d1d1f", ghostColor = "rgba(29,29,31,0.18)", baseColor = "rgba(29,29,31,0.14)", lineWidth = 3.4, tightness = 0.78 } = opts;
    // Shape Persian text 100% client-side (zero server latency & works natively on GitHub Pages!)
    let tokens = [];
    if (window.QalamShaper && state.byKey) {
      tokens = window.QalamShaper.shapePersian(text, state.byKey);
    } else if (state.apiBase !== null) {
      const res = await fetch(`${state.apiBase}/api/shape`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      }).then((r) => r.json());
      tokens = res.tokens || [];
    }

    // Pre-trim connected flat tails for every glyph token so widths & joins are natural!
    const prepared = tokens.map((tok) => {
      if (tok.type !== "glyph") return { tok, polys: null, latest: null };
      const latest = state.stats.latest[String(tok.class_id)];
      const raw = latest && (latest.raw_strokes && latest.raw_strokes.length ? latest.raw_strokes : latest.ctrl_strokes && latest.ctrl_strokes.length ? latest.ctrl_strokes : latest.ctrl ? [latest.ctrl] : null);
      if (!raw) return { tok, polys: null, latest };
      const polys = trimConnectorTails(raw, tok.join_right, tok.join_left, tightness);
      return { tok, polys, latest };
    });

    let estUnits = 0;
    for (const item of prepared) {
      const { tok, polys } = item;
      if (tok.type === "space") estUnits += 0.72;
      else if (tok.type === "zwnj") estUnits += 0.24;
      else if (tok.type === "glyph") {
        if (polys) {
          const xs = polys.flat().map((p) => p[0]);
          estUnits += Math.max(0.28, Math.max(...xs) - Math.min(...xs)) + (tok.join_left ? 0 : 0.24);
        } else {
          estUnits += 0.85;
        }
      }
    }

    const padX = box.padX || 32;
    const baseY = box.y + box.h * 0.62;
    const scale = estUnits > 0 ? Math.min(box.h * 0.28, Math.max(160, box.w - padX * 2) / estUnits) : box.h * 0.28;
    const totalW = estUnits * scale;
    let penX = box.center ? (box.x + box.w / 2 + totalW / 2) : (box.x + box.w - padX);
    let penY = baseY;
    let prevJoinedLeft = false;
    const missingMap = new Map();

    // Baseline hairline
    ctx.save();
    ctx.strokeStyle = baseColor;
    ctx.lineWidth = Math.max(1, lineWidth * 0.32);
    ctx.beginPath();
    ctx.moveTo(box.x + padX * 0.7, baseY);
    ctx.lineTo(box.x + box.w - padX * 0.7, baseY);
    ctx.stroke();

    ctx.strokeStyle = inkColor;
    ctx.fillStyle = inkColor;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    for (const item of prepared) {
      const { tok, polys: strokePolys, latest } = item;
      if (tok.type === "space") { penX -= scale * 0.72; prevJoinedLeft = false; continue; }
      if (tok.type === "zwnj") { penX -= scale * 0.24; prevJoinedLeft = false; continue; }
      if (tok.type !== "glyph") { prevJoinedLeft = false; continue; }

      if (!strokePolys) {
        missingMap.set(tok.class_id, tok);
        ctx.save();
        ctx.fillStyle = ghostColor;
        ctx.font = `${Math.round(scale * 1.22)}px "Dastkhat", "Noto Naskh Arabic", serif`;
        ctx.textAlign = "right";
        ctx.fillText(tok.char, penX, baseY);
        ctx.restore();
        penX -= scale * 0.85;
        prevJoinedLeft = false;
        continue;
      }

      const allPts = strokePolys.flat();
      const xs = allPts.map((p) => p[0]);
      const minX = Math.min(...xs), maxX = Math.max(...xs);

      // Always recompute exact join points on the trimmed polys so stitching is seamless!
      const joins = computeJoinPoints(strokePolys, { connect_right: tok.join_right, connect_left: tok.join_left });
      const entryPt = (joins && joins.entry) || allPts[0];
      const exitPt = (joins && joins.exit) || allPts[allPts.length - 1];

      let dx, dy;
      if (tok.join_right && prevJoinedLeft) {
        dx = penX - entryPt[0] * scale;
        dy = penY - entryPt[1] * scale;
      } else {
        dx = penX - maxX * scale;
        dy = baseY;
      }

      for (const poly of strokePolys) {
        strokeSmoothPolyline(ctx, poly, (nx, ny) => [dx + nx * scale, dy + ny * scale]);
      }

      if (tok.mark && tok.mark !== "none") {
        const anchor = resolveRenderAnchor(latest, strokePolys, tok.mark, tok.key || "");
        if (anchor) drawPersianMark(ctx, dx + anchor[0] * scale, dy + anchor[1] * scale, tok.mark, scale, inkColor, missingMap);
      }

      if (tok.join_left) {
        penX = dx + exitPt[0] * scale;
        penY = dy + exitPt[1] * scale;
        prevJoinedLeft = true;
      } else {
        penX = dx + minX * scale - scale * 0.24;
        penY = baseY;
        prevJoinedLeft = false;
      }
    }
    ctx.restore();
    return missingMap;
  }

  async function renderStitchedText() {
    const text = ($("stitch-input").value || "").trim();
    if (!text || !state.stats) return;
    const canvas = $("stitch-canvas");
    resizeCanvas(canvas);
    const rect = canvas.getBoundingClientRect();
    const w = rect.width || 620;
    const h = rect.height || 200;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, w, h);

    const pal = getCanvasPalette();
    const tightness = ($("stitch-tightness") ? Number($("stitch-tightness").value) : 78) / 100;
    const missingMap = await drawStitchedPhraseOnCtx(
      ctx,
      text,
      { x: 0, y: 0, w, h, padX: 32, center: true },
      { inkColor: pal.ink, ghostColor: pal.stitchGhost, baseColor: pal.stitchBase, lineWidth: 3.3, tightness }
    );
    const missEl = $("stitch-missing");
    if (missingMap.size > 0) {
      missEl.hidden = false;
      missEl.innerHTML = "<span>رسم‌های ثبت‌نشده:</span>";
      for (const [cid, tok] of missingMap.entries()) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "pill-btn-quiet";
        b.textContent = `${tok.display} (${tok.form_fa})`;
        b.onclick = () => { closeSheet(); selectClassAnimated(cid, false); };
        missEl.appendChild(b);
      }
    } else {
      missEl.hidden = true;
    }
  }

  let posterBgPromise = null;
  function loadPosterBg() {
    if (!posterBgPromise) {
      posterBgPromise = new Promise((resolve) => {
        const img = new Image();
        img.decoding = "async";
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = "./assets/poster-bg.jpg";
      });
    }
    return posterBgPromise;
  }

  function hasAllGlyphsForPhrase(text) {
    if (!window.QalamShaper || !state.byKey || !state.stats) return false;
    const tokens = window.QalamShaper.shapePersian(text, state.byKey);
    let glyphCount = 0;
    for (const tok of tokens) {
      if (tok.type !== "glyph") continue;
      glyphCount++;
      const latest = state.stats.latest[String(tok.class_id)];
      const raw = latest && ((latest.raw_strokes && latest.raw_strokes.length) || (latest.ctrl_strokes && latest.ctrl_strokes.length) || latest.ctrl);
      if (!raw) return false;
    }
    return glyphCount > 0;
  }

  async function renderShareCardCanvas() {
    // Crisp 1080x1440 (3:4) Apple Keynote Obsidian 3D Share Poster!
    const canvas = $("share-card-canvas");
    const W = 1080, H = 1440;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");

    if (document.fonts && document.fonts.ready) {
      try { await document.fonts.ready; } catch { /* ignore */ }
    }
    const bgImg = await loadPosterBg();

    // 1. Seamless Matte Obsidian Base + Bespoke 3D Fountain Nib & Sapphire Wave Artwork
    ctx.fillStyle = "#181a20";
    ctx.fillRect(0, 0, W, H);
    if (bgImg) {
      ctx.drawImage(bgImg, 0, 0, W, H);
    }

    const roundRect = (x, y, w, h, r) => {
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
    };

    // Subtle hairline editorial outer frame
    ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
    ctx.lineWidth = 2;
    roundRect(36, 36, W - 72, H - 72, 42);
    ctx.stroke();

    // 2. Top Band (y = 0..275): Brand Kicker + Dastkhat Display Title
    ctx.direction = "rtl";
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#78b8ff";
    ctx.font = '600 28px "Dastkhat", "Noto Sans Arabic", sans-serif';
    ctx.fillText("پروژه هوش مصنوعی دستخط فارسی", W / 2, 132);

    ctx.fillStyle = "#fcfcfc";
    ctx.font = '700 84px "Dastkhat", "Noto Sans Arabic", sans-serif';
    ctx.fillText("قلم‌نگار", W / 2, 224);

    // 3. Upper-middle (y = 280..680): Completely unobstructed 3D titanium nib + sapphire ink wave!

    // 4. Lower-middle (y = 700..1030): Live Phrase (Real Handwriting if complete, else crisp Dastkhat!)
    const phrase = ($("card-phrase-input").value || "با دستخط خودت بنویس").trim() || "با دستخط خودت بنویس";
    const useHandwriting = hasAllGlyphsForPhrase(phrase);
    const writer = ($("sheet-writer-input").value || localStorage.getItem("qalam_writer") || "").trim();
    const covered = state.stats ? state.stats.covered_classes : 0;
    const total = state.spec ? state.spec.total_classes : 75;

    if (useHandwriting) {
      await drawStitchedPhraseOnCtx(
        ctx,
        phrase,
        { x: 96, y: 700, w: W - 192, h: 250, padX: 44, center: true },
        { inkColor: "#fcfcfc", ghostColor: "rgba(252,252,252,0.16)", baseColor: "rgba(255,255,255,0.12)", lineWidth: 8.5 }
      );
      ctx.textAlign = "center";
      ctx.fillStyle = "#9a9ea8";
      ctx.font = '400 28px "Dastkhat", "Noto Sans Arabic", sans-serif';
      const sub = writer && writer !== "دوست من"
        ? `نوشته‌شده با دستخط واقعیِ ${writer} · ${toFaNum(covered)} از ${toFaNum(total)} رسم`
        : `نوشته‌شده با دستخط واقعی · ${toFaNum(covered)} از ${toFaNum(total)} رسم`;
      ctx.fillText(sub, W / 2, 996);
    } else {
      // Auto-fit crisp Dastkhat display typography cleanly inside the poster width
      let fontSize = 68;
      ctx.font = `700 ${fontSize}px "Dastkhat", "Noto Sans Arabic", sans-serif`;
      while (fontSize > 38 && ctx.measureText(phrase).width > W - 180) {
        fontSize -= 4;
        ctx.font = `700 ${fontSize}px "Dastkhat", "Noto Sans Arabic", sans-serif`;
      }
      ctx.textAlign = "center";
      ctx.fillStyle = "#fcfcfc";
      ctx.fillText(phrase, W / 2, 854);

      ctx.fillStyle = "#9a9ea8";
      ctx.font = '400 30px "Dastkhat", "Noto Sans Arabic", sans-serif';
      const caption = covered > 0 && writer && writer !== "دوست من"
        ? `${writer} در آموزش دستخط طبیعی فارسی مشارکت کرد (${toFaNum(covered)} از ${toFaNum(total)} رسم)`
        : "در آموزش اولین مدل سبک دستخط طبیعی فارسی شریک شو";
      ctx.fillText(caption, W / 2, 932);
    }

    // 5. Bottom Footer (y = 1070..1364): Hairline Divider + Crisp Scannable QR + Invite Copy
    ctx.strokeStyle = "rgba(255, 255, 255, 0.10)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(96, 1068);
    ctx.lineTo(W - 96, 1068);
    ctx.stroke();

    const url = getShareUrl();
    const qrSize = 206;
    const qrX = 112;
    const qrY = 1130;

    if (window.QalamQR) {
      const qrOff = document.createElement("canvas");
      window.QalamQR.drawQRToCanvas(qrOff, url, { size: qrSize, fg: "#14161b", bg: "#ffffff", quiet: 2 });
      ctx.fillStyle = "#ffffff";
      roundRect(qrX - 16, qrY - 16, qrSize + 32, qrSize + 32, 26);
      ctx.fill();
      ctx.drawImage(qrOff, qrX, qrY, qrSize, qrSize);
    }

    ctx.direction = "rtl";
    ctx.textAlign = "right";
    ctx.fillStyle = "#fcfcfc";
    ctx.font = '700 42px "Dastkhat", "Noto Sans Arabic", sans-serif';
    ctx.fillText("تو هم با خط خودت بنویس!", W - 104, qrY + 56);

    ctx.fillStyle = "#9a9ea8";
    ctx.font = '400 30px "Dastkhat", "Noto Sans Arabic", sans-serif';
    ctx.fillText("کد QR رو اسکن کن و فقط در چند دقیقه", W - 104, qrY + 114);
    ctx.fillText("نمونه دستخط خودت رو ثبت کن.", W - 104, qrY + 158);

    ctx.direction = "ltr";
    ctx.textAlign = "right";
    ctx.fillStyle = "#78b8ff";
    ctx.font = '600 24px "SF Mono", "JetBrains Mono", monospace';
    ctx.fillText(url.replace(/^https?:\/\//, ""), W - 104, qrY + 214);
    ctx.direction = "rtl";
  }

  function getCustomMarkStrokes(markKey) {
    if (!state.spec || !state.stats) return null;
    const cls = state.spec.classes.find((c) => c.key === markKey);
    if (!cls) return null;
    const latest = state.stats.latest[String(cls.id)];
    const raw = latest && (latest.raw_strokes && latest.raw_strokes.length ? latest.raw_strokes : latest.ctrl_strokes);
    return raw && raw.length ? { cls, strokes: raw } : { cls, strokes: null };
  }

  function drawPersianMark(ctx, x, y, mark, scale, color = "#1d1d1f", missingMap = null) {
    // Check if the writer recorded their OWN personal stroke for this mark (sarkesh, madd, 2-dot, 3-dot)!
    const markKeyMap = {
      sarkesh1: "mark_sarkesh1",
      sarkesh2: "mark_sarkesh2",
      madd: "mark_madd",
      "2t": "mark_2dot",
      "2b": "mark_2dot",
      "3t": "mark_3dot",
      "3b": "mark_3dot",
    };
    const customKey = markKeyMap[mark];
    if (customKey) {
      const custom = getCustomMarkStrokes(customKey);
      if (custom && custom.strokes) {
        const flat = custom.strokes.flat();
        const xs = flat.map((p) => p[0]), ys = flat.map((p) => p[1]);
        const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
        const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
        const span = Math.max(0.18, Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)));
        const targetSpan = (mark === "sarkesh1" || mark === "sarkesh2" ? 0.62 : mark === "madd" ? 0.56 : 0.30) * scale;
        const s = targetSpan / span;
        const flipY = mark === "3b" ? -1 : 1;

        ctx.save();
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = Math.max(2.1, scale * 0.065);
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        for (const poly of custom.strokes) {
          strokeSmoothPolyline(ctx, poly, (nx, ny) => [x + (nx - cx) * s, y + (ny - cy) * s * flipY]);
        }
        ctx.restore();
        return;
      } else if (custom && custom.cls && missingMap) {
        missingMap.set(custom.cls.id, custom.cls);
      }
    }

    const r = Math.max(2, scale * 0.055);
    ctx.save();
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2, scale * 0.065);
    ctx.lineCap = "round";
    if (mark === "1t" || mark === "1b") {
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    } else if (mark === "2t" || mark === "2b") {
      ctx.beginPath(); ctx.moveTo(x - r * 2.2, y + r * 0.3); ctx.lineTo(x + r * 2.2, y - r * 0.3); ctx.stroke();
    } else if (mark === "3t") {
      ctx.beginPath(); ctx.moveTo(x - r * 2.4, y + r * 1.4); ctx.lineTo(x, y - r * 1.8); ctx.lineTo(x + r * 2.4, y + r * 1.4); ctx.stroke();
    } else if (mark === "3b") {
      ctx.beginPath(); ctx.moveTo(x - r * 2.4, y - r * 1.2); ctx.lineTo(x, y + r * 1.8); ctx.lineTo(x + r * 2.4, y - r * 1.2); ctx.stroke();
    } else if (mark === "sarkesh1" || mark === "sarkesh2") {
      const len = scale * 0.42;
      ctx.beginPath(); ctx.moveTo(x + len * 0.6, y - len * 0.55); ctx.lineTo(x - len * 0.5, y + len * 0.25); ctx.stroke();
      if (mark === "sarkesh2") {
        ctx.beginPath(); ctx.moveTo(x + len * 0.6, y - len * 0.92); ctx.lineTo(x - len * 0.4, y - len * 0.16); ctx.stroke();
      }
    } else if (mark === "madd") {
      const w = scale * 0.35;
      ctx.beginPath();
      ctx.moveTo(x - w, y + r);
      ctx.quadraticCurveTo(x - w * 0.3, y - r * 3, x, y);
      ctx.quadraticCurveTo(x + w * 0.3, y + r * 3, x + w, y - r);
      ctx.stroke();
    } else if (mark === "hamza_t") {
      const s = scale * 0.14;
      ctx.beginPath(); ctx.moveTo(x + s, y - s); ctx.quadraticCurveTo(x - s, y - s, x, y); ctx.lineTo(x - s, y + s); ctx.stroke();
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // Data, Share Actions & Event Wiring
  // ---------------------------------------------------------------------------

  let toastTimer = null;
  function showToast(msg) {
    const el = $("toast-chip");
    el.textContent = msg;
    el.hidden = false;
    requestAnimationFrame(() => el.classList.add("is-shown"));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.remove("is-shown");
      setTimeout(() => { el.hidden = true; }, 220);
    }, 1800);
  }

  async function refreshStats() {
    if (state.apiBase === null) {
      state.stats = mergeStatsWithLocal(buildEmptyStats(state.spec), false);
      updateStudioPrompt();
      return;
    }
    try {
      const serverStats = await fetch(`${state.apiBase}/api/stats?writer_id=${encodeURIComponent(state.writerId)}`).then((r) => r.json());
      state.stats = mergeStatsWithLocal(serverStats, true);
    } catch {
      state.stats = mergeStatsWithLocal(buildEmptyStats(state.spec), false);
    }
    updateStudioPrompt();
  }

  async function syncBackendInBackground(candidateApi) {
    if (candidateApi === null) return;
    try {
      const probeUrl = candidateApi === "" ? "./api/spec" : `${candidateApi}/api/health`;
      const r = await fetch(probeUrl);
      if (r.ok && (r.headers.get("content-type") || "").includes("json")) {
        const data = await r.json();
        if (data.classes && data.lan_urls) {
          state.spec.lan_urls = data.lan_urls;
        }
        state.apiBase = candidateApi;
      } else {
        return;
      }
    } catch {
      return;
    }

    // 1. Fetch anonymous global counts so new visitors start from the rarest glyphs!
    if (!state.orderFromServer && !state.inStudio) {
      try {
        const gc = await fetch(`${state.apiBase}/api/global-counts`).then((r) => r.json());
        if (gc && gc.counts) {
          const smartOrder = buildBalancedOrder(state.spec.total_classes, gc.counts);
          state.order = smartOrder;
          state.orderFromServer = true;
          saveOrder(smartOrder);
          const firstEmpty = smartOrder.find((id) => (state.stats.counts[String(id)] || 0) === 0);
          if (firstEmpty !== undefined && !state.inStudio) {
            state.currentIndex = firstEmpty;
            updateStudioPrompt();
          }
        }
      } catch {
        // Keep balanced offline fallback order
      }
    }

    // 2. Drain any pending offline uploads first so server has the latest user strokes
    await flushPendingUploads();

    // 2. Silently hydrate stats from server (covers cross-clear recovery without blocking UI!)
    try {
      const serverStats = await fetch(`${state.apiBase}/api/stats?writer_id=${encodeURIComponent(state.writerId)}`).then((r) => r.json());
      state.stats = mergeStatsWithLocal(serverStats, true);
      if (!state.activeStroke) {
        updateStudioPrompt();
        if (!$("welcome-back-shell").classList.contains("is-hidden")) {
          const writer = localStorage.getItem("qalam_writer") || "دوست من";
          const covered = state.stats.covered_classes;
          const total = state.spec.total_classes;
          $("wb-subtitle").textContent = covered > 0
            ? `خوش برگشتی ${writer} · تا الان ${toFaNum(covered)} از ${toFaNum(total)} رسم ثبت شده — از ادامه مسیر شروع می‌کنیم.`
            : `خوش برگشتی ${writer} · هر وقت آماده‌ای، شروع کنیم به نوشتن!`;
        }
      }
    } catch {
      // Local cache remains authoritative offline
    }
  }

  async function boot() {
    state.writerId = getOrCreateWriterId();
    const candidateApi = resolveConfiguredApiBase();
    state.apiBase = candidateApi;

    // Instant UI startup from local spec.json + browser cache (ZERO wait on remote API!)
    const specRes = await fetch("./spec.json").then((r) => r.json());
    state.spec = specRes;
    state.byKey = {};
    for (const c of specRes.classes) state.byKey[c.key] = c;

    state.stats = mergeStatsWithLocal(buildEmptyStats(specRes), false);

    const savedWriter = localStorage.getItem("qalam_writer");
    if (savedWriter) {
      $("onb-writer-input").value = savedWriter;
      $("sheet-writer-input").value = savedWriter;
    }

    const savedOrder = loadSavedOrder(specRes.total_classes);
    if (savedOrder) {
      state.order = savedOrder;
      state.orderFromServer = true;
    } else {
      state.order = buildBalancedOrder(specRes.total_classes, null);
      state.orderFromServer = false;
    }

    const firstEmpty = state.order.find((id) => (state.stats.counts[String(id)] || 0) === 0);
    state.currentIndex = firstEmpty !== undefined ? firstEmpty : state.order[0];
    updateStudioPrompt();

    // First visit -> Apple Hello Onboarding; Returning visit -> "همه چی آماده‌ست، بریم؟"
    if (localStorage.getItem("qalam_onb_done") === "1") {
      showWelcomeBackScreen();
    } else {
      $("onboarding-shell").classList.remove("is-hidden");
      setOnbStep(0);
    }

    // Background sync with Cloudflare Worker / local Python server (never blocks UI!)
    syncBackendInBackground(candidateApi);
  }

  function bindEvents() {
    // Day / Night Theme Toggle (synced across Welcome Back, Onboarding & Studio)
    syncThemeToggleButtons();
    document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
      btn.addEventListener("click", toggleTheme);
    });

    // Returning Welcome Back screen
    $("btn-wb-go").addEventListener("click", () => enterStudio("wb"));
    $("btn-wb-guide").addEventListener("click", openOnboardingFromWelcome);

    // Onboarding
    document.querySelectorAll("[data-onb-next]").forEach((b) => b.addEventListener("click", () => setOnbStep(state.onbStep + 1)));
    document.querySelectorAll("[data-onb-prev]").forEach((b) => b.addEventListener("click", () => setOnbStep(state.onbStep - 1)));
    document.querySelectorAll("[data-goto-step]").forEach((b) => b.addEventListener("click", () => setOnbStep(Number(b.dataset.gotoStep))));
    $("btn-skip-onb").addEventListener("click", () => enterStudio("onb"));
    $("btn-finish-onb").addEventListener("click", () => enterStudio("onb"));
    $("onb-writer-input").addEventListener("keydown", (e) => { if (e.key === "Enter") enterStudio("onb"); });

    // Delete Confirmation Alert
    $("btn-confirm-no").addEventListener("click", closeDeleteConfirm);
    $("btn-confirm-yes").addEventListener("click", executeDeleteSample);
    $("confirm-backdrop").addEventListener("click", (e) => {
      if (e.target === $("confirm-backdrop")) closeDeleteConfirm();
    });

    // 75/75 Celebration Modal
    if ($("btn-celebrate-close")) {
      $("btn-celebrate-close").addEventListener("click", closeCelebrateModal);
    }
    if ($("btn-celebrate-share")) {
      $("btn-celebrate-share").addEventListener("click", () => {
        closeCelebrateModal();
        openSheet("share");
      });
    }
    if ($("celebrate-backdrop")) {
      $("celebrate-backdrop").addEventListener("click", (e) => {
        if (e.target === $("celebrate-backdrop")) closeCelebrateModal();
      });
    }

    // Auto-retry offline uploads whenever connection returns or tab wakes up
    window.addEventListener("online", () => flushPendingUploads());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") flushPendingUploads();
    });

    // Studio header & sheet
    $("btn-open-menu").addEventListener("click", () => openSheet("menu"));
    $("btn-open-stitch").addEventListener("click", () => openSheet("stitch"));
    $("btn-close-sheet").addEventListener("click", closeSheet);
    $("sheet-backdrop").addEventListener("click", (e) => { if (e.target === $("sheet-backdrop")) closeSheet(); });

    document.querySelectorAll("[data-sheet-tab]").forEach((b) => {
      b.addEventListener("click", () => setSheetTab(b.dataset.sheetTab));
    });
    $("btn-jump-share").addEventListener("click", () => setSheetTab("share"));

    $("btn-toggle-ghost").addEventListener("click", () => {
      state.showGhost = !state.showGhost;
      $("btn-toggle-ghost").setAttribute("aria-pressed", String(state.showGhost));
      renderDrawCanvas();
    });

    if ($("chk-spline")) {
      $("chk-spline").addEventListener("change", (e) => {
        state.showSpline = e.target.checked;
        renderDrawCanvas();
      });
    }

    $("sheet-writer-input").addEventListener("change", (e) => {
      const v = e.target.value.trim() || "دوست من";
      localStorage.setItem("qalam_writer", v);
    });

    // Studio dock
    $("btn-prev").addEventListener("click", () => stepInOrder(-1));
    $("btn-clear").addEventListener("click", clearCanvas);
    $("btn-anchor-above").addEventListener("click", () => setAnchorMode(state.anchorMode === "above" ? null : "above"));
    $("btn-anchor-below").addEventListener("click", () => setAnchorMode(state.anchorMode === "below" ? null : "below"));
    $("btn-next-save").addEventListener("click", handleNextOrSave);

    // Share & Postcard actions
    $("btn-copy-link").addEventListener("click", async () => {
      const url = getShareUrl();
      try { await navigator.clipboard.writeText(url); showToast("لینک کپی شد"); }
      catch { showToast(url); }
    });

    $("btn-native-share").addEventListener("click", async () => {
      const url = getShareUrl();
      const text = "بیا با دستخط خودت به آموزش هوش مصنوعی دستخط فارسی در قلم‌نگار کمک کن!";
      if (navigator.share) {
        try { await navigator.share({ title: "قلم‌نگار", text, url }); } catch { /* cancelled */ }
      } else {
        try { await navigator.clipboard.writeText(`${text}\n${url}`); showToast("متن و لینک کپی شد"); }
        catch { showToast(url); }
      }
    });

    $("btn-refresh-card").addEventListener("click", renderShareCardCanvas);
    $("card-phrase-input").addEventListener("keydown", (e) => { if (e.key === "Enter") renderShareCardCanvas(); });

    $("btn-download-card").addEventListener("click", () => {
      const link = document.createElement("a");
      link.download = "qalamnegar-handwriting-card.png";
      link.href = $("share-card-canvas").toDataURL("image/png");
      link.click();
      showToast("عکس کارت ذخیره شد");
    });

    $("btn-share-card-img").addEventListener("click", async () => {
      const canvas = $("share-card-canvas");
      canvas.toBlob(async (blob) => {
        if (!blob) return;
        const file = new File([blob], "qalamnegar-card.png", { type: "image/png" });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          try {
            await navigator.share({ title: "دستخط من در قلم‌نگار", text: "من با خط خودم در قلم‌نگار نوشتم!", files: [file] });
            return;
          } catch { /* cancelled */ }
        }
        // Fallback: save PNG directly
        const link = document.createElement("a");
        link.download = "qalamnegar-handwriting-card.png";
        link.href = URL.createObjectURL(blob);
        link.click();
        showToast("عکس کارت آماده ارسال و ذخیره شد");
      }, "image/png");
    });

    // Stitcher
    $("btn-stitch-go").addEventListener("click", renderStitchedText);
    $("stitch-input").addEventListener("keydown", (e) => { if (e.key === "Enter") renderStitchedText(); });
    if ($("stitch-tightness")) {
      $("stitch-tightness").addEventListener("input", renderStitchedText);
    }
    document.querySelectorAll("[data-preset]").forEach((p) => {
      p.addEventListener("click", () => { $("stitch-input").value = p.dataset.preset; renderStitchedText(); });
    });

    // Keyboard shortcuts
    window.addEventListener("keydown", (e) => {
      if (document.activeElement && ["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) return;
      if (!$("confirm-backdrop").hidden) {
        if (e.key === "Escape") closeDeleteConfirm();
        return;
      }
      if ($("celebrate-backdrop") && !$("celebrate-backdrop").hidden) {
        if (e.key === "Escape") closeCelebrateModal();
        return;
      }
      if (!$("sheet-backdrop").hidden) {
        if (e.key === "Escape") closeSheet();
        return;
      }
      if (!state.inStudio) {
        if (!$("welcome-back-shell").classList.contains("is-hidden")) {
          if (e.key === "Enter" || e.key === " ") enterStudio("wb");
          return;
        }
        if (e.key === "Enter" || e.key === "ArrowLeft") {
          if (state.onbStep < 3) setOnbStep(state.onbStep + 1);
          else enterStudio("onb");
        } else if (e.key === "ArrowRight" && state.onbStep > 0) {
          setOnbStep(state.onbStep - 1);
        }
        return;
      }
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); handleNextOrSave(); }
      else if (e.key === "Escape" || e.key === "Backspace") { e.preventDefault(); clearCanvas(); }
      else if (e.key.toLowerCase() === "z") { e.preventDefault(); undoLastStroke(); }
      else if (e.key === "ArrowLeft") { stepInOrder(1); }
      else if (e.key === "ArrowRight") { stepInOrder(-1); }
    });

    window.addEventListener("resize", () => {
      if (state.inStudio) {
        resizeCanvas($("draw-canvas"));
        renderDrawCanvas();
      }
    });
  }

  window.addEventListener("DOMContentLoaded", () => {
    bindCanvasEvents();
    bindEvents();
    boot();
  });
})();
