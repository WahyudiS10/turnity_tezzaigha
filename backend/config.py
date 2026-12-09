"""
Configuration & environment loading for the Plagiarism Checker backend.
"""
from __future__ import annotations

import hashlib
import os
from functools import lru_cache
from typing import List

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Central app configuration. Values come from env vars / .env file."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    # --- Service ---
    app_name: str = "Turnity-Tezzaigha Plagiarism Checker"
    app_version: str = "1.0.0"
    debug: bool = False
    secret_key: str = "change-me-in-production"

    # --- CORS (GitHub Pages frontend) ---
    # Comma-separated allow-list of origins. Include your GitHub Pages URL
    # AND your custom domain(s). Wildcard * is NOT recommended in production.
    cors_origins: str = (
        "http://localhost:3000,http://127.0.0.1:3000,https://yourname.github.io,https://yourdomain.com,https://plagiarism.yourdomain.com"
    )

    @property
    def cors_list(self) -> List[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    # --- Database / pgvector ---
    # Supabase (Neon-compatible) example:
    # postgresql+psycopg2://user:pass@host:5432/db?sslmode=require
    database_url: str = "postgresql+psycopg2://postgres:postgres@localhost:5432/plagiarism"
    db_echo: bool = False

    # --- Public API keys (optional; all 4 APIs work key-less for basic use) ---
    openalex_api_key: str = ""            # recommended: https://openalex.org/authors
    semantic_scholar_api_key: str = ""    # S2 "X-API-KEY"
    crossref_api_key: str = ""            # Crossref "mailto" registration
    crossref_mailto: str = "you@example.com"
    commoncrawl_index_url: str = "https://index.commoncrawl.org/CC-MAIN-2024-06-index?url=*.pdf*"

    # --- Similarity thresholds ---
    min_similarity_pct: int = 15         # below this, a source is not "a match"
    tfidf_max_features: int = 15000
    shingle_n: int = 3                   # N-gram shingling order
    top_k_sources: int = 10

    # --- Admin ---
    # The admin password is hashed at runtime; set via ADMIN_PASSWORD env.
    admin_password: str = "admin-secret-change-me"

    @property
    def admin_password_hash(self) -> str:
        return hashlib.sha256(self.admin_password.encode("utf-8")).hexdigest()


@lru_cache
def get_settings() -> Settings:
    return Settings()


def load_env_file(path: str = ".env") -> None:
    """Tiny .env loader (avoids a hard dependency at import time)."""
    if not os.path.exists(path):
        return
    for raw in open(path, encoding="utf-8"):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if "=" not in line:
            continue
        k, _, v = line.partition("=")
        k, v = k.strip(), v.strip().strip('"').strip("'")
        os.environ.setdefault(k, v)


# Load early so Settings sees the values.
load_env_file()
