// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocumentApi } from "@/lib/api/v2/cabinet";
import { WebApiError } from "@/lib/api/v2/errors";
import { clearDocumentDrafts, readDocumentDraft, type Document } from "./drafts";
import { useDocumentEditor } from "./useDocumentEditor";

const initial: Document = {
  schema_version: "web_api.v2", id: "document", project_id: "project", org_id: "organization",
  title: "Текст", markdown: "Старая версия", version: 1, created_by: 7, created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z", can_edit: true, source_result_id: null, source_payload_sha256: null,
};
const stale = () => new WebApiError({ kind: "http", operation: "saveDocument", status: 409, code: "stale_document" });

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.useRealTimers();
});

describe("document editor concurrency and draft recovery", () => {
  it("autosaves the submitted version and preserves typing during a pending save", async () => {
    vi.useFakeTimers();
    const submitted = { ...initial, version: 2, markdown: "Первое изменение" };
    let complete!: (document: Document) => void;
    const saveDocument = vi.fn()
      .mockImplementationOnce(() => new Promise<Document>((resolve) => { complete = resolve; }))
      .mockResolvedValueOnce({ ...submitted, version: 3, markdown: "Следующее изменение" });
    const onSaved = vi.fn();
    const api = { saveDocument } as unknown as DocumentApi;
    const { result } = renderHook(() => useDocumentEditor(api, initial, 7, onSaved));
    act(() => result.current.update({ title: initial.title, markdown: submitted.markdown }));
    await act(async () => vi.advanceTimersByTimeAsync(900));
    expect(saveDocument).toHaveBeenLastCalledWith(initial.id, {
      title: initial.title, markdown: submitted.markdown, expected_version: 1,
    });
    act(() => result.current.update({ title: initial.title, markdown: "Следующее изменение" }));
    await act(async () => { complete(submitted); });
    expect(result.current.fields.markdown).toBe("Следующее изменение");
    expect(readDocumentDraft(7, initial)).toMatchObject({ version: 2, markdown: "Следующее изменение" });
    await act(async () => vi.advanceTimersByTimeAsync(900));
    expect(saveDocument).toHaveBeenLastCalledWith(initial.id, {
      title: initial.title, markdown: "Следующее изменение", expected_version: 2,
    });
    expect(result.current.dirty).toBe(false);
    expect(readDocumentDraft(7, initial)).toBeUndefined();
  });

  it("recovers a tab-scoped draft after refresh without silently overwriting a newer version", async () => {
    vi.useFakeTimers();
    const remote = { ...initial, version: 2, markdown: "Другая вкладка" };
    const saveDocument = vi.fn().mockResolvedValue({ ...remote, version: 3, markdown: "Черновик" });
    const api = { saveDocument } as unknown as DocumentApi;
    const onSaved = vi.fn();
    const beforeRefresh = renderHook(() => useDocumentEditor(api, initial, 7, onSaved));
    act(() => beforeRefresh.result.current.update({ title: initial.title, markdown: "Черновик" }));
    expect(readDocumentDraft(8, initial)).toBeUndefined();
    expect(readDocumentDraft(7, { ...initial, project_id: "other-project" })).toBeUndefined();
    beforeRefresh.unmount();
    const { result } = renderHook(() => useDocumentEditor(api, remote, 7, onSaved));
    expect(result.current.phase).toBe("conflict");
    expect(result.current.document.markdown).toBe("Другая вкладка");
    expect(result.current.fields.markdown).toBe("Черновик");
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(saveDocument).not.toHaveBeenCalled();
    act(() => result.current.resolveConflict(true));
    await act(async () => vi.advanceTimersByTimeAsync(900));
    expect(saveDocument).toHaveBeenCalledWith(initial.id, {
      title: initial.title, markdown: "Черновик", expected_version: 2,
    });
  });

  it("checks a stale save response without repeating a write when the server already has the desired content", async () => {
    const remote = { ...initial, version: 2, markdown: "Уже сохранено" };
    const saveDocument = vi.fn().mockRejectedValue(stale());
    const getDocument = vi.fn().mockResolvedValue(remote);
    const api = { saveDocument, getDocument } as unknown as DocumentApi;
    const onSaved = vi.fn();
    const { result } = renderHook(() => useDocumentEditor(api, initial, 7, onSaved));
    act(() => result.current.update({ title: initial.title, markdown: remote.markdown }));
    await act(async () => result.current.save());
    expect(saveDocument).toHaveBeenCalledTimes(1);
    expect(getDocument).toHaveBeenCalledWith(initial.id);
    expect(result.current.phase).toBe("idle");
    expect(result.current.document).toEqual(remote);
    expect(result.current.dirty).toBe(false);
  });

  it("preserves rejected changes and can explicitly discard them or clear them on logout", async () => {
    const remote = { ...initial, version: 2, markdown: "Чужая правка" };
    const saveDocument = vi.fn().mockRejectedValue(stale());
    const getDocument = vi.fn().mockResolvedValue(remote);
    const api = { saveDocument, getDocument } as unknown as DocumentApi;
    const onSaved = vi.fn();
    const { result } = renderHook(() => useDocumentEditor(api, initial, 7, onSaved));
    act(() => result.current.update({ title: initial.title, markdown: "Черновик" }));
    await act(async () => result.current.save());
    expect(result.current.phase).toBe("conflict");
    expect(readDocumentDraft(7, remote)?.markdown).toBe("Черновик");
    act(() => result.current.resolveConflict(false));
    expect(result.current.fields.markdown).toBe(remote.markdown);
    act(() => result.current.update({ title: initial.title, markdown: "Новый черновик" }));
    clearDocumentDrafts(7);
    expect(readDocumentDraft(7, remote)).toBeUndefined();
  });


  it("reconciles an interrupted restore with read-only checks and blocks a second write", async () => {
    const restored = { ...initial, version: 4, title: "Восстановлено" };
    const restoreDocumentVersion = vi.fn().mockRejectedValue(new WebApiError({
      kind: "network", operation: "restoreDocumentVersion", status: null, code: null,
    }));
    const getDocument = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(restored);
    const getDocumentVersion = vi.fn().mockResolvedValue({ ...restored, restored_from: 2 });
    const api = { restoreDocumentVersion, getDocument, getDocumentVersion } as unknown as DocumentApi;
    const onSaved = vi.fn();
    const { result } = renderHook(() => useDocumentEditor(api, { ...initial, version: 3 }, 7, onSaved));
    await act(async () => { await result.current.restore(2); });
    expect(result.current.phase).toBe("checking");
    await act(async () => { expect(await result.current.restore(2)).toBe(false); });
    await act(async () => { await result.current.checkRestore(); });
    expect(result.current.phase).toBe("idle");
    expect(result.current.document).toEqual(restored);
    expect(result.current.fields.title).toBe(restored.title);
    expect(getDocumentVersion).toHaveBeenCalledWith(initial.id, 4);
    expect(restoreDocumentVersion).toHaveBeenCalledOnce();
    expect(onSaved).toHaveBeenCalledWith(restored);
  });

  it("keeps the previous content when restore data is incomplete and access is revoked", async () => {
    const api = {
      restoreDocumentVersion: async () => ({ ...initial, version: 4, title: undefined }),
      getDocument: vi.fn().mockRejectedValue(new WebApiError({ kind: "http", operation: "getDocument", status: 404, code: "not_found" })),
    } as unknown as DocumentApi;
    const { result } = renderHook(() => useDocumentEditor(api, { ...initial, version: 3 }, 7, vi.fn()));
    await act(async () => { await result.current.restore(2); });
    expect(result.current.fields.title).toBe(initial.title);
    expect(result.current.error).toContain("недоступен");
    expect(result.current.phase).toBe("checking");
  });

  it("shows a newer competing version without replaying the restore", async () => {
    const newer = { ...initial, version: 5, markdown: "Другая вкладка" };
    const restoreDocumentVersion = vi.fn().mockRejectedValue(stale());
    const api = { restoreDocumentVersion, getDocument: async () => newer } as unknown as DocumentApi;
    const { result } = renderHook(() => useDocumentEditor(api, { ...initial, version: 3 }, 7, vi.fn()));
    await act(async () => { await result.current.restore(2); });
    expect(result.current.document).toEqual(newer);
    expect(result.current.error).toContain("версия 5");
    expect(restoreDocumentVersion).toHaveBeenCalledOnce();
  });
  it("requires a clean editable version before restore or deletion", async () => {
    const restored = { ...initial, version: 4, title: "Восстановлено" };
    const restoreDocumentVersion = vi.fn().mockResolvedValue(restored);
    const deleteDocument = vi.fn().mockResolvedValue(undefined);
    const api = { restoreDocumentVersion, deleteDocument } as unknown as DocumentApi;
    const onSaved = vi.fn();
    const onRemove = vi.fn();
    const { result } = renderHook(() => useDocumentEditor(api, { ...initial, version: 3 }, 7, onSaved));
    act(() => result.current.update({ ...initial, markdown: "Несохранённый черновик" }));
    await act(async () => { expect(await result.current.restore(1)).toBe(false); });
    expect(restoreDocumentVersion).not.toHaveBeenCalled();
    act(() => result.current.update(initial));
    await act(async () => { expect(await result.current.restore(1)).toBe(true); });
    expect(restoreDocumentVersion).toHaveBeenCalledWith(initial.id, 1, 3);
    await act(async () => { expect(await result.current.remove(onRemove)).toBe(true); });
    expect(deleteDocument).toHaveBeenCalledWith(initial.id, 4);
    expect(onRemove).toHaveBeenCalledOnce();
  });
});
