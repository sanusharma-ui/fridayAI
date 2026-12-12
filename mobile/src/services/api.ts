import Constants from "expo-constants";
import { fetch as expoFetch } from "expo/fetch";
import { resolveAttachmentDataUrlForUpload } from "./attachments";
import type {
  AgentLoopMessage,
  Attachment,
  GroqModelOption,
  TokenBudgetConfig,
  ToolBadgeItem,
  ToolCallPayload,
} from "../types";

export const DEFAULT_PRODUCTION_BACKEND_URL = "https://fridayai-urgq.onrender.com";

export function getAutoDetectedBackendUrl(): string {
  if (__DEV__) {
    const hostUri =
      Constants.expoConfig?.hostUri ||
      (Constants as unknown as { manifest2?: { extra?: { expoClient?: { hostUri?: string } } } })
        .manifest2?.extra?.expoClient?.hostUri;

    if (hostUri) {
      const host = hostUri.split(":")[0];
      if (host && host !== "localhost" && host !== "127.0.0.1") {
        return `http://${host}:4000`;
      }
    }
  }

  return DEFAULT_PRODUCTION_BACKEND_URL;
}

export function resolveBackendBaseUrl(customUrl?: string): string {
  const cleaned = (customUrl || "").trim().replace(/\/+$/, "");
  if (cleaned) return cleaned;
  return getAutoDetectedBackendUrl();
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs = 15_000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export interface HealthCheckResponse {
  online: boolean;
  hasServerFallbackKey?: boolean;
  defaultTextModel?: string;
  defaultVisionModel?: string;
  curatedModels?: GroqModelOption[];
  error?: string;
}

export async function checkBackendHealth(customUrl?: string): Promise<HealthCheckResponse> {
  const baseUrl = resolveBackendBaseUrl(customUrl);
  try {
    const res = await fetchWithTimeout(`${baseUrl}/api/health`, { method: "GET" }, 6000);
    if (!res.ok) {
      return { online: false, error: `Backend returned HTTP ${res.status}` };
    }
    const data = await res.json();
    return {
      online: data?.status === "online" || data?.status === "running",
      hasServerFallbackKey: Boolean(data?.hasServerFallbackKey),
      defaultTextModel: data?.defaultTextModel,
      defaultVisionModel: data?.defaultVisionModel,
      curatedModels: Array.isArray(data?.curatedModels) ? data.curatedModels : undefined,
    };
  } catch {
    return {
      online: false,
      error: `Cannot reach backend at ${baseUrl}. Make sure the backend server is running.`,
    };
  }
}

export interface VerifyKeyResult {
  valid: boolean;
  models?: GroqModelOption[];
  message?: string;
  error?: string;
}

export async function verifyGroqKeyWithBackend(
  customUrl: string | undefined,
  apiKey: string
): Promise<VerifyKeyResult> {
  const baseUrl = resolveBackendBaseUrl(customUrl);
  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    return { valid: false, error: "Please enter a Groq API key first." };
  }

  try {
    const res = await fetchWithTimeout(
      `${baseUrl}/api/verify-key`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Groq-Api-Key": trimmedKey,
        },
        body: JSON.stringify({ apiKey: trimmedKey }),
      },
      15_000
    );

    const data = await res.json();
    if (!res.ok || !data?.valid) {
      return {
        valid: false,
        error: data?.error || `Verification failed (HTTP ${res.status}).`,
      };
    }

    return {
      valid: true,
      models: Array.isArray(data.models) ? data.models : undefined,
      message: data.message || "Groq API key verified!",
    };
  } catch {
    return {
      valid: false,
      error: `Backend unreachable at ${baseUrl}. Start backend ("cd backend && npm run dev") or check Backend URL in Settings.`,
    };
  }
}

export interface VerifyTavilyKeyResult {
  valid: boolean;
  message?: string;
  creditsRemaining?: number | null;
  planLimit?: number | null;
  error?: string;
}

export async function verifyTavilyKeyWithBackend(
  customUrl: string | undefined,
  tavilyApiKey: string
): Promise<VerifyTavilyKeyResult> {
  const baseUrl = resolveBackendBaseUrl(customUrl);
  const trimmedKey = tavilyApiKey.trim();
  if (!trimmedKey) {
    return { valid: false, error: "Please enter your Tavily API key first." };
  }

  try {
    const res = await fetchWithTimeout(
      `${baseUrl}/api/verify-tavily-key`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Tavily-Api-Key": trimmedKey,
        },
        body: JSON.stringify({ apiKey: trimmedKey }),
      },
      15_000
    );

    const data = await res.json();
    if (!res.ok || !data?.valid) {
      return {
        valid: false,
        error: data?.error || `Tavily verification failed (HTTP ${res.status}).`,
      };
    }

    return {
      valid: true,
      message: data.message || "Tavily API key verified!",
      creditsRemaining: data.creditsRemaining ?? null,
      planLimit: data.planLimit ?? null,
    };
  } catch {
    return {
      valid: false,
      error: `Backend unreachable at ${baseUrl}. Start backend ("cd backend && npm run dev") or check Backend URL in Settings.`,
    };
  }
}

