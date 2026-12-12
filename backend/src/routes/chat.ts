import { Router, type Request } from "express";
import { LIMITS } from "../config.js";
import {
  generateGroqReply,
  GroqApiError,
  resolveGroqApiKey,
  streamGroqReply,
} from "../services/groq.js";
import { analyzePdfBuffer } from "../services/pdf.js";
import {
  SERVER_SIDE_TOOL_NAMES,
  shouldChainVisionToTools,
} from "../services/toolsSchema.js";
import {
  executeWebSearch,
  formatWebSearchBadgeLabel,
  formatWebSearchForLlm,
  resolveTavilyApiKey,
  type SearchTimeRange,
  type SearchTopic,
} from "../services/webSearch.js";
import type {
  AgentLoopMessage,
  ChatRequestBody,
  ClientTimeContext,
  ConversationTurn,
  IncomingAttachment,
  ServerToolBadge,
  TokenBudgetConfig,
  ToolCallItem,
} from "../types.js";

export const chatRouter = Router();

const MAX_SERVER_WEB_SEARCH_ROUNDS = 2;

const DATA_URL_REGEX =
  /^data:(image\/(png|jpeg|jpg|webp|gif)|application\/pdf);base64,([A-Za-z0-9+/=\s]+)$/i;

class RequestValidationError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

interface ValidatedInput {
  apiKey: string;
  tavilyApiKey: string;
  message: string;
  history: ConversationTurn[];
  rawAttachments: IncomingAttachment[];
  agentMessages: AgentLoopMessage[];
  enableTools: boolean;
  webSearchEnabled: boolean;
  requestedModel?: string;
  requestedVisionModel?: string;
  tokenBudget?: TokenBudgetConfig;
  clientTime?: ClientTimeContext;
}

function sanitizeAgentMessages(
  raw: unknown,
  maxToolChars = 3200
): AgentLoopMessage[] {
  if (!Array.isArray(raw)) return [];
  const cleaned: AgentLoopMessage[] = [];

  for (const item of raw.slice(-LIMITS.maxAgentMessages)) {
    if (!item || typeof item !== "object") continue;
    const msg = item as Record<string, unknown>;

    if (msg.role === "assistant" && Array.isArray(msg.tool_calls)) {
      const validCalls = msg.tool_calls
        .filter((tc): tc is Record<string, unknown> => Boolean(tc && typeof tc === "object"))
        .map((tc, idx) => {
          const fn = (tc.function || {}) as Record<string, unknown>;
          return {
            id: typeof tc.id === "string" ? tc.id : `call_${idx}`,
            type: "function" as const,
            function: {
              name: typeof fn.name === "string" ? fn.name : "",
              arguments: typeof fn.arguments === "string" ? fn.arguments : "{}",
            },
          };
        })
        .filter((tc) => Boolean(tc.function.name));

      if (validCalls.length > 0) {
        cleaned.push({
          role: "assistant",
          content: typeof msg.content === "string" && msg.content.trim() ? msg.content : null,
          tool_calls: validCalls,
        });
      }
    } else if (msg.role === "tool" && typeof msg.tool_call_id === "string") {
      cleaned.push({
        role: "tool",
        tool_call_id: msg.tool_call_id,
        content:
          typeof msg.content === "string"
            ? msg.content.slice(0, maxToolChars)
            : "{}",
      });
    }
  }

  return cleaned;
}

function sanitizeClientTime(raw: unknown): ClientTimeContext | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const iso =
    typeof obj.iso === "string" && !Number.isNaN(Date.parse(obj.iso))
      ? obj.iso.trim()
      : undefined;
  const timeZone =
    typeof obj.timeZone === "string" && obj.timeZone.trim().length <= 80
      ? obj.timeZone.trim()
      : undefined;
  const utcOffsetMinutes =
    typeof obj.utcOffsetMinutes === "number" &&
    Number.isFinite(obj.utcOffsetMinutes)
      ? Math.max(-720, Math.min(840, Math.round(obj.utcOffsetMinutes)))
      : undefined;

  if (!iso && !timeZone && utcOffsetMinutes === undefined) return undefined;
  return { iso, timeZone, utcOffsetMinutes };
}

