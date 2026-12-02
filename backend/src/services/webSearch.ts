import type { Request } from "express";
import { SERVER_FALLBACK_TAVILY_KEY, TAVILY_BASE_URL } from "../config.js";

export type SearchTopic = "general" | "news" | "finance";
export type SearchTimeRange = "day" | "week" | "month" | "year";

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
  source: "tavily" | "duckduckgo" | "wikipedia";
  publishedDate?: string;
}

export interface WebSearchResponse {
  query: string;
  provider: "tavily" | "duckduckgo+wikipedia" | "duckduckgo" | "wikipedia";
  usedFallback: boolean;
  fallbackNotice?: string;
  answer?: string;
  results: WebSearchResultItem[];
  cached?: boolean;
}

export interface ExecuteWebSearchParams {
  query: string;
  topic?: SearchTopic;
  timeRange?: SearchTimeRange;
  maxResults?: number;
  tavilyApiKey?: string;
  signal?: AbortSignal;
}

export class TavilyKeyError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 401, code = "INVALID_TAVILY_KEY") {
    super(message);
    this.name = "TavilyKeyError";
    this.status = status;
    this.code = code;
  }
}

const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 60;
const searchCache = new Map<
  string,
  { expiresAt: number; data: WebSearchResponse }
>();

const WIKIPEDIA_USER_AGENT =
  "FridayAssistant/1.0 (https://localhost; personal-ai-assistant)";
const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export function resolveTavilyApiKey(req: Request, bodyKey?: string): string {
  const headerKey = req.header("x-tavily-api-key")?.trim();
  if (headerKey) return headerKey;
  if (bodyKey?.trim()) return bodyKey.trim();
  if (SERVER_FALLBACK_TAVILY_KEY) return SERVER_FALLBACK_TAVILY_KEY;
  return "";
}

function decodeHtmlEntities(input: string): string {
  if (!input) return "";
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&ndash;|&#8211;/gi, "–")
    .replace(/&mdash;|&#8212;/gi, "—")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    });
}

function stripHtmlTags(html: string): string {
  if (!html) return "";
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function clampSnippet(text: string, maxChars = 360): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars).trim()}…`;
}

function normalizeDuckDuckGoRedirectUrl(rawHref: string): string {
  const trimmed = decodeHtmlEntities(rawHref).trim();
  if (!trimmed) return "";

  try {
    const fullUrl = trimmed.startsWith("//")
      ? `https:${trimmed}`
      : trimmed.startsWith("/")
        ? `https://duckduckgo.com${trimmed}`
        : trimmed;
    const parsed = new URL(fullUrl);
    if (
      parsed.hostname.includes("duckduckgo.com") &&
      parsed.pathname.startsWith("/l/")
    ) {
      const uddg = parsed.searchParams.get("uddg");
      if (uddg) return uddg.trim();
    }
    if (
      parsed.hostname.includes("duckduckgo.com") &&
      parsed.pathname.includes("/y.js")
    ) {
      // Paid ad tracker redirect — skip
      return "";
    }
    return parsed.toString();
  } catch {
    return trimmed.startsWith("http") ? trimmed : "";
  }
}

function makeTimeoutSignal(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return externalSignal ? AbortSignal.any([externalSignal, timeout]) : timeout;
}

export interface VerifyTavilyResult {
  valid: boolean;
  message: string;
  creditsRemaining?: number | null;
  planLimit?: number | null;
}

