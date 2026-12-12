import AsyncStorage from "@react-native-async-storage/async-storage";
import { Directory, File, Paths } from "expo-file-system";
import * as SQLite from "expo-sqlite";
import { Platform } from "react-native";
import type {
  Attachment,
  ChatMessage,
  Conversation,
  PendingDeviceAction,
  ToolBadgeItem,
} from "../types";

const CHATS_DB_NAME = "friday_chats.db";
const LEGACY_CONVERSATIONS_KEY = "friday:mobile:conversations:v1";
const ACTIVE_ID_KEY = "friday:mobile:active:v1";
const ATTACHMENTS_DIR_NAME = "friday_attachments";

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;
let saveQueue: Promise<void> = Promise.resolve();

interface RawConversationRow {
  id: string;
  title: string;
  created_at: number;
  updated_at: number;
}

interface RawMessageRow {
  id: string;
  conversation_id: string;
  sort_index: number;
  role: string;
  content: string;
  created_at: number;
  model_used: string | null;
  reasoning: string | null;
  notices_json: string | null;
  duration_ms: number | null;
  stopped: number | null;
  attachments_json: string | null;
  pending_actions_json: string | null;
  tool_badges_json: string | null;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function getChatsDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await SQLite.openDatabaseAsync(CHATS_DB_NAME);
      await db.execAsync(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS conversations (
          id TEXT PRIMARY KEY NOT NULL,
          title TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY NOT NULL,
          conversation_id TEXT NOT NULL,
          sort_index INTEGER NOT NULL,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          model_used TEXT,
          reasoning TEXT,
          notices_json TEXT,
          duration_ms INTEGER,
          stopped INTEGER DEFAULT 0,
          attachments_json TEXT,
          pending_actions_json TEXT,
          tool_badges_json TEXT,
          FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_messages_conv_sort
          ON messages(conversation_id, sort_index);
      `);
      return db;
    })();
  }
  return dbPromise;
}

function getAttachmentsDir(): Directory {
  const dir = new Directory(Paths.document, ATTACHMENTS_DIR_NAME);
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  return dir;
}

function extensionForMime(mimeType: string, name: string): string {
  const lowerMime = mimeType.toLowerCase();
  if (lowerMime.includes("png")) return "png";
  if (lowerMime.includes("webp")) return "webp";
  if (lowerMime.includes("gif")) return "gif";
  if (lowerMime.includes("pdf")) return "pdf";
  if (lowerMime.includes("jpeg") || lowerMime.includes("jpg")) return "jpg";
  const nameExt = name.split(".").pop()?.toLowerCase();
  if (nameExt && /^[a-z0-9]{2,5}$/.test(nameExt)) return nameExt;
  return "bin";
}

function sanitizeFileSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "att";
}

/**
 * Persists attachment binary payload to app document storage and strips bulky
 * base64 `dataUrl` so SQLite only stores lightweight metadata + `file://` URI.
 */
async function persistAttachmentToDisk(att: Attachment): Promise<Attachment> {
  const trimmedExtracted = att.extractedText
    ? att.extractedText.slice(0, 16_000)
    : undefined;

  if (Platform.OS === "web") {
    return {
      ...att,
      dataUrl: att.dataUrl.length > 250_000 ? "" : att.dataUrl,
      extractedText: trimmedExtracted,
    };
  }

  try {
    const dir = getAttachmentsDir();
    if (att.uri && att.uri.startsWith(dir.uri)) {
      const existing = new File(att.uri);
      if (existing.exists) {
        return {
          ...att,
          uri: existing.uri,
          dataUrl: "",
          extractedText: trimmedExtracted,
        };
      }
    }

    const ext = extensionForMime(att.type, att.name);
    const safeId = sanitizeFileSegment(att.id);
    const targetFile = new File(dir, `${safeId}.${ext}`);

    if (!targetFile.exists) {
      const dataMatch = /^data:[^;]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(
        att.dataUrl || ""
      );
      if (dataMatch) {
        const cleanBase64 = dataMatch[1].replace(/\s+/g, "");
        targetFile.create({ intermediates: true, overwrite: true });
        await targetFile.write(cleanBase64, { encoding: "base64" });
      } else if (att.uri) {
        const source = new File(att.uri);
        if (source.exists) {
          await source.copy(targetFile);
        }
      }
    }

    if (targetFile.exists) {
      return {
        ...att,
        uri: targetFile.uri,
        dataUrl: "",
        extractedText: trimmedExtracted,
      };
    }
  } catch {
    // Fall through to safe stripped fallback if disk write fails
  }

  return {
    ...att,
    dataUrl: att.dataUrl.length > 100_000 ? "" : att.dataUrl,
    extractedText: trimmedExtracted,
  };
}

function cleanupOrphanedAttachmentFiles(referencedUris: Set<string>): void {
  if (Platform.OS === "web") return;
  try {
    const dir = getAttachmentsDir();
    if (!dir.exists) return;
    for (const entry of dir.list()) {
      if (entry instanceof File && !referencedUris.has(entry.uri)) {
        try {
          entry.delete();
        } catch {
          // Ignore single-file delete error
        }
      }
    }
  } catch {
    // Ignore directory scan error
  }
}

function normalizeLoadedConversations(raw: unknown): Conversation[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((c: Conversation) => ({
    ...c,
    messages: Array.isArray(c.messages)
      ? c.messages.map((m) => ({
          ...m,
          isStreaming: false,
          activeToolLabel: undefined,
        }))
      : [],
  }));
}

async function writeConversationsToSqlite(
  conversations: Conversation[]
): Promise<void> {
  const db = await getChatsDb();
  const referencedUris = new Set<string>();

  const prepared = await Promise.all(
    conversations.map(async (conv) => ({
      id: conv.id,
      title: conv.title,
      createdAt: conv.createdAt,
      updatedAt: conv.updatedAt,
      messages: await Promise.all(
        conv.messages.map(async (msg, idx) => {
          const persistedAtts = msg.attachments?.length
            ? await Promise.all(
                msg.attachments.map(async (att) => {
                  const saved = await persistAttachmentToDisk(att);
                  if (saved.uri) referencedUris.add(saved.uri);
                  return saved;
                })
              )
            : undefined;

          return {
            id: msg.id,
            sortIndex: idx,
            role: msg.role,
            content: msg.content,
            createdAt: msg.createdAt,
            modelUsed: msg.modelUsed ?? null,
            reasoning: msg.reasoning ?? null,
            noticesJson: msg.notices?.length
              ? JSON.stringify(msg.notices)
              : null,
            durationMs:
              typeof msg.durationMs === "number" ? msg.durationMs : null,
            stopped: msg.stopped ? 1 : 0,
            attachmentsJson: persistedAtts?.length
              ? JSON.stringify(persistedAtts)
              : null,
            pendingActionsJson: msg.pendingActions?.length
              ? JSON.stringify(msg.pendingActions)
              : null,
            toolBadgesJson: msg.toolBadges?.length
              ? JSON.stringify(msg.toolBadges)
              : null,
          };
        })
      ),
    }))
  );

  await db.withTransactionAsync(async () => {
    const existingRows = await db.getAllAsync<{ id: string }>(
      "SELECT id FROM conversations"
    );
    const nextIds = new Set(prepared.map((c) => c.id));
    for (const row of existingRows) {
      if (!nextIds.has(row.id)) {
        await db.runAsync("DELETE FROM conversations WHERE id = ?", [row.id]);
      }
    }

    for (const conv of prepared) {
      await db.runAsync(
        `INSERT INTO conversations (id, title, created_at, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           created_at = excluded.created_at,
           updated_at = excluded.updated_at`,
        [conv.id, conv.title, conv.createdAt, conv.updatedAt]
      );

      await db.runAsync("DELETE FROM messages WHERE conversation_id = ?", [
        conv.id,
      ]);

      for (const m of conv.messages) {
        await db.runAsync(
          `INSERT INTO messages (
            id, conversation_id, sort_index, role, content, created_at,
            model_used, reasoning, notices_json, duration_ms, stopped,
            attachments_json, pending_actions_json, tool_badges_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            m.id,
            conv.id,
            m.sortIndex,
            m.role,
            m.content,
            m.createdAt,
            m.modelUsed,
            m.reasoning,
            m.noticesJson,
            m.durationMs,
            m.stopped,
            m.attachmentsJson,
            m.pendingActionsJson,
            m.toolBadgesJson,
          ]
        );
      }
    }
  });

  cleanupOrphanedAttachmentFiles(referencedUris);
}

async function readConversationsFromSqlite(): Promise<Conversation[]> {
  const db = await getChatsDb();
  const [convRows, msgRows] = await Promise.all([
    db.getAllAsync<RawConversationRow>(
      "SELECT id, title, created_at, updated_at FROM conversations ORDER BY updated_at DESC"
    ),
    db.getAllAsync<RawMessageRow>(
      "SELECT * FROM messages ORDER BY conversation_id ASC, sort_index ASC"
    ),
  ]);

  const byConv = new Map<string, ChatMessage[]>();
  for (const r of msgRows) {
    const msg: ChatMessage = {
      id: r.id,
      role: r.role === "assistant" ? "assistant" : "user",
      content: r.content,
      createdAt: r.created_at,
      ...(r.model_used ? { modelUsed: r.model_used } : {}),
      ...(r.reasoning ? { reasoning: r.reasoning } : {}),
      ...(r.notices_json
        ? { notices: safeJsonParse<string[]>(r.notices_json, []) }
        : {}),
      ...(typeof r.duration_ms === "number" ? { durationMs: r.duration_ms } : {}),
      ...(r.stopped ? { stopped: true } : {}),
      ...(r.attachments_json
        ? {
            attachments: safeJsonParse<Attachment[]>(r.attachments_json, []),
          }
        : {}),
      ...(r.pending_actions_json
        ? {
            pendingActions: safeJsonParse<PendingDeviceAction[]>(
              r.pending_actions_json,
              []
            ),
          }
        : {}),
      ...(r.tool_badges_json
        ? {
            toolBadges: safeJsonParse<ToolBadgeItem[]>(r.tool_badges_json, []),
          }
        : {}),
      isStreaming: false,
    };
    const bucket = byConv.get(r.conversation_id) || [];
    bucket.push(msg);
    byConv.set(r.conversation_id, bucket);
  }

  return convRows.map((c) => ({
    id: c.id,
    title: c.title,
    createdAt: c.created_at,
    updatedAt: c.updated_at,
    messages: byConv.get(c.id) || [],
  }));
}

export async function loadSavedChatState(): Promise<{
  conversations: Conversation[];
  activeId: string | null;
}> {
  try {
    const activeId = await AsyncStorage.getItem(ACTIVE_ID_KEY);

    if (Platform.OS === "web") {
      const rawConversations = await AsyncStorage.getItem(
        LEGACY_CONVERSATIONS_KEY
      );
      const parsed = rawConversations ? JSON.parse(rawConversations) : [];
      const conversations = normalizeLoadedConversations(parsed);
      const validActive = conversations.some((c) => c.id === activeId)
        ? activeId
        : null;
      return { conversations, activeId: validActive };
    }

    let conversations = await readConversationsFromSqlite();

    // One-time migration from legacy AsyncStorage JSON blob into SQLite + FileSystem
    if (conversations.length === 0) {
      const legacyRaw = await AsyncStorage.getItem(LEGACY_CONVERSATIONS_KEY);
      if (legacyRaw) {
        const legacyParsed = safeJsonParse<unknown>(legacyRaw, []);
        const migrated = normalizeLoadedConversations(legacyParsed);
        if (migrated.length > 0) {
          await writeConversationsToSqlite(migrated);
          conversations = await readConversationsFromSqlite();
        }
        await AsyncStorage.removeItem(LEGACY_CONVERSATIONS_KEY);
      }
    }

    const validActive = conversations.some((c) => c.id === activeId)
      ? activeId
      : null;

    return { conversations, activeId: validActive };
  } catch {
    return { conversations: [], activeId: null };
  }
}

export function saveConversations(conversations: Conversation[]): Promise<void> {
  const sanitized = conversations.map((c) => ({
    ...c,
    messages: c.messages.map(
      ({ isStreaming: _s, activeToolLabel: _a, ...rest }) => rest
    ),
  }));

  if (Platform.OS === "web") {
    saveQueue = saveQueue.then(async () => {
      try {
        await AsyncStorage.setItem(
          LEGACY_CONVERSATIONS_KEY,
          JSON.stringify(sanitized)
        );
      } catch {
        try {
          const pruned = sanitized.map((c) => ({
            ...c,
            messages: c.messages.map((m) => ({
              ...m,
              attachments: m.attachments?.map((a) => ({
                ...a,
                dataUrl: a.dataUrl.length > 250_000 ? "" : a.dataUrl,
              })),
            })),
          }));
          await AsyncStorage.setItem(
            LEGACY_CONVERSATIONS_KEY,
            JSON.stringify(pruned)
          );
        } catch {
          // Ignore web storage error
        }
      }
    });
    return saveQueue;
  }

  saveQueue = saveQueue
    .then(() => writeConversationsToSqlite(sanitized))
    .catch(() => {
      // Prevent queue poisoning if a single save fails
    });
  return saveQueue;
}

export async function saveActiveConversationId(
  id: string | null
): Promise<void> {
  try {
    if (id) {
      await AsyncStorage.setItem(ACTIVE_ID_KEY, id);
    } else {
      await AsyncStorage.removeItem(ACTIVE_ID_KEY);
    }
  } catch {
    // Ignore storage error
  }
}
