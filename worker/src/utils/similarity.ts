/**
 * Tokenizer & TF-IDF + Cosine Similarity + N-gram Shingling
 * Pure TypeScript - no heavy deps (scikit-learn / sentence-transformers)
 */

export interface Vector {
  features: Map<string, number>;
}

// ── Text normalization ─────────────────────────────────────────
export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\s'-]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenize(text: string): string[] {
  return normalizeText(text).split(" ").filter((t) => t.length > 2);
}

// ── N-gram shingling ───────────────────────────────────────────
export function shingle(tokens: string[], n: number): Set<string> {
  const shingles = new Set<string>();
  if (tokens.length < n) {
    // If fewer tokens than n, use the whole sequence as one shingle
    if (tokens.length > 0) shingles.add(tokens.join(" "));
    return shingles;
  }
  for (let i = 0; i <= tokens.length - n; i++) {
    shingles.add(tokens.slice(i, i + n).join(" "));
  }
  return shingles;
}

// Jaccard similarity on shingle sets
export function shingleJaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const s of a) if (b.has(s)) intersection++;
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

// ── TF-IDF ─────────────────────────────────────────────────────
export function computeTF(tokens: string[]): Map<string, number> {
  const tf = new Map<string, number>();
  for (const t of tokens) {
    tf.set(t, (tf.get(t) ?? 0) + 1);
  }
  // Normalize: count / total
  const total = tokens.length || 1;
  for (const [k, v] of tf) tf.set(k, v / total);
  return tf;
}

/**
 * Build an IDF map from a set of reference documents.
 * Returns: word → log(N / df(word) + 1)
 */
export function computeIDF(docs: string[][]): Map<string, number> {
  const N = docs.length || 1;
  const df = new Map<string, number>();
  for (const doc of docs) {
    const seen = new Set<string>(doc);
    for (const w of seen) df.set(w, (df.get(w) ?? 0) + 1);
  }
  const idf = new Map<string, number>();
  for (const [w, d] of df) {
    idf.set(w, Math.log((N / (d + 1)) + 1));
  }
  return idf;
}

/**
 * TF-IDF vector for a single document.
 */
export function tfidfVector(tf: Map<string, number>, idf: Map<string, number>): Vector {
  const vec: Map<string, number> = new Map();
  for (const [term, tfv] of tf) {
    const idfv = idf.get(term) ?? 1; // fallback: unseen term → 1
    vec.set(term, tfv * idfv);
  }
  return { features: vec };
}

