import { isRequestKey } from "./request-key";
import type { PendingRequestRecord, PendingRequestStatus, PendingRequestStore } from "./requests";
import type { SubmitMessageRequest } from "./types";

/**
 * IndexedDB-backed `PendingRequestStore` — prepared for the future HTTP mode, NOT enabled in the public fixture
 * preview (see `selectPendingRequestStore`).
 *
 * Guarantees:
 * - Scoped to an authenticated principal (`userId` + `orgId`). Records of other principals are invisible and are
 *   removed by `purgeOtherPrincipals` (account switch) / `clearPrincipal` (logout).
 * - Reads are served from an in-memory cache (the coordinator's API is synchronous); writes go to IndexedDB in
 *   order. `flush()` resolves when every earlier write is committed and REJECTS when one failed — the coordinator
 *   then does not POST (fail closed). After a failed write the store stays "poisoned": every later `flush()`
 *   rejects until `refresh()` succeeds, so no request is sent on top of an unknown persisted state.
 * - `refresh()` reloads the principal's records (another tab may have written them). A `BroadcastChannel` (when
 *   available) prompts other tabs to refresh after each commit; the server's `409 thread_busy` stays authoritative.
 * - Versioned: the database version (`DB_VERSION`) owns the object-store layout; each row carries
 *   `schemaVersion` (`RECORD_SCHEMA_VERSION`). A row that cannot be decoded (unknown schema version, damaged
 *   payload) ALWAYS fences its thread as `unresolved` whatever status it claims — that status cannot be trusted
 *   either — and its payload is never resent (`payloadUnavailable`). It is never silently dropped.
 * - Retention: verified `rejected` and `superseded` records with an intact payload expire after `retentionDays`
 *   (default 30). Fencing records and placeholders for unavailable payloads are kept.
 *
 * Not a server history: rows hold the user's own unsent/unknown request payloads only, so they can be recovered by
 * key. Payloads are stored in plaintext inside the browser profile's origin storage; encryption at rest is a
 * deferred decision (docs/workspace-v2.md).
 */

export const PENDING_DB_NAME = "brenvio-pending-requests";
/** Bump together with a migration in `upgrade()` whenever the object-store layout or row shape changes. */
export const DB_VERSION = 1;
export const RECORD_SCHEMA_VERSION = 1;
const STORE = "records";
const BY_SCOPE = "by_scope";
const CHANNEL = "brenvio-pending-requests";
const DAY = 24 * 60 * 60 * 1000;

/** The authenticated principal the records belong to. Never derived from fixture data or client input. */
export interface PendingStorePrincipal {
  userId: string;
  orgId: string;
  /** Server issuance time for expiry cleanup only, never part of the recovery scope. */
  sessionIssuedAt?: number;
}

export function scopeOf(principal: PendingStorePrincipal): string {
  return `u:${principal.userId}|o:${principal.orgId}`;
}

/** Row layout (schema version 1). `scope`, `requestKey` and `threadId` stay top-level in every version. */
interface StoredRow {
  sessionIssuedAt?: number;
  scope: string;
  userId: string;
  requestKey: string;
  threadId: string;
  revision: number;
  schemaVersion: number;
  status: PendingRequestStatus;
  payload: SubmitMessageRequest;
  composerText?: string;
  draftRevision?: string;
  supersededBy?: string;
  projectId?: string;
  /** Written by this store for a record whose payload was already unavailable; the placeholder is never resent. */
  payloadUnavailable?: true;
  ambiguous?: true;
  createdAt: string;
  updatedAt: string;
}

const STATUSES: ReadonlySet<string> = new Set(["sending", "unresolved", "accepted", "rejected", "superseded"]);

/**
 * Decodes a row into a record.
 * - Valid current-schema row: its status is used as written (an invalid status becomes `unresolved`).
 * - Valid current-schema row marked `payloadUnavailable` (this store rewrote a record whose payload was already
 *   unreadable, e.g. after the user superseded it): status as written, payload never resendable.
 * - Anything else that still identifies a thread and key (unknown schema version, damaged payload): fail closed —
 *   `unresolved` regardless of the claimed status (even `rejected` / `superseded`), `payloadUnavailable`.
 */
