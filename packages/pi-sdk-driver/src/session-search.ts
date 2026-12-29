import { DatabaseSync } from "node:sqlite";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
} from "node:fs";
import { open as openAsync, stat as statAsync } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isMainThread, parentPort, workerData, Worker } from "node:worker_threads";
import type { ExtensionFactory, ToolDefinition } from "@earendil-works/pi-coding-agent";

/**
 * Read-only recall over pi's own session files. The JSONL transcripts stay the source of
 * truth; this index is a disposable projection that can be deleted and rebuilt at any time.
 * No model calls: a query returns stored messages, the same way the transcript shows them.
 */
const MAX_RESULTS = 5;
const WINDOW_RADIUS = 3;
const SYNC_THROTTLE_MS = 60_000;
/** Time budget per slice before an async reindex yields to the event loop. */
const SYNC_SLICE_MS = 4;
/** Read large session files in bounded chunks instead of one string. */
const SYNC_READ_CHUNK_BYTES = 1024 * 1024;
/** Insert FTS rows in small transactions so the index never holds a long write lock. */
const SYNC_INSERT_BATCH_ROWS = 200;
const SNIPPET_CHARS = 280;
/** Bump when stored rows must be rebuilt (for example when text indexing changes). */
const INDEX_SCHEMA_VERSION = 1;

export interface SessionSearchHit {
  readonly sessionId: string;
  readonly messageIndex: number;
  readonly role: string;
  readonly timestamp: string;
  readonly snippet: string;
}

export interface SessionSearchWindowEntry {
  readonly messageIndex: number;
  readonly role: string;
  readonly timestamp: string;
  readonly text: string;
}

type KnownFileRow = {
  readonly session_id?: unknown;
  readonly mtime_ms?: unknown;
  readonly size?: unknown;
  readonly indexed_bytes?: unknown;
};

interface IndexedMessageRow {
  readonly messageIndex: number;
  readonly role: string;
  readonly timestamp: string;
  readonly text: string;
}

type ParsedSessionLine =
  | { readonly kind: "session"; readonly id: string }
  | {
      readonly kind: "message";
      readonly role: string;
      readonly timestamp: string;
      readonly text: string;
    }
  | undefined;

interface WorkerSyncResponse {
  readonly id: number;
  readonly ok: boolean;
  readonly error?: string;
}

interface PendingWorkerRequest {
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

interface SessionSearchWorkerData {
  readonly __piguiSessionSearchWorker?: boolean;
  readonly agentDir?: string;
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content) {
    if (part && typeof part === "object" && (part as { type?: string }).type === "text") {
      const text = (part as { text?: unknown }).text;
      if (typeof text === "string") parts.push(text);
    }
  }
  return parts.join("\n");
}

