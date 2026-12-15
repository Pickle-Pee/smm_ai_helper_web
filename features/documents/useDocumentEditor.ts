import { useCallback, useEffect, useRef, useState } from "react";
import type { DocumentApi } from "@/lib/api/v2/cabinet";
import { isWebApiError } from "@/lib/api/v2/errors";
import { applyDocumentAiCandidate, type DocumentAiIntent } from "./documentAi";
import { readDocumentDraft, sameFields, validDocumentFields, writeDocumentDraft, type Document, type DocumentFields } from "./drafts";

export function documentError(error: unknown, fallback: string) {
  if (isWebApiError(error)) {
    switch (error.code) {
      case "stale_document": return "У документа есть более новая версия.";
      case "not_found": return "Документ или проект недоступен.";
      case "forbidden": return "У вашей роли нет права на это действие.";
      case "feature_disabled": return "Работа с документами пока недоступна.";
      case "invalid_request": return "Проверьте название и содержимое документа.";
    }
  }
  return fallback;
}

export function assertDocumentScope(document: Document, id: string, projectId: string, orgId: string) {
  if (document.id !== id || document.project_id !== projectId || document.org_id !== orgId) throw new Error("Document scope mismatch");
  if (typeof document.title !== "string" || typeof document.markdown !== "string" ||
    !Number.isSafeInteger(document.version) || document.version < 1) throw new Error("Invalid document data");
  return document;
}

type State = {
  document: Document;
  fields: DocumentFields;
  draftVersion: number;
  phase: "idle" | "saving" | "error" | "conflict" | "checking" | "restoring" | "deleting";
  storageFailed?: boolean;
  error?: string;
};

function fieldsOf({ title, markdown }: DocumentFields) {
  return { title, markdown };
}

