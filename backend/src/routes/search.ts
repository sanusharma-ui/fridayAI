import { Router } from "express";
import {
  executeWebSearch,
  formatWebSearchBadgeLabel,
  formatWebSearchForLlm,
  resolveTavilyApiKey,
  TavilyKeyError,
  verifyTavilyApiKey,
  type SearchTimeRange,
  type SearchTopic,
} from "../services/webSearch.js";

export const searchRouter = Router();

searchRouter.post("/verify-tavily-key", async (req, res) => {
  try {
    const bodyKey =
      typeof req.body?.apiKey === "string" ? req.body.apiKey : "";
    const apiKey = resolveTavilyApiKey(req, bodyKey);
    if (!apiKey) {
      res.status(400).json({
        valid: false,
        error: "Please enter your Tavily API key first.",
      });
      return;
    }

    const result = await verifyTavilyApiKey(apiKey);
    res.json({
      valid: true,
      message: result.message,
      creditsRemaining: result.creditsRemaining ?? null,
      planLimit: result.planLimit ?? null,
    });
  } catch (err) {
    if (err instanceof TavilyKeyError) {
      res.status(err.status).json({
        valid: false,
        error: err.message,
        code: err.code,
      });
      return;
    }
    res.status(500).json({
      valid: false,
      error: "Unexpected error verifying Tavily API key.",
    });
  }
});

searchRouter.post("/web-search", async (req, res) => {
  try {
    const query =
      typeof req.body?.query === "string" ? req.body.query.trim() : "";
    if (!query) {
      res.status(400).json({ error: "Search query is required." });
      return;
    }

    const topic: SearchTopic | undefined =
      req.body?.topic === "news" || req.body?.topic === "finance"
        ? req.body.topic
        : "general";
    const timeRange: SearchTimeRange | undefined =
      req.body?.timeRange === "day" ||
      req.body?.timeRange === "week" ||
      req.body?.timeRange === "month" ||
      req.body?.timeRange === "year"
        ? req.body.timeRange
        : undefined;
    const maxResults =
      typeof req.body?.maxResults === "number" ? req.body.maxResults : 5;

    const tavilyApiKey = resolveTavilyApiKey(
      req,
      typeof req.body?.tavilyApiKey === "string" ? req.body.tavilyApiKey : undefined
    );

    const searchResult = await executeWebSearch({
      query,
      topic,
      timeRange,
      maxResults,
      tavilyApiKey,
    });

    res.json({
      ...searchResult,
      badgeLabel: formatWebSearchBadgeLabel(searchResult),
      topUrl: searchResult.results[0]?.url || undefined,
      llmPayload: formatWebSearchForLlm(searchResult),
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : "Web search failed.",
    });
  }
});
