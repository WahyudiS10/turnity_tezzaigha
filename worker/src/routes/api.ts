/**
 * Hono routes - main API handlers
 */
import { Hono } from "hono";
import { checkHealth, listSources, createSource, deleteSource, deleteAllSources } from "../services/database";
import { searchAllAPIs } from "../services/aggregator";
import { extractText, tokenize, computeTF, computeIDF, tfidfVector, cosineSimilarity, combinedScore, shingle, shingleJaccard, extractMatchedPhrases } from "../utils/similarity";
import type { Env } from "../index";

const app = new Hono<{ Bindings: Env }>();

// ── CORS ───────────────────────────────────────────────────────
app.use("*", async (c, next) => {
  const allowed = c.env.CORS_ORIGINS?.split(",") ?? [];
  const origin = c.req.header("Origin") ?? "";
  if (allowed.includes(origin) || allowed.includes("*")) {
    c.header("Access-Control-Allow-Origin", origin || "*");
  } else {
    c.header("Access-Control-Allow-Origin", "*");
  }
  c.header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  c.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (c.req.method === "OPTIONS") {
    return c.text("", 204);
  }
  await next();
});

// ── Health ─────────────────────────────────────────────────────
app.get("/api/health", async (c) => {
  const dbConnected = await checkHealth({
    SUPABASE_URL: c.env.SUPABASE_URL,
    SUPABASE_KEY: c.env.SUPABASE_KEY,
  });
  return c.json({
    status: "ok",
    version: "1.0.0",
    db_connected: dbConnected,
    worker_name: "turnity-worker",
    ts: new Date().toISOString(),
  });
});

// ── Main check endpoint ───────────────────────────────────────
app.post("/api/check", async (c) => {
  const body = await c.req.json();
  let text: string;

  if (typeof body.text === "string" && body.text.trim()) {
    text = body.text;
  } else if (body.file instanceof ArrayBuffer) {
    text = extractText(body.file, body.contentType ?? "text/plain");
  } else {
    return c.json({ error: "No text provided. Send {text: string} or {file: ArrayBuffer, contentType: string}" }, 400);
  }

  if (text.trim().length < 50) {
    return c.json({ error: "Text too short (min 50 chars)" }, 400);
  }

  const shingleN = parseInt(c.env.SHINGLE_N ?? "3", 10);
  const minSim = parseInt(c.env.MIN_SIMILARITY_PCT ?? "15", 10) / 100;
  const topK = parseInt(c.env.TOP_K_SOURCES ?? "10", 10);

  const t0 = performance.now();

  // 1. Search external APIs
  const query = text.slice(0, 300); // use first 300 chars as search query
  const { sources: apiSources, apisUsed } = await searchAllAPIs(query, {
    OPENALEX_API_KEY: c.env.OPENALEX_API_KEY ?? "",
    SEMANTIC_SCHOLAR_API_KEY: c.env.SEMANTIC_SCHOLAR_API_KEY ?? "",
    CROSSREF_API_KEY: c.env.CROSSREF_API_KEY ?? "",
    CROSSREF_MAILTO: c.env.CROSSREF_MAILTO ?? "",
  });

  // 2. Load local sources from Supabase
  const localSources = await listSources({
    SUPABASE_URL: c.env.SUPABASE_URL,
    SUPABASE_KEY: c.env.SUPABASE_KEY,
  }).catch(() => []);

  // 3. Build reference corpus (API sources + local sources)
  const queryTokens = tokenize(text);
  const refDocs = [
    ...apiSources.map((s) => ({ text: `${s.title} ${s.authors.join(" ")} ${s.publisher ?? ""}`, meta: s })),
    ...localSources.map((s: any) => ({
      text: s.content_preview ?? s.title ?? "",
      meta: { source_id: `local_${s.id}`, title: s.title, authors: s.authors ?? [], doi: s.doi, url: s.url, publisher: s.publisher },
    })),
  ];

  // 4. Compute TF-IDF IDF matrix
  const allDocs = [queryTokens, ...refDocs.map((d) => tokenize(d.text))];
  const idf = computeIDF(allDocs);
  const qVec = tfidfVector(computeTF(queryTokens), idf);

  // 5. Score each reference
  const scored = refDocs.map((d) => {
    const dTokens = tokenize(d.text);
    const dVec = tfidfVector(computeTF(dTokens), idf);
    const cos = cosineSimilarity(qVec, dVec);
    const jac = shingleJaccard(shingle(queryTokens, shingleN), shingle(dTokens, shingleN));
    const combined = 0.5 * cos + 0.5 * jac;

    const highlights = extractMatchedPhrases(d.text, text, shingleN, 0.3);

    return {
      ...d.meta,
      similarity_score: combined,
      highlighted_phrases: highlights.map((h) => ({
        phrase: h.phrase,
        start_pos: h.start,
        end_pos: h.end,
        match_type: "exact" as const,
        confidence: h.confidence,
      })),
      match_type: "combined" as const,
    };
  });

  // 6. Filter by min similarity
  const topSources = scored
    .filter((s) => s.similarity_score >= minSim)
    .sort((a, b) => b.similarity_score - a.similarity_score)
    .slice(0, topK);

  const overallSim = topSources.length
    ? Math.round((topSources[0].similarity_score * 100).toFixed(1))
    : 0;

  const wordCount = text.split(/\s+/).length;
  const uniqueWords = new Set(queryTokens).size;
  const processingTime = Math.round(performance.now() - t0);

  const recommendations: string[] = [];
  if (overallSim >= 70) recommendations.push("High similarity found. Review and cite sources properly.");
  if (overallSim >= 40 && overallSim < 70) recommendations.push("Moderate similarity. Add unique analysis and original wording.");
  if (overallSim < 40) recommendations.push("Good - low similarity detected.");
  if (topSources.length > 0) recommendations.push(`Check ${topSources.length} sources for proper attribution.`);

  return c.json({
    overall_similarity: overallSim,
    source_count: topSources.length,
    sources: topSources,
    analysis_metadata: {
      word_count: wordCount,
      unique_words: uniqueWords,
      shingle_n: shingleN,
      tfidf_dimensions: idf.size,
      processing_time_ms: processingTime,
      apis_used: apisUsed,
    },
    recommendations,
  });
});