export function decodeRow(row: unknown): PendingRequestRecord | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Partial<StoredRow>;
  if (typeof r.threadId !== "string" || typeof r.requestKey !== "string" || !isRequestKey(r.requestKey)) return null;
  const revision = Number.isInteger(r.revision) && (r.revision as number) >= 1 ? (r.revision as number) : 1;
  const payloadOk =
    r.schemaVersion === RECORD_SCHEMA_VERSION &&
    !!r.payload &&
    typeof r.payload === "object" &&
    typeof r.payload.message === "string" &&
    r.payload.request_key === r.requestKey &&
    r.payload.revision === revision;
  const status: PendingRequestStatus = typeof r.status === "string" && STATUSES.has(r.status) ? r.status : "unresolved";
  const base = {
    threadId: r.threadId,
    requestKey: r.requestKey,
    revision,
    ...(typeof r.composerText === "string" && r.composerText.trim() === r.payload?.message ? { composerText: r.composerText } : {}),
    ...(typeof r.draftRevision === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(r.draftRevision)
      ? { draftRevision: r.draftRevision } : {}),
    ...(typeof r.projectId === "string" ? { projectId: r.projectId } : {}),
    ...(typeof r.createdAt === "string" ? { createdAt: r.createdAt } : {}),
    ...(typeof r.supersededBy === "string" && isRequestKey(r.supersededBy) ? { supersededBy: r.supersededBy } : {}),
  };
  const placeholder = { message: "", request_key: r.requestKey, revision };
  if (payloadOk && r.payloadUnavailable === true) {
    return deepFreeze({ ...base, ...(r.ambiguous === true ? { ambiguous: true as const } : {}), status, payload: placeholder, payloadUnavailable: true as const });
  }
  if (payloadOk) return deepFreeze({ ...base, status, payload: r.payload as SubmitMessageRequest });
  // Unknown schema / damaged: no field of it can be trusted, the claimed status included. Fence the thread and
  // never resend; only a recovery read or an acknowledged new request in that thread resolves it.
  const { supersededBy: _untrusted, ...identity } = base as typeof base & { supersededBy?: string };
  return deepFreeze({ ...identity, status: "unresolved" as const, payload: placeholder, payloadUnavailable: true as const });
}

function encodeRow(principal: PendingStorePrincipal, record: PendingRequestRecord, now: Date): StoredRow {
  return {
    scope: scopeOf(principal),
    userId: principal.userId,
    ...(principal.sessionIssuedAt !== undefined ? { sessionIssuedAt: principal.sessionIssuedAt } : {}),
    requestKey: record.requestKey,
    threadId: record.threadId,
    revision: record.revision,
    schemaVersion: RECORD_SCHEMA_VERSION,
    status: record.status,
    payload: structuredClone(record.payload) as SubmitMessageRequest,
    ...(record.supersededBy ? { supersededBy: record.supersededBy } : {}),
    ...(record.composerText !== undefined ? { composerText: record.composerText } : {}),
    ...(record.draftRevision ? { draftRevision: record.draftRevision } : {}),
    ...(record.projectId ? { projectId: record.projectId } : {}),
    ...(record.ambiguous ? { ambiguous: true as const } : {}),
    ...(record.payloadUnavailable ? { payloadUnavailable: true as const } : {}),
    createdAt: record.createdAt ?? now.toISOString(),
    updatedAt: now.toISOString(),
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value as Record<string, unknown>).forEach(deepFreeze);
  }
  return value;
}

function req<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

/** Migrations by database version. v1: one store keyed by [scope, requestKey] with a scope index. */
function upgrade(db: IDBDatabase, oldVersion: number) {
  if (oldVersion < 1) {
    const store = db.createObjectStore(STORE, { keyPath: ["scope", "requestKey"] });
    store.createIndex(BY_SCOPE, "scope", { unique: false });
  }
}

export function openPendingDb(factory: IDBFactory, name = PENDING_DB_NAME): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(name, DB_VERSION);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = (event) => upgrade(request.result, (event as IDBVersionChangeEvent).oldVersion);
    request.onsuccess = () => {
      const db = request.result;
      // A newer tab upgrading the schema: close so it is not blocked; this tab's flushes then fail closed.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
    request.onblocked = () => reject(new Error("IndexedDB upgrade blocked by another tab"));
  });
}

export interface IndexedDbStoreOptions {
  indexedDB: IDBFactory;
  principal: PendingStorePrincipal;
  dbName?: string;
  now?: () => Date;
  retentionDays?: number;
  /** Injected for tests; defaults to `BroadcastChannel` when the runtime has it. */
  channel?: { postMessage(message: unknown): void; addEventListener(type: "message", fn: () => void): void; close(): void } | null;
}

export class IndexedDbPendingRequestStore implements PendingRequestStore {
  private readonly cache = new Map<string, PendingRequestRecord>();
  private queue: Promise<void> = Promise.resolve();
  private failure: unknown = null;
  private closed = false;
  onPeerChange?: () => void;
  /** Write counter and the counter value of the last local write per key (protects writes racing a refresh). */
  private generation = 0;
  private readonly localWrites = new Map<string, number>();