function sanitizeTokenBudget(raw: unknown): TokenBudgetConfig | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const mode = obj.mode === "custom" ? "custom" : "balanced";
  return {
    mode,
    maxInputTokens:
      typeof obj.maxInputTokens === "number" && !Number.isNaN(obj.maxInputTokens)
        ? Math.max(800, Math.min(24000, Math.round(obj.maxInputTokens)))
        : undefined,
    maxOutputTokens:
      typeof obj.maxOutputTokens === "number" && !Number.isNaN(obj.maxOutputTokens)
        ? Math.max(200, Math.min(8192, Math.round(obj.maxOutputTokens)))
        : undefined,
    maxHistoryTurns:
      typeof obj.maxHistoryTurns === "number" && !Number.isNaN(obj.maxHistoryTurns)
        ? Math.max(1, Math.min(20, Math.round(obj.maxHistoryTurns)))
        : undefined,
    toolPageSize:
      typeof obj.toolPageSize === "number" && !Number.isNaN(obj.toolPageSize)
        ? Math.max(3, Math.min(30, Math.round(obj.toolPageSize)))
        : undefined,
  };
}

function validateChatInput(req: Request): ValidatedInput {
  const apiKey = resolveGroqApiKey(req);
  const tavilyApiKey = resolveTavilyApiKey(req);
  const body = (req.body || {}) as ChatRequestBody;

  const message = typeof body.message === "string" ? body.message.trim() : "";
  const rawAttachments: IncomingAttachment[] = Array.isArray(body.attachments)
    ? body.attachments
    : [];
  const tokenBudget = sanitizeTokenBudget(body.tokenBudget);
  const maxToolChars =
    tokenBudget?.mode === "custom" && tokenBudget.maxInputTokens
      ? Math.min(10000, Math.max(2000, tokenBudget.maxInputTokens * 2))
      : 3200;
  const agentMessages = sanitizeAgentMessages(body.agentMessages, maxToolChars);
  const enableTools = body.enableTools !== false;
  const webSearchEnabled = body.webSearchEnabled !== false;

  const historyLimit =
    tokenBudget?.mode === "custom" && tokenBudget.maxHistoryTurns
      ? tokenBudget.maxHistoryTurns
      : 6;

  const history: ConversationTurn[] = Array.isArray(body.history)
    ? body.history
        .slice(-historyLimit)
        .filter(
          (turn): turn is ConversationTurn =>
            Boolean(turn) &&
            (turn.role === "user" || turn.role === "assistant") &&
            typeof turn.content === "string"
        )
        .map((turn) => ({
          role: turn.role,
          content: turn.content.slice(0, LIMITS.maxTurnChars),
        }))
    : [];

  if (message.length > LIMITS.maxMessageChars) {
    throw new RequestValidationError(
      `Message must be under ${LIMITS.maxMessageChars.toLocaleString()} characters.`,
      400
    );
  }

  if (rawAttachments.length > LIMITS.maxAttachments) {
    throw new RequestValidationError(
      `At most ${LIMITS.maxAttachments} attachments can be sent per message.`,
      400
    );
  }

  if (!message && rawAttachments.length === 0 && agentMessages.length === 0) {
    throw new RequestValidationError(
      "Please enter a message or attach an image/PDF.",
      400
    );
  }

  return {
    apiKey,
    tavilyApiKey,
    message,
    history,
    rawAttachments,
    agentMessages,
    enableTools,
    webSearchEnabled,
    requestedModel: body.model,
    requestedVisionModel: body.visionModel,
    tokenBudget,
    clientTime: sanitizeClientTime(body.clientTime),
  };
}

