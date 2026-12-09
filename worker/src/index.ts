/**
 * Cloudflare Workers entry point
 * @cloudflare-workers
 */
import app from "./routes/api";

export interface Env {
  MIN_SIMILARITY_PCT: string;
  TOP_K_SOURCES: string;
  SHINGLE_N: string;
  ADMIN_PASSWORD: string;
  CORS_ORIGINS: string;
  SUPABASE_URL: string;
  SUPABASE_KEY: string;
  OPENALEX_API_KEY: string;
  SEMANTIC_SCHOLAR_API_KEY: string;
  CROSSREF_API_KEY: string;
  CROSSREF_MAILTO: string;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // Only handle /api/* routes
    if (path.startsWith("/api/")) {
      try {
        return await app.fetch(request, env, ctx as any);
      } catch (err: any) {
        console.error(`[turnity] ${path} error:`, err?.message ?? err);
        return Response.json({ error: "Internal server error", detail: err?.message }, { status: 500 });
      }
    }

    // Root - show status
    if (path === "/" || path === "/index.html") {
      return Response.json({
        status: "turnity-worker",
        version: "1.0.0",
        endpoints: ["/api/health", "/api/check", "/api/admin/sources"],
      });
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