  private constructor(
    private readonly db: IDBDatabase,
    readonly principal: PendingStorePrincipal,
    private readonly now: () => Date,
    private readonly retentionMs: number,
    private readonly channel: IndexedDbStoreOptions["channel"],
  ) {
    channel?.addEventListener("message", () => {
      void this.refresh().then(() => this.onPeerChange?.()).catch(() => undefined);
    });
  }

  /** Opens the database, applies retention and loads this principal's records. Rejects if IndexedDB is unusable. */
  static async open(options: IndexedDbStoreOptions): Promise<IndexedDbPendingRequestStore> {
    if (!options.principal?.userId || !options.principal?.orgId) throw new Error("A verified principal is required");
    const db = await openPendingDb(options.indexedDB, options.dbName);
    const channel =
      options.channel !== undefined
        ? options.channel
        : typeof BroadcastChannel !== "undefined"
          ? new BroadcastChannel(`${CHANNEL}:${scopeOf(options.principal)}`)
          : null;
    const store = new IndexedDbPendingRequestStore(db, options.principal, options.now ?? (() => new Date()), (options.retentionDays ?? 30) * DAY, channel);
    await store.applyRetention();
    await store.refresh();
    return store;
  }

  get(requestKey: string) {
    return this.cache.get(requestKey);
  }

  list() {
    return [...this.cache.values()];
  }

  put(record: PendingRequestRecord) {
    this.localWrites.set(record.requestKey, ++this.generation);
    this.cache.set(record.requestKey, record);
    const row = encodeRow(this.principal, record, this.now());
    this.enqueue((store) => {
      // Preserve the newest session across peer reconciliation, even when
      // the writer's cache predates another tab's commit.
      const previous = store.get([row.scope, row.requestKey]);
      previous.onsuccess = () => {
        const issuedAt = previous.result?.sessionIssuedAt;
        if (Number.isFinite(issuedAt) && issuedAt > (row.sessionIssuedAt ?? -Infinity)) row.sessionIssuedAt = issuedAt;
        store.put(row);
      };
    });
  }

  /** Consume a draft once, including in browsers without Web Locks. Commit before POST. */
  async replaceRejected(key: string, next: PendingRequestRecord) {
    await this.flush();
    const tx = this.db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const id = [scopeOf(this.principal), key];
    const row = await req(store.get(id));
    const prior = row && decodeRow(row);
    if (!prior || prior.status !== "rejected" || prior.threadId !== next.threadId ||
      prior.projectId !== next.projectId || !prior.composerText || prior.payloadUnavailable) return false;
    store.delete(id);
    store.add(encodeRow(this.principal, next, this.now()));
    await done(tx);
    this.localWrites.set(key, ++this.generation);
    this.localWrites.set(next.requestKey, ++this.generation);
    this.cache.delete(key);
    this.cache.set(next.requestKey, next);
    this.channel?.postMessage({ type: "changed" });
    return true;
  }

  delete(requestKey: string) {
    this.localWrites.set(requestKey, ++this.generation);
    this.cache.delete(requestKey);
    const scope = scopeOf(this.principal);
    this.enqueue((store) => store.delete([scope, requestKey]));
  }

  /** Clears this principal's records (cache and database). */
  clear() {
    this.cache.clear();
    const scope = scopeOf(this.principal);
    this.enqueue((store) => store.delete(IDBKeyRange.bound([scope, ""], [scope, "￿"])));
  }

  async flush(): Promise<void> {
    await this.queue;
    if (this.failure) throw this.failure;
  }

  /** Reloads this principal's records from the database. Clears a previous write failure only on success. */
  async refresh(): Promise<void> {
    const startedAt = this.generation;
    await this.queue.catch(() => undefined);
    const tx = this.db.transaction(STORE, "readonly");
    const rows = await req(tx.objectStore(STORE).index(BY_SCOPE).getAll(scopeOf(this.principal)));
    const next = new Map<string, PendingRequestRecord>();
    for (const row of rows) {
      const record = decodeRow(row);
      if (record) next.set(record.requestKey, record);
    }
    // Local writes issued while this refresh was reading win over what the database returned.
    for (const [key, gen] of this.localWrites) {
      if (gen <= startedAt) continue;
      const local = this.cache.get(key);
      if (local) next.set(key, local);
      else next.delete(key);
    }
    for (const [key, gen] of this.localWrites) if (gen <= startedAt) this.localWrites.delete(key);
    this.cache.clear();
    for (const [k, v] of next) this.cache.set(k, v);
    if (this.generation === startedAt) this.failure = null;
  }

