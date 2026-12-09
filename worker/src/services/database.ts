/**
 * Supabase (PostgreSQL + pgvector) via REST
 * Uses Supabase's PostgREST / REST API for source storage
 */

interface SupabaseEnv {
  SUPABASE_URL: string;
  SUPABASE_KEY: string;
}

const API_VERSION = "1.0.0";

// ── Health check ───────────────────────────────────────────────
export async function checkHealth(env: SupabaseEnv): Promise<boolean> {
  try {
    const res = await fetch(`${env.SUPABASE_URL}/rest/v1/plagiarism_sources?select=id&limit=1`, {
      headers: {
        apikey: env.SUPABASE_KEY,
        Authorization: `Bearer ${env.SUPABASE_KEY}`,
      },
    });
    return res.ok;
  } catch {
    return false;
  }
}

// ── Source CRUD ────────────────────────────────────────────────
async function supabaseFetch(
  env: SupabaseEnv,
  path: string,
  options: RequestInit = {}
): Promise<any> {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      apikey: env.SUPABASE_KEY,
      Authorization: `Bearer ${env.SUPABASE_KEY}`,
      Prefer: "return=representation",
      ...options.headers,
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Supabase ${res.status}: ${text}`);
  }
  return res.text() ? await res.json() : null;
}

export async function listSources(env: SupabaseEnv): Promise<any[]> {
  return supabaseFetch(env, "plagiarism_sources?select=*&order=created_at.desc&limit=100");
}

export async function createSource(
  env: SupabaseEnv,
  source: Record<string, any>
): Promise<any> {
  return supabaseFetch(env, "plagiarism_sources", {
    method: "POST",
    body: JSON.stringify(source),
  });
}

export async function deleteSource(env: SupabaseEnv, id: number): Promise<void> {
  await supabaseFetch(env, `plagiarism_sources?id=eq.${id}`, { method: "DELETE" });
}

export async function deleteAllSources(env: SupabaseEnv): Promise<void> {
  await supabaseFetch(env, "plagiarism_sources", { method: "DELETE" });
}

// ── In-memory cache (Workers have no persistent memory between invocations
//     unless you use KV/D1/R2; use Supabase as source of truth) ──────
export async function getSourcesForMatching(env: SupabaseEnv): Promise<{
  text: string;
  meta: Record<string, any>;
}[]> {
  try {
    const rows = await listSources(env);
    return rows.map((r: any) => ({
      text: r.content_preview ?? r.title ?? "",
      meta: {
        source_id: `supabase_${r.id}`,
        title: r.title,
        authors: r.authors ?? [],
        year: r.year,
        doi: r.doi,
        url: r.url,
        publisher: r.publisher,
      },
    }));
  } catch {
    return [];
  }
}