async function runServerWebSearchBatch(params: {
  toolCalls: ToolCallItem[];
  tavilyApiKey: string;
  seenQueries: Set<string>;
  signal?: AbortSignal;
}): Promise<{
  toolOutputs: Array<{ toolCallId: string; content: string }>;
  badges: ServerToolBadge[];
  notices: string[];
}> {
  const { toolCalls, tavilyApiKey, seenQueries, signal } = params;
  const toolOutputs: Array<{ toolCallId: string; content: string }> = [];
  const badges: ServerToolBadge[] = [];
  const noticesSet = new Set<string>();

  for (const tc of toolCalls) {
    const args = tc.arguments || {};
    const query = typeof args.query === "string" ? args.query.trim() : "";
    const normQuery = query.toLowerCase();

    if (!query) {
      toolOutputs.push({
        toolCallId: tc.id,
        content: JSON.stringify({
          error: "Empty query passed to web_search.",
        }),
      });
      continue;
    }

    if (seenQueries.has(normQuery)) {
      toolOutputs.push({
        toolCallId: tc.id,
        content: JSON.stringify({
          status: "already_searched",
          instruction:
            "This exact query was already searched above in this turn. Answer directly from the existing search results without calling web_search again.",
        }),
      });
      continue;
    }

    seenQueries.add(normQuery);

    const topic: SearchTopic =
      args.topic === "news" || args.topic === "finance" ? args.topic : "general";
    const timeRange: SearchTimeRange | undefined =
      args.timeRange === "day" ||
      args.timeRange === "week" ||
      args.timeRange === "month" ||
      args.timeRange === "year"
        ? args.timeRange
        : undefined;

    const searchRes = await executeWebSearch({
      query,
      topic,
      timeRange,
      maxResults: 5,
      tavilyApiKey,
      signal,
    });

    if (searchRes.fallbackNotice) {
      noticesSet.add(searchRes.fallbackNotice);
    }

    badges.push({
      id: `web_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      kind: "web",
      label: formatWebSearchBadgeLabel(searchRes),
      url: searchRes.results[0]?.url,
    });

    toolOutputs.push({
      toolCallId: tc.id,
      content: formatWebSearchForLlm(searchRes),
    });
  }

  return {
    toolOutputs,
    badges,
    notices: Array.from(noticesSet),
  };
}

async function processIncomingAttachments(
  rawAttachments: IncomingAttachment[],
  message: string,
  reuseCachedImageAnalysis = false
): Promise<{
  imageDataUrls: string[];
  imageAttachmentIds: string[];
  contextSections: string[];
  notices: string[];
  extractedTexts: Record<string, string>;
}> {
  const imageDataUrls: string[] = [];
  const imageAttachmentIds: string[] = [];
  const contextSections: string[] = [];
  const notices: string[] = [];
  const extractedTexts: Record<string, string> = {};

  for (const att of rawAttachments) {
    const name = typeof att?.name === "string" ? att.name : "attachment";
    const type = typeof att?.type === "string" ? att.type.toLowerCase() : "";
    const dataUrl = (att?.dataUrl || att?.data_url || "").trim();

    if (
      reuseCachedImageAnalysis &&
      type.startsWith("image/") &&
      att?.extractedText?.trim()
    ) {
      contextSections.push(
        `Image ${name} (Vision Analysis):\n${att.extractedText.slice(0, LIMITS.maxPdfTotalChars)}`
      );
      continue;
    }

    if (!dataUrl && att?.extractedText) {
      contextSections.push(
        `PDF ${name} (Cached Excerpt):\n${att.extractedText.slice(0, LIMITS.maxPdfTotalChars)}`
      );
      continue;
    }

    const match = DATA_URL_REGEX.exec(dataUrl);
    if (!match) {
      throw new RequestValidationError(
        `Unsupported or invalid attachment "${name}". Attach PNG, JPG, WEBP, GIF, or PDF.`,
        400
      );
    }

    const mimeType = match[1].toLowerCase();
    const base64Payload = match[3].replace(/\s+/g, "");
    const rawBuffer = Buffer.from(base64Payload, "base64");

    if (rawBuffer.byteLength > LIMITS.maxSingleFileBytes) {
      throw new RequestValidationError(
        `"${name}" exceeds the 20 MB per-file limit.`,
        413
      );
    }

    if (mimeType.startsWith("image/") || type.startsWith("image/")) {
      if (reuseCachedImageAnalysis && att?.extractedText?.trim()) {
        contextSections.push(
          `Image ${name} (Vision Analysis):\n${att.extractedText.slice(0, LIMITS.maxPdfTotalChars)}`
        );
      } else if (imageDataUrls.length < LIMITS.maxGroqVisionImages) {
        const normalizedMime = mimeType === "image/jpg" ? "image/jpeg" : mimeType;
        imageDataUrls.push(`data:${normalizedMime};base64,${base64Payload}`);
        if (att.id) imageAttachmentIds.push(att.id);
        contextSections.push(`Image attached: ${name}`);
      } else {
        notices.push(
          `Skipped "${name}": Groq vision supports up to ${LIMITS.maxGroqVisionImages} images per request.`
        );
      }
    } else if (mimeType === "application/pdf" || type === "application/pdf") {
      const pdfResult = await analyzePdfBuffer(
        name,
        new Uint8Array(rawBuffer),
        message,
        att.extractedText
      );
      contextSections.push(pdfResult.contextSection);
      notices.push(...pdfResult.notices);
      if (att.id && pdfResult.fullExtractedText) {
        extractedTexts[att.id] = pdfResult.fullExtractedText;
      }
    }
  }

  return {
    imageDataUrls,
    imageAttachmentIds,
    contextSections,
    notices,
    extractedTexts,
  };
}

const VISION_EXTRACT_SYSTEM_HINT =
  "VISION EXTRACTION PASS: Extract all visible text, numbers, names, phone numbers, email addresses, UPI IDs (@), amounts/totals, dates/times, locations, merchant/bill titles, and key visual details from the image(s) accurately in concise structured bullets so tools can act on them next.";

async function runVisionExtractionPass(params: {
  input: ValidatedInput;
  files: Awaited<ReturnType<typeof processIncomingAttachments>>;
}): Promise<{ notices: string[]; extractedTexts: Record<string, string> }> {
  const { input, files } = params;
  const visionExtract = await generateGroqReply({
    apiKey: input.apiKey,
    userMessage:
      input.message ||
      "Extract all details, numbers, names, amounts, dates, and UPI IDs from the attached image(s).",
    history: [],
    imageDataUrls: files.imageDataUrls,
    contextSections: [...files.contextSections, VISION_EXTRACT_SYSTEM_HINT],
    enableTools: false,
    webSearchEnabled: false,
    requestedModel: input.requestedVisionModel || input.requestedModel,
    requestedVisionModel: input.requestedVisionModel,
    tokenBudget: input.tokenBudget,
    clientTime: input.clientTime,
  });

  const summary = visionExtract.response.trim();
  const newExtracted: Record<string, string> = {};
  if (summary) {
    files.contextSections.push(`[Vision Analysis of Attached Image(s)]:\n${summary}`);
    for (const attId of files.imageAttachmentIds) {
      files.extractedTexts[attId] = summary;
      newExtracted[attId] = summary;
    }
  }
  // Clear raw images so the tool-enabled text model runs next
  files.imageDataUrls = [];

  return {
    notices: visionExtract.notices,
    extractedTexts: newExtracted,
  };
}

// Non-streaming JSON endpoint
chatRouter.post("/chat", async (req, res) => {
  try {
    const input = validateChatInput(req);
    const hasActiveToolLoop = input.agentMessages.length > 0;
    const files = await processIncomingAttachments(
      input.rawAttachments,
      input.message,
      hasActiveToolLoop
    );

    const workingAgentMessages: AgentLoopMessage[] = [...input.agentMessages];
    const seenQueries = new Set<string>();
    const allNotices: string[] = [...files.notices];
    const collectedBadges: ServerToolBadge[] = [];

    if (
      files.imageDataUrls.length > 0 &&
      input.enableTools &&
      shouldChainVisionToTools({
        userMessage: input.message,
        history: input.history,
        agentMessages: workingAgentMessages,
        webSearchEnabled: input.webSearchEnabled,
      })
    ) {
      const visionPass = await runVisionExtractionPass({ input, files });
      allNotices.push(...visionPass.notices);
    }

    let finalResponse = "";
    let finalReasoning: string | undefined;
    let clientToolCalls: ToolCallItem[] | undefined;
    let finalModelUsed = "";

    for (let round = 0; round <= MAX_SERVER_WEB_SEARCH_ROUNDS; round++) {
      const allowMoreTools =
        input.enableTools && round < MAX_SERVER_WEB_SEARCH_ROUNDS;

      const reply = await generateGroqReply({
        apiKey: input.apiKey,
        userMessage: input.message,
        history: input.history,
        imageDataUrls: files.imageDataUrls,
        contextSections: files.contextSections,
        agentMessages: workingAgentMessages,
        enableTools: allowMoreTools,
        webSearchEnabled:
          input.webSearchEnabled && round < MAX_SERVER_WEB_SEARCH_ROUNDS,
        requestedModel: input.requestedModel,
        requestedVisionModel: input.requestedVisionModel,
        tokenBudget: input.tokenBudget,
        clientTime: input.clientTime,
      });

      allNotices.push(...reply.notices);
      finalModelUsed = reply.modelUsed;
      if (reply.reasoning) {
        finalReasoning = finalReasoning
          ? `${finalReasoning}\n\n${reply.reasoning}`
          : reply.reasoning;
      }

      const calls = reply.toolCalls || [];
      if (calls.length === 0) {
        finalResponse = finalResponse
          ? `${finalResponse}\n\n${reply.response}`.trim()
          : reply.response;
        break;
      }

      const allServerSide = calls.every((tc) =>
        SERVER_SIDE_TOOL_NAMES.has(tc.name)
      );
      if (!allServerSide) {
        finalResponse = reply.response;
        clientToolCalls = calls;
        break;
      }

      if (reply.response.trim()) {
        finalResponse = finalResponse
          ? `${finalResponse}\n\n${reply.response.trim()}`
          : reply.response.trim();
      }

      const batch = await runServerWebSearchBatch({
        toolCalls: calls,
        tavilyApiKey: input.tavilyApiKey,
        seenQueries,
      });

      allNotices.push(...batch.notices);
      collectedBadges.push(...batch.badges);

      workingAgentMessages.push({
        role: "assistant",
        content: reply.response.trim() || null,
        tool_calls: calls.map((tc) => ({
          id: tc.id,
          type: "function" as const,
          function: {
            name: tc.name,
            arguments: tc.rawArguments || JSON.stringify(tc.arguments || {}),
          },
        })),
      });

      for (const out of batch.toolOutputs) {
        workingAgentMessages.push({
          role: "tool",
          tool_call_id: out.toolCallId,
          content: out.content,
        });
      }
    }

    res.json({
      response: finalResponse,
      reasoning: finalReasoning,
      toolCalls: clientToolCalls,
      toolBadges: collectedBadges.length > 0 ? collectedBadges : undefined,
      modelUsed: finalModelUsed,
      notices: Array.from(new Set(allNotices)),
      extractedTexts: files.extractedTexts,
      protocol: 4,
    });
  } catch (err) {
    if (err instanceof RequestValidationError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err instanceof GroqApiError) {
      res.status(err.status).json({ error: err.message, code: err.code });
      return;
    }
    const msg = err instanceof Error ? err.message : "Internal server error.";
    res.status(500).json({ error: msg });
  }
});

// Real-time Server-Sent Events (SSE) Streaming + Agentic Tool Calling endpoint
chatRouter.post("/chat/stream", async (req, res) => {
  let input: ValidatedInput;
  try {
    input = validateChatInput(req);
  } catch (err) {
    if (err instanceof RequestValidationError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err instanceof GroqApiError) {
      res.status(err.status).json({ error: err.message, code: err.code });
      return;
    }
    res.status(400).json({ error: "Invalid chat request." });
    return;
  }

  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  const abortController = new AbortController();
  let clientClosed = false;

  res.on("close", () => {
    if (!res.writableEnded) {
      clientClosed = true;
      abortController.abort();
    }
  });

  const sendEvent = (payload: Record<string, unknown>) => {
    if (clientClosed || res.writableEnded) return;
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  const startedAt = Date.now();

  try {
    const isFirstAgentStep = input.agentMessages.length === 0;
    if (isFirstAgentStep && input.rawAttachments.length > 0) {
      sendEvent({ type: "status", stage: "processing_attachments" });
    }

    const files = await processIncomingAttachments(
      input.rawAttachments,
      input.message,
      !isFirstAgentStep
    );

    if (isFirstAgentStep) {
      sendEvent({
        type: "meta",
        notices: files.notices,
        extractedTexts: files.extractedTexts,
      });
    }

    const workingAgentMessages: AgentLoopMessage[] = [...input.agentMessages];
    const seenQueries = new Set<string>();
    const emittedNotices = new Set<string>(files.notices);

    if (
      files.imageDataUrls.length > 0 &&
      input.enableTools &&
      shouldChainVisionToTools({
        userMessage: input.message,
        history: input.history,
        agentMessages: workingAgentMessages,
        webSearchEnabled: input.webSearchEnabled,
      })
    ) {
      sendEvent({ type: "tool_status", label: "Analyzing image for actions…" });
      const visionPass = await runVisionExtractionPass({ input, files });
      for (const notice of visionPass.notices) {
        if (!emittedNotices.has(notice)) {
          emittedNotices.add(notice);
          sendEvent({ type: "notice", notice });
        }
      }
      if (Object.keys(visionPass.extractedTexts).length > 0) {
        sendEvent({
          type: "meta",
          notices: [],
          extractedTexts: visionPass.extractedTexts,
        });
      }
      sendEvent({ type: "tool_status", label: "" });
    }

    for (let round = 0; round <= MAX_SERVER_WEB_SEARCH_ROUNDS; round++) {
      if (abortController.signal.aborted) break;

      const allowMoreTools =
        input.enableTools && round < MAX_SERVER_WEB_SEARCH_ROUNDS;

      const result = await streamGroqReply(
        {
          apiKey: input.apiKey,
          userMessage: input.message,
          history: input.history,
          imageDataUrls: files.imageDataUrls,
          contextSections: files.contextSections,
          agentMessages: workingAgentMessages,
          enableTools: allowMoreTools,
          webSearchEnabled:
            input.webSearchEnabled && round < MAX_SERVER_WEB_SEARCH_ROUNDS,
          requestedModel: input.requestedModel,
          requestedVisionModel: input.requestedVisionModel,
          tokenBudget: input.tokenBudget,
          clientTime: input.clientTime,
        },
        {
          onNotice: (notice) => {
            if (!emittedNotices.has(notice)) {
              emittedNotices.add(notice);
              sendEvent({ type: "notice", notice });
            }
          },
          onReasoningDelta: (delta) => sendEvent({ type: "reasoning", delta }),
          onContentDelta: (delta) => sendEvent({ type: "content", delta }),
        },
        abortController.signal
      );

      if (result.toolCalls.length === 0) {
        sendEvent({
          type: "done",
          modelUsed: result.modelUsed,
          durationMs: Date.now() - startedAt,
        });
        break;
      }

      const allServerSide = result.toolCalls.every((tc) =>
        SERVER_SIDE_TOOL_NAMES.has(tc.name)
      );
      if (!allServerSide) {
        sendEvent({
          type: "tool_calls",
          assistantContent: result.assistantContent,
          toolCalls: result.toolCalls,
          modelUsed: result.modelUsed,
        });
        break;
      }

      const firstQuery =
        typeof result.toolCalls[0]?.arguments?.query === "string"
          ? result.toolCalls[0].arguments.query.trim()
          : "";
      const statusLabel = firstQuery
        ? `Searching web: "${firstQuery.slice(0, 40)}${firstQuery.length > 40 ? "…" : ""}"`
        : "Searching the web…";

      sendEvent({ type: "tool_status", label: statusLabel });

      if (result.assistantContent.trim()) {
        sendEvent({ type: "content", delta: "\n\n" });
      }

      const batch = await runServerWebSearchBatch({
        toolCalls: result.toolCalls,
        tavilyApiKey: input.tavilyApiKey,
        seenQueries,
        signal: abortController.signal,
      });

      for (const notice of batch.notices) {
        if (!emittedNotices.has(notice)) {
          emittedNotices.add(notice);
          sendEvent({ type: "notice", notice });
        }
      }

      for (const badge of batch.badges) {
        sendEvent({ type: "tool_badge", badge });
      }

      sendEvent({ type: "tool_status", label: "" });

      workingAgentMessages.push({
        role: "assistant",
        content: result.assistantContent.trim() || null,
        tool_calls: result.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function" as const,
          function: {
            name: tc.name,
            arguments: tc.rawArguments || JSON.stringify(tc.arguments || {}),
          },
        })),
      });

      for (const out of batch.toolOutputs) {
        workingAgentMessages.push({
          role: "tool",
          tool_call_id: out.toolCallId,
          content: out.content,
        });
      }
    }
  } catch (err) {
    if (!clientClosed) {
      if (err instanceof RequestValidationError) {
        sendEvent({ type: "error", error: err.message, code: "VALIDATION_ERROR" });
      } else if (err instanceof GroqApiError) {
        sendEvent({ type: "error", error: err.message, code: err.code });
      } else {
        sendEvent({
          type: "error",
          error: err instanceof Error ? err.message : "Streaming failed.",
          code: "STREAM_ERROR",
        });
      }
    }
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
});
