/*
 * QalamNegar Admin Analytics & Moderation Dashboard
 * Zero impact on public users — authenticates solely with ADMIN_KEY via Authorization header.
 */
(() => {
  "use strict";

  const DEFAULT_CLOUD_API = "https://qalamnegar-api.aminmadani112.workers.dev";
  const PERSIAN_DIGITS = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"];
  const $ = (id) => document.getElementById(id);
  const toFa = (n) => String(n).replace(/\d/g, (d) => PERSIAN_DIGITS[Number(d)]);

  const state = {
    apiBase: DEFAULT_CLOUD_API,
    adminKey: null,
    spec: null,
    byId: {},
    byKey: {},
    overview: null,
    selectedWriterId: null,
    selectedWriterData: null,
    galleryFilter: "all",
    pendingAction: null,
    autoTimer: null,
  };

  function resolveApiBase() {
    const p = new URLSearchParams(window.location.search).get("api");
    if (p) return p.replace(/\/+$/, "");
    return DEFAULT_CLOUD_API;
  }

  function isDarkTheme() {
    return document.documentElement.getAttribute("data-theme") === "dark";
  }

  function toggleTheme() {
    const next = isDarkTheme() ? "light" : "dark";
    const apply = () => {
      document.documentElement.setAttribute("data-theme", next);
      try { localStorage.setItem("qalam_theme", next); } catch {}
      if (state.overview) renderTimelineChart(state.overview.timeline);
      if (state.selectedWriterData) {
        renderInspectorGallery();
        renderInspectorStitch();
      }
    };
    if (document.startViewTransition && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      document.startViewTransition(apply);
    } else {
      apply();
    }
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $("toast-chip");
    el.textContent = msg;
    el.hidden = false;
    requestAnimationFrame(() => el.classList.add("is-shown"));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.remove("is-shown");
      setTimeout(() => { el.hidden = true; }, 240);
    }, 2200);
  }

  function formatRelativeFa(tsSec) {
    if (!tsSec) return "نامشخص";
    const diff = Math.max(0, Math.floor(Date.now() / 1000 - tsSec));
    if (diff < 60) return "لحظاتی پیش";
    if (diff < 3600) return `${toFa(Math.floor(diff / 60))} دقیقه پیش`;
    if (diff < 86400) return `${toFa(Math.floor(diff / 3600))} ساعت پیش`;
    return `${toFa(Math.floor(diff / 86400))} روز پیش`;
  }

  function pointerLabelFa(ptrs) {
    if (!Array.isArray(ptrs) || !ptrs.length) return "نامشخص";
    const map = { touch: "موبایل", mouse: "دسکتاپ", pen: "قلم", other: "سایر" };
    return ptrs.map((p) => map[p] || p).join(" / ");
  }

  async function apiFetch(path, opts = {}) {
    const headers = {
      Authorization: `Bearer ${state.adminKey}`,
      ...(opts.headers || {}),
    };
    const res = await fetch(`${state.apiBase}${path}`, { ...opts, headers });
    if (res.status === 401) throw new Error("UNAUTHORIZED");
    if (!res.ok) throw new Error(`HTTP_${res.status}`);
    return res;
  }

  // ---------------------------------------------------------------------------
  // Smooth Polyline & Mini Glyph Renderer (matches studio fidelity)
  // ---------------------------------------------------------------------------

  function strokeSmoothPolyline(ctx, pts, mapPt) {
    if (!pts || pts.length === 0) return;
    if (pts.length === 1) {
      const [px, py] = mapPt(pts[0][0], pts[0][1]);
      ctx.beginPath();
      ctx.arc(px, py, Math.max(1.8, ctx.lineWidth * 0.5), 0, Math.PI * 2);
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
    ctx.lineTo(...mapPt(last[0], last[1]));
    ctx.stroke();
  }

  function getSamplePolys(s) {
    if (!s) return [];
    if (Array.isArray(s.raw_strokes) && s.raw_strokes.length) return s.raw_strokes;
    if (Array.isArray(s.ctrl_strokes) && s.ctrl_strokes.length) return s.ctrl_strokes;
    if (Array.isArray(s.ctrl) && s.ctrl.length) return [s.ctrl];
    return [];
  }

  function renderMiniGlyph(canvas, sampleObj) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = 96, h = 66;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const polys = getSamplePolys(sampleObj);
    const flat = polys.flat();
    if (!flat.length) return;

    const xs = flat.map((p) => p[0]);
    const ys = flat.map((p) => p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys, -0.35), maxY = Math.max(...ys, 0.25);
    const scale = Math.min((w - 20) / Math.max(0.45, maxX - minX), (h - 18) / Math.max(0.45, maxY - minY));
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    const mapPt = (nx, ny) => [w / 2 + (nx - cx) * scale, h / 2 + (ny - cy) * scale];

    const dark = isDarkTheme();
    const baseY = h / 2 + (0 - cy) * scale;
    if (baseY > 6 && baseY < h - 6) {
      ctx.strokeStyle = dark ? "rgba(255,255,255,0.12)" : "rgba(29,29,31,0.11)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(8, baseY);
      ctx.lineTo(w - 8, baseY);
      ctx.stroke();
    }

    ctx.strokeStyle = dark ? "#f5f6f8" : "#1d1d1f";
    ctx.fillStyle = dark ? "#f5f6f8" : "#1d1d1f";
    ctx.lineWidth = 2.3;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const poly of polys) strokeSmoothPolyline(ctx, poly, mapPt);
  }

  // ---------------------------------------------------------------------------
  // Live Sentence Stitcher for Any Selected Writer
  // ---------------------------------------------------------------------------

  function computeJoinPoints(polys, joinR, joinL) {
    const pts = polys.flat();
    const near = pts.filter((p) => Math.abs(p[1]) <= 0.32);
    const pool = near.length >= 3 ? near : pts;
    let entry = null, exit = null;
    if (joinR) entry = pool.reduce((a, b) => (b[0] > a[0] ? b : a), pool[0]);
    if (joinL) exit = pool.reduce((a, b) => (b[0] < a[0] ? b : a), pool[0]);
    return { entry, exit };
  }

  function resolveAnchor(sampleObj, polys, mark) {
    const isBottom = mark === "1b" || mark === "2b" || mark === "3b";
    if (sampleObj && sampleObj.anchors) {
      if (isBottom && sampleObj.anchors.below) return sampleObj.anchors.below;
      if (!isBottom && sampleObj.anchors.above) return sampleObj.anchors.above;
    }
    const flat = polys.flat();
    const xs = flat.map((p) => p[0]), ys = flat.map((p) => p[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    return isBottom ? [cx, Math.max(...ys) + 0.30] : [cx, Math.min(...ys) - 0.30];
  }

  function drawSimpleMark(ctx, x, y, mark, scale, color, latestMap) {
    const markKeyMap = {
      sarkesh1: "mark_sarkesh1", sarkesh2: "mark_sarkesh2", madd: "mark_madd",
      "2t": "mark_2dot", "2b": "mark_2dot", "3t": "mark_3dot", "3b": "mark_3dot",
    };
    const mk = markKeyMap[mark];
    if (mk && state.byKey[mk]) {
      const mSample = latestMap[String(state.byKey[mk].id)];
      const mPolys = getSamplePolys(mSample);
      if (mPolys.length) {
        const flat = mPolys.flat();
        const xs = flat.map((p) => p[0]), ys = flat.map((p) => p[1]);
        const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
        const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
        const span = Math.max(0.18, Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)));
        const tSpan = (mark.startsWith("sarkesh") ? 0.62 : mark === "madd" ? 0.56 : 0.30) * scale;
        const s = tSpan / span;
        const fy = mark === "3b" ? -1 : 1;
        ctx.save();
        ctx.strokeStyle = color; ctx.fillStyle = color;
        ctx.lineWidth = Math.max(2, scale * 0.065);
        ctx.lineCap = "round"; ctx.lineJoin = "round";
        for (const p of mPolys) strokeSmoothPolyline(ctx, p, (nx, ny) => [x + (nx - cx) * s, y + (ny - cy) * s * fy]);
        ctx.restore();
        return;
      }
    }
    const r = Math.max(2, scale * 0.055);
    ctx.save();
    ctx.fillStyle = color; ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2, scale * 0.065);
    ctx.lineCap = "round";
    if (mark === "1t" || mark === "1b") { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); }
    else if (mark === "2t" || mark === "2b") { ctx.beginPath(); ctx.moveTo(x - r * 2, y); ctx.lineTo(x + r * 2, y); ctx.stroke(); }
    else if (mark === "3t") { ctx.beginPath(); ctx.moveTo(x - r * 2.2, y + r * 1.2); ctx.lineTo(x, y - r * 1.6); ctx.lineTo(x + r * 2.2, y + r * 1.2); ctx.stroke(); }
    else if (mark === "3b") { ctx.beginPath(); ctx.moveTo(x - r * 2.2, y - r * 1.2); ctx.lineTo(x, y + r * 1.6); ctx.lineTo(x + r * 2.2, y - r * 1.2); ctx.stroke(); }
    else if (mark === "sarkesh1" || mark === "sarkesh2") {
      const len = scale * 0.4;
      ctx.beginPath(); ctx.moveTo(x + len * 0.55, y - len * 0.5); ctx.lineTo(x - len * 0.5, y + len * 0.2); ctx.stroke();
      if (mark === "sarkesh2") { ctx.beginPath(); ctx.moveTo(x + len * 0.55, y - len * 0.85); ctx.lineTo(x - len * 0.4, y - len * 0.15); ctx.stroke(); }
    } else if (mark === "madd") {
      const w = scale * 0.34;
      ctx.beginPath(); ctx.moveTo(x - w, y + r); ctx.quadraticCurveTo(x - w * 0.3, y - r * 3, x, y); ctx.quadraticCurveTo(x + w * 0.3, y + r * 3, x + w, y - r); ctx.stroke();
    }
    ctx.restore();
  }

  function renderInspectorStitch() {
    if (!state.selectedWriterData || !window.QalamShaper || !state.byKey) return;
    const canvas = $("insp-stitch-canvas");
    const rect = canvas.getBoundingClientRect();
    const w = rect.width || 560, h = rect.height || 150;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const text = ($("insp-phrase-input").value || "سلام دنیا ۱۴۰۵").trim();
    const tokens = window.QalamShaper.shapePersian(text, state.byKey);
    const latestMap = state.selectedWriterData.latest || {};
    const dark = isDarkTheme();
    const ink = dark ? "#f5f6f8" : "#1d1d1f";
    const ghost = dark ? "rgba(252,252,252,0.18)" : "rgba(29,29,31,0.18)";
    const baseLine = dark ? "rgba(255,255,255,0.12)" : "rgba(29,29,31,0.12)";

    let estUnits = 0;
    const items = tokens.map((tok) => {
      if (tok.type === "space") { estUnits += 0.72; return { tok, polys: null, sample: null }; }
      if (tok.type === "zwnj") { estUnits += 0.24; return { tok, polys: null, sample: null }; }
      if (tok.type !== "glyph") return { tok, polys: null, sample: null };
      const sample = latestMap[String(tok.class_id)];
      const polys = getSamplePolys(sample);
      if (polys.length) {
        const xs = polys.flat().map((p) => p[0]);
        estUnits += Math.max(0.3, Math.max(...xs) - Math.min(...xs)) + (tok.join_left ? 0 : 0.24);
      } else estUnits += 0.85;
      return { tok, polys: polys.length ? polys : null, sample };
    });

    const baseY = h * 0.64;
    const scale = estUnits > 0 ? Math.min(h * 0.28, (w - 56) / estUnits) : h * 0.28;
    let penX = w / 2 + (estUnits * scale) / 2;
    let penY = baseY;
    let prevJoined = false;

    ctx.strokeStyle = baseLine;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(20, baseY); ctx.lineTo(w - 20, baseY); ctx.stroke();

    ctx.strokeStyle = ink; ctx.fillStyle = ink;
    ctx.lineWidth = 2.8; ctx.lineCap = "round"; ctx.lineJoin = "round";

    for (const { tok, polys, sample } of items) {
      if (tok.type === "space") { penX -= scale * 0.72; prevJoined = false; continue; }
      if (tok.type === "zwnj") { penX -= scale * 0.24; prevJoined = false; continue; }
      if (tok.type !== "glyph") { prevJoined = false; continue; }
      if (!polys) {
        ctx.save();
        ctx.fillStyle = ghost;
        ctx.font = `${Math.round(scale * 1.2)}px "Dastkhat", sans-serif`;
        ctx.textAlign = "right";
        ctx.fillText(tok.char, penX, baseY);
        ctx.restore();
        penX -= scale * 0.85;
        prevJoined = false;
        continue;
      }
      const flat = polys.flat();
      const xs = flat.map((p) => p[0]);
      const minX = Math.min(...xs), maxX = Math.max(...xs);
      const joins = computeJoinPoints(polys, tok.join_right, tok.join_left);
      const entry = joins.entry || flat[0];
      const exit = joins.exit || flat[flat.length - 1];
      let dx, dy;
      if (tok.join_right && prevJoined) { dx = penX - entry[0] * scale; dy = penY - entry[1] * scale; }
      else { dx = penX - maxX * scale; dy = baseY; }
      for (const poly of polys) strokeSmoothPolyline(ctx, poly, (nx, ny) => [dx + nx * scale, dy + ny * scale]);
      if (tok.mark && tok.mark !== "none") {
        const anc = resolveAnchor(sample, polys, tok.mark);
        drawSimpleMark(ctx, dx + anc[0] * scale, dy + anc[1] * scale, tok.mark, scale, ink, latestMap);
      }
      if (tok.join_left) { penX = dx + exit[0] * scale; penY = dy + exit[1] * scale; prevJoined = true; }
      else { penX = dx + minX * scale - scale * 0.24; penY = baseY; prevJoined = false; }
    }
  }

  // ---------------------------------------------------------------------------
  // Charts & Overview Rendering
  // ---------------------------------------------------------------------------

  function renderTimelineChart(timeline) {
    const canvas = $("chart-timeline");
    const rect = canvas.getBoundingClientRect();
    const w = rect.width || 480, h = rect.height || 220;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const dark = isDarkTheme();
    const gridColor = dark ? "rgba(255,255,255,0.07)" : "rgba(29,29,31,0.07)";
    const textColor = dark ? "#9a9ea8" : "#59595e";
    const barColor = dark ? "#78b8ff" : "#0071ec";

    if (!timeline || timeline.length === 0) {
      $("timeline-peak").textContent = "بیشینه: ۰";
      ctx.fillStyle = textColor;
      ctx.font = '14px "Dastkhat", sans-serif';
      ctx.textAlign = "center";
      ctx.fillText("هنوز نمونه‌ای ثبت نشده — به محض ثبت اولین حرف نمودار زنده می‌شود", w / 2, h / 2);
      return;
    }

    const maxVal = Math.max(1, ...timeline.map((b) => b.count));
    $("timeline-peak").textContent = `بیشینه: ${toFa(maxVal)} نمونه / ۱۵دقیقه`;

    const padL = 34, padR = 14, padT = 16, padB = 30;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    // Horizontal hairline grid (3 steps)
    ctx.strokeStyle = gridColor;
    ctx.fillStyle = textColor;
    ctx.lineWidth = 1;
    ctx.font = '11px "Dastkhat", sans-serif';
    ctx.textAlign = "right";
    for (let i = 0; i <= 3; i++) {
      const y = padT + (plotH * i) / 3;
      const val = Math.round(maxVal * (1 - i / 3));
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      ctx.fillText(toFa(val), padL - 6, y + 4);
    }

    const n = timeline.length;
    const slotW = plotW / Math.max(n, 1);
    const barW = Math.min(26, Math.max(4, slotW * 0.62));

    timeline.forEach((b, idx) => {
      const bh = Math.max(3, (b.count / maxVal) * plotH);
      const x = padL + idx * slotW + (slotW - barW) / 2;
      const y = padT + plotH - bh;
      ctx.fillStyle = barColor;
      ctx.beginPath();
      ctx.roundRect(x, y, barW, bh, [5, 5, 2, 2]);
      ctx.fill();

      // Show sparse time ticks cleanly
      const step = Math.max(1, Math.ceil(n / 5));
      if (idx % step === 0 || idx === n - 1) {
        const dt = new Date(b.ts * 1000);
        const hh = String(dt.getHours()).padStart(2, "0");
        const mm = String(dt.getMinutes()).padStart(2, "0");
        ctx.fillStyle = textColor;
        ctx.textAlign = "center";
        ctx.fillText(`${toFa(hh)}:${toFa(mm)}`, x + barW / 2, h - 10);
      }
    });
  }

  function renderCoverageGrid(classCounts) {
    const grid = $("coverage-grid");
    grid.innerHTML = "";
    if (!state.spec) return;
    const vals = Object.values(classCounts);
    const maxCnt = Math.max(1, ...vals);
    const covered = vals.filter((v) => v > 0).length;
    const pct = Math.round((covered / state.spec.total_classes) * 100);
    $("coverage-badge").textContent = `${toFa(pct)}٪ پوشش`;

    for (const cls of state.spec.classes) {
      const cnt = classCounts[String(cls.id)] || 0;
      const el = document.createElement("div");
      el.className = `cov-cell${cnt > 0 ? " is-has" : ""}${cnt >= maxCnt * 0.5 && cnt > 0 ? " is-strong" : ""}`;
      el.title = `${cls.title_fa} — ${toFa(cnt)} نمونه`;
      if (cnt > 0) {
        const alpha = (0.08 + 0.24 * (cnt / maxCnt)).toFixed(3);
        el.style.background = isDarkTheme()
          ? `rgba(120, 184, 255, ${alpha})`
          : `rgba(0, 113, 236, ${alpha})`;
      }
      el.innerHTML = `<span class="cov-glyph">${cls.display_alt || cls.display}</span><span class="cov-num">${toFa(cnt)}</span>`;
      grid.appendChild(el);
    }
  }

  function renderOverview() {
    const ov = state.overview;
    if (!ov) return;

    $("kpi-total-samples").textContent = toFa(ov.total_samples);
    const avg = ov.total_writers > 0 ? (ov.total_samples / ov.total_writers).toFixed(1) : "0";
    $("kpi-avg-per-writer").textContent = `میانگین ${toFa(avg)} نمونه به ازای هر نفر`;

    $("kpi-total-writers").textContent = toFa(ov.total_writers);
    $("kpi-completed-writers").textContent = `${toFa(ov.completed_writers)} نفر دور کامل ۷۵ تایی`;

    $("kpi-coverage").textContent = `${toFa(ov.covered_classes_global)} / ${toFa(ov.total_classes)}`;
    const minClass = Math.min(...Object.values(ov.class_counts));
    $("kpi-min-class").textContent = `کمترین رسم: ${toFa(minClass)} نمونه`;

    const p = ov.pointer_counts || { touch: 0, mouse: 0, pen: 0 };
    const pSum = Math.max(1, (p.touch || 0) + (p.mouse || 0) + (p.pen || 0) + (p.other || 0));
    const tPct = Math.round(((p.touch || 0) / pSum) * 100);
    const mPct = Math.round(((p.mouse || 0) / pSum) * 100);
    const penPct = Math.round(((p.pen || 0) / pSum) * 100);
    $("pointer-bar").innerHTML = `
      <span class="pointer-seg-touch" style="width:${tPct}%"></span>
      <span class="pointer-seg-mouse" style="width:${mPct}%"></span>
      <span class="pointer-seg-pen" style="width:${penPct}%"></span>
    `;
    $("kpi-pointers").textContent = `موبایل ${toFa(tPct)}٪ · ماوس ${toFa(mPct)}٪ · قلم ${toFa(penPct)}٪`;

    const now = new Date();
    $("last-updated").textContent = `آخرین بروزرسانی: ${toFa(String(now.getHours()).padStart(2, "0"))}:${toFa(String(now.getMinutes()).padStart(2, "0"))}:${toFa(String(now.getSeconds()).padStart(2, "0"))}`;

    renderTimelineChart(ov.timeline);
    renderCoverageGrid(ov.class_counts);
    renderWritersList();
  }

  function renderWritersList() {
    const listEl = $("writers-list");
    listEl.innerHTML = "";
    if (!state.overview) return;

    const q = ($("writers-search").value || "").trim().toLowerCase();
    const sort = $("writers-sort").value;

    let writers = [...(state.overview.writers || [])];
    if (q) {
      writers = writers.filter((w) =>
        (w.writer || "").toLowerCase().includes(q) || (w.writer_id || "").toLowerCase().includes(q)
      );
    }
    if (sort === "samples") writers.sort((a, b) => b.sample_count - a.sample_count);
    else if (sort === "covered") writers.sort((a, b) => b.covered_classes - a.covered_classes);
    else writers.sort((a, b) => b.last_ts - a.last_ts);

    $("writers-count-sub").textContent = `${toFa(writers.length)} نویسنده`;

    if (writers.length === 0) {
      listEl.innerHTML = '<p class="empty-sub" style="text-align:center;padding:24px 8px;">هنوز نویسنده‌ای ثبت نشده است.</p>';
      return;
    }

    for (const w of writers) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `writer-row${w.writer_id === state.selectedWriterId ? " is-selected" : ""}`;
      const pct = Math.min(100, Math.round((w.covered_classes / 75) * 100));
      btn.innerHTML = `
        <div class="writer-row-top">
          <span class="writer-name">${escapeHtml(w.writer)}</span>
          <span class="writer-time">${formatRelativeFa(w.last_ts)}</span>
        </div>
        <div class="writer-prog-track">
          <div class="writer-prog-fill${pct >= 100 ? " is-done" : ""}" style="width:${pct}%"></div>
        </div>
        <div class="writer-row-meta">
          <span>${toFa(w.covered_classes)} از ۷۵ رسم · ${toFa(w.sample_count)} نمونه</span>
          <span>${pointerLabelFa(w.pointers)}</span>
        </div>
      `;
      btn.addEventListener("click", () => selectWriter(w.writer_id));
      listEl.appendChild(btn);
    }
  }

  function escapeHtml(s) {
    return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  async function selectWriter(writerId) {
    state.selectedWriterId = writerId;
    renderWritersList();
    try {
      const res = await apiFetch(`/api/admin/writer?writer_id=${encodeURIComponent(writerId)}`);
      state.selectedWriterData = await res.json();
      renderInspector();
    } catch {
      showToast("خطا در بارگذاری نمونه‌های نویسنده");
    }
  }

  function renderInspector() {
    const d = state.selectedWriterData;
    if (!d) {
      $("inspector-empty").hidden = false;
      $("inspector-content").hidden = true;
      return;
    }
    $("inspector-empty").hidden = true;
    $("inspector-content").hidden = false;
    $("insp-name").textContent = d.writer || "کاربر";
    $("insp-id").textContent = d.writer_id;
    $("insp-counts").textContent = `${toFa(d.covered_classes)} از ۷۵ رسم · ${toFa(d.total_samples)} نمونه`;

    renderInspectorStitch();
    renderInspectorGallery();
  }

  function renderInspectorGallery() {
    const d = state.selectedWriterData;
    const gal = $("insp-gallery");
    gal.innerHTML = "";
    if (!d || !state.spec) return;

    const filter = state.galleryFilter;
    const items = (d.samples || []).filter((s) => {
      const cls = state.byId[s.class_id];
      if (!cls || filter === "all") return true;
      if (filter === "digits") return cls.group === "digits";
      if (filter === "marks") return cls.group === "marks";
      return cls.group !== "digits" && cls.group !== "marks";
    });

    if (items.length === 0) {
      gal.innerHTML = '<p class="empty-sub" style="grid-column:1/-1;text-align:center;padding:24px;">نمونه‌ای در این دسته نیست.</p>';
      return;
    }

    items.forEach((s, idx) => {
      const cls = state.byId[s.class_id] || { display: "?", form_fa: "" };
      const card = document.createElement("div");
      card.className = "glyph-card";
      card.style.animationDelay = `${Math.min(idx * 18, 220)}ms`;

      const cvs = document.createElement("canvas");
      const meta = document.createElement("div");
      meta.className = "glyph-card-meta";
      meta.innerHTML = `<span class="glyph-card-char">${cls.display_alt || cls.display}</span><span>${cls.form_fa}</span>`;

      const del = document.createElement("button");
      del.type = "button";
      del.className = "glyph-del-btn";
      del.setAttribute("aria-label", "حذف این نمونه");
      del.title = "حذف این نمونه";
      del.innerHTML = '<svg width="10" height="10" viewBox="0 0 256 256" fill="currentColor"><path d="M208.49 191.51a12 12 0 0 1-17 17L128 145l-63.51 63.49a12 12 0 0 1-17-17L111 128L47.51 64.49a12 12 0 0 1 17-17L128 111l63.51-63.52a12 12 0 0 1 17 17L145 128Z"/></svg>';
      del.addEventListener("click", () => {
        openConfirm(
          "حذف این نمونه؟",
          `نمونه «${cls.display_alt || cls.display}» (${cls.form_fa}) از ${d.writer} برای همیشه از دیتابیس حذف می‌شه.`,
          async () => {
            await apiFetch(`/api/admin/samples/${encodeURIComponent(s.sample_id)}`, { method: "DELETE" });
            showToast("نمونه حذف شد");
            await loadOverview();
            await selectWriter(d.writer_id);
          }
        );
      });

      card.appendChild(cvs);
      card.appendChild(meta);
      card.appendChild(del);
      gal.appendChild(card);
      renderMiniGlyph(cvs, s);
    });
  }

  // ---------------------------------------------------------------------------
  // Confirmation Modal & Actions
  // ---------------------------------------------------------------------------

  function openConfirm(title, desc, onConfirm) {
    state.pendingAction = onConfirm;
    $("confirm-title").textContent = title;
    $("confirm-desc").textContent = desc;
    $("btn-confirm-yes").disabled = false;
    const bd = $("confirm-backdrop");
    bd.hidden = false;
    requestAnimationFrame(() => bd.classList.add("is-open"));
  }

  function closeConfirm() {
    const bd = $("confirm-backdrop");
    if (bd.hidden) return;
    bd.classList.remove("is-open");
    state.pendingAction = null;
    setTimeout(() => { bd.hidden = true; }, 240);
  }

  async function loadOverview() {
    const res = await apiFetch("/api/admin/overview");
    state.overview = await res.json();
    renderOverview();
  }

  async function downloadJsonl() {
    try {
      const res = await apiFetch("/api/admin/export");
      const text = await res.text();
      const blob = new Blob([text], { type: "application/x-ndjson;charset=utf-8" });
      const a = document.createElement("a");
      a.download = `qalamnegar_samples_${new Date().toISOString().slice(0, 10)}.jsonl`;
      a.href = URL.createObjectURL(blob);
      a.click();
      showToast("فایل JSONL دانلود شد");
    } catch {
      showToast("خطا در دانلود دیتاست");
    }
  }

  function startAutoRefresh() {
    stopAutoRefresh();
    state.autoTimer = setInterval(() => {
      if ($("chk-auto-refresh").checked && document.visibilityState === "visible" && state.adminKey) {
        loadOverview().catch(() => {});
      }
    }, 30000);
  }

  function stopAutoRefresh() {
    if (state.autoTimer) clearInterval(state.autoTimer);
    state.autoTimer = null;
  }

  async function enterDashboard(key, remember) {
    state.adminKey = key;
    $("auth-error").hidden = true;
    $("btn-auth-submit").disabled = true;
    try {
      await loadOverview();
      if (remember) localStorage.setItem("qalam_admin_key", key);
      else sessionStorage.setItem("qalam_admin_key", key);
      $("auth-shell").hidden = true;
      $("dash-shell").hidden = false;
      startAutoRefresh();
      // Auto-select latest writer if any exist
      if (state.overview.writers && state.overview.writers.length > 0) {
        selectWriter(state.overview.writers[0].writer_id);
      }
    } catch (err) {
      state.adminKey = null;
      $("auth-error").textContent = err.message === "UNAUTHORIZED"
        ? "کلید مدیریت اشتباه است."
        : "خطا در اتصال به سرور کلادفلر.";
      $("auth-error").hidden = false;
    } finally {
      $("btn-auth-submit").disabled = false;
    }
  }

  function logout() {
    stopAutoRefresh();
    state.adminKey = null;
    state.selectedWriterId = null;
    state.selectedWriterData = null;
    localStorage.removeItem("qalam_admin_key");
    sessionStorage.removeItem("qalam_admin_key");
    $("dash-shell").hidden = true;
    $("auth-shell").hidden = false;
    $("admin-key-input").value = "";
    $("admin-key-input").focus();
  }

  async function boot() {
    state.apiBase = resolveApiBase();
    state.spec = await fetch("./spec.json").then((r) => r.json());
    for (const c of state.spec.classes) {
      state.byId[c.id] = c;
      state.byKey[c.key] = c;
    }

    const saved = localStorage.getItem("qalam_admin_key") || sessionStorage.getItem("qalam_admin_key");
    if (saved) {
      enterDashboard(saved, Boolean(localStorage.getItem("qalam_admin_key")));
    }
  }

  function bindEvents() {
    document.querySelectorAll("[data-theme-toggle]").forEach((b) => b.addEventListener("click", toggleTheme));

    $("auth-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const key = ($("admin-key-input").value || "").trim();
      if (key) enterDashboard(key, $("chk-remember-key").checked);
    });

    $("btn-refresh").addEventListener("click", async () => {
      try {
        await loadOverview();
        if (state.selectedWriterId) await selectWriter(state.selectedWriterId);
        showToast("آمار بروزرسانی شد");
      } catch { showToast("خطا در بروزرسانی"); }
    });

    $("btn-export-jsonl").addEventListener("click", downloadJsonl);
    $("btn-logout").addEventListener("click", logout);

    $("writers-search").addEventListener("input", renderWritersList);
    $("writers-sort").addEventListener("change", renderWritersList);

    $("btn-insp-stitch").addEventListener("click", renderInspectorStitch);
    $("insp-phrase-input").addEventListener("keydown", (e) => { if (e.key === "Enter") renderInspectorStitch(); });

    document.querySelectorAll("[data-insp-filter]").forEach((b) => {
      b.addEventListener("click", () => {
        state.galleryFilter = b.dataset.inspFilter;
        document.querySelectorAll("[data-insp-filter]").forEach((x) => x.classList.toggle("is-active", x === b));
        renderInspectorGallery();
      });
    });

    $("btn-purge-writer").addEventListener("click", () => {
      const d = state.selectedWriterData;
      if (!d) return;
      openConfirm(
        "حذف کامل نویسنده؟",
        `تمام ${toFa(d.total_samples)} نمونه ثبت‌شده توسط «${d.writer}» برای همیشه از دیتابیس حذف می‌شه.`,
        async () => {
          await apiFetch(`/api/admin/writer?writer_id=${encodeURIComponent(d.writer_id)}`, { method: "DELETE" });
          state.selectedWriterId = null;
          state.selectedWriterData = null;
          renderInspector();
          await loadOverview();
          showToast("نویسنده و تمام نمونه‌هایش حذف شدند");
        }
      );
    });

    $("btn-confirm-no").addEventListener("click", closeConfirm);
    $("confirm-backdrop").addEventListener("click", (e) => { if (e.target === $("confirm-backdrop")) closeConfirm(); });
    $("btn-confirm-yes").addEventListener("click", async () => {
      if (!state.pendingAction) return;
      $("btn-confirm-yes").disabled = true;
      try {
        await state.pendingAction();
      } catch {
        showToast("خطا در انجام عملیات");
      } finally {
        closeConfirm();
      }
    });

    window.addEventListener("resize", () => {
      if (state.overview) renderTimelineChart(state.overview.timeline);
      if (state.selectedWriterData) renderInspectorStitch();
    });
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !$("confirm-backdrop").hidden) closeConfirm();
    });
  }

  window.addEventListener("DOMContentLoaded", () => {
    bindEvents();
    boot();
  });
})();
