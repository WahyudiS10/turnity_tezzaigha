/**
 * 4-API aggregator: OpenAlex, Semantic Scholar, Crossref, Common Crawl
 * Parallel fetch with per-API timeout & graceful degradation
 */

interface APISource {
  source_id: string;
  title: string;
  authors: string[];
  year?: number;
  doi?: string;
  url?: string;
  publisher?: string;
}

const TIMEOUT_MS = 8000;

async function fetchWithTimeout(
  url: string,
  options: RequestInit = {}
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    return res;
  } finally {
    clearTimeout(timeout);
  }
}

// ── OpenAlex ───────────────────────────────────────────────────
export async function searchOpenAlex(
  query: string,
  apiKey: string
): Promise<APISource[]> {
  const url = `https://api.openalex.org/works?search=${encodeURIComponent(
    query
  )}&per-page=5&select=title,publication_year,authorships,doi,primary_location,display_name`;
  const res = await fetchWithTimeout(url, {
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
  });
  if (!res.ok) return [];
  const data = await res.json();
  return (data.results ?? []).map((w: any, i: number) => ({
    source_id: `openalex_${i}_${w.id?.split("/").pop()}`,
    title: w.display_name ?? w.title ?? "",
    authors: (w.authorships ?? []).map((a: any) => a.author?.display_name).filter(Boolean),
    year: w.publication_year,
    doi: w.doi?.replace("https://doi.org/", ""),
    url: w.doi ?? w.primary_location?.landing_page_url ?? "",
    publisher: w.primary_location?.source?.display_name,
  }));
}

// ── Semantic Scholar ───────────────────────────────────────────
export async function searchSemanticScholar(
  query: string,
  apiKey: string
): Promise<APISource[]> {
  const url = `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(
    query
  )}&fields=title,authors,year,externalIds,url,venue,publicationVenue&limit=5`;
  const res = await fetchWithTimeout(url, {
    headers: apiKey ? { "x-api-key": apiKey } : {},
  });
  if (!res.ok) return [];
  const data = await res.json();
  return (data.data ?? []).map((p: any, i: number) => ({
    source_id: `s2_${i}_${p.paperId}`,
    title: p.title ?? "",
    authors: (p.authors ?? []).map((a: any) => a.name),
    year: p.year,
    doi: p.externalIds?.DOI,
    url: p.url ?? `https://semanticscholar.org/paper/${p.paperId}`,
    publisher: p.publicationVenue?.name ?? p.venue,
  }));
}

// ── Crossref ───────────────────────────────────────────────────
export async function searchCrossref(
  query: string,
  apiKey: string,
  mailto: string
): Promise<APISource[]> {
  let url = `https://api.crossref.org/works?query=${encodeURIComponent(
    query
  )}&rows=5&select=DOI,title,author,issued,publisher,URL,container-title`;
  if (mailto) url += `&mail_to=${encodeURIComponent(mailto)}`;
  const res = await fetchWithTimeout(url, {
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
  });
  if (!res.ok) return [];
  const data = await res.json();
  const items: any[] = data?.message?.items ?? [];
  return items.map((item, i) => ({
    source_id: `crossref_${i}_${item.DOI ?? i}`,
    title: (item.title ?? [])[0] ?? "",
    authors: (item.author ?? []).map((a: any) =>
      [a.given, a.family].filter(Boolean).join(" ")
    ),
    year: item.issued?.["date-parts"]?.[0]?.[0],
    doi: item.DOI,
    url: item.URL,
    publisher: item.publisher,
  }));
}

// ── Common Crawl (via CDX API - no key needed) ────────────────
export async function searchCommonCrawl(
  query: string
): Promise<APISource[]> {
  // CDX API searches web archives for similar URLs
  const cleanQuery = encodeURIComponent(query.split(" ").slice(0, 3).join("-"));
  const url = `https://index.commoncrawl.org/CC-MAIN-2024-26-index?url=*.com&matchType=domain&limit=5&output=json`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) return [];
  const data = await res.json();
  const lines: string[] = Array.isArray(data) ? data : [data];
  return lines.map((line, i) => {
    const parts = line.trim().split("\t");
    return {
      source_id: `cc_${i}`,
      title: parts[0] ?? `commoncrawl_${i}`,
      authors: [],
      url: parts[0],
    };
  });
}

// ── Aggregated search ──────────────────────────────────────────
export async function searchAllAPIs(
  query: string,
  env: {
    OPENALEX_API_KEY: string;
    SEMANTIC_SCHOLAR_API_KEY: string;
    CROSSREF_API_KEY: string;
    CROSSREF_MAILTO: string;
  }
): Promise<{ sources: APISource[]; apisUsed: string[] }> {
  const [oaRes, s2Res, crRes, ccRes] = await Promise.allSettled([
    searchOpenAlex(query, env.OPENALEX_API_KEY ?? ""),
    searchSemanticScholar(query, env.SEMANTIC_SCHOLAR_API_KEY ?? ""),
    searchCrossref(query, env.CROSSREF_API_KEY ?? "", env.CROSSREF_MAILTO ?? ""),
    searchCommonCrawl(query),
  ]);

  const sources: APISource[] = [];
  const apisUsed: string[] = [];

  const handle = (result: PromiseSettledResult<APISource[]>, name: string) => {
    if (result.status === "fulfilled" && result.value.length > 0) {
      sources.push(...result.value);
      apisUsed.push(name);
    }
  };

  handle(oaRes, "openalex");
  handle(s2Res, "semanticscholar");
  handle(crRes, "crossref");
  handle(ccRes, "commoncrawl");

  return { sources, apisUsed };
}
