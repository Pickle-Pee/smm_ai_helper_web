import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { WebApiV2Client } from "@/lib/api/v2/http-client";

const project = "eff9d746-0239-4560-b18b-c707a80fa9b2";
const document = "f92ba6aa-f4d2-4856-8840-38240c5420b8";
const key = randomUUID();
const headers = { "content-type": "application/json" };
const envelope = { schema_version: "web_api.v2" };

describe("authenticated project document transport", () => {
  it("uses version guards, CSRF, same-origin cookies and idempotent source-linked creation", async () => {
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("/csrf")) return Response.json({ ...envelope, csrf_token: "x".repeat(32) });
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      return Response.json(envelope);
    });
    const api = new WebApiV2Client({ fetch });
    const source = { title: "Стратегия", markdown: "## План", source_result_id: key };
    await api.createDocument(project, source, key);
    await api.saveDocument(document, { title: source.title, markdown: source.markdown, expected_version: 2 });
    await api.restoreDocumentVersion(document, 1, 3);
    await api.deleteDocument(document, 4);
    const writes = fetch.mock.calls.filter(([, init]) => init.method !== "GET");
    expect(writes.map(([url, init]) => [url, init.method, init.body ? JSON.parse(String(init.body)) : null])).toEqual([
      ["/api/v2/projects/" + project + "/documents", "POST", source],
      ["/api/v2/documents/" + document, "PUT", { title: source.title, markdown: source.markdown, expected_version: 2 }],
      ["/api/v2/documents/" + document + "/versions/1/restore", "POST", { expected_version: 3 }],
      ["/api/v2/documents/" + document + "?expected_version=4", "DELETE", null],
    ]);
    for (const [, init] of writes) {
      expect(init).toMatchObject({ credentials: "same-origin", cache: "no-store", redirect: "error", headers: { "X-CSRF-Token": "x".repeat(32) } });
      expect(init.headers).not.toHaveProperty("X-Telegram-User-ID");
    }
    expect(writes[0][1].headers).toHaveProperty("Idempotency-Key", key);
  });

  it("preserves binary exports and rejects mismatched success content and typed API errors", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(new Uint8Array([37, 80, 68, 70, 0, 255]), { headers: { "content-type": "application/pdf" } }))
      .mockResolvedValueOnce(new Response("<html>Portal</html>", { headers: { "content-type": "text/html" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ...envelope, kind: "ERROR", code: "not_found", request_id: key }), { status: 404, headers }));
    const api = new WebApiV2Client({ fetch });
    const file = await api.exportDocument(document, "pdf");
    expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([37, 80, 68, 70, 0, 255]);
    expect(fetch).toHaveBeenCalledWith("/api/v2/documents/" + document + "/export?format=pdf", expect.objectContaining({ method: "GET", credentials: "same-origin" }));
    await expect(api.exportDocument(document, "docx")).rejects.toMatchObject({ kind: "invalid_response" });
    await expect(api.exportDocument(document, "markdown")).rejects.toMatchObject({ code: "not_found" });
  });

  it("keeps all document calls disabled unless the authenticated transport enables the operation", async () => {
    const fetch = vi.fn();
    const api = new WebApiV2Client({ fetch, allowedOperations: ["getMe"] });
    await expect(api.listDocuments(project)).rejects.toThrow("unavailable");
    expect(fetch).not.toHaveBeenCalled();
  });
});
