"""
Turnity-Tezzaigha — Plagiarism Checker Backend
FastAPI application entrypoint.
"""
from __future__ import annotations

import logging
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from typing import Optional

import jwt
from fastapi import (
    APIRouter,
    Depends,
    File,
    FastAPI,
    Form,
    HTTPException,
    Query,
    UploadFile,
    status,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from aggregator import search_all_sources
from config import get_settings
from database import get_session, init_database
from document_processor import extract_document, index_document
from matcher import run_matcher
from models import AdminSession, Document, DocumentChunk
from oai_pmh import harvest_and_index, harvest_oai_pmh
from schemas import (
    AdminAuthRequest,
    AdminTokenResponse,
    CheckResult,
    DocumentListResponse,
    DocumentOut,
    HealthResponse,
    OaiPmhResponse,
)

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("turnity")

settings = get_settings()


# ---------- Lifespan ----------
@asynccontextmanager
async def lifespan(app: FastAPI):
    """Initialize DB tables on startup (idempotent)."""
    log.info("Initializing database…")
    try:
        init_database()
    except Exception as e:
        log.warning("DB init failed (continuing without local DB): %s", e)
    log.info("Backend ready.")
    yield
    log.info("Shutdown.")


app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    description="Open-source plagiarism checker with multi-API aggregation & local repo.",
    lifespan=lifespan,
)


# ---------- CORS ----------
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_list,
    allow_credentials=True,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition"],
)

# ---------- Routers ----------
public = APIRouter(prefix="/api", tags=["public"])
admin_router = APIRouter(prefix="/api/admin", tags=["admin"])


# ---------- Helpers ----------
def _admin_token() -> str:
    now = datetime.utcnow()
    exp = now + timedelta(hours=12)
    payload = {"sub": "admin", "exp": int(exp.timestamp()), "jti": uuid.uuid4().hex}
    return jwt.encode(payload, settings.secret_key, algorithm="HS256")


def _verify_admin(authorization: str = "") -> bool:
    """FastAPI dependency — expects `Authorization: Bearer <token>`."""
    from fastapi import Header

    token = authorization.replace("Bearer ", "").strip()
    if not token:
        raise HTTPException(status_code=401, detail="Token tidak ada")
    try:
        payload = jwt.decode(token, settings.secret_key, algorithms=["HS256"])
        return True
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Token kedaluwarsa")
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=401, detail="Token tidak valid")


# ---------- Health ----------
@public.get("/health", response_model=HealthResponse)
async def health() -> HealthResponse:
    from document_processor import _HAS_EMBED

    db_ok = True
    try:
        db = next(get_session())
        db.execute(select(Document.id).limit(1))
    except Exception as e:
        db_ok = False
        log.warning("DB check: %s", e)
    return HealthResponse(
        status="ok",
        version=settings.app_version,
        embedding_model=_HAS_EMBED,
        db_connected=db_ok,
    )


# ---------- Main Check Endpoint ----------
@public.post("/check", response_model=CheckResult)
async def check_plagiarism(
    text: Optional[str] = Form(None),
    file: Optional[UploadFile] = File(None),
    check_local: bool = Form(True),
    check_web: bool = Form(True),
    sensitivity: str = Form("medium"),
    db: Session = Depends(get_session),
) -> CheckResult:
    """
    Check a text or uploaded file against local repo + public APIs.
    """
    if not text and not file:
        raise HTTPException(status_code=400, detail="Teks atau file wajib diisi")
    if sensitivity not in ("low", "medium", "high"):
        raise HTTPException(status_code=400, detail="Sensitivitas harus: low|medium|high")

    # 1) Extract / read text
    query_text = ""
    if text:
        query_text = text.strip()
    if file:
        # Read with size guard
        bytes_read = 0
        chunks = []
        while (chunk := await file.read(1024 * 1024)) and bytes_read < settings.MAX_FILE_SIZE if hasattr(settings, "MAX_FILE_SIZE") else True:
            bytes_read += len(chunk)
            chunks.append(chunk)
        content = b"".join(chunks)
        if not content:
            raise HTTPException(status_code=400, detail="File kosong")
        try:
            doc = await extract_document(content, file.filename or "upload", file.content_type or "")
            query_text = doc.text
        except Exception as e:
            raise HTTPException(status_code=422, detail=f"Gagal memproses file: {e}")

    if len(query_text) < 50:
        raise HTTPException(status_code=400, detail="Teks terlalu pendek (min 50 karakter)")

    log.info("Check started: %d chars, sensitivity=%s", len(query_text), sensitivity)
    t0 = time.time()

    # 2) Gather candidate sources
    candidate_hits = []
    if check_web:
        # Pick a short query: first 200 chars of text
        short_query = query_text[:200]
        candidate_hits = await search_all_sources(short_query, top_k=settings.top_k_sources)
        log.info("Web: %d candidate hits", len(candidate_hits))

    # 3) Also add local DB documents
    if check_local:
        local_docs = db.scalars(select(Document).limit(20)).all()
        for doc in local_docs:
            # Build a lightweight SourceHit from the doc
            from aggregator import SourceHit

            first_chunk = doc.chunks[0] if doc.chunks else None
            snippet = first_chunk.text[:300] if first_chunk else doc.title
            candidate_hits.append(
                SourceHit(
                    title=doc.title,
                    url="",
                    author=doc.author,
                    year=doc.year,
                    doi=None,
                    snippet=snippet,
                    source_name="local_repo",
                )
            )

    # 4) Run TF-IDF + shingle matcher
    result = run_matcher(query_text, candidate_hits, sensitivity=sensitivity)

    elapsed = time.time() - t0
    log.info("Check done in %.1fs: score=%.1f%%, sources=%d", elapsed, result.total_similarity, result.source_count)

    return CheckResult(
        total_similarity=result.total_similarity,
        matched_sentences=result.matched_sentences,
        total_sentences=result.total_sentences,
        source_count=result.source_count,
        sources=result.sources,
        highlighted_text=result.highlighted_text,
        original_text=result.original_text[:50000],  # cap response
        recommendations=result.recommendations,
        sensitivity=result.sensitivity,
        checked_at=datetime.utcnow(),
    )


