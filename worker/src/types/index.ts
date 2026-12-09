export interface CheckRequest {
  text?: string;
  file?: ArrayBuffer;
  fileName?: string;
}

export interface SourceResult {
  source_id: string;
  title: string;
  authors: string[];
  year?: number;
  doi?: string;
  url?: string;
  publisher?: string;
  similarity_score: number; // 0-1
  highlighted_phrases: HighlightedPhrase[];
  match_type: "tfidf" | "cosine" | "shingling" | "combined";
}

export interface HighlightedPhrase {
  phrase: string;
  start_pos: number;
  end_pos: number;
  match_type: "exact" | "similar";
  confidence: number;
}

export interface CheckResult {
  overall_similarity: number; // 0-100 percentage
  source_count: number;
  sources: SourceResult[];
  analysis_metadata: {
    word_count: number;
    unique_words: number;
    shingle_n: number;
    tfidf_dimensions: number;
    processing_time_ms: number;
    apis_used: string[];
  };
  recommendations: string[];
}

export interface HealthResponse {
  status: "ok" | "degraded";
  version: string;
  db_connected: boolean;
  worker_name: string;
  ts: string;
}

export interface AdminSource {
  id: number;
  title: string;
  doi?: string;
  url?: string;
  publisher?: string;
  year?: number;
  authors: string[];
  content_preview?: string;
  embedding?: number[];
  created_at: string;
}