// ── Cosine similarity ──────────────────────────────────────────
export function cosineSimilarity(a: Vector, b: Vector): number {
  let dot = 0,
    magA = 0,
    magB = 0;
  for (const [k, v] of a.features) {
    const bv = b.features.get(k);
    if (bv !== undefined) {
      dot += v * bv;
    }
    magA += v * v;
  }
  for (const v of b.features.values()) magB += v * v;
  if (magA === 0 || magB === 0) return 0;
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

// ── Combined similarity score ──────────────────────────────────
export function combinedScore(
  aTokens: string[],
  bTokens: string[],
  idf: Map<string, number>,
  shingleN: number
): number {
  const tfA = computeTF(aTokens);
  const tfB = computeTF(bTokens);
  const vecA = tfidfVector(tfA, idf);
  const vecB = tfidfVector(tfB, idf);
  const cosine = cosineSimilarity(vecA, vecB);

  const shA = shingle(aTokens, shingleN);
  const shB = shingle(bTokens, shingleN);
  const jac = shingleJaccard(shA, shB);

  // Blend: 50% TF-IDF cosine + 50% shingle Jaccard
  return 0.5 * cosine + 0.5 * jac;
}

// ── Extract matched phrases for highlighting ───────────────────
export function extractMatchedPhrases(
  sourceText: string,
  queryText: string,
  shingleN: number,
  minScore: number
): { phrase: string; start: number; end: number; confidence: number }[] {
  const sourceTokens = tokenize(sourceText);
  const queryShingles = shingle(tokenize(queryText), shingleN);

  const matches: { phrase: string; start: number; end: number; confidence: number }[] = [];

  // Track character offsets (approximate: each token ≈ word length + 1)
  let charOffset = 0;
  const tokenOffsets: { start: number; end: number }[] = [];
  for (let i = 0; i < sourceText.split(/\s+/).length; i++) {
    const word = sourceText.split(/\s+/)[i] ?? "";
    tokenOffsets.push({ start: charOffset, end: charOffset + word.length });
    charOffset += word.length + 1;
  }

  const matched = new Set<number>();
  for (const shingle of queryShingles) {
    const shTokens = shingle.split(" ");
    // Simple: find if consecutive N tokens match anywhere in source
    for (let i = 0; i + shTokens.length <= sourceTokens.length; i++) {
      let isMatch = true;
      for (let j = 0; j < shTokens.length; j++) {
        if (sourceTokens[i + j] !== shTokens[j]) {
          isMatch = false;
          break;
        }
      }
      if (isMatch) {
        for (let k = 0; k < shTokens.length; k++) matched.add(i + k);
        if (tokenOffsets[i] && tokenOffsets[i + shTokens.length - 1]) {
          const start = tokenOffsets[i].start;
          const end = tokenOffsets[i + shTokens.length - 1].end;
          matches.push({
            phrase: sourceTokens.slice(i, i + shTokens.length).join(" "),
            start,
            end,
            confidence: shTokens.length / Math.min(sourceTokens.length, 50),
          });
        }
      }
    }
  }

  // Deduplicate & filter
  return matches
    .filter((m, idx) => m.confidence >= 0.3 && matches.findIndex(x => x.start === m.start && x.end === m.end) === idx)
    .slice(0, 50);
}

// ── Text extraction ────────────────────────────────────────────
export function extractText(buffer: ArrayBuffer, fileType: string): string {
  switch (fileType) {
    case "text/plain":
      return new TextDecoder().decode(buffer);
    case "application/pdf":
      return extractPdf(buffer);
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
      return extractDocx(buffer);
    default:
      return new TextDecoder().decode(buffer);
  }
}

// Minimal PDF text extraction (basic, no layout preservation)
function extractPdf(buffer: ArrayBuffer): string {
  const text = new TextDecoder("latin1").decode(buffer);
  // Extract text between BT/ET blocks, handle parenthesized strings
  const results: string[] = [];
  const btEtPattern = /BT(.*?)ET/gs;
  let match: RegExpExecArray | null;
  while ((match = btEtPattern.exec(text)) !== null) {
    const block = match[1];
    // Extract parenthesized strings (PDF text)
    const strPattern = /\((.*?)\)\s*T[jJ]/g;
    let sm: RegExpExecArray | null;
    while ((sm = strPattern.exec(block)) !== null) {
      results.push(sm[1]);
    }
    // Fallback: try Tj/TJ operators
    const tjPattern = /(\[(?:\([^)]*\)\s*\d*\s*)*\]\s*)TJ/g;
    while ((sm = tjPattern.exec(block)) !== null) {
      results.push(sm[1]);
    }
  }
  if (results.length === 0) {
    // Very basic fallback: extract all readable text between parens
    const allText: string[] = [];
    const p = /\(([^)]{2,})\)/g;
    while ((sm = p.exec(text)) !== null) allText.push(sm[1]);
    return allText.join(" ").replace(/\\n/g, " ").replace(/\\r/g, " ");
  }
  return results.join(" ").replace(/\\n/g, " ").replace(/\\r/g, " ").replace(/\s+/g, " ").trim();
}

// DOCX: unzip and parse document.xml (basic regex approach)
function extractDocx(buffer: ArrayBuffer): string {
  // docx is a zip; in Workers we need a zip library
  // For now, return a stub - in production, use jszip or similar
  const text = new TextDecoder("latin1").decode(buffer);
  const xmlMatch = text.match(/<w:t[^>]*>([^<]*)<\/w:t>/g);
  if (!xmlMatch) return "";
  return xmlMatch.map(s => s.replace(/<[^>]*>/g, "")).join(" ");
}

// ── Chunk text for batch processing ───────────────────────────
export function chunkText(text: string, chunkSize = 500): string[] {
  const words = text.split(/\s+/);
  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += chunkSize) {
    chunks.push(words.slice(i, i + chunkSize).join(" "));
  }
  return chunks;
}
