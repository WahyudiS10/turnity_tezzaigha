"""
Text matching core: TF-IDF + Cosine Similarity + N-gram Shingling.
Optimized for free-tier RAM (no heavy models, pure sklearn + numpy).
"""
from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple

import numpy as np
from rank_bm25 import BM25Okapi
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from config import get_settings

settings = get_settings()


# ---------- Utility ----------
def normalize_text(text: str) -> str:
    """Lowercase, remove excessive whitespace, keep sentence structure."""
    text = re.sub(r"\s+", " ", text)
    text = re.sub(r"[^\w\s\.\,\;\:\!\?\-\(\)]", " ", text)
    return text.strip()


def split_sentences(text: str) -> List[str]:
    """Lightweight sentence splitter (regex, no NLTK model needed)."""
    # Handles common abbreviations poorly but works for academic text.
    parts = re.split(r"(?<=[.!?])\s+(?=[A-Z0-9])", text)
    return [p.strip() for p in parts if len(p.strip()) > 15]


def get_shingles(text: str, n: int = 3) -> List[str]:
    """Word-level N-gram shingles (n=3 by default)."""
    words = text.lower().split()
    if len(words) < n:
        return [" ".join(words)]
    return [" ".join(words[i : i + n]) for i in range(len(words) - n + 1)]


def text_hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


# ---------- TF-IDF Matcher ----------
class TFIDFMatcher:
    """
    Builds a TF-IDF vectorizer over the union of query sentences + candidate source texts.
    Returns per-sentence similarity scores and an overall document-level score.
    """

    def __init__(self, max_features: int = 15000, ngram_range: Tuple[int, int] = (1, 2)):
        self.vectorizer = TfidfVectorizer(
            max_features=max_features,
            ngram_range=ngram_range,
            sublinear_tf=True,
            strip_accents="unicode",
            analyzer="word",
            token_pattern=r"(?u)\b\w\w+\b",
        )
        self._fitted = False

    def fit_transform(self, texts: List[str]):
        X = self.vectorizer.fit_transform(texts)
        self._fitted = True
        return X

    def transform(self, texts: List[str]):
        if not self._fitted:
            raise RuntimeError("Vectorizer not fitted. Call fit_transform first.")
        return self.vectorizer.transform(texts)


# ---------- Match Result ----------
@dataclass
class MatchResult:
    total_similarity: float
    matched_sentences: int
    total_sentences: int
    source_count: int
    sources: List[Dict]
    highlighted_text: Optional[str] = None
    original_text: str = ""
    recommendations: List[str] = None
    sensitivity: str = "medium"

    def to_dict(self):
        return {
            "total_similarity": round(self.total_similarity, 2),
            "matched_sentences": self.matched_sentences,
            "total_sentences": self.total_sentences,
            "source_count": self.source_count,
            "sources": self.sources,
            "highlighted_text": self.highlighted_text,
            "original_text": self.original_text,
            "recommendations": self.recommendations or [],
            "sensitivity": self.sensitivity,
        }