export function useDocumentEditor(api: DocumentApi, initial: Document, userId: number, onSaved: (document: Document) => void) {
  const [state, setState] = useState<State>(() => {
    const recovered = readDocumentDraft(userId, initial);
    return {
      document: initial,
      fields: fieldsOf(recovered ?? initial),
      draftVersion: recovered?.version ?? initial.version,
      phase: recovered && recovered.version !== initial.version ? "conflict" : "idle",
    };
  });
  const current = useRef(state);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const set = useCallback((next: State) => {
    if (!mounted.current) return;
    const dirty = !sameFields(next.document, next.fields);
    const storageFailed = !writeDocumentDraft(userId, initial, dirty ? { ...next.fields, version: next.draftVersion } : undefined);
    current.current = { ...next, storageFailed: dirty && storageFailed };
    setState(current.current);
  }, [initial, userId]);

  function update(fields: DocumentFields) {
    const { phase } = current.current;
    set({ ...current.current, fields, phase: phase === "error" ? "idle" : phase });
  }

  const checkLatest = useCallback(async (attempt: State, accepted?: DocumentFields) => {
    const latest = assertDocumentScope(await api.getDocument(attempt.document.id), initial.id, initial.project_id, initial.org_id);
    const editedWhileSaving = !sameFields(current.current.fields, attempt.fields);
    if (accepted && sameFields(latest, accepted)) {
      set({
        document: latest, fields: editedWhileSaving ? current.current.fields : fieldsOf(latest),
        draftVersion: latest.version, phase: "idle",
      });
      if (mounted.current) onSaved(latest);
    } else {
      set({ ...current.current, document: latest, phase: "conflict" });
    }
  }, [api, initial, onSaved, set]);

  const save = useCallback(async () => {
    const attempt = current.current;
    if ((attempt.phase !== "idle" && attempt.phase !== "error") || !attempt.document.can_edit ||
      sameFields(attempt.document, attempt.fields) || !validDocumentFields(attempt.fields)) return;
    const fields = { ...attempt.fields, title: attempt.fields.title.trim() };
    set({ ...attempt, phase: "saving" });
    try {
      const updated = assertDocumentScope(await api.saveDocument(attempt.document.id, {
        ...fields, expected_version: attempt.draftVersion,
      }), initial.id, initial.project_id, initial.org_id);
      set({
        document: updated,
        fields: sameFields(current.current.fields, attempt.fields) ? fieldsOf(updated) : current.current.fields,
        draftVersion: updated.version,
        phase: "idle",
      });
      if (mounted.current) onSaved(updated);
    } catch (error) {
      if (isWebApiError(error) && (error.code === "stale_document" || error.outcomeUnknown)) {
        try {
          await checkLatest(attempt, fields);
          // If the server still has the same version on a lost response, a retry remains safe.
          if (current.current.phase === "conflict" && current.current.document.version === attempt.draftVersion && error.code !== "stale_document") {
            set({ ...current.current, phase: "error", error: "Не удалось подтвердить сохранение. Попробуйте ещё раз." });
          }
          return;
        } catch {
          set({ ...current.current, phase: "error", error: "Не удалось проверить актуальную версию. Попробуйте сохранить ещё раз." });
          return;
        }
      }
      set({ ...current.current, phase: "error", error: documentError(error, "Не удалось сохранить документ. Черновик остаётся в редакторе.") });
    }
  }, [api, checkLatest, initial, onSaved, set]);

  const dirty = !sameFields(state.document, state.fields);
  const canSave = state.document.can_edit && dirty && validDocumentFields(state.fields)
    && (state.phase === "idle" || state.phase === "error");
  useEffect(() => {
    if (!canSave || state.phase !== "idle") return;
    const timeout = window.setTimeout(() => { void save(); }, 900);
    return () => window.clearTimeout(timeout);
  }, [canSave, save, state.fields, state.phase]);
  useEffect(() => {
    if (!dirty) return;
    function preventLoss(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", preventLoss);
    return () => window.removeEventListener("beforeunload", preventLoss);
  }, [dirty]);

  function resolveConflict(keepDraft: boolean) {
    const value = current.current;
    set({ ...value, fields: keepDraft ? value.fields : fieldsOf(value.document), draftVersion: value.document.version, phase: "idle" });
  }

  const restoreTarget = useRef<number | null>(null);
  async function checkRestore() {
    const attempt = current.current;
    if (attempt.phase !== "checking") return;
    set({ ...attempt, phase: "restoring" });
    try {
      const latest = assertDocumentScope(await api.getDocument(initial.id), initial.id, initial.project_id, initial.org_id);
      if (latest.version < attempt.document.version) throw new Error("Invalid document version");
      if (latest.version === attempt.document.version + 1 && restoreTarget.current !== null) {
        const revision = await api.getDocumentVersion(initial.id, latest.version);
        if (revision.version === latest.version && revision.restored_from === restoreTarget.current && sameFields(revision, latest)) {
          set({ document: latest, fields: fieldsOf(latest), draftVersion: latest.version, phase: "idle" });
          if (mounted.current) onSaved(latest);
          return;
        }
      }
      set({ document: latest, fields: fieldsOf(latest), draftVersion: latest.version, phase: "error",
        error: "Загружена версия " + latest.version + ". Проверьте историю изменений перед восстановлением." });
      if (mounted.current) onSaved(latest);
    } catch (reason) {
      set({ ...attempt, phase: "checking", error: documentError(reason, "Не удалось проверить версию. Проверьте подключение.") });
    }
  }

  async function mutate(phase: "restoring" | "deleting", action: () => Promise<Document | void>, onRemove?: () => void) {
    const attempt = current.current;
    if ((attempt.phase !== "idle" && attempt.phase !== "error") ||
      !attempt.document.can_edit || !sameFields(attempt.fields, attempt.document)) return false;
    set({ ...attempt, phase });
    try {
      const updated = await action();
      if (!mounted.current) return false;
      if (phase === "restoring" && (!updated || updated.version !== attempt.document.version + 1)) {
        throw new Error("Unexpected restore response");
      }
      if (updated) {
        assertDocumentScope(updated, initial.id, initial.project_id, initial.org_id);
        set({ document: updated, fields: fieldsOf(updated), draftVersion: updated.version, phase: "idle" });
        onSaved(updated);
      } else {
        writeDocumentDraft(userId, initial);
        onRemove?.();
      }
      return true;
    } catch (error) {
      if (phase === "restoring" && (!isWebApiError(error) || error.outcomeUnknown || (error.status ?? 0) >= 500 || error.code === "stale_document")) {
        if (!mounted.current) return false;
        if (isWebApiError(error) && error.code === "stale_document") restoreTarget.current = null;
        set({ ...attempt, phase: "checking" });
        await checkRestore();
        return false;
      }
      if (isWebApiError(error) && (error.code === "stale_document" || error.outcomeUnknown)) {
        try {
          const latest = assertDocumentScope(await api.getDocument(initial.id), initial.id, initial.project_id, initial.org_id);
          set({ document: latest, fields: fieldsOf(latest), draftVersion: latest.version, phase: "error",
            error: "Проверьте актуальную версию перед повтором действия." });
          if (mounted.current) onSaved(latest);
          return false;
        } catch (readError) {
          if (phase === "deleting" && isWebApiError(readError) && readError.code === "not_found" && mounted.current) {
            writeDocumentDraft(userId, initial);
            onRemove?.();
            return true;
          }
        }
      }
      set({ ...current.current, phase: "error", error: documentError(error, "Не удалось выполнить действие. Повторите попытку.") });
      return false;
    }
  }

  async function applySuggestion(intent: DocumentAiIntent) {
    const latest = assertDocumentScope(await api.getDocument(initial.id), initial.id, initial.project_id, initial.org_id);
    const value = current.current;
    const updated = applyDocumentAiCandidate(latest, intent);
    if (!updated || !mounted.current || value.phase !== "idle" || latest.version !== value.document.version ||
      !sameFields(value.fields, latest)) return false;
    set({ ...value, document: latest, fields: updated, draftVersion: latest.version });
    void save();
    return true;
  }

  return {
    ...state, dirty, canSave,
    update, save, resolveConflict, applySuggestion, checkRestore,
    restore: (version: number) => mutate("restoring", () => {
      restoreTarget.current = version;
      return api.restoreDocumentVersion(initial.id, version, current.current.document.version);
    }),
    remove: (onRemove: () => void) => mutate("deleting", () => api.deleteDocument(initial.id, current.current.document.version), onRemove),
  };
}
