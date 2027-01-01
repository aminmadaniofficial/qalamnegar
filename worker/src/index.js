/**
 * QalamNegar Collector API — Cloudflare Worker + D1 (SQLite)
 *
 * Endpoints:
 *   GET    /api/health                        -> { ok: true }
 *   GET    /api/stats?writer_id=<id>          -> per-user isolated progress & latest strokes
 *   POST   /api/samples                       -> append one recorded glyph sample for writer_id
 *   DELETE /api/samples/:id?writer_id=<id>    -> delete a sample belonging to writer_id
 *   GET    /api/admin/export                  -> protected JSONL dump (Authorization: Bearer <ADMIN_KEY>)
 */

const TOTAL_CLASSES = 75;
const ALLOWED_ORIGINS = new Set([
  "https://aminmadaniofficial.github.io",
  "http://127.0.0.1:8765",
  "http://localhost:8765",
]);

function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "";
  const allow = ALLOWED_ORIGINS.has(origin) || origin.startsWith("http://192.168.")
    ? origin
    : "https://aminmadaniofficial.github.io";
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function jsonResponse(request, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders(request),
    },
  });
}

function cleanWriterId(raw) {
  return String(raw || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    // 1. Health check
    if (request.method === "GET" && path === "/api/health") {
      return jsonResponse(request, { ok: true, service: "qalamnegar-collector" });
    }

    // 1b. Public anonymous aggregate counts per class (for smart balanced glyph ordering — zero PII!)
    if (request.method === "GET" && path === "/api/global-counts") {
      const counts = {};
      for (let i = 0; i < TOTAL_CLASSES; i++) counts[String(i)] = 0;
      const { results } = await env.DB.prepare(
        "SELECT class_id, COUNT(*) AS cnt FROM samples GROUP BY class_id"
      ).all();
      for (const row of results || []) {
        const cid = String(row.class_id);
        if (cid in counts) counts[cid] = Number(row.cnt || 0);
      }
      return new Response(JSON.stringify({ counts, total_classes: TOTAL_CLASSES }), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "public, max-age=30",
          ...corsHeaders(request),
        },
      });
    }

    // 2. Per-user isolated stats (NEVER exposes other users' handwriting)
    if (request.method === "GET" && path === "/api/stats") {
      const writerId = cleanWriterId(url.searchParams.get("writer_id"));
      const counts = {};
      const samplesByClass = {};
      for (let i = 0; i < TOTAL_CLASSES; i++) {
        counts[String(i)] = 0;
        samplesByClass[String(i)] = [];
      }
      const latest = {};
      let totalSamples = 0;

      if (writerId) {
        const { results } = await env.DB.prepare(
          "SELECT sample_id, ts, class_id, payload_json FROM samples WHERE writer_id = ? ORDER BY ts ASC"
        ).bind(writerId).all();

        for (const row of results || []) {
          const cid = String(row.class_id);
          if (!(cid in counts)) continue;
          counts[cid] += 1;
          totalSamples += 1;
          try {
            const p = JSON.parse(row.payload_json);
            const rawCompact = (p.strokes || [])
              .filter((st) => Array.isArray(st) && st.length >= 1)
              .map((st) => st.map((pt) => [Number(pt.x.toFixed(4)), Number(pt.y.toFixed(4))]));
            const compactSample = {
              sample_id: row.sample_id,
              ts: Number(row.ts || p.ts || 0),
              raw_strokes: rawCompact,
              ctrl: p.ctrl || null,
              ctrl_strokes: p.ctrl_strokes || null,
              joins: p.joins || null,
              anchor: p.anchor || null,
              anchors: p.anchors || null,
              pen_width: p.pen_width || 1.0,
            };
            latest[cid] = compactSample;
            samplesByClass[cid].push(compactSample);
          } catch {
            // Skip malformed record
          }
        }
      }

      const covered = Object.values(counts).filter((v) => v > 0).length;
      return jsonResponse(request, {
        writer_id: writerId,
        total_samples: totalSamples,
        covered_classes: covered,
        ready_classes: covered,
        target_per_class: 1,
        total_classes: TOTAL_CLASSES,
        counts,
        latest,
        samples_by_class: samplesByClass,
      });
    }

    // 3. Save one stroke sample step-by-step
    if (request.method === "POST" && path === "/api/samples") {
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse(request, { error: "Invalid JSON" }, 400);
      }

      const classId = Number(body.class_id);
      if (!Number.isInteger(classId) || classId < 0 || classId >= TOTAL_CLASSES) {
        return jsonResponse(request, { error: "Invalid class_id" }, 400);
      }
      if (!Array.isArray(body.strokes) || body.strokes.length === 0) {
        return jsonResponse(request, { error: "At least one stroke is required" }, 400);
      }

      const writerId = cleanWriterId(body.writer_id) || `u_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const writerName = String(body.writer || "کاربر").trim().slice(0, 32) || "کاربر";
      const classKey = String(body.key || `c_${classId}`).slice(0, 32);
      const pointer = String(body.pointer || "touch").slice(0, 16);
      const sampleId = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
      const ts = Date.now() / 1000;

      const record = {
        sample_id: sampleId,
        ts: Number(ts.toFixed(3)),
        writer_id: writerId,
        writer: writerName,
        class_id: classId,
        key: classKey,
        strokes: body.strokes,
        ctrl: body.ctrl || null,
        ctrl_strokes: body.ctrl_strokes || null,
        joins: body.joins || null,
        anchor: body.anchor || null,
        anchors: body.anchors || null,
        pen_width: Number(body.pen_width || 1.0),
        pointer,
      };

      const payloadJson = JSON.stringify(record);
      if (payloadJson.length > 250_000) {
        return jsonResponse(request, { error: "Payload too large" }, 413);
      }

      await env.DB.prepare(
        "INSERT INTO samples (sample_id, ts, writer_id, writer, class_id, class_key, pointer, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(sampleId, ts, writerId, writerName, classId, classKey, pointer, payloadJson).run();

      return jsonResponse(request, { ok: true, sample_id: sampleId, writer_id: writerId }, 201);
    }

    // 4. Delete a single sample (only if owned by writer_id)
    if (request.method === "DELETE" && path.startsWith("/api/samples/")) {
      const sampleId = path.slice("/api/samples/".length).replace(/[^A-Za-z0-9_-]/g, "");
      const writerId = cleanWriterId(url.searchParams.get("writer_id"));
      if (!sampleId || !writerId) {
        return jsonResponse(request, { error: "Missing sample_id or writer_id" }, 400);
      }
      const res = await env.DB.prepare(
        "DELETE FROM samples WHERE sample_id = ? AND writer_id = ?"
      ).bind(sampleId, writerId).run();
      return jsonResponse(request, { ok: true, changes: res.meta?.changes || 0 });
    }

    // 5. Admin-only dataset export (JSONL compatible 1:1 with prep_fa.py!)
    if (request.method === "GET" && path === "/api/admin/export") {
      const auth = request.headers.get("Authorization") || "";
      if (!env.ADMIN_KEY || auth !== `Bearer ${env.ADMIN_KEY}`) {
        return jsonResponse(request, { error: "Unauthorized" }, 401);
      }
      const { results } = await env.DB.prepare("SELECT payload_json FROM samples ORDER BY ts ASC").all();
      const lines = (results || []).map((r) => r.payload_json).join("\n") + "\n";
      return new Response(lines, {
        status: 200,
        headers: {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Content-Disposition": 'attachment; filename="qalamnegar_all_samples.jsonl"',
          ...corsHeaders(request),
        },
      });
    }

    // 6. Admin-only live analytics overview (writers, 75-class coverage, timeline, pointers)
    if (request.method === "GET" && path === "/api/admin/overview") {
      const auth = request.headers.get("Authorization") || "";
      if (!env.ADMIN_KEY || auth !== `Bearer ${env.ADMIN_KEY}`) {
        return jsonResponse(request, { error: "Unauthorized" }, 401);
      }
      const { results } = await env.DB.prepare(
        "SELECT sample_id, ts, writer_id, writer, class_id, pointer FROM samples ORDER BY ts ASC"
      ).all();

      const classCounts = {};
      for (let i = 0; i < TOTAL_CLASSES; i++) classCounts[String(i)] = 0;
      const pointerCounts = { touch: 0, mouse: 0, pen: 0, other: 0 };
      const writersMap = new Map();
      const hourBuckets = new Map();

      for (const row of results || []) {
        const cid = String(row.class_id);
        if (cid in classCounts) classCounts[cid] += 1;

        const ptr = row.pointer === "touch" || row.pointer === "mouse" || row.pointer === "pen" ? row.pointer : "other";
        pointerCounts[ptr] += 1;

        const wid = row.writer_id || "unknown";
        let w = writersMap.get(wid);
        if (!w) {
          w = {
            writer_id: wid,
            writer: row.writer || "کاربر",
            sample_count: 0,
            class_set: new Set(),
            first_ts: Number(row.ts || 0),
            last_ts: Number(row.ts || 0),
            pointers: new Set(),
          };
          writersMap.set(wid, w);
        }
        w.sample_count += 1;
        if (row.writer) w.writer = row.writer;
        w.class_set.add(row.class_id);
        const tsNum = Number(row.ts || 0);
        if (tsNum > w.last_ts) w.last_ts = tsNum;
        if (tsNum < w.first_ts) w.first_ts = tsNum;
        w.pointers.add(ptr);

        // 15-minute bucket for fine-grained live launch activity chart
        const bucket = Math.floor(tsNum / 900) * 900;
        hourBuckets.set(bucket, (hourBuckets.get(bucket) || 0) + 1);
      }

      const writers = Array.from(writersMap.values())
        .map((w) => ({
          writer_id: w.writer_id,
          writer: w.writer,
          sample_count: w.sample_count,
          covered_classes: w.class_set.size,
          first_ts: w.first_ts,
          last_ts: w.last_ts,
          pointers: Array.from(w.pointers),
        }))
        .sort((a, b) => b.last_ts - a.last_ts);

      const timeline = Array.from(hourBuckets.entries())
        .sort((a, b) => a[0] - b[0])
        .slice(-48)
        .map(([ts, count]) => ({ ts, count }));

      const coveredClassesGlobal = Object.values(classCounts).filter((v) => v > 0).length;
      const completedWriters = writers.filter((w) => w.covered_classes >= TOTAL_CLASSES).length;

      return jsonResponse(request, {
        total_samples: (results || []).length,
        total_writers: writers.length,
        completed_writers: completedWriters,
        covered_classes_global: coveredClassesGlobal,
        total_classes: TOTAL_CLASSES,
        pointer_counts: pointerCounts,
        class_counts: classCounts,
        timeline,
        writers,
        server_ts: Date.now() / 1000,
      });
    }

    // 7. Admin-only inspect a specific writer's full recorded strokes
    if (request.method === "GET" && path === "/api/admin/writer") {
      const auth = request.headers.get("Authorization") || "";
      if (!env.ADMIN_KEY || auth !== `Bearer ${env.ADMIN_KEY}`) {
        return jsonResponse(request, { error: "Unauthorized" }, 401);
      }
      const writerId = cleanWriterId(url.searchParams.get("writer_id"));
      if (!writerId) return jsonResponse(request, { error: "Missing writer_id" }, 400);

      const { results } = await env.DB.prepare(
        "SELECT sample_id, ts, writer, class_id, pointer, payload_json FROM samples WHERE writer_id = ? ORDER BY ts ASC"
      ).bind(writerId).all();

      const samples = [];
      const latest = {};
      let writerName = "کاربر";
      for (const row of results || []) {
        if (row.writer) writerName = row.writer;
        try {
          const p = JSON.parse(row.payload_json);
          const rawCompact = (p.strokes || [])
            .filter((st) => Array.isArray(st) && st.length >= 1)
            .map((st) => st.map((pt) => [Number(pt.x.toFixed(4)), Number(pt.y.toFixed(4))]));
          const item = {
            sample_id: row.sample_id,
            ts: Number(row.ts || p.ts || 0),
            class_id: Number(row.class_id),
            pointer: row.pointer || p.pointer || "touch",
            raw_strokes: rawCompact,
            ctrl: p.ctrl || null,
            ctrl_strokes: p.ctrl_strokes || null,
            joins: p.joins || null,
            anchor: p.anchor || null,
            anchors: p.anchors || null,
            pen_width: p.pen_width || 1.0,
          };
          samples.push(item);
          latest[String(row.class_id)] = item;
        } catch {
          // Skip malformed
        }
      }
      return jsonResponse(request, {
        writer_id: writerId,
        writer: writerName,
        total_samples: samples.length,
        covered_classes: Object.keys(latest).length,
        samples,
        latest,
      });
    }

    // 8. Admin-only delete a single bad/spam sample by sample_id
    if (request.method === "DELETE" && path.startsWith("/api/admin/samples/")) {
      const auth = request.headers.get("Authorization") || "";
      if (!env.ADMIN_KEY || auth !== `Bearer ${env.ADMIN_KEY}`) {
        return jsonResponse(request, { error: "Unauthorized" }, 401);
      }
      const sampleId = path.slice("/api/admin/samples/".length).replace(/[^A-Za-z0-9_-]/g, "");
      if (!sampleId) return jsonResponse(request, { error: "Missing sample_id" }, 400);
      const res = await env.DB.prepare("DELETE FROM samples WHERE sample_id = ?").bind(sampleId).run();
      return jsonResponse(request, { ok: true, changes: res.meta?.changes || 0 });
    }

    // 9. Admin-only purge an entire spam writer
    if (request.method === "DELETE" && path === "/api/admin/writer") {
      const auth = request.headers.get("Authorization") || "";
      if (!env.ADMIN_KEY || auth !== `Bearer ${env.ADMIN_KEY}`) {
        return jsonResponse(request, { error: "Unauthorized" }, 401);
      }
      const writerId = cleanWriterId(url.searchParams.get("writer_id"));
      if (!writerId) return jsonResponse(request, { error: "Missing writer_id" }, 400);
      const res = await env.DB.prepare("DELETE FROM samples WHERE writer_id = ?").bind(writerId).run();
      return jsonResponse(request, { ok: true, changes: res.meta?.changes || 0 });
    }

    return jsonResponse(request, { error: "Not found" }, 404);
  },
};
