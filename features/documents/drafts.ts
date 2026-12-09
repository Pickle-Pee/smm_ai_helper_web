import type { Schemas } from "@/lib/api/v2/types";

export type DocumentFields = { title: string; markdown: string };
export type DocumentDraft = DocumentFields & { version: number };
export type Document = Schemas["Document"];

const PREFIX = "brenvio:document-draft:";

function userPrefix(userId: number) {
  return PREFIX + userId + ":";
}

function draftKey(userId: number, scope: Pick<Document, "org_id" | "project_id" | "id">) {
  return userPrefix(userId) + [scope.org_id, scope.project_id, scope.id].join(":");
}

export function sameFields(left: DocumentFields, right: DocumentFields) {
  return left.title === right.title && left.markdown === right.markdown;
}

export function validDocumentFields({ title, markdown }: DocumentFields) {
  return title.trim().length > 0 && [...title.trim()].length <= 200 && [...markdown].length <= 100_000
    && !/[\x00\uD800-\uDFFF]/u.test(title) && !/[\x00\uD800-\uDFFF]/u.test(markdown);
}

export function readDocumentDraft(userId: number, document: Document): DocumentDraft | undefined {
  try {
    const raw = sessionStorage.getItem(draftKey(userId, document));
    if (!raw) return;
    const value = JSON.parse(raw) as DocumentDraft;
    if (Number.isSafeInteger(value.version) && value.version > 0 &&
      typeof value.title === "string" && typeof value.markdown === "string" && !sameFields(value, document)) return value;
    sessionStorage.removeItem(draftKey(userId, document));
  } catch {
    // Browsers can deny storage. A server save still works.
  }
}

export function writeDocumentDraft(userId: number, document: Document, draft?: DocumentDraft) {
  try {
    const key = draftKey(userId, document);
    if (draft) sessionStorage.setItem(key, JSON.stringify(draft));
    else sessionStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function clearDocumentDrafts(userId: number) {
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index);
      if (key?.startsWith(userPrefix(userId))) sessionStorage.removeItem(key);
    }
  } catch {
    // There is no local draft to remove if browser storage is disabled.
  }
}