// ── Admin: source management ──────────────────────────────────
function verifyAdmin(c: any, password: string): boolean {
  const header = c.req.header("Authorization") ?? "";
  return header === `Bearer ${password}`;
}

app.get("/api/admin/sources", async (c) => {
  if (!verifyAdmin(c, c.env.ADMIN_PASSWORD ?? "")) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  const rows = await listSources({
    SUPABASE_URL: c.env.SUPABASE_URL,
    SUPABASE_KEY: c.env.SUPABASE_KEY,
  });
  return c.json({ sources: rows, count: rows.length });
});

app.post("/api/admin/sources", async (c) => {
  if (!verifyAdmin(c, c.env.ADMIN_PASSWORD ?? "")) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  const body = await c.req.json();
  const created = await createSource(
    { SUPABASE_URL: c.env.SUPABASE_URL, SUPABASE_KEY: c.env.SUPABASE_KEY },
    body
  );
  return c.json({ source: created }, 201);
});

app.delete("/api/admin/sources/:id", async (c) => {
  if (!verifyAdmin(c, c.env.ADMIN_PASSWORD ?? "")) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  const id = parseInt(c.req.param("id"), 10);
  await deleteSource(
    { SUPABASE_URL: c.env.SUPABASE_URL, SUPABASE_KEY: c.env.SUPABASE_KEY },
    id
  );
  return c.json({ deleted: id });
});

app.delete("/api/admin/sources/all", async (c) => {
  if (!verifyAdmin(c, c.env.ADMIN_PASSWORD ?? "")) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  await deleteAllSources({ SUPABASE_URL: c.env.SUPABASE_URL, SUPABASE_KEY: c.env.SUPABASE_KEY });
  return c.json({ cleared: true });
});

// ── 404 ───────────────────────────────────────────────────────
app.notFound((c) => c.json({ error: "Not found" }, 404));

export default app;
