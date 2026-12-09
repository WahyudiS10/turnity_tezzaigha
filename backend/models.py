"""
SQLAlchemy models + pgvector integration for the plagiarism database.
Run `create_all()` once against a Supabase / Neon / local PostgreSQL instance.
"""
from __future__ import annotations

from datetime import datetime
from typing import List, Optional

from pgvector.sqlalchemy import Vector
from sqlalchemy import (
    Column,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from config import get_settings


class Base(DeclarativeBase):
    pass


class Document(Base):
    """User-uploaded documents (skripsi, jurnal, makalah)."""

    __tablename__ = "documents"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    uuid: Mapped[str] = mapped_column(
        PG_UUID(as_uuid=False), unique=True, nullable=False, default=lambda: __import__("uuid").uuid4().hex
    )
    title: Mapped[str] = mapped_column(String(500), nullable=False)
    author: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    year: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    is_public: Mapped[bool] = mapped_column(default=False, nullable=False)
    source_type: Mapped[str] = mapped_column(String(50), default="manual", nullable=False)  # manual|oai_pmh
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    chunks: Mapped[List["DocumentChunk"]] = relationship(
        back_populates="document", cascade="all, delete-orphan"
    )

    __table_args__ = (Index("ix_documents_created_at", "created_at"),)


class DocumentChunk(Base):
    """
    Each document is split into overlapping chunks (sentences or sliding windows).
    Embeddings are stored in the `embedding` column (pgvector).
    """

    __tablename__ = "document_chunks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    document_id: Mapped[int] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"), nullable=False
    )
    chunk_index: Mapped[int] = mapped_column(Integer, nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    char_start: Mapped[int] = mapped_column(Integer, default=0)
    char_end: Mapped[int] = mapped_column(Integer, default=0)

    # pgvector: 384-dim embeddings from sentence-transformers/all-MiniLM-L6-v2
    # Keep dimension as 384 to match the model below. If you change model, migrate DB.
    embedding: Mapped[List[float]] = mapped_column(Vector(384), nullable=True)

    document: Mapped[Document] = relationship(back_populates="chunks")

    __table_args__ = (
        UniqueConstraint("document_id", "chunk_index", name="uq_doc_chunk_idx"),
        Index("ix_document_chunks_doc_id", "document_id"),
        # HNSW index for fast ANN search (created in init_db / Alembic)
    )


class SimilarityMatch(Base):
    """
    Cache of pairwise similarity results (optional – speeds up re-checks).
    """

    __tablename__ = "similarity_matches"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    query_hash: Mapped[str] = mapped_column(String(64), index=True)  # sha256 of query text
    source_doc_id: Mapped[int] = mapped_column(ForeignKey("documents.id"))
    similarity_pct: Mapped[float] = mapped_column(Float)
    matched_text: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint("query_hash", "source_doc_id", name="uq_match_query_doc"),
        Index("ix_similarity_matches_query", "query_hash"),
    )


class AdminSession(Base):
    """Simple token store for the admin UI (JWT-less approach)."""

    __tablename__ = "admin_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    __table_args__ = (Index("ix_admin_sessions_expires", "expires_at"),)


# --- Helper: create all tables ---
def init_db(engine) -> None:
    """Create tables + HNSW index (pgvector 0.5+)."""
    Base.metadata.create_all(engine)

    # If pgvector extension and HNSW index are supported, create an index for ANN search.
    # Note: HNSW requires `CREATE EXTENSION vector;` first (Supabase/Neon have it).
    with engine.connect() as conn:
        conn.exec_driver_sql("CREATE EXTENSION IF NOT EXISTS vector;")
        try:
            # HNSW index on embeddings (IVFFlat is alternative if HNSW not available)
            conn.exec_driver_sql(
                """
                CREATE INDEX IF NOT EXISTS ix_document_chunks_embedding_hnsw
                ON document_chunks USING hnsw (embedding vector_cosine_ops);
                """
            )
        except Exception as e:
            # fallback to IVFFlat if hnsw unavailable
            try:
                conn.exec_driver_sql(
                    """
                    CREATE INDEX IF NOT EXISTS ix_document_chunks_embedding_ivfflat
                    ON document_chunks USING ivfflat (embedding vector_cosine_ops)
                    WITH (lists = 100);
                    """
                )
            except Exception:
                pass  # ignore if no pgvector index possible (e.g., local dev without extension)
        conn.commit()


if __name__ == "__main__":
    # Quick standalone create for dev: python -m models
    from sqlalchemy import create_engine

    settings = get_settings()
    engine = create_engine(settings.database_url, echo=settings.db_echo)
    init_db(engine)
    print("Tables created & indexes ensured.")
