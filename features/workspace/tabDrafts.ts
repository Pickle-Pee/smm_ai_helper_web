import type { WorkspaceV2State } from "./v2/controller";

// Kept off in release builds until the browser retention policy is approved.
export const TAB_DRAFTS_ENABLED = false;
const KEY = "brenvio:workspace:unsent";
export const DRAFT_TTL = 24 * 60 * 60 * 1000;
const MAX = 8;
type Row = { scope: string; version: string; text: string | null; image: boolean; saved: number; draftRevision?: string };
type Scope = Pick<Row, "scope" | "version">;

// Never serialize an API object, operation/retry key, document source or auth state.
// Recognizable credentials pasted into free text stay in memory only.
function eligible(text: string) {
  return typeof text === "string" && text.length > 0 && text.length <= 24000 &&
    !/(?:password|пароль|secret|proof|token|api[_ -]?key|bearer\s|sk-[\w-]{8}|-----BEGIN|https?:\/\/\S*[?#])/iu.test(text);
}

// A duplicate, restored tab or same-origin popup can inherit sessionStorage.
// Only an explicit reload may reuse a previous document's unsent text.
// Run before mounting the cabinet, once per document (including Strict Mode).
let prepared = false;
let unavailable = false;
export function prepareTabDrafts() {
  if (prepared) return;
  prepared = true;
  try {
    const [navigation] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
    if (navigation?.type === "reload" && !window.opener) return;
  } catch { /* Missing navigation metadata must not grant access. */ }
  clearTabDrafts();
}

export function clearTabDrafts() {
  try { sessionStorage.removeItem(KEY); } catch { unavailable = true; }
}

function write(session: string, rows: Row[]) {
  if (unavailable) return;
  if (!rows.length) return clearTabDrafts();
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ format: 1, session, rows: rows.slice(-MAX) }));
  } catch {
    clearTabDrafts(); // Never restore a previous value after a failed replacement.
  }
}

function read(session: string): Row[] {
  if (unavailable) return [];
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return [];
    const data = JSON.parse(raw);
    if (data?.format === 1 && data.session === session && Array.isArray(data.rows) && data.rows.length <= MAX) {
      const now = Date.now();
      const rows = data.rows.filter((r: Row) => typeof r?.scope === "string" && typeof r.version === "string" &&
        typeof r.image === "boolean" && Number.isSafeInteger(r.saved) &&
        (r.draftRevision === undefined ? eligible(r.text ?? "") : typeof r.draftRevision === "string" && !!r.draftRevision &&
          (r.text === null || r.text === "" || eligible(r.text))) && r.saved <= now && now - r.saved < DRAFT_TTL);
      if (rows.length !== data.rows.length) write(session, rows);
      return rows;
    }
  } catch { /* Malformed or unavailable storage. */ }
  clearTabDrafts();
  return [];
}

export function sweepTabDrafts(session: string) {
  const oldest = read(session)[0];
  return oldest ? Math.max(1, oldest.saved + DRAFT_TTL - Date.now()) : DRAFT_TTL;
}

export function saveTabDraft(session: string, target: Scope, text: string | null, image: boolean, saved = Date.now(), draftRevision?: string) {
  const rows = read(session).filter(row => row.scope !== target.scope);
  if (eligible(text ?? "") || (draftRevision && (text === null || text === ""))) rows.push({ scope: target.scope, version: target.version, saved, text, image, draftRevision });
  write(session, rows);
}

// A late create response must not erase a newer edit or another session.
export function removeSubmittedDraft(session: string, scope: string, saved: number) {
  try {
    if (JSON.parse(sessionStorage.getItem(KEY) ?? "null")?.session !== session) return;
    const rows = read(session);
    write(session, rows.filter(row => row.scope !== scope || row.saved !== saved));
  } catch { /* No readable local copy. */ }
}

// Only use a complete, verified workspace list. Document edit intents have a separate, shorter lifetime.
export function allowedScopes(state: WorkspaceV2State) {
  const allowed = new Map<string, string>();
  if (state.status !== "ready" || !state.orgId) return allowed;
  for (const { project, canSubmit, draftVersion } of state.projects) {
    if (!canSubmit || project.status !== "active" || !draftVersion) continue;
    const prefix = state.orgId + ":" + project.id;
    allowed.set(prefix + ":new", draftVersion);
    for (const thread of state.threads) {
      const detail = state.details[thread.id];
      if (thread.projectId === project.id && thread.canSubmit && !thread.inFlight &&
          detail?.status !== "not_found" && !detail?.paginationDenied) {
        allowed.set(prefix + ":thread:" + thread.id, draftVersion + ":" + thread.updatedAt);
      }
    }
  }
  return allowed;
}

export function reconcileTabDrafts(session: string, org: string, allowed: Map<string, string>, scope: string | null, draftRevision?: string, original?: string) {
  const all = read(session);
  const rows = all.filter(row => !row.scope.startsWith(org + ":") || (allowed.get(row.scope) === row.version &&
    (row.scope !== scope || (row.draftRevision === draftRevision && (original === undefined || !!draftRevision)))));
  if (rows.length !== all.length) write(session, rows);
  const match = rows.find(row => row.scope === scope && allowed.get(row.scope) === row.version);
  if (match) return { text: match.text ?? original ?? "", image: match.image, scenario: null, version: match.version, saved: match.saved };
}
