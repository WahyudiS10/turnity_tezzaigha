import { tokenize, shingle, computeTF, computeIDF, tfidfVector, cosineSimilarity, combinedScore } from "./similarity";

/**
 * Given query text and reference sources, compute combined similarity.
 * Returns sorted results by descending similarity.
 */
export async function matchAgainstSources(
  queryText: string,
  sources: { text: string; meta: Record<string, any> }[],
  shingleN: number
): Promise<
  {
    meta: Record<string, any>;
    score: number;
  }[]
> {
  if (sources.length === 0) return [];

  const queryTokens = tokenize(queryText);

  // Build IDF over all docs (query + sources)
  const allDocs = [queryTokens, ...sources.map((s) => tokenize(s.text))];
  const idf = computeIDF(allDocs);

  const results = sources.map((s) => {
    const sTokens = tokenize(s.text);
    const score = combinedScore(queryTokens, sTokens, idf, shingleN);
    return { meta: s.meta, score };
  });

  // Sort descending
  results.sort((a, b) => b.score - a.score);
  return results;
}
