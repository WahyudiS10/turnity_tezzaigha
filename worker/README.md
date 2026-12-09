# Cloudflare Workers - Turnity Backend

## Quick Start

```bash
cd worker
npm install

# 1. Fill .dev.vars with your Supabase credentials
cp .dev.vars.example .dev.vars
# edit .dev.vars

# 2. Run locally
npm run dev
# → http://localhost:8787/api/health

# 3. Deploy to Cloudflare
npm run deploy
# → https://turnity-worker.<your-subdomain>.workers.dev
```

## Production Deploy

1. Push to GitHub (repo already connected to Cloudflare)
2. Cloudflare Pages → **Add account** → **Workers**
3. Create new Worker → **Connect to Git** → select `turnityn_tezzaigha` → **worker/** as build directory
4. Build command: `npm run build` (or just use wrangler directly)
5. Add Environment Variables in Cloudflare Dashboard:
   - `SUPABASE_URL` = `https://your-project.supabase.co`
   - `SUPABASE_KEY` = `eyJhbGciOiJIUzI1NiIs...` (anon key)
   - `ADMIN_PASSWORD` = your admin password
   - `CORS_ORIGINS` = `https://WahyudiS10.github.io/turnityn_tezzaigha,https://cekplagiarsm.kelasdata.my.id`
   - `MIN_SIMILARITY_PCT` = `15`
   - `TOP_K_SOURCES` = `10`
   - `SHINGLE_N` = `3`
6. Deploy!

## Free Tier Limits

- **100,000 requests/day** (reset at 00:00 UTC)
- **10ms CPU per request** (plenty for TF-IDF on <10k words)
- **100KB request body**, **6MB response body**
- **No credit card required**

## Architecture

```
frontend (GitHub Pages)
    │
    ▼ HTTPS POST /api/check
worker (Cloudflare Workers)
    │
    ├─► Supabase (PostgreSQL + pgvector via REST)
    │
    └─► 4 APIs in parallel:
        ├─ OpenAlex (works API)
        ├─ Semantic Scholar (graph API)
        ├─ Crossref (REST API)
        └─ Common Crawl (CDX API)
```

## API Endpoints

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/health` | - | Health check |
| POST | `/api/check` | - | Plagiarism check `{text?: string, file?: blob}` |
| GET | `/api/admin/sources` | Bearer token | List local sources |
| POST | `/api/admin/sources` | Bearer token | Add source |
| DELETE | `/api/admin/sources/:id` | Bearer token | Delete source |
| DELETE | `/api/admin/sources/all` | Bearer token | Clear all |

## Frontend Integration

Update `frontend/index.html`:
```js
window.APP_CONFIG = {
  API_BASE_URL: 'https://turnity-worker.<your-subdomain>.workers.dev',
  CUSTOM_DOMAIN: 'cekplagiarsm.kelasdata.my.id',
  // ...
};
```

Then push to GitHub → GitHub Pages auto-deploys.

## Supabase Schema (run in SQL Editor)

```sql
-- Enable pgvector
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS plagiarism_sources (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  doi TEXT UNIQUE,
  url TEXT,
  publisher TEXT,
  year INT,
  authors TEXT[],
  content_preview TEXT,
  embedding vector(384),  -- for future semantic search
  created_at TIMESTAMPTZ DEFAULT now()
);

-- HNSW index for vector similarity (optional)
CREATE INDEX IF NOT EXISTS idx_sources_embedding_hnsw
  ON plagiarism_sources USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);
```

## Differences from Python Backend

| Feature | Python (FastAPI) | Workers (TypeScript) |
|---------|------------------|----------------------|
| PDF/DOCX parse | pdfplumber, python-docx | Basic regex (pdf-parse, mammoth) |
| TF-IDF | scikit-learn | Pure TS implementation |
| Embeddings | sentence-transformers | Not in free tier (384d via pgvector if added) |
| Shingling | n-gram | Built-in |
| 4 API parallel | httpx.AsyncClient | fetch + Promise.allSettled |
| Deployment | Docker + Render | Serverless Workers |

## Next Steps

1. Add Supabase credentials to `.dev.vars`
2. `npm run dev` → test locally
3. `npm run deploy` → get worker URL
4. Update `frontend/index.html` `API_BASE_URL`
5. Push → GitHub Pages auto-deploys
6. Test at `https://cekplagiarsm.kelasdata.my.id/`
