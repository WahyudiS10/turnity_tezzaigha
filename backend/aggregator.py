"""
Public API aggregator for OpenAlex, Semantic Scholar, Crossref, and Common Crawl.
All requests are async with httpx; no API key required for basic usage.
"""
from __future__ import annotations

import asyncio
import re
import urllib.parse
from dataclasses import dataclass
from typing import Any, Dict, List, Optional

import httpx

from config import get_settings

settings = get_settings()

# -------- Shared HTTP client ----------
_TIMEOUT = httpx.Timeout(15.0, connect=5.0)
_LIMITS = httpx.Limits(max_connections=10, max_keepalive_connections=5)


async def _get_json(client: httpx.AsyncClient, url: str, params: dict | None = None, headers: dict | None = None) -> Optional[dict]:
    try:
        resp = await client.get(url, params=params, headers=headers, timeout=_TIMEOUT)
        if resp.status_code == 429:
            # naive backoff
            await asyncio.sleep(1)
            resp = await client.get(url, params=params, headers=headers, timeout=_TIMEOUT)
        resp.raise_for_status()
        return resp.json()
    except Exception as e:
        # swallow individual API failures so the rest can continue
        # In production, log these
        print(f"[API] {url} failed: {e}")
        return None


# -------- Data classes ----------
@dataclass
class SourceHit:
    title: str
    url: str
    author: str | None = None
    year: int | None = None
    doi: str | None = None
    snippet: str | None = None
    source_name: str = "web"
    similarity: float = 0.0  # filled later by matcher

    def to_dict(self) -> Dict[str, Any]:
        return {
            "title": self.title,
            "url": self.url,
            "author": self.author,
            "year": self.year,
            "doi": self.doi,
            "snippet": self.snippet,
            "source_name": self.source_name,
            "similarity": round(self.similarity, 2),
        }


# -------- Individual API implementations ----------
async def search_openalex(client: httpx.AsyncClient, query: str, max_results: int = 5) -> List[SourceHit]:
    """OpenAlex: https://api.openalex.org/works?filter=title.search:QUERY"""
    params = {
        "filter": f"title.search:{query[:200]}",
        "per_page": max_results,
        "select": "id,display_name,authorships,publication_year,doi,open_access",
    }
    if settings.openalex_api_key:
        params["api_key"] = settings.openalex_api_key

    data = await _get_json(client, "https://api.openalex.org/works", params=params)
    if not data:
        return []

    hits = []
    for w in data.get("results", []):
        title = w.get("display_name", "")
        url = w.get("id", "")
        doi = w.get("doi", "").replace("https://doi.org/", "") if w.get("doi") else None
        year = w.get("publication_year")
        authors = w.get("authorships", [])
        author_names = ", ".join(a.get("author", {}).get("display_name", "") for a in authors[:3]) or None
        hits.append(
            SourceHit(
                title=title,
                url=url,
                author=author_names,
                year=year,
                doi=doi,
                source_name="openalex",
            )
        )
    return hits


async def search_semantic_scholar(client: httpx.AsyncClient, query: str, max_results: int = 5) -> List[SourceHit]:
    """Semantic Scholar Graph API: /graph/v1/paper/search"""
    params = {
        "query": query[:400],
        "limit": max_results,
        "fields": "title,url,authors,year,doi,abstract,externalIds",
    }
    headers = {}
    if settings.semantic_scholar_api_key:
        headers["x-api-key"] = settings.semantic_scholar_api_key

    data = await _get_json(client, "https://api.semanticscholar.org/graph/v1/paper/search", params=params, headers=headers)
    if not data:
        return []

    hits = []
    for p in data.get("data", []):
        title = p.get("title", "")
        url = p.get("url", "")
        doi = p.get("doi") or (p.get("externalIds", {}).get("DOI"))
        year = p.get("year")
        authors = p.get("authors", [])
        author_names = ", ".join(a.get("name", "") for a in authors[:3]) or None
        snippet = (p.get("abstract", "")[:300] if p.get("abstract") else None)
        hits.append(
            SourceHit(
                title=title,
                url=url,
                author=author_names,
                year=year,
                doi=doi,
                snippet=snippet,
                source_name="semantic_scholar",
            )
        )
    return hits