export async function verifyTavilyApiKey(
  rawKey: string
): Promise<VerifyTavilyResult> {
  const apiKey = rawKey.trim();
  if (!apiKey) {
    throw new TavilyKeyError("Please enter your Tavily API key first.", 400);
  }

  // 1. Prefer GET /usage so verifying does NOT consume a search credit
  try {
    const usageRes = await fetch(`${TAVILY_BASE_URL}/usage`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(12_000),
    });

    if (usageRes.status === 401 || usageRes.status === 403) {
      throw new TavilyKeyError(
        "Invalid Tavily API key. Check your key at app.tavily.com (starts with tvly-).",
        401
      );
    }

    if (usageRes.ok) {
      const data = (await usageRes.json()) as {
        key?: { usage?: number; limit?: number | null };
        account?: {
          current_plan?: string;
          plan_usage?: number;
          plan_limit?: number | null;
        };
      };

      const used =
        typeof data?.account?.plan_usage === "number"
          ? data.account.plan_usage
          : typeof data?.key?.usage === "number"
            ? data.key.usage
            : null;
      const limit =
        typeof data?.account?.plan_limit === "number"
          ? data.account.plan_limit
          : typeof data?.key?.limit === "number"
            ? data.key.limit
            : null;
      const remaining =
        used !== null && limit !== null ? Math.max(0, limit - used) : null;

      const creditSuffix =
        remaining !== null && limit !== null
          ? ` (${remaining.toLocaleString()} / ${limit.toLocaleString()} credits left)`
          : "";

      return {
        valid: true,
        message: `Tavily API key verified!${creditSuffix}`,
        creditsRemaining: remaining,
        planLimit: limit,
      };
    }

    // Fall through to lightweight /search check if /usage hit 429 rate-limit or 404
  } catch (err) {
    if (err instanceof TavilyKeyError) throw err;
  }

  // 2. Fallback check via POST /search (1 result, basic depth)
  let searchRes: Response;
  try {
    searchRes = await fetch(`${TAVILY_BASE_URL}/search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query: "Tavily search API",
        search_depth: "basic",
        max_results: 1,
      }),
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw new TavilyKeyError(
      "Unable to reach Tavily API. Check your internet connection.",
      502,
      "TAVILY_UNREACHABLE"
    );
  }

  if (searchRes.status === 401 || searchRes.status === 403) {
    throw new TavilyKeyError(
      "Invalid Tavily API key. Check your key at app.tavily.com (starts with tvly-).",
      401
    );
  }
  if (searchRes.status === 429 || searchRes.status === 432) {
    throw new TavilyKeyError(
      "Tavily key is valid, but rate/credit limit is currently exhausted (DuckDuckGo + Wikipedia fallback will run automatically).",
      429,
      "TAVILY_QUOTA_EXCEEDED"
    );
  }
  if (!searchRes.ok) {
    throw new TavilyKeyError(
      `Tavily API returned HTTP ${searchRes.status}.`,
      502,
      "TAVILY_UPSTREAM_ERROR"
    );
  }

  return {
    valid: true,
    message: "Tavily API key verified & ready!",
  };
}

async function queryTavily(params: {
  apiKey: string;
  query: string;
  topic: SearchTopic;
  timeRange?: SearchTimeRange;
  maxResults: number;
  signal?: AbortSignal;
}): Promise<{ answer?: string; results: WebSearchResultItem[] }> {
  const payload: Record<string, unknown> = {
    query: params.query,
    topic: params.topic,
    search_depth: "basic",
    max_results: params.maxResults,
    include_answer: true,
    include_raw_content: false,
    include_images: false,
  };
  if (params.timeRange) {
    payload.time_range = params.timeRange;
  }

  const res = await fetch(`${TAVILY_BASE_URL}/search`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${params.apiKey}`,
    },
    body: JSON.stringify(payload),
    signal: makeTimeoutSignal(12_000, params.signal),
  });

  if (!res.ok) {
    let detail = "";
    try {
      const errBody = (await res.json()) as { detail?: { error?: string }; error?: string };
      detail = errBody?.detail?.error || errBody?.error || "";
    } catch {
      // Ignore non-JSON error
    }
    throw new Error(
      detail
        ? `Tavily HTTP ${res.status}: ${detail}`
        : `Tavily HTTP ${res.status}`
    );
  }

  const data = (await res.json()) as {
    answer?: string | null;
    results?: Array<{
      title?: string;
      url?: string;
      content?: string;
      published_date?: string | null;
    }>;
  };

  const results: WebSearchResultItem[] = (Array.isArray(data.results) ? data.results : [])
    .filter((item) => Boolean(item?.url && (item?.title || item?.content)))
    .slice(0, params.maxResults)
    .map((item) => ({
      title: (item.title || "Web Result").trim(),
      url: item.url!.trim(),
      snippet: clampSnippet(item.content || "", 380),
      source: "tavily" as const,
      ...(item.published_date ? { publishedDate: item.published_date } : {}),
    }));

  const answer =
    typeof data.answer === "string" && data.answer.trim()
      ? clampSnippet(data.answer.trim(), 520)
      : undefined;

  return { answer, results };
}