export async function runBackendWebSearch(params: {
  backendUrl?: string;
  tavilyApiKey?: string;
  query: string;
  topic?: string;
  timeRange?: string;
}): Promise<{
  llmPayload: string;
  badgeLabel: string;
  topUrl?: string;
  fallbackNotice?: string;
}> {
  const baseUrl = resolveBackendBaseUrl(params.backendUrl);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (params.tavilyApiKey?.trim()) {
    headers["X-Tavily-Api-Key"] = params.tavilyApiKey.trim();
  }

  const res = await fetchWithTimeout(
    `${baseUrl}/api/web-search`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        query: params.query,
        topic: params.topic,
        timeRange: params.timeRange,
      }),
    },
    20_000
  );

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || `Web search failed (HTTP ${res.status}).`);
  }

  return {
    llmPayload:
      typeof data.llmPayload === "string"
        ? data.llmPayload
        : JSON.stringify(data),
    badgeLabel: data.badgeLabel || "Web Search",
    topUrl: typeof data.topUrl === "string" ? data.topUrl : undefined,
    fallbackNotice:
      typeof data.fallbackNotice === "string" ? data.fallbackNotice : undefined,
  };
}

export interface SendChatParams {
  backendUrl?: string;
  apiKey: string;
  tavilyApiKey?: string;
  webSearchEnabled?: boolean;
  message: string;
  history: { role: "user" | "assistant"; content: string }[];
  attachments: Attachment[];
  agentMessages?: AgentLoopMessage[];
  enableTools?: boolean;
  model: string;
  visionModel: string;
  tokenBudget?: TokenBudgetConfig;
}

export interface SendChatResult {
  response: string;
  reasoning?: string;
  toolCalls?: ToolCallPayload[];
  toolBadges?: ToolBadgeItem[];
  modelUsed?: string;
  notices?: string[];
  extractedTexts?: Record<string, string>;
}

function getClientTimeContext() {
  const now = new Date();
  let timeZone: string | undefined;
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    timeZone = undefined;
  }
  return {
    iso: now.toISOString(),
    timeZone,
    utcOffsetMinutes: -now.getTimezoneOffset(),
  };
}

export async function sendChatMessage(params: SendChatParams): Promise<SendChatResult> {
  const baseUrl = resolveBackendBaseUrl(params.backendUrl);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (params.apiKey.trim()) {
    headers["X-Groq-Api-Key"] = params.apiKey.trim();
  }
  if (params.tavilyApiKey?.trim()) {
    headers["X-Tavily-Api-Key"] = params.tavilyApiKey.trim();
  }

  const serializedAttachments = await Promise.all(
    params.attachments.map(async (att) => ({
      id: att.id,
      name: att.name,
      type: att.type,
      size: att.size,
      dataUrl: await resolveAttachmentDataUrlForUpload(att),
      extractedText: att.extractedText,
    }))
  );

  let res: Response;
  try {
    res = await fetchWithTimeout(
      `${baseUrl}/api/chat`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          message: params.message,
          history: params.history,
          attachments: serializedAttachments,
          agentMessages: params.agentMessages,
          enableTools: params.enableTools,
          webSearchEnabled: params.webSearchEnabled !== false,
          model: params.model,
          visionModel: params.visionModel,
          tokenBudget: params.tokenBudget,
          clientTime: getClientTimeContext(),
        }),
      },
      95_000
    );
  } catch (err) {
    const isAbort = err instanceof Error && err.name === "AbortError";
    throw new Error(
      isAbort
        ? "Request timed out. Try a shorter prompt or smaller file."
        : `Cannot connect to Friday backend (${baseUrl}). Ensure backend is running or check Settings.`
    );
  }

  let data: {
    response?: string;
    reasoning?: string;
    toolCalls?: ToolCallPayload[];
    toolBadges?: ToolBadgeItem[];
    error?: string;
    modelUsed?: string;
    notices?: string[];
    extractedTexts?: Record<string, string>;
  } = {};

  try {
    data = await res.json();
  } catch {
    throw new Error(`Invalid response from backend (HTTP ${res.status}).`);
  }

  if (!res.ok) {
    throw new Error(data.error || `Request failed with status ${res.status}.`);
  }

  return {
    response: data.response || "",
    reasoning: data.reasoning,
    toolCalls: data.toolCalls,
    toolBadges: data.toolBadges,
    modelUsed: data.modelUsed,
    notices: data.notices,
    extractedTexts: data.extractedTexts,
  };
}

export interface StreamChatCallbacks {
  onMeta?: (meta: {
    notices?: string[];
    extractedTexts?: Record<string, string>;
  }) => void;
  onNotice?: (notice: string) => void;
  onReasoningDelta?: (delta: string) => void;
  onContentDelta: (delta: string) => void;
  onToolStatus?: (label: string) => void;
  onToolBadge?: (badge: ToolBadgeItem) => void;
  onToolCalls?: (payload: {
    assistantContent: string;
    toolCalls: ToolCallPayload[];
    modelUsed?: string;
  }) => void;
  onDone?: (info: { modelUsed?: string; durationMs?: number }) => void;
}