# ---------- Admin Endpoints ----------
@admin_router.post("/auth", response_model=AdminTokenResponse)
async def admin_auth(req: AdminAuthRequest, db: Session = Depends(get_session)) -> AdminTokenResponse:
    """Verify admin password and return a short-lived JWT token."""
    import hashlib

    provided = hashlib.sha256(req.password.encode("utf-8")).hexdigest()
    if provided != settings.admin_password_hash:
        raise HTTPException(status_code=401, detail="Password salah")
    token = _admin_token()
    return AdminTokenResponse(token=token, expires_in=43200)  # 12h


@admin_router.post("/documents", dependencies=[Depends(_verify_admin)])
async def upload_document(
    title: str = Form(...),
    author: Optional[str] = Form(None),
    year: Optional[int] = Form(None),
    is_public: bool = Form(False),
    file: UploadFile = File(...),
    db: Session = Depends(get_session),
) -> DocumentOut:
    """Upload & index a new document into the local repo."""
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="File kosong")
    doc = await extract_document(content, file.filename, file.content_type or "")
    if not doc.text:
        raise HTTPException(status_code=422, detail="Teks tidak dapat diekstrak dari file")

    db_doc = Document(
        title=title[:500],
        author=author[:255] if author else None,
        year=year,
        is_public=is_public,
        source_type="manual",
    )
    db.add(db_doc)
    db.flush()  # assign id
    await index_document(doc.text, db_doc.id, db)
    db.commit()
    db.refresh(db_doc)

    chunk_count = len(db_doc.chunks) if db_doc.chunks else 0
    return DocumentOut(
        id=db_doc.id,
        title=db_doc.title,
        author=db_doc.author,
        year=db_doc.year,
        is_public=db_doc.is_public,
        source_type=db_doc.source_type,
        chunk_count=chunk_count,
        created_at=db_doc.created_at,
    )


@admin_router.get("/documents", response_model=DocumentListResponse, dependencies=[Depends(_verify_admin)])
async def list_documents(db: Session = Depends(get_session)) -> DocumentListResponse:
    docs = db.scalars(select(Document).order_by(Document.created_at.desc())).all()
    out = []
    for d in docs:
        chunk_count = len(d.chunks) if d.chunks else 0
        out.append(
            DocumentOut(
                id=d.id,
                title=d.title,
                author=d.author,
                year=d.year,
                is_public=d.is_public,
                source_type=d.source_type,
                chunk_count=chunk_count,
                created_at=d.created_at,
            )
        )
    return DocumentListResponse(documents=out)


@admin_router.delete("/documents/{doc_id}", dependencies=[Depends(_verify_admin)])
async def delete_document(doc_id: int, db: Session = Depends(get_session)):
    doc = db.get(Document, doc_id)
    if not doc:
        raise HTTPException(status_code=404, detail="Dokumen tidak ditemukan")
    db.delete(doc)
    db.commit()
    return {"deleted": doc_id}


@admin_router.post("/oai-pmh/harvest", response_model=OaiPmhResponse, dependencies=[Depends(_verify_admin)])
async def harvest_oai(
    base_url: str = Query(...),
    set: str = Query("", alias="set"),
    from_date: str = Query(""),
    until_date: str = Query(""),
    max_records: int = Query(50, le=500),
    db: Session = Depends(get_session),
) -> OaiPmhResponse:
    """Harvest OAI-PMH records and index them as local public documents."""
    records = await harvest_oai_pmh(base_url=base_url, set=set, from_date=from_date, until_date=until_date, max_records=max_records)
    created = await harvest_and_index(records, db)
    db.commit()
    return OaiPmhResponse(
        harvested=created,
        documents=[r.to_document_fields() for r in records[:20]],
        base_url=base_url,
    )


# Register routers
app.include_router(public)
app.include_router(admin_router)


# ---------- Root ----------
@app.get("/")
async def root():
    return {
        "service": settings.app_name,
        "version": settings.app_version,
        "docs": "/docs",
        "health": "/api/health",
    }
