"""
Document text extraction for PDF, DOCX, and TXT files.
Async, bounded memory, safe for free-tier containers.
"""
from __future__ import annotations

import io
import re
from dataclasses import dataclass
from typing import BinaryIO, Optional

import aiofiles
from pypdf import PdfReader
from docx import Document as DocxDocument

from config import get_settings

settings = get_settings()
MAX_CHARS = 2_000_000  # ~2MB text cap to protect memory


@dataclass
class ExtractedDocument:
    text: str
    filename: str
    filetype: str
    pages: int = 0
    meta: dict = None

    def __post_init__(self):
        if self.meta is None:
            self.meta = {}


def _clean_text(text: str) -> str:
    """Normalize whitespace, remove control chars."""
    text = re.sub(r"\r\n|\r", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    text = re.sub(r"[ \t]{2,}", " ", text)
    text = re.sub(r"[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]", "", text)
    return text.strip()


def _truncate(text: str, max_chars: int = MAX_CHARS) -> str:
    if len(text) <= max_chars:
        return text
    return text[:max_chars] + "\n\n[... truncated ...]"


async def extract_pdf(file: BinaryIO) -> ExtractedDocument:
    """Extract text from PDF using pypdf (pure Python, no poppler)."""
    reader = PdfReader(file)
    parts = []
    for i, page in enumerate(reader.pages):
        try:
            txt = page.extract_text() or ""
            parts.append(txt)
        except Exception:
            pass
    full = "\n\n".join(parts)
    return ExtractedDocument(
        text=_truncate(_clean_text(full)),
        filename="upload.pdf",
        filetype="pdf",
        pages=len(reader.pages),
        meta={"page_count": len(reader.pages)},
    )


async def extract_docx(file: BinaryIO) -> ExtractedDocument:
    """Extract text from DOCX (python-docx)."""
    doc = DocxDocument(file)
    parts = [p.text for p in doc.paragraphs if p.text.strip()]
    # Also grab tables
    for table in doc.tables:
        for row in table.rows:
            parts.append(" | ".join(cell.text for cell in row.cells))
    full = "\n\n".join(parts)
    return ExtractedDocument(
        text=_truncate(_clean_text(full)),
        filename="upload.docx",
        filetype="docx",
        pages=0,
        meta={"paragraphs": len(doc.paragraphs)},
    )


async def extract_txt(file: BinaryIO) -> ExtractedDocument:
    """Read text file with encoding detection (chardet not needed; try utf-8 then fallback)."""
    content = file.read()
    # Try decode
    for enc in ("utf-8", "latin-1", "cp1252"):
        try:
            text = content.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    else:
        text = content.decode("utf-8", errors="replace")
    return ExtractedDocument(
        text=_truncate(_clean_text(text)),
        filename="upload.txt",
        filetype="txt",
        pages=0,
        meta={},
    )


async def extract_document(file_bytes: bytes, filename: str, content_type: str) -> ExtractedDocument:
    """
    Dispatcher: returns ExtractedDocument.
    `file_bytes` is the full file content (max ~10MB enforced by caller).
    """
    # Detect by extension primarily
    ext = filename.lower().split(".")[-1] if "." in filename else ""

    # Wrap bytes in a BytesIO for the extractors
    bio = io.BytesIO(file_bytes)

    if ext == "pdf" or content_type == "application/pdf":
        return await extract_pdf(bio)
    if ext == "docx" or content_type == "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
        return await extract_docx(bio)
    if ext == "txt" or content_type == "text/plain":
        return await extract_txt(bio)

    # Fallback: try txt
    return await extract_txt(bio)


# ---------- Local DB indexing (chunks + embeddings) ----------
# We use sentence-transformers *only if available* (optional dependency).
# If not installed, we skip vector indexing and rely on TF-IDF matcher only.
try:
    from sentence_transformers import SentenceTransformer
    _EMBED_MODEL = SentenceTransformer("sentence-transformers/all-MiniLM-L6-v2")
    _EMBED_DIM = 384
    _HAS_EMBED = True
except Exception:
    _EMBED_MODEL = None
    _EMBED_DIM = 0
    _HAS_EMBED = False


async def index_document(text: str, doc_id: int, session) -> int:
    """
    Split document into chunks, compute embeddings (if available),
    and store in document_chunks table. Returns number of chunks created.
    """
    from models import DocumentChunk

    sentences = re.split(r"(?<=[.!?])\s+(?=[A-Z0-9])", text)
    # Group into overlapping chunks of ~3 sentences
    chunk_size = 3
    stride = 2
    chunks = []
    for i in range(0, len(sentences), stride):
        chunk_sents = sentences[i : i + chunk_size]
        if len(chunk_sents) < 1:
            continue
        chunk_text = " ".join(chunk_sents).strip()
        if len(chunk_text) < 20:
            continue
        chunks.append(chunk_text)

    if not chunks:
        return 0

    embeddings = None
    if _HAS_EMBED:
        embeddings = _EMBED_MODEL.encode(chunks, batch_size=16, show_progress_bar=False, convert_to_numpy=True)

    created = 0
    for idx, chunk_text in enumerate(chunks):
        emb = embeddings[idx].tolist() if embeddings is not None else None
        chunk = DocumentChunk(
            document_id=doc_id,
            chunk_index=idx,
            text=chunk_text,
            char_start=0,  # could compute exact positions if needed
            char_end=len(chunk_text),
            embedding=emb,
        )
        session.add(chunk)
        created += 1

    return created


if __name__ == "__main__":
    # Quick test
    import asyncio

    async def _test():
        txt = "Ini adalah teks uji. Teks ini memiliki beberapa kalimat. Kalimat ketiga di sini."
        doc = await extract_txt(io.BytesIO(txt.encode()))
        print(doc.text)

    asyncio.run(_test())