function parseSessionLine(line: string): ParsedSessionLine {
  if (!line.trim()) return undefined;
  let entry: Record<string, unknown>;
  try {
    entry = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (entry.type === "session" && typeof entry.id === "string") {
    return { kind: "session", id: entry.id };
  }
  if (entry.type !== "message") return undefined;
  const message = entry.message as { role?: unknown; content?: unknown } | undefined;
  const role = message?.role;
  if (role !== "user" && role !== "assistant") return undefined;
  // Index the whole message so matches after the first 2000 characters are found.
  // Display snippets are bounded separately when results are returned.
  const text = messageText(message?.content);
  if (!text.trim()) return undefined;
  const timestamp = typeof entry.timestamp === "string" ? entry.timestamp : "";
  return { kind: "message", role, timestamp, text };
}

function sessionIdFromPath(path: string): string {
  return path.replace(/^.*[\\/]/, "").replace(/\.jsonl$/, "");
}

function insertMessageBatch(
  database: DatabaseSync,
  sessionId: string,
  rows: IndexedMessageRow[],
): void {
  if (rows.length === 0) return;
  const insert = database.prepare(
    "INSERT INTO messages (session_id, msg_index, role, ts, text) VALUES (?, ?, ?, ?, ?)",
  );
  database.exec("BEGIN");
  try {
    for (const row of rows) {
      insert.run(sessionId, row.messageIndex, row.role, row.timestamp, row.text);
    }
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function resetSessionRows(database: DatabaseSync, path: string, sessionId: string): void {
  database.exec("BEGIN");
  try {
    database.prepare("DELETE FROM messages WHERE session_id = ?").run(sessionId);
    database.prepare("DELETE FROM files WHERE path = ? OR session_id = ?").run(path, sessionId);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function writeFileRow(
  database: DatabaseSync,
  path: string,
  sessionId: string,
  mtimeMs: number,
  size: number,
  indexedBytes: number,
): void {
  database
    .prepare(
      "INSERT INTO files (path, session_id, mtime_ms, size, indexed_bytes) VALUES (?, ?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET session_id = excluded.session_id, mtime_ms = excluded.mtime_ms, size = excluded.size, indexed_bytes = excluded.indexed_bytes",
    )
    .run(path, sessionId, mtimeMs, size, indexedBytes);
}

function nextMessageIndex(database: DatabaseSync, sessionId: string): number {
  const row = database
    .prepare("SELECT MAX(msg_index) AS max_index FROM messages WHERE session_id = ?")
    .get(sessionId);
  const max = row?.max_index;
  return max === undefined || max === null ? 0 : Number(max) + 1;
}

function sanitizeQuery(query: string): string {
  const tokens = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}_-]+/u)
    .map((token) => token.trim())
    .filter((token) => token.length > 1);
  return [...new Set(tokens)].map((token) => `"${token.replaceAll('"', "")}"`).join(" OR ");
}

function yieldToEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

export class SessionSearchIndex {
  private readonly agentDir: string;
  private readonly databasePath: string;
  private readonly sessionsRoot: string;
  private database: DatabaseSync | undefined;
  private lastSyncMs = 0;
  private worker: Worker | undefined;
  private workerDisabled = false;
  private workerRequestId = 0;
  private readonly pendingWorkerRequests = new Map<number, PendingWorkerRequest>();
  private closed = false;

  constructor(agentDir: string) {
    this.agentDir = agentDir;
    this.databasePath = join(agentDir, "index", "sessions.sqlite");
    this.sessionsRoot = join(agentDir, "sessions");
  }

  private db(): DatabaseSync {
    if (this.database) return this.database;
    mkdirSync(dirname(this.databasePath), { recursive: true });
    const database = new DatabaseSync(this.databasePath);
    database.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS files(
        path TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        mtime_ms INTEGER NOT NULL,
        size INTEGER NOT NULL,
        indexed_bytes INTEGER NOT NULL DEFAULT 0
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS messages USING fts5(
        session_id UNINDEXED,
        msg_index UNINDEXED,
        role UNINDEXED,
        ts UNINDEXED,
        text
      );
    `);
    const columns = database.prepare("PRAGMA table_info(files)").all();
    if (!columns.some((column) => String(column.name) === "indexed_bytes")) {
      database.exec("ALTER TABLE files ADD COLUMN indexed_bytes INTEGER NOT NULL DEFAULT 0");
    }
    const versionRow = database.prepare("PRAGMA user_version").get();
    const version = Number(versionRow?.user_version ?? 0);
    if (version < INDEX_SCHEMA_VERSION) {
      database.exec("DELETE FROM messages; DELETE FROM files; PRAGMA user_version = 1;");
    }
    this.database = database;
    return database;
  }

  closeDatabase(): void {
    this.database?.close();
    this.database = undefined;
  }

  private sessionFiles(): string[] {
    if (!existsSync(this.sessionsRoot)) return [];
    const files: string[] = [];
    const walk = (directory: string) => {
      for (const name of readdirSync(directory)) {
        const path = join(directory, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (name.endsWith(".jsonl")) files.push(path);
      }
    };
    walk(this.sessionsRoot);
    return files.sort();
  }

  private parseSession(path: string): {
    sessionId: string;
    entries: Array<[number, string, string, string]>;
  } {
    const entries: Array<[number, string, string, string]> = [];
    let sessionId = sessionIdFromPath(path);
    let messageIndex = 0;
    const raw = readFileSync(path, "utf8");
    const visit = (line: string) => {
      const parsed = parseSessionLine(line);
      if (!parsed) return;
      if (parsed.kind === "session") {
        sessionId = parsed.id;
        return;
      }
      entries.push([messageIndex, parsed.role, parsed.timestamp, parsed.text]);
      messageIndex += 1;
    };
    let lineStart = 0;
    for (let index = 0; index < raw.length; index += 1) {
      if (raw.charCodeAt(index) !== 10) continue;
      let lineEnd = index;
      if (lineEnd > lineStart && raw.charCodeAt(lineEnd - 1) === 13) lineEnd -= 1;
      visit(raw.slice(lineStart, lineEnd));
      lineStart = index + 1;
    }
    if (lineStart < raw.length) {
      let lineEnd = raw.length;
      if (raw.charCodeAt(lineEnd - 1) === 13) lineEnd -= 1;
      visit(raw.slice(lineStart, lineEnd));
    }
    return { sessionId, entries };
  }

  /** Reindexes changed files only; a missing index is rebuilt from scratch on first use. */
  sync(force = false): void {
    const plan = this.syncPlan(force);
    if (!plan) return;
    for (const path of plan.pending) this.applySessionFile(plan.database, path);
    this.dropMissingFiles(plan.database, plan.known);
    this.lastSyncMs = Date.now();
  }

  /**
   * Reindexes changed files off the main thread. A persistent worker owns the file
   * reads, parsing and SQLite writes; appended bytes are processed in bounded chunks.
   */
  async syncAsync(force = false): Promise<void> {
    if (!isMainThread) {
      await this.syncAsyncLocal(force);
      return;
    }
    const worker = this.ensureWorker();
    if (!worker) {
      await this.syncAsyncLocal(force);
      return;
    }
    await this.requestWorkerSync(worker, force);
    this.lastSyncMs = Date.now();
  }

  private ensureWorker(): Worker | undefined {
    if (this.workerDisabled) return undefined;
    if (this.worker) return this.worker;
    try {
      const worker = new Worker(new URL(import.meta.url), {
        workerData: {
          __piguiSessionSearchWorker: true,
          agentDir: this.agentDir,
        } satisfies SessionSearchWorkerData,
      });
      worker.on("message", (message: WorkerSyncResponse) => {
        const pending = this.pendingWorkerRequests.get(Number(message.id));
        if (!pending) return;
        this.pendingWorkerRequests.delete(Number(message.id));
        if (message.ok) pending.resolve();
        else pending.reject(new Error(message.error ?? "Session search indexing failed."));
        this.releaseWorkerIfIdle();
      });
      worker.on("error", (error: unknown) => {
        this.workerDisabled = true;
        if (this.worker === worker) this.worker = undefined;
        this.rejectPendingWorkerRequests(error instanceof Error ? error : new Error(String(error)));
        worker.terminate().catch(() => undefined);
      });
      worker.on("exit", () => {
        if (this.worker === worker) this.worker = undefined;
        if (!this.closed) {
          this.rejectPendingWorkerRequests(new Error("Session search index worker exited."));
        }
      });
      worker.unref();
      this.worker = worker;
      return worker;
    } catch {
      this.workerDisabled = true;
      return undefined;
    }
  }

  private requestWorkerSync(worker: Worker, force: boolean): Promise<void> {
    const id = ++this.workerRequestId;
    return new Promise<void>((resolve, reject) => {
      this.pendingWorkerRequests.set(id, { resolve, reject });
      worker.ref();
      worker.postMessage({ id, type: "syncAsync", force });
    });
  }

  private releaseWorkerIfIdle(): void {
    if (this.pendingWorkerRequests.size === 0) this.worker?.unref();
  }

  private rejectPendingWorkerRequests(error: Error): void {
    for (const pending of this.pendingWorkerRequests.values()) pending.reject(error);
    this.pendingWorkerRequests.clear();
  }

  /**
   * Async reindex that can run in the worker or as a main-thread fallback. It yields
   * between files and between read chunks so no single JSONL file blocks the event loop.
   */
  async syncAsyncLocal(force = false): Promise<void> {
    const plan = this.syncPlan(force);
    if (!plan) return;
    let sliceStartedAt = Date.now();
    let processed = 0;
    for (const path of plan.pending) {
      await this.applySessionFileAsync(plan.database, path);
      processed += 1;
      if (processed % 4 === 0 || Date.now() - sliceStartedAt >= SYNC_SLICE_MS) {
        await yieldToEventLoop();
        sliceStartedAt = Date.now();
      }
    }
    this.dropMissingFiles(plan.database, plan.known);
    this.lastSyncMs = Date.now();
  }

  private syncPlan(force: boolean):
    | {
        database: DatabaseSync;
        known: Map<string, KnownFileRow>;
        pending: string[];
      }
    | undefined {
    if (!force && Date.now() - this.lastSyncMs < SYNC_THROTTLE_MS) return undefined;
    const database = this.db();
    const known = new Map<string, KnownFileRow>();
    for (const row of database
      .prepare("SELECT path, session_id, mtime_ms, size, indexed_bytes FROM files")
      .all()) {
      known.set(String(row.path), row as KnownFileRow);
    }
    const pending: string[] = [];
    for (const path of this.sessionFiles()) {
      const stat = statSync(path);
      const previous = known.get(path);
      // Present on disk: only files missing from this listing are stale.
      known.delete(path);
      if (
        previous &&
        Number(previous.mtime_ms) === stat.mtimeMs &&
        Number(previous.size) === stat.size &&
        Number(previous.indexed_bytes) >= stat.size
      ) {
        continue;
      }
      pending.push(path);
    }
    return { database, known, pending };
  }

  private readBytesSync(path: string, start: number, length: number): Buffer {
    const buffer = Buffer.allocUnsafe(Math.max(0, length));
    if (buffer.length === 0) return buffer;
    const fd = openSync(path, "r");
    try {
      let offset = 0;
      while (offset < buffer.length) {
        const bytesRead = readSync(fd, buffer, offset, buffer.length - offset, start + offset);
        if (bytesRead <= 0) break;
        offset += bytesRead;
      }
      return offset === buffer.length ? buffer : buffer.subarray(0, offset);
    } finally {
      closeSync(fd);
    }
  }

  private appendRowsSync(
    database: DatabaseSync,
    path: string,
    sessionId: string,
    start: number,
    statSize: number,
    mtimeMs: number,
  ): void {
    const raw = this.readBytesSync(path, start, statSize - start).toString("utf8");
    let messageIndex = nextMessageIndex(database, sessionId);
    let batch: IndexedMessageRow[] = [];
    const flush = () => {
      insertMessageBatch(database, sessionId, batch);
      batch = [];
    };
    const visit = (line: string) => {
      const parsed = parseSessionLine(line);
      if (!parsed || parsed.kind !== "message") return;
      batch.push({
        messageIndex,
        role: parsed.role,
        timestamp: parsed.timestamp,
        text: parsed.text,
      });
      messageIndex += 1;
      if (batch.length >= SYNC_INSERT_BATCH_ROWS) flush();
    };
    let lineStart = 0;
    for (let index = 0; index < raw.length; index += 1) {
      if (raw.charCodeAt(index) !== 10) continue;
      let lineEnd = index;
      if (lineEnd > lineStart && raw.charCodeAt(lineEnd - 1) === 13) lineEnd -= 1;
      visit(raw.slice(lineStart, lineEnd));
      lineStart = index + 1;
    }
    if (lineStart < raw.length) {
      let lineEnd = raw.length;
      if (raw.charCodeAt(lineEnd - 1) === 13) lineEnd -= 1;
      visit(raw.slice(lineStart, lineEnd));
    }
    flush();
    writeFileRow(database, path, sessionId, mtimeMs, statSize, statSize);
  }

  private applySessionFile(database: DatabaseSync, path: string): void {
    const stat = statSync(path);
    const existing = database
      .prepare("SELECT session_id, indexed_bytes FROM files WHERE path = ?")
      .get(path);
    if (
      existing &&
      Number(existing.indexed_bytes) > 0 &&
      stat.size > Number(existing.indexed_bytes)
    ) {
      this.appendRowsSync(
        database,
        path,
        String(existing.session_id),
        Number(existing.indexed_bytes),
        stat.size,
        stat.mtimeMs,
      );
      return;
    }

    const raw = readFileSync(path, "utf8");
    let sessionId = sessionIdFromPath(path);
    let sessionStarted = false;
    let messageIndex = 0;
    let batch: IndexedMessageRow[] = [];
    const startSession = (nextSessionId: string) => {
      sessionId = nextSessionId;
      resetSessionRows(database, path, sessionId);
      sessionStarted = true;
      messageIndex = 0;
      batch = [];
    };
    const flush = () => {
      if (batch.length > 0) insertMessageBatch(database, sessionId, batch);
      batch = [];
    };
    const visit = (line: string) => {
      const parsed = parseSessionLine(line);
      if (!parsed) return;
      if (parsed.kind === "session") {
        if (!sessionStarted) startSession(parsed.id);
        return;
      }
      if (!sessionStarted) startSession(sessionId);
      batch.push({
        messageIndex,
        role: parsed.role,
        timestamp: parsed.timestamp,
        text: parsed.text,
      });
      messageIndex += 1;
      if (batch.length >= SYNC_INSERT_BATCH_ROWS) flush();
    };
    let lineStart = 0;
    for (let index = 0; index < raw.length; index += 1) {
      if (raw.charCodeAt(index) !== 10) continue;
      let lineEnd = index;
      if (lineEnd > lineStart && raw.charCodeAt(lineEnd - 1) === 13) lineEnd -= 1;
      visit(raw.slice(lineStart, lineEnd));
      lineStart = index + 1;
    }
    if (lineStart < raw.length) {
      let lineEnd = raw.length;
      if (raw.charCodeAt(lineEnd - 1) === 13) lineEnd -= 1;
      visit(raw.slice(lineStart, lineEnd));
    }
    if (!sessionStarted) startSession(sessionId);
    flush();
    const bytesRead = Buffer.byteLength(raw, "utf8");
    writeFileRow(database, path, sessionId, stat.mtimeMs, bytesRead, bytesRead);
  }

  private async readFileLinesAsync(
    path: string,
    startOffset: number,
    endOffset: number,
    onLine: (line: string) => void | Promise<void>,
  ): Promise<number> {
    const handle = await openAsync(path, "r");
    try {
      const buffer = Buffer.allocUnsafe(SYNC_READ_CHUNK_BYTES);
      let position = startOffset;
      let remainder = Buffer.alloc(0);
      while (position < endOffset) {
        const toRead = Math.min(buffer.length, endOffset - position);
        const { bytesRead } = await handle.read(buffer, 0, toRead, position);
        if (bytesRead <= 0) break;
        position += bytesRead;
        const chunk = buffer.subarray(0, bytesRead);
        const data = remainder.length > 0 ? Buffer.concat([remainder, chunk]) : chunk;
        let lineStart = 0;
        for (let index = 0; index < data.length; index += 1) {
          if (data[index] !== 10) continue;
          let lineEnd = index;
          if (lineEnd > lineStart && data[lineEnd - 1] === 13) lineEnd -= 1;
          await onLine(data.subarray(lineStart, lineEnd).toString("utf8"));
          lineStart = index + 1;
        }
        remainder = Buffer.from(data.subarray(lineStart));
        await yieldToEventLoop();
      }
      if (remainder.length > 0) {
        let lineEnd = remainder.length;
        if (remainder[lineEnd - 1] === 13) lineEnd -= 1;
        await onLine(remainder.subarray(0, lineEnd).toString("utf8"));
      }
      return position;
    } finally {
      await handle.close();
    }
  }

  private async applySessionFileAsync(database: DatabaseSync, path: string): Promise<void> {
    const stat = await statAsync(path);
    const existing = database
      .prepare("SELECT session_id, indexed_bytes FROM files WHERE path = ?")
      .get(path);
    if (
      existing &&
      Number(existing.indexed_bytes) > 0 &&
      stat.size > Number(existing.indexed_bytes)
    ) {
      const sessionId = String(existing.session_id);
      const start = Number(existing.indexed_bytes);
      let messageIndex = nextMessageIndex(database, sessionId);
      let batch: IndexedMessageRow[] = [];
      const flush = () => {
        insertMessageBatch(database, sessionId, batch);
        batch = [];
      };
      const consumed = await this.readFileLinesAsync(path, start, stat.size, (line) => {
        const parsed = parseSessionLine(line);
        if (!parsed || parsed.kind !== "message") return;
        batch.push({
          messageIndex,
          role: parsed.role,
          timestamp: parsed.timestamp,
          text: parsed.text,
        });
        messageIndex += 1;
        if (batch.length >= SYNC_INSERT_BATCH_ROWS) flush();
      });
      flush();
      writeFileRow(database, path, sessionId, stat.mtimeMs, consumed, consumed);
      return;
    }

    let sessionId = sessionIdFromPath(path);
    let sessionStarted = false;
    let messageIndex = 0;
    let batch: IndexedMessageRow[] = [];
    const startSession = (nextSessionId: string) => {
      sessionId = nextSessionId;
      resetSessionRows(database, path, sessionId);
      sessionStarted = true;
      messageIndex = 0;
      batch = [];
    };
    const flush = () => {
      if (batch.length > 0) insertMessageBatch(database, sessionId, batch);
      batch = [];
    };
    const consumed = await this.readFileLinesAsync(path, 0, stat.size, (line) => {
      const parsed = parseSessionLine(line);
      if (!parsed) return;
      if (parsed.kind === "session") {
        if (!sessionStarted) startSession(parsed.id);
        return;
      }
      if (!sessionStarted) startSession(sessionId);
      batch.push({
        messageIndex,
        role: parsed.role,
        timestamp: parsed.timestamp,
        text: parsed.text,
      });
      messageIndex += 1;
      if (batch.length >= SYNC_INSERT_BATCH_ROWS) flush();
    });
    if (!sessionStarted) startSession(sessionId);
    flush();
    writeFileRow(database, path, sessionId, stat.mtimeMs, consumed, consumed);
  }

  private dropMissingFiles(database: DatabaseSync, known: Map<string, KnownFileRow>): void {
    // Files that disappeared must not answer queries from a stale index. A renamed file
    // keeps its messages because the new path row for the same session id remains.
    database.exec("BEGIN");
    try {
      for (const path of known.keys()) {
        const row = database.prepare("SELECT session_id FROM files WHERE path = ?").get(path);
        database.prepare("DELETE FROM files WHERE path = ?").run(path);
        if (row?.session_id) {
          const sessionId = String(row.session_id);
          const stillPresent = database
            .prepare("SELECT 1 AS present FROM files WHERE session_id = ? LIMIT 1")
            .get(sessionId);
          if (!stillPresent) {
            database.prepare("DELETE FROM messages WHERE session_id = ?").run(sessionId);
          }
        }
      }
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  search(query: string, sessionId?: string, limit = MAX_RESULTS): SessionSearchHit[] {
    this.sync();
    const match = sanitizeQuery(query);
    if (!match) return [];
    const bounded = Math.max(1, Math.min(limit, MAX_RESULTS));
    const statement = this.db().prepare(`
      SELECT session_id, msg_index, role, ts, snippet(messages, 4, '[', ']', '...', 14) AS snippet
      FROM messages
      WHERE messages MATCH ? ${sessionId ? "AND session_id = ?" : ""}
      ORDER BY rank
      LIMIT ?
    `);
    const rows = sessionId
      ? statement.all(match, sessionId, bounded)
      : statement.all(match, bounded);
    return rows.map((row) => ({
      sessionId: String(row.session_id),
      messageIndex: Number(row.msg_index),
      role: String(row.role),
      timestamp: String(row.ts),
      snippet: String(row.snippet).slice(0, SNIPPET_CHARS),
    }));
  }

  window(
    sessionId: string,
    messageIndex: number,
    radius = WINDOW_RADIUS,
  ): SessionSearchWindowEntry[] {
    this.sync();
    const rows = this.db()
      .prepare(
        "SELECT msg_index, role, ts, text FROM messages WHERE session_id = ? AND msg_index BETWEEN ? AND ? ORDER BY msg_index",
      )
      .all(sessionId, Math.max(0, messageIndex - radius), messageIndex + radius);
    return rows.map((row) => ({
      messageIndex: Number(row.msg_index),
      role: String(row.role),
      timestamp: String(row.ts),
      text: String(row.text).slice(0, SNIPPET_CHARS),
    }));
  }

  close(): void {
    this.closed = true;
    this.rejectPendingWorkerRequests(new Error("Session search index closed."));
    this.worker?.terminate().catch(() => undefined);
    this.worker = undefined;
    this.closeDatabase();
    this.lastSyncMs = 0;
  }

  recent(sessionId: string, limit = 8): SessionSearchWindowEntry[] {
    this.sync();
    const rows = this.db()
      .prepare(
        "SELECT msg_index, role, ts, text FROM messages WHERE session_id = ? ORDER BY msg_index DESC LIMIT ?",
      )
      .all(sessionId, Math.max(1, Math.min(limit, 12)));
    return rows
      .map((row) => ({
        messageIndex: Number(row.msg_index),
        role: String(row.role),
        timestamp: String(row.ts),
        text: String(row.text).slice(0, SNIPPET_CHARS),
      }))
      .reverse();
  }
}

// Worker entry: reuses the same index implementation while keeping disk, JSON parsing and
// SQLite writes off Electron's main thread. The database connection is released after
// each request so idle workers hold no file handles.
if (
  !isMainThread &&
  (workerData as SessionSearchWorkerData | undefined)?.__piguiSessionSearchWorker
) {
  const port = parentPort;
  if (port) {
    const agentDir = String((workerData as SessionSearchWorkerData).agentDir ?? "");
    const index = new SessionSearchIndex(agentDir);
    port.on("message", (message: { id?: unknown; type?: unknown; force?: unknown }) => {
      const id = Number(message.id);
      const respond = (response: WorkerSyncResponse) => port.postMessage(response);
      const finish = () => {
        index.closeDatabase();
        respond({ id, ok: true });
      };
      const fail = (error: unknown) => {
        index.closeDatabase();
        respond({
          id,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      };
      if (message.type !== "syncAsync") {
        fail(new Error("Unknown session search worker request."));
        return;
      }
      void index.syncAsyncLocal(Boolean(message.force)).then(finish, fail);
    });
  }
}

function renderHit(hit: SessionSearchHit): string {
  const when = hit.timestamp ? ` ${hit.timestamp}` : "";
  return `[${hit.sessionId}#${hit.messageIndex}] ${hit.role}${when}: ${hit.snippet}`;
}

function renderWindowEntry(entry: SessionSearchWindowEntry): string {
  return `[${entry.messageIndex}] ${entry.role}: ${entry.text}`;
}

export function sessionSearchTool(
  agentDir: string,
  sharedIndex?: SessionSearchIndex,
): ToolDefinition {
  const index = sharedIndex ?? new SessionSearchIndex(agentDir);
  return {
    name: "session_search",
    label: "Session search",
    exposure: "deferred",
    defaultActive: false,
    description:
      "Search the user's own past conversations by keyword and return the stored messages, not a summary. No model calls: results are real transcript text. Shapes: {query} finds sessions; {query, session_id} searches inside one; {session_id, around_message_id} reads around a hit; {session_id} reads the end of that session. Use it when the user refers to an earlier discussion, decision or command and the current transcript does not contain it. Cite the returned session id and message index; never invent history.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Keywords to find in past user and assistant messages",
        },
        session_id: {
          type: "string",
          description: "Limit the search to one session, or read that session",
        },
        around_message_id: {
          type: "integer",
          minimum: 0,
          description: "Message index to read around; needs session_id",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: MAX_RESULTS,
          description: `Maximum hits, default ${MAX_RESULTS}`,
        },
      },
    },
    async execute(_callId, input) {
      const params = input as {
        query?: unknown;
        session_id?: unknown;
        around_message_id?: unknown;
        limit?: unknown;
      };
      const query = typeof params.query === "string" ? params.query.trim() : "";
      const sessionId = typeof params.session_id === "string" ? params.session_id.trim() : "";
      const around = Number.isInteger(params.around_message_id)
        ? Number(params.around_message_id)
        : undefined;
      const limit = Number.isInteger(params.limit) ? Number(params.limit) : MAX_RESULTS;

      if (!query && !sessionId) {
        return {
          content: [{ type: "text", text: "Give a query, a session_id, or both." }],
          details: { error: "missing input" },
          isError: true,
        };
      }
      if (!query && sessionId) {
        await index.syncAsync();
        const entries =
          around !== undefined ? index.window(sessionId, around) : index.recent(sessionId);
        if (entries.length === 0) {
          return {
            content: [{ type: "text", text: `No stored messages for session ${sessionId}.` }],
            details: { entries: 0 },
          };
        }
        return {
          content: [{ type: "text", text: entries.map(renderWindowEntry).join("\n") }],
          details: { entries: entries.length },
        };
      }
      await index.syncAsync();
      const hits = index.search(query, sessionId || undefined, limit);
      if (hits.length === 0) {
        return {
          content: [{ type: "text", text: `No past messages match ${JSON.stringify(query)}.` }],
          details: { hits: 0 },
        };
      }
      return {
        content: [{ type: "text", text: hits.map(renderHit).join("\n") }],
        details: { hits: hits.length },
      };
    },
  } as ToolDefinition;
}

export function sessionSearchExtension(agentDir: string): ExtensionFactory {
  return (pi) => {
    pi.registerTool(sessionSearchTool(agentDir));
  };
}