  /** Account switch: deletes every record that does not belong to this principal. */
  async purgeOtherPrincipals(): Promise<number> {
    const scope = scopeOf(this.principal);
    const tx = this.db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const rows = (await req(store.getAll())) as Partial<StoredRow>[];
    let removed = 0;
    for (const row of rows) {
      if (row.scope !== scope) {
        store.delete([row.scope as string, row.requestKey as string]);
        removed += 1;
      }
    }
    await done(tx);
    return removed;
  }

  close() {
    this.closed = true;
    this.onPeerChange = undefined;
    this.channel?.close();
    this.db.close();
  }

  private enqueue(op: (store: IDBObjectStore) => void) {
    this.queue = this.queue.then(async () => {
      try {
        if (this.closed) throw new Error("Pending request store is closed");
        const tx = this.db.transaction(STORE, "readwrite");
        op(tx.objectStore(STORE));
        await done(tx);
        this.channel?.postMessage({ type: "changed" });
      } catch (error) {
        this.failure = error;
      }
    });
  }

  private async applyRetention() {
    const cutoff = this.now().getTime() - this.retentionMs;
    const scope = scopeOf(this.principal);
    const tx = this.db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const rows = (await req(store.index(BY_SCOPE).getAll(scope))) as Partial<StoredRow>[];
    for (const row of rows) {
      const updatedAt = typeof row.updatedAt === "string" ? Date.parse(row.updatedAt) : NaN;
      const expired = updatedAt < cutoff;
      if (!expired) continue;

      const record = decodeRow(row);
      if (record && !record.payloadUnavailable && (record.status === "rejected" || record.status === "superseded")) {
        store.delete([scope, record.requestKey]);
      }
    }
    await done(tx);
  }
}

/**
 * Logout: removes every record of a user (all organizations) without needing an open store instance.
 * Call it from the logout flow BEFORE the session cookie is dropped by the server response.
 */
export async function clearPrincipalRecords(factory: IDBFactory, userId: string, dbName = PENDING_DB_NAME, expiredSessionIssuedAt?: number): Promise<number> {
  const db = await openPendingDb(factory, dbName);
  try {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const rows = (await req(store.getAll())) as Partial<StoredRow>[];
    let removed = 0;
    for (const row of rows) {
      // Explicit logout clears all sessions. A delayed 401 must not erase
      // records written with a newer cookie in another tab.
      if (expiredSessionIssuedAt !== undefined && row.sessionIssuedAt !== undefined && row.sessionIssuedAt > expiredSessionIssuedAt) continue;
      if (row.userId === userId) {
        store.delete([row.scope as string, row.requestKey as string]);
        removed += 1;
      }
    }
    await done(tx);
    return removed;
  } finally {
    db.close();
  }
}

// No prompts, answers, account IDs or message IDs in the database. Retain the last
// opaque key even after completion so a stale tab cannot claim the previous state.
export type MentorReceipt = { key: string; state: "pending" | "rejected" | "settled" };
export type MentorScope = PendingStorePrincipal & { messageId: string };

export async function mentorReceipt(scope: MentorScope, change?: {
  expected: MentorReceipt | null;
  next: MentorReceipt;
}): Promise<MentorReceipt | null> {
  const identity = new TextEncoder().encode(scopeOf(scope) + "|m:" + scope.messageId);
  const digest = await crypto.subtle.digest("SHA-256", identity);
  const id = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const open = indexedDB.open("brenvio-mentor", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("receipts");
  const db = await req(open);
  try {
    const tx = db.transaction("receipts", change ? "readwrite" : "readonly");
    const store = tx.objectStore("receipts");
    const read = store.get(id);
    let receipt: MentorReceipt | null = null;
    read.onsuccess = () => {
      const row = read.result;
      if (row !== undefined && (!row || typeof row.key !== "string" || !isRequestKey(row.key) ||
        !["pending", "rejected", "settled"].includes(row.state))) {
        tx.abort();
        return;
      }
      receipt = row ?? null;
      if (!change) return;
      // Compare and write in the same transaction, including on browsers without Web Locks.
      if (change.expected?.key !== receipt?.key || change.expected?.state !== receipt?.state) {
        tx.abort();
        return;
      }
      receipt = change.next;
      store.put(receipt, id);
    };
    await done(tx);
    return receipt;
  } finally {
    db.close();
  }
}