# ---------- Core Matching Logic ----------
class PlagiarismMatcher:
    def __init__(self, sensitivity: str = "medium"):
        self.sensitivity = sensitivity
        self.min_sim = settings.min_similarity_pct / 100.0
        self.shingle_n = settings.shingle_n
        self.tfidf = TFIDFMatcher(max_features=settings.tfidf_max_features)

        # thresholds per sensitivity
        self._sentence_threshold = {
            "low": 0.45,
            "medium": 0.35,
            "high": 0.25,
        }[sensitivity]

    def _get_source_text(self, hit) -> str:
        """Extract best available text from a SourceHit (snippet or title)."""
        if hit.snippet:
            return hit.snippet
        return hit.title or ""

    def match(self, query_text: str, source_hits: List) -> MatchResult:
        """
        Main entry: query_text (full document) + list of SourceHit objects.
        Returns a MatchResult with highlights and summary.
        """
        if not query_text.strip():
            return MatchResult(0, 0, 0, 0, [], None, query_text, ["Teks kosong."], self.sensitivity)

        sentences = split_sentences(query_text)
        if not sentences:
            return MatchResult(0, 0, 0, 0, [], None, query_text, ["Tidak ada kalimat valid."], self.sensitivity)

        # Prepare source texts
        source_texts = [self._get_source_text(h) for h in source_hits]
        if not source_texts:
            return MatchResult(0, 0, len(sentences), 0, [], None, query_text, ["Tidak ada sumber untuk dibandingkan."], self.sensitivity)

        # 1) TF-IDF Cosine Similarity at sentence level
        corpus = sentences + source_texts
        tfidf_matrix = self.tfidf.fit_transform(corpus)
        sent_vecs = tfidf_matrix[: len(sentences)]
        src_vecs = tfidf_matrix[len(sentences) :]

        # Cosine similarity matrix: (n_sentences, n_sources)
        sim_matrix = cosine_similarity(sent_vecs, src_vecs)  # dense, small enough

        # 2) Shingle overlap (BM25) as secondary signal for short matches
        # Build BM25 index on source texts
        tokenized_sources = [get_shingles(t, self.shingle_n) for t in source_texts]
        bm25 = BM25Okapi(tokenized_sources)

        per_source_max = np.max(sim_matrix, axis=0)  # best sentence match per source
        matched_mask = per_source_max >= self.min_sim

        sources_out = []
        matched_count = 0

        for idx, hit in enumerate(source_hits):
            if not matched_mask[idx]:
                continue

            best_score = float(per_source_max[idx])
            # Find the query sentence that matched best
            best_sent_idx = int(np.argmax(sim_matrix[:, idx]))
            best_sentence = sentences[best_sent_idx]

            # BM25 score for that sentence against this source
            q_shingles = get_shingles(best_sentence, self.shingle_n)
            bm25_score = float(bm25.get_scores(q_shingles)[idx])

            # Combined score (weighted)
            combined = 0.7 * best_score + 0.3 * min(bm25_score / 10.0, 1.0)  # normalize BM25 loosely
            combined_pct = combined * 100

            if combined_pct < settings.min_similarity_pct:
                continue

            sources_out.append(
                {
                    "title": hit.title,
                    "url": hit.url,
                    "author": hit.author,
                    "year": hit.year,
                    "doi": hit.doi,
                    "snippet": hit.snippet,
                    "source_name": hit.source_name,
                    "similarity": round(combined_pct, 2),
                    "matched_sentence": best_sentence,
                }
            )
            matched_count += 1

        # Sort by similarity desc
        sources_out.sort(key=lambda x: x["similarity"], reverse=True)
        sources_out = sources_out[: settings.top_k_sources]

        # Overall document similarity = average of top-k source similarities
        overall = np.mean([s["similarity"] for s in sources_out]) if sources_out else 0.0

        # Generate highlights
        highlighted = self._highlight_sentences(sentences, sim_matrix, source_hits, matched_mask)

        # Recommendations
        recs = self._make_recommendations(overall, len(sources_out), matched_count, len(sentences))

        return MatchResult(
            total_similarity=round(overall, 2),
            matched_sentences=matched_count,
            total_sentences=len(sentences),
            source_count=len(sources_out),
            sources=sources_out,
            highlighted_text=highlighted,
            original_text=query_text,
            recommendations=recs,
            sensitivity=self.sensitivity,
        )

    def _highlight_sentences(
        self, sentences: List[str], sim_matrix: np.ndarray, source_hits: List, matched_mask: np.ndarray
    ) -> str:
        """Produce HTML with color-coded highlights per sentence."""
        html_parts = []
        for i, sent in enumerate(sentences):
            # max similarity for this sentence across all sources
            max_sim = float(np.max(sim_matrix[i, :])) if sim_matrix.shape[1] > 0 else 0.0
            if max_sim >= 0.6:
                cls = "highlight-high"
            elif max_sim >= 0.35:
                cls = "highlight-medium"
            elif max_sim >= 0.2:
                cls = "highlight-low"
            else:
                cls = ""
            escaped = sent.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            if cls:
                html_parts.append(f'<span class="{cls}">{escaped}</span>')
            else:
                html_parts.append(escaped)
        # Join with double newlines for paragraph breaks
        return "<br><br>".join(html_parts)

    def _make_recommendations(self, overall: float, n_sources: int, matched_sents: int, total_sents: int) -> List[str]:
        recs = []
        if overall >= 60:
            recs.append("Skor kemiripan TINGGI. Dokumen perlu revisi substansial dan sitasi ulang.")
        elif overall >= 30:
            recs.append("Skor SEDANG. Periksa bagian yang di-highlight; tambahkan sitasi atau parafrasekan.")
        else:
            recs.append("Skor RENDAH. Dokumen relatif original; tetap pastikan semua kutipan dicatat.")
        if n_sources == 0:
            recs.append("Tidak ditemukan sumber mirip di basis data publik.")
        elif n_sources <= 2:
            recs.append("Hanya sedikit sumber terdeteksi. Perluas pencarian jika perlu.")
        if matched_sents / max(total_sents, 1) > 0.3:
            recs.append("Banyak kalimat cocok (>30%). Pertimbangkan penulisan ulang bagian kritis.")
        return recs


# ---------- Convenience function ----------
def run_matcher(query_text: str, source_hits: List, sensitivity: str = "medium") -> MatchResult:
    matcher = PlagiarismMatcher(sensitivity=sensitivity)
    return matcher.match(query_text, source_hits)


if __name__ == "__main__":
    # Quick test
    from aggregator import SourceHit

    test_hits = [
        SourceHit(
            title="Attention Is All You Need",
            url="https://arxiv.org/abs/1706.03762",
            author="Vaswani et al.",
            year=2017,
            doi="10.48550/arXiv.1706.03762",
            snippet="We propose a new simple network architecture, the Transformer, based solely on attention mechanisms.",
            source_name="semantic_scholar",
        ),
    ]
    query = (
        "We propose a new simple network architecture called the Transformer, "
        "based solely on attention mechanisms, dispensing with recurrence entirely."
    )
    res = run_matcher(query, test_hits, "medium")
    print(res.to_dict())
