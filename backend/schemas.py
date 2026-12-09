"""
Pydantic request/response schemas for the FastAPI app.
"""
from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field


# ---------- Requests ----------
class AdminAuthRequest(BaseModel):
    password: str = Field(min_length=4, max_length=128)


class Sensitivity(str):
    LOW = "low"
    MEDIUM = "medium"
    HIGH = "high"


# ---------- Responses ----------
class SourceOut(BaseModel):
    title: str
    url: Optional[str] = None
    doi: Optional[str] = None
    author: Optional[str] = None
    year: Optional[int] = None
    snippet: Optional[str] = None
    source_name: str = "web"
    similarity: float = 0.0
    matched_sentence: Optional[str] = None


class CheckResult(BaseModel):
    total_similarity: float
    matched_sentences: int
    total_sentences: int
    source_count: int
    sources: List[SourceOut] = []
    highlighted_text: Optional[str] = None
    original_text: str = ""
    recommendations: List[str] = []
    sensitivity: str = "medium"
    checked_at: datetime


class AdminTokenResponse(BaseModel):
    token: str
    expires_in: int  # seconds


class DocumentOut(BaseModel):
    id: int
    title: str
    author: Optional[str] = None
    year: Optional[int] = None
    is_public: bool = False
    source_type: str = "manual"
    chunk_count: int = 0
    created_at: Optional[datetime] = None


class DocumentListResponse(BaseModel):
    documents: List[DocumentOut]


class HealthResponse(BaseModel):
    status: str = "ok"
    version: str
    embedding_model: bool
    db_connected: bool


class OaiPmhResponse(BaseModel):
    harvested: int
    documents: List[Dict[str, Any]] = []
    base_url: str = ""