export async function streamChatMessage(
  params: SendChatParams,
  callbacks: StreamChatCallbacks,
  signal?: AbortSignal
): Promise<void> {
  const baseUrl = resolveBackendBaseUrl(params.backendUrl);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  };
  if (params.apiKey.trim()) {
    headers["X-Groq-Api-Key"] = params.apiKey.trim();
  }
  if (params.tavilyApiKey?.trim()) {
    headers["X-Tavily-Api-Key"] = params.tavilyApiKey.trim();
  }

  const serializedAttachments = await Promise.all(
    params.attachments.map(async (att) => ({
      id: att.id,
      name: att.name,
      type: att.type,
      size: att.size,
      dataUrl: await resolveAttachmentDataUrlForUpload(att),
      extractedText: att.extractedText,
    }))
  );

  const bodyPayload = JSON.stringify({
    message: params.message,
    history: params.history,
    attachments: serializedAttachments,
    agentMessages: params.agentMessages,
    enableTools: params.enableTools,
    webSearchEnabled: params.webSearchEnabled !== false,
    model: params.model,
    visionModel: params.visionModel,
    tokenBudget: params.tokenBudget,
    clientTime: getClientTimeContext(),
  });

  let res: Awaited<ReturnType<typeof expoFetch>>;
  try {
    res = await expoFetch(`${baseUrl}/api/chat/stream`, {
      method: "POST",
      headers,
      body: bodyPayload,
      signal,
    });
  } catch {
    if (signal?.aborted) return;
    throw new Error(
      `Cannot connect to Friday backend (${baseUrl}). Ensure backend is running ("npm run dev") or check Settings.`
    );
  }

  if (res.status === 404) {
    const started = Date.now();
    const fallback = await sendChatMessage(params);
    callbacks.onMeta?.({
      notices: fallback.notices,
      extractedTexts: fallback.extractedTexts,
    });
    if (fallback.reasoning) callbacks.onReasoningDelta?.(fallback.reasoning);
    if (fallback.toolBadges?.length) {
      for (const b of fallback.toolBadges) {
        callbacks.onToolBadge?.(b);
      }
    }
    if (fallback.toolCalls?.length) {
      callbacks.onToolCalls?.({
        assistantContent: fallback.response,
        toolCalls: fallback.toolCalls,
        modelUsed: fallback.modelUsed,
      });
      return;
    }
    callbacks.onContentDelta(fallback.response);
    callbacks.onDone?.({
      modelUsed: fallback.modelUsed,
      durationMs: Date.now() - started,
    });
    return;
  }

  if (!res.ok) {
    let errMsg = `Request failed (HTTP ${res.status}).`;
    try {
      const errData = await res.json();
      if (errData?.error) errMsg = errData.error;
    } catch {
      // Ignore JSON parse error
    }
    throw new Error(errMsg);
  }

  const processSseLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line || !line.startsWith("data:")) return;
    const rawJson = line.slice(5).trim();
    if (!rawJson) return;

    let evt: {
      type?: string;
      delta?: string;
      label?: string;
      badge?: ToolBadgeItem;
      notice?: string;
      notices?: string[];
      extractedTexts?: Record<string, string>;
      assistantContent?: string;
      toolCalls?: ToolCallPayload[];
      modelUsed?: string;
      durationMs?: number;
      error?: string;
    };
    try {
      evt = JSON.parse(rawJson);
    } catch {
      return;
    }

    switch (evt.type) {
      case "meta":
        callbacks.onMeta?.({
          notices: evt.notices,
          extractedTexts: evt.extractedTexts,
        });
        break;
      case "notice":
        if (evt.notice) callbacks.onNotice?.(evt.notice);
        break;
      case "tool_status":
        callbacks.onToolStatus?.(typeof evt.label === "string" ? evt.label : "");
        break;
      case "tool_badge":
        if (evt.badge && evt.badge.label) {
          callbacks.onToolBadge?.(evt.badge);
        }
        break;
      case "reasoning":
        if (evt.delta) callbacks.onReasoningDelta?.(evt.delta);
        break;
      case "content":
        if (evt.delta) callbacks.onContentDelta(evt.delta);
        break;
      case "tool_calls":
        if (Array.isArray(evt.toolCalls) && evt.toolCalls.length > 0) {
          callbacks.onToolCalls?.({
            assistantContent: evt.assistantContent || "",
            toolCalls: evt.toolCalls,
            modelUsed: evt.modelUsed,
          });
        }
        break;
      case "done":
        callbacks.onDone?.({
          modelUsed: evt.modelUsed,
          durationMs: evt.durationMs,
        });
        break;
      case "error":
        throw new Error(evt.error || "Streaming error occurred.");
    }
  };

  if (!res.body || typeof res.body.getReader !== "function") {
    const fullText = await res.text();
    for (const line of fullText.split(/\r?\n/)) {
      processSseLine(line);
    }
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";

      for (const line of lines) {
        processSseLine(line);
      }
    }
    if (buffer.trim()) {
      processSseLine(buffer);
    }
  } catch (err) {
    if (signal?.aborted) return;
    throw err;
  } finally {
    reader.releaseLock();
  }
}
