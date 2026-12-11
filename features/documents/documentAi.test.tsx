// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocumentApi } from "@/lib/api/v2/cabinet";
import { DocumentEditor } from "./DocumentEditor";
import type { Document } from "./drafts";
import { applyDocumentAiCandidate, clearDocumentAiIntents, documentAiPrompt, newDocumentAiIntent, readDocumentAiIntent, saveDocumentAiIntent } from "./documentAi";

const initial: Document = {
  schema_version: "web_api.v2", id: "document", project_id: "project", org_id: "organization", version: 3,
  title: "Текст", markdown: "До. Старый фрагмент. После.", created_by: 7, created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z", can_edit: true, source_result_id: null, source_payload_sha256: null,
};
const selected = "Старый фрагмент";
const candidate = "Новый фрагмент";
const start = initial.markdown.indexOf(selected);
const end = start + selected.length;
const replacement = initial.markdown.replace(selected, candidate);

function proposal() {
  const intent = newDocumentAiIntent(initial, "rewrite", start, end);
  if (!intent) throw new Error("Missing test intent");
  return { ...intent, candidate, threadId: "thread" };
}

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe("document AI Workspace handoff", () => {
  it("scopes the pending selection to the account and organization, expires it and clears it on logout", () => {
    const intent = proposal();
    expect(documentAiPrompt(intent)).toContain(selected);
    expect(documentAiPrompt(intent)).not.toContain("После.");
    expect(saveDocumentAiIntent(7, intent)).toBe(true);
    expect(readDocumentAiIntent(8, initial.org_id, intent.id)).toBeUndefined();
    expect(readDocumentAiIntent(7, "other-organization", intent.id)).toBeUndefined();
    expect(readDocumentAiIntent(7, initial.org_id, intent.id)).toEqual(intent);
    expect(readDocumentAiIntent(7, initial.org_id, "missing")).toBeUndefined();
    saveDocumentAiIntent(7, { ...intent, expires: Date.now() - 1 });
    expect(readDocumentAiIntent(7, initial.org_id, intent.id)).toBeUndefined();
    saveDocumentAiIntent(7, intent);
    clearDocumentAiIntents(7);
    expect(readDocumentAiIntent(7, initial.org_id, intent.id)).toBeUndefined();
  });

  it("applies only the original selection, on the same document and version", () => {
    const intent = proposal();
    expect(applyDocumentAiCandidate(initial, intent)).toEqual({ title: initial.title, markdown: replacement });
    expect(applyDocumentAiCandidate({ ...initial, version: 4 }, intent)).toBeUndefined();
    expect(applyDocumentAiCandidate({ ...initial, project_id: "foreign" }, intent)).toBeUndefined();
    expect(applyDocumentAiCandidate({ ...initial, id: "wrong-document" }, intent)).toBeUndefined();
    expect(applyDocumentAiCandidate({ ...initial, can_edit: false }, intent)).toBeUndefined();
    expect(applyDocumentAiCandidate({ ...initial, markdown: "Другое содержимое" }, intent)).toBeUndefined();
  });

  it("shows both versions and saves after explicit acceptance and a fresh server version check", async () => {
    const intent = proposal();
    saveDocumentAiIntent(7, intent);
    const getDocument = vi.fn().mockResolvedValue(initial);
    const saveDocument = vi.fn().mockResolvedValue({ ...initial, version: 4, markdown: replacement });
    const api = { getDocument, saveDocument } as unknown as DocumentApi;
    render(<DocumentEditor initial={initial} api={api} userId={7} suggestionId={intent.id} onSaved={vi.fn()} onRemove={vi.fn()} />);
    expect(screen.getByText(selected)).toBeTruthy();
    expect(screen.getByText(candidate)).toBeTruthy();
    expect(getDocument).not.toHaveBeenCalled();
    expect(saveDocument).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Применить к документу" }));
    await waitFor(() => expect(saveDocument).toHaveBeenCalledWith(initial.id, {
      title: initial.title, markdown: replacement, expected_version: 3,
    }));
    expect(getDocument).toHaveBeenCalledWith(initial.id);
  });

  it("keeps the existing text and suggestion when the server version advanced", async () => {
    const intent = proposal();
    saveDocumentAiIntent(7, intent);
    const api = { getDocument: vi.fn().mockResolvedValue({ ...initial, version: 4 }), saveDocument: vi.fn() } as unknown as DocumentApi;
    render(<DocumentEditor initial={initial} api={api} userId={7} suggestionId={intent.id} onSaved={vi.fn()} onRemove={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Применить к документу" }));
    expect(await screen.findByText("Документ изменился. Откройте актуальную версию и начните новый запрос.")).toBeTruthy();
    expect(api.saveDocument).not.toHaveBeenCalled();
    expect(readDocumentAiIntent(7, initial.org_id, intent.id)?.candidate).toBe(candidate);
  });
});