async function searchDuckDuckGoHtml(
  query: string,
  maxResults: number,
  signal?: AbortSignal
): Promise<WebSearchResultItem[]> {
  try {
    const body = new URLSearchParams({
      q: query,
      kl: "in-en",
    }).toString();

    const res = await fetch("https://html.duckduckgo.com/html/", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": BROWSER_USER_AGENT,
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "en-IN,en;q=0.9",
      },
      body,
      signal: makeTimeoutSignal(7_500, signal),
    });

    if (!res.ok) return [];
    const html = await res.text();
    if (!html || html.includes("anomaly-modal")) return [];

    const results: WebSearchResultItem[] = [];
    const blockRegex =
      /<div[^>]*class="[^"]*\bresults_links\b[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/gi;
    const linkRegex =
      /<a[^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i;
    const snippetRegex =
      /<(?:a|div)[^>]*class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/i;

    let match: RegExpExecArray | null;
    while ((match = blockRegex.exec(html)) !== null) {
      const block = match[1];
      if (block.includes("badge--ad") || block.includes("result--ad")) continue;

      const linkMatch = linkRegex.exec(block);
      if (!linkMatch) continue;

      const cleanUrl = normalizeDuckDuckGoRedirectUrl(linkMatch[1]);
      if (!cleanUrl || !cleanUrl.startsWith("http")) continue;

      const title = stripHtmlTags(linkMatch[2]);
      if (!title) continue;

      const snippetMatch = snippetRegex.exec(block);
      const snippet = snippetMatch ? clampSnippet(stripHtmlTags(snippetMatch[1]), 340) : "";

      results.push({
        title,
        url: cleanUrl,
        snippet,
        source: "duckduckgo",
      });

      if (results.length >= maxResults) break;
    }

    return results;
  } catch {
    return [];
  }
}

