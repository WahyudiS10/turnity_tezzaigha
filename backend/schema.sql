# schema.sql
# Run this against Supabase / Neon / PostgreSQL to create the schema.
# pgvector extension is required (Supabase & Neon provide it by default).

-- Enable extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- If you use Hugging Face Spaces + Supabase, pgvector may need manual install:
--   (For Supabase) Run via SQL editor: CREATE EXTENSION IF NOT EXISTS vector;
--   (For Neon)    pgvector is usually pre-installed; if not, contact support.
CREATE EXTENSION IF NOT EXISTS vector;

-- =============================
-- documents
-- =============================
CREATE TABLE IF NOT EXISTS documents (
    id            SERIAL PRIMARY KEY,
    uuid          UUID UNIQUE NOT NULL DEFAULT uuid_generate_v4(),
    title         VARCHAR(500) NOT NULL,
    author        VARCHAR(255),
    year          INTEGER,
    is_public     BOOLEAN NOT NULL DEFAULT false,
    source_type   VARCHAR(50) NOT NULL DEFAULT 'manual',  -- manual | oai_pmh
    created_at    TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_documents_created_at ON documents (created_at);
CREATE INDEX IF NOT EXISTS ix_documents_is_public  ON documents (is_public);

-- =============================
-- document_chunks (with pgvector embedding)
-- =============================
CREATE TABLE IF NOT EXISTS document_chunks (
    id            SERIAL PRIMARY KEY,
    document_id   INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    chunk_index   INTEGER NOT NULL,
    text          TEXT NOT NULL,
    char_start    INTEGER NOT NULL DEFAULT 0,
    char_end      INTEGER NOT NULL DEFAULT 0,
    embedding     vector(384),
    CONSTRAINT uq_doc_chunk_idx UNIQUE (document_id, chunk_index)
);
CREATE INDEX IF NOT EXISTS ix_document_chunks_doc_id ON document_chunks (document_id);

-- ANN search index (HNSW preferred, IVFFlat fallback)
DO $$
BEGIN
    CREATE INDEX IF NOT EXISTS ix_document_chunks_embedding_hnsw
        ON document_chunks USING hnsw (embedding vector_cosine_ops);
EXCEPTION
    WHEN OTHERS THEN
        BEGIN
            CREATE INDEX IF NOT EXISTS ix_document_chunks_embedding_ivfflat
                ON document_chunks USING ivfflat (embedding vector_cosine_ops)
                WITH (lists = 100);
        EXCEPTION
            WHEN OTHERS THEN RAISE NOTICE 'No pgvector index created (extension may be unavailable): %', SQLERRM;
        END;
END
$$;

-- =============================
-- similarity_matches (cache)
-- =============================
CREATE TABLE IF NOT EXISTS similarity_matches (
    id                SERIAL PRIMARY KEY,
    query_hash        VARCHAR(64) NOT NULL,
    source_doc_id     INTEGER REFERENCES documents(id) ON DELETE SET NULL,
    similarity_pct    FLOAT NOT NULL,
    matched_text      TEXT,
    created_at        TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    CONSTRAINT uq_match_query_doc UNIQUE (query_hash, source_doc_id)
);
CREATE INDEX IF NOT EXISTS ix_similarity_matches_query ON similarity_matches (query_hash);
CREATE INDEX IF NOT EXISTS ix_similarity_matches_doc   ON similarity_matches (source_doc_id);

-- =============================
-- admin_sessions
-- =============================
CREATE TABLE IF NOT EXISTS admin_sessions (
    id            SERIAL PRIMARY KEY,
    token_hash    VARCHAR(64) UNIQUE NOT NULL,
    created_at    TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    expires_at    TIMESTAMP WITH TIME ZONE NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_admin_sessions_expires ON admin_sessions (expires_at);

-- =============================
-- Sample data (optional)
-- =============================
-- INSERT INTO documents (title, author, year, is_public, source_type)
-- VALUES ('Example Skripsi', 'John Doe', 2024, true, 'manual');