async def search_crossref(client: httpx.AsyncClient, query: str, max_results: int = 5) -> List[SourceHit]:
    """Crossref REST API: /works?query=...&rows=..."""
    params = {
        "query": query[:400],
        "rows": max_results,
        "select": "DOI,title,author,issued,URL,container-title",
    }
    if settings.crossref_mailto:
        params["mailto"] = settings.crossref_mailto

    data = await _get_json(client, "https://api.crossref.org/works", params=params)
    if not data:
        return []

    hits = []
    for item in data.get("message", {}).get("items", []):
        title = item.get("title", [""])[0]
        doi = item.get("DOI")
        url = f"https://doi.org/{doi}" if doi else item.get("URL", "")
        year = None
        if "issued" in item and "date-parts" in item["issued"]:
            parts = item["issued"]["date-parts"][0]
            if parts:
                year = parts[0]
        authors = item.get("author", [])
        author_names = ", ".join(f"{a.get('given', '')} {a.get('family', '')}".strip() for a in authors[:3]) or None
        hits.append(
            SourceHit(
                title=title,
                url=url,
                author=author_names,
                year=year,
                doi=doi,
                source_name="crossref",
            )
        )
    return hits


async def search_common_crawl(client: httpx.AsyncClient, query: str, max_results: int = 5) -> List[SourceHit]:
    """
    Common Crawl Index (CC-MAIN) — simple keyword match on indexed URLs.
    Uses the public index API; not a full text search.
    """
    # We query the CDX index for the most recent crawl; limit to PDFs & HTML
    encoded = urllib.parse.quote(query[:100])
    index_url = f"https://index.commoncrawl.org/CC-MAIN-2024-06-index?url=*{encoded}*&output=json&limit={max_results}&filter=~mime:application/pdf|text/html"

    try:
        resp = await client.get(index_url, timeout=_TIMEOUT)
        resp.raise_for_status()
        lines = resp.text.strip().split("\n")
    except Exception:
        return []

    hits = []
    for line in lines:
        try:
            rec = eval(line)  # each line is a JSON object
        except Exception:
            continue
        url = rec.get("url", "")
        title = rec.get("url", "").split("/")[-1][:100]
        hits.append(
            SourceHit(
                title=title,
                url=url,
                source_name="common_crawl",
            )
        )
    return hits


# -------- Aggregator ----------
async def search_all_sources(query: str, top_k: int = 10) -> List[SourceHit]:
    """
    Run all four searches in parallel, merge & deduplicate by URL/DOI,
    then return top_k results (will be re-ranked by similarity in matcher).
    """
    async with httpx.AsyncClient(limits=_LIMITS, timeout=_TIMEOUT) as client:
        tasks = [
            search_openalex(client, query, top_k),
            search_semantic_scholar(client, query, top_k),
            search_crossref(client, query, top_k),
            search_common_crawl(client, query, top_k),
        ]
        results = await asyncio.gather(*tasks, return_exceptions=True)

    all_hits: List[SourceHit] = []
    for r in results:
        if isinstance(r, list):
            all_hits.extend(r)
        elif isinstance(r, Exception):
            print(f"[aggregator] task failed: {r}")

    # Deduplicate by normalized URL/DOI
    seen = set()
    uniq = []
    for h in all_hits:
        key = h.doi or h.url
        if not key:
            continue
        key = key.lower().strip()
        if key in seen:
            continue
        seen.add(key)
        uniq.append(h)

    return uniq[:top_k]


# For direct script testing
if __name__ == "__main__":
    import json

    async def _demo():
        hits = await search_all_sources("transformer attention mechanism", 5)
        print(json.dumps([h.to_dict() for h in hits], indent=2, ensure_ascii=False))

    asyncio.run(_demo())
