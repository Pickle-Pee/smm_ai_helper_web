import type { Document } from "./drafts";
import { validDocumentFields } from "./drafts";

export const editInstructions = {
  shorten: { label: "Сократить", prompt: "Сократи текст, сохрани основные мысли и факты." },
  expand: { label: "Расширить", prompt: "Расширь текст, сохрани его цель, факты и форматирование." },
  rewrite: { label: "Переформулировать", prompt: "Переформулируй текст ясно и естественно, сохрани смысл и форматирование." },
  style: { label: "Изменить стиль", prompt: "Перепиши текст в деловом и понятном стиле, сохрани факты и Markdown." },
  audience: { label: "Адаптировать под аудиторию", prompt: "Адаптируй текст под целевую аудиторию, указанную в контексте этого бренда." },
} as const;

export type EditInstruction = keyof typeof editInstructions;

export type DocumentAiIntent = {
  id: string;
  projectId: string;
  orgId: string;
  documentId: string;
  version: number;
  start: number;
  end: number;
  source: string;
  instruction: EditInstruction;
  expires: number;
  threadId?: string;
  candidate?: string;
};

const prefix = (userId: number) => "brenvio:document-ai:" + userId + ":";
const ttl = 60 * 60 * 1000;
export const DOCUMENT_AI_PROMPT_LIMIT = 12_000;

export function documentAiPrompt(intent: Pick<DocumentAiIntent, "instruction" | "source">) {
  return editInstructions[intent.instruction].prompt
    + " Верни только готовый к вставке текст в Markdown, без комментариев и без обрамления блоком кода."
    + "\n\nТекст для редактирования\n\n" + intent.source;
}

export function newDocumentAiIntent(document: Document, instruction: EditInstruction, start: number, end: number): DocumentAiIntent | undefined {
  const source = document.markdown.slice(start, end);
  if (!source.trim() || [...documentAiPrompt({ instruction, source })].length > DOCUMENT_AI_PROMPT_LIMIT) return;
  return {
    id: crypto.randomUUID(), orgId: document.org_id, projectId: document.project_id, documentId: document.id,
    version: document.version, start, end, instruction, source, expires: Date.now() + ttl,
  };
}

export function saveDocumentAiIntent(userId: number, intent: DocumentAiIntent) {
  try {
    sessionStorage.setItem(prefix(userId) + intent.id, JSON.stringify(intent));
    return true;
  } catch {
    return false;
  }
}

export function readDocumentAiIntent(userId: number, orgId: string, id: string | null) {
  if (!id) return;
  try {
    const key = prefix(userId) + id;
    const raw = sessionStorage.getItem(key);
    if (!raw) return;
    const intent = JSON.parse(raw) as DocumentAiIntent;
    if (intent.expires <= Date.now()) {
      sessionStorage.removeItem(key);
      return;
    }
    if (intent.orgId === orgId && intent.id === id && Object.hasOwn(editInstructions, intent.instruction)) return intent;
  } catch {
    // Storage is private to the tab and may be denied by the browser.
  }
}

export function clearDocumentAiIntents(userId: number, intentId?: string) {
  try {
    if (intentId) {
      sessionStorage.removeItem(prefix(userId) + intentId);
      return;
    }
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index);
      if (key?.startsWith(prefix(userId))) sessionStorage.removeItem(key);
    }
  } catch {
    // Storage can be disabled or cleared.
  }
}

export function applyDocumentAiCandidate(document: Document, intent: DocumentAiIntent) {
  if (intent.orgId !== document.org_id || intent.projectId !== document.project_id || intent.documentId !== document.id ||
    intent.version !== document.version || !document.can_edit || intent.expires <= Date.now()
    || !intent.candidate?.trim() || document.markdown.slice(intent.start, intent.end) !== intent.source) return;
  const markdown = document.markdown.slice(0, intent.start) + intent.candidate + document.markdown.slice(intent.end);
  const fields = { title: document.title, markdown };
  if (validDocumentFields(fields)) return fields;
}