async function searchDuckDuckGoInstant(
  query: string,
  maxResults: number,
  signal?: AbortSignal
): Promise<{ answer?: string; results: WebSearchResultItem[] }> {
  try {
    const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(
      query
    )}&format=json&no_html=1&skip_disambig=1`;

    const res = await fetch(url, {
      method: "GET",
      headers: {
        "User-Agent": WIKIPEDIA_USER_AGENT,
        Accept: "application/json",
      },
      signal: makeTimeoutSignal(6_500, signal),
    });

    if (!res.ok) return { results: [] };

    const data = (await res.json()) as {
      Heading?: string;
      AbstractText?: string;
      AbstractURL?: string;
      Answer?: string;
      Definition?: string;
      DefinitionURL?: string;
      RelatedTopics?: Array<{
        Text?: string;
        FirstURL?: string;
        Topics?: Array<{ Text?: string; FirstURL?: string }>;
      }>;
    };

    const results: WebSearchResultItem[] = [];
    const directAnswer =
      (typeof data.Answer === "string" && data.Answer.trim()) ||
      (typeof data.Definition === "string" && data.Definition.trim()) ||
      undefined;

    if (data.AbstractText && data.AbstractURL) {
      results.push({
        title: (data.Heading || query).trim(),
        url: data.AbstractURL.trim(),
        snippet: clampSnippet(data.AbstractText, 360),
        source: "duckduckgo",
      });
    }

    const flatTopics: Array<{ Text?: string; FirstURL?: string }> = [];
    for (const item of data.RelatedTopics || []) {
      if (item?.Text && item?.FirstURL) {
        flatTopics.push(item);
      } else if (Array.isArray(item?.Topics)) {
        for (const sub of item.Topics) {
          if (sub?.Text && sub?.FirstURL) flatTopics.push(sub);
        }
      }
    }

    for (const topic of flatTopics) {
      if (results.length >= maxResults) break;
      const text = (topic.Text || "").trim();
      const firstUrl = (topic.FirstURL || "").trim();
      if (!text || !firstUrl) continue;
      const dashIdx = text.indexOf(" - ");
      const title = dashIdx > 0 ? text.slice(0, dashIdx).trim() : query;
      results.push({
        title,
        url: firstUrl,
        snippet: clampSnippet(text, 300),
        source: "duckduckgo",
      });
    }

    return {
      answer: directAnswer ? clampSnippet(directAnswer, 400) : undefined,
      results,
    };
  } catch {
    return { results: [] };
  }
}

async function searchWikipedia(
  query: string,
  maxItems = 2,
  signal?: AbortSignal
): Promise<WebSearchResultItem[]> {
  try {
    const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
      query
    )}&srlimit=${Math.max(1, Math.min(4, maxItems + 1))}&utf8=1&format=json`;

    const res = await fetch(searchUrl, {
      method: "GET",
      headers: {
        "User-Agent": WIKIPEDIA_USER_AGENT,
        "Api-User-Agent": WIKIPEDIA_USER_AGENT,
        Accept: "application/json",
      },
      signal: makeTimeoutSignal(6_500, signal),
    });

    if (!res.ok) return [];

    const data = (await res.json()) as {
      query?: {
        search?: Array<{
          title?: string;
          snippet?: string;
          timestamp?: string;
        }>;
      };
    };

    const hits = (data?.query?.search || [])
      .filter((h) => Boolean(h?.title))
      .slice(0, maxItems);

    if (hits.length === 0) return [];

    // Fetch clean REST summaries in parallel for top hits
    const detailed = await Promise.all(
      hits.map(async (hit): Promise<WebSearchResultItem> => {
        const title = hit.title!.trim();
        const fallbackUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(
          title.replace(/\s+/g, "_")
        )}`;
        const fallbackSnippet = clampSnippet(stripHtmlTags(hit.snippet || ""), 340);

        try {
          const sumRes = await fetch(
            `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
              title
            )}`,
            {
              method: "GET",
              headers: {
                "User-Agent": WIKIPEDIA_USER_AGENT,
                "Api-User-Agent": WIKIPEDIA_USER_AGENT,
                Accept: "application/json",
              },
              signal: makeTimeoutSignal(4_500, signal),
            }
          );

          if (sumRes.ok) {
            const sumData = (await sumRes.json()) as {
              title?: string;
              extract?: string;
              content_urls?: { desktop?: { page?: string } };
              timestamp?: string;
            };
            const extract = (sumData.extract || "").trim();
            if (extract) {
              return {
                title: `${sumData.title || title} — Wikipedia`,
                url: sumData.content_urls?.desktop?.page || fallbackUrl,
                snippet: clampSnippet(extract, 380),
                source: "wikipedia",
                ...(sumData.timestamp
                  ? { publishedDate: sumData.timestamp.slice(0, 10) }
                  : {}),
              };
            }
          }
        } catch {
          // Use search snippet fallback below
        }

        return {
          title: `${title} — Wikipedia`,
          url: fallbackUrl,
          snippet: fallbackSnippet,
          source: "wikipedia",
          ...(hit.timestamp ? { publishedDate: hit.timestamp.slice(0, 10) } : {}),
        };
      })
    );

    return detailed.filter((item) => Boolean(item.snippet));
  } catch {
    return [];
  }
}

function deduplicateResults(
  items: WebSearchResultItem[],
  maxResults: number
): WebSearchResultItem[] {
  const seenUrls = new Set<string>();
  const unique: WebSearchResultItem[] = [];

  for (const item of items) {
    const normalizedUrl = item.url
      .toLowerCase()
      .replace(/\/+$/, "")
      .replace(/^http:\/\//, "https://");
    if (!normalizedUrl || seenUrls.has(normalizedUrl)) continue;
    seenUrls.add(normalizedUrl);
    unique.push(item);
    if (unique.length >= maxResults) break;
  }

  return unique;
}

export async function executeWebSearch(
  params: ExecuteWebSearchParams
): Promise<WebSearchResponse> {
  const cleanQuery = params.query.trim().slice(0, 260);
  if (!cleanQuery) {
    return {
      query: "",
      provider: "duckduckgo",
      usedFallback: true,
      results: [],
    };
  }

  const topic: SearchTopic =
    params.topic === "news" || params.topic === "finance"
      ? params.topic
      : "general";
  const timeRange =
    params.timeRange === "day" ||
    params.timeRange === "week" ||
    params.timeRange === "month" ||
    params.timeRange === "year"
      ? params.timeRange
      : undefined;
  const maxResults = Math.max(3, Math.min(6, params.maxResults || 5));
  const tavilyKey = (params.tavilyApiKey || "").trim();

  const cacheKey = `${tavilyKey ? "tvly" : "free"}|${topic}|${timeRange || ""}|${cleanQuery.toLowerCase()}`;
  const cachedEntry = searchCache.get(cacheKey);
  if (cachedEntry && cachedEntry.expiresAt > Date.now()) {
    return { ...cachedEntry.data, cached: true };
  }

  let fallbackNotice: string | undefined;

  // 1. Primary: Tavily AI Search (when BYOK / server Tavily key is configured)
  if (tavilyKey) {
    try {
      const tavilyData = await queryTavily({
        apiKey: tavilyKey,
        query: cleanQuery,
        topic,
        timeRange,
        maxResults,
        signal: params.signal,
      });

      if (tavilyData.results.length > 0 || tavilyData.answer) {
        const response: WebSearchResponse = {
          query: cleanQuery,
          provider: "tavily",
          usedFallback: false,
          answer: tavilyData.answer,
          results: tavilyData.results,
        };
        storeInCache(cacheKey, response);
        return response;
      }
      fallbackNotice =
        "Tavily returned no matches — checked DuckDuckGo & Wikipedia fallback.";
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Tavily error";
      if (msg.includes("401") || msg.includes("403")) {
        fallbackNotice =
          "Tavily API key was rejected — used DuckDuckGo + Wikipedia fallback. Check your Tavily key in Settings.";
      } else if (msg.includes("429") || msg.includes("432")) {
        fallbackNotice =
          "Tavily rate/credit limit reached — switched automatically to DuckDuckGo + Wikipedia fallback.";
      } else {
        fallbackNotice =
          "Tavily was unreachable — switched automatically to DuckDuckGo + Wikipedia fallback.";
      }
    }
  }

  // 2. Fallback: Parallel DuckDuckGo (Organic Web + Instant Answer) + Wikipedia
  const [ddgHtmlRes, ddgInstantRes, wikiRes] = await Promise.all([
    searchDuckDuckGoHtml(cleanQuery, maxResults, params.signal),
    searchDuckDuckGoInstant(cleanQuery, 3, params.signal),
    searchWikipedia(cleanQuery, topic === "news" ? 1 : 2, params.signal),
  ]);

  const ddgCombined = [...ddgHtmlRes, ...ddgInstantRes.results];
  const merged =
    topic === "news" || topic === "finance"
      ? deduplicateResults([...ddgCombined, ...wikiRes], maxResults)
      : deduplicateResults(
          [...ddgHtmlRes.slice(0, 3), ...wikiRes, ...ddgInstantRes.results, ...ddgHtmlRes.slice(3)],
          maxResults
        );

  const hasDdg = merged.some((r) => r.source === "duckduckgo");
  const hasWiki = merged.some((r) => r.source === "wikipedia");
  const provider: WebSearchResponse["provider"] =
    hasDdg && hasWiki
      ? "duckduckgo+wikipedia"
      : hasWiki
        ? "wikipedia"
        : "duckduckgo";

  const response: WebSearchResponse = {
    query: cleanQuery,
    provider,
    usedFallback: true,
    ...(fallbackNotice ? { fallbackNotice } : {}),
    ...(ddgInstantRes.answer ? { answer: ddgInstantRes.answer } : {}),
    results: merged,
  };

  if (merged.length > 0 || response.answer) {
    storeInCache(cacheKey, response);
  }

  return response;
}

function storeInCache(key: string, data: WebSearchResponse): void {
  if (searchCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = searchCache.keys().next().value;
    if (oldestKey) searchCache.delete(oldestKey);
  }
  searchCache.set(key, {
    expiresAt: Date.now() + SEARCH_CACHE_TTL_MS,
    data,
  });
}

export function formatWebSearchBadgeLabel(res: WebSearchResponse): string {
  const count = res.results.length;
  const countTag = count > 0 ? ` (${count} source${count > 1 ? "s" : ""})` : "";
  switch (res.provider) {
    case "tavily":
      return `Web · Tavily${countTag}`;
    case "duckduckgo+wikipedia":
      return `Web · DuckDuckGo + Wiki${countTag}`;
    case "wikipedia":
      return `Web · Wikipedia${countTag}`;
    default:
      return `Web · DuckDuckGo${countTag}`;
  }
}

export function formatWebSearchForLlm(res: WebSearchResponse): string {
  if (res.results.length === 0 && !res.answer) {
    return JSON.stringify({
      query: res.query,
      provider: res.provider,
      status: "no_results",
      instruction:
        "No live web results were found for this query. State clearly what could not be verified rather than guessing.",
    });
  }

  return JSON.stringify({
    query: res.query,
    provider: res.provider,
    ...(res.answer ? { quickSummary: res.answer } : {}),
    results: res.results.map((r, idx) => ({
      rank: idx + 1,
      title: r.title,
      url: r.url,
      snippet: r.snippet,
      ...(r.publishedDate ? { date: r.publishedDate } : {}),
    })),
    instruction:
      "Synthesize an accurate, up-to-date answer from these results. Cite 2–4 key sources inline or at the end using Markdown links [Source Title](url). Do NOT call web_search again for the same question.",
  });
}
