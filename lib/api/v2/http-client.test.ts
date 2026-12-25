import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebApiV2Client, assertSameOriginBasePath, type FetchLike } from "./http-client";
import { WebApiError } from "./errors";
import { fixtures } from "./fixtures";

/* ---------------- fake fetch ---------------- */

interface Recorded {
  url: string;
  init: RequestInit;
  headers: Record<string, string>;
  body: unknown;
}

type Responder = (req: Recorded) => Response | Promise<Response>;

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store", ...headers },
  });
}

function fakeFetch(...responders: Responder[]) {
  const calls: Recorded[] = [];
  let i = 0;
  const fetch: FetchLike = async (url, init) => {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => (headers[k] = v));
    const rec: Recorded = { url, init, headers, body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(rec);
    const responder = responders[Math.min(i++, responders.length - 1)];
    return responder(rec);
  };
  return { fetch, calls };
}

const csrf = () => json(200, fixtures.responses.authCsrf());
const THREAD = "1d8f3c19-e153-5169-92a9-3b9968bfc847";

afterEach(() => {
  vi.useRealTimers();
});

describe("WebApiV2Client — transport policy", () => {
  it("uses same-origin /api/v2 paths, cookie credentials, no-store cache and refuses redirects", async () => {
    const { fetch, calls } = fakeFetch(() => json(200, fixtures.responses.me()));
    const client = new WebApiV2Client({ fetch });
    const me = await client.getMe();
    expect(me.user.id).toBe(42);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call.url).toBe("/api/v2/me");
    expect(call.init.method).toBe("GET");
    expect(call.init.credentials).toBe("same-origin");
    expect(call.init.mode).toBe("same-origin");
    expect(call.init.cache).toBe("no-store");
    expect(call.init.redirect).toBe("error");
    expect(call.headers.accept).toBe("application/json");
    // Reads carry no CSRF token and no identity header of any kind.
    expect(call.headers["x-csrf-token"]).toBeUndefined();
  });

  it("encodes path parameters and query strings", async () => {
    const { fetch, calls } = fakeFetch(() => json(200, fixtures.responses.threadMessagesClarification()));
    await new WebApiV2Client({ fetch }).listThreadMessages("a/b?c", { limit: 20, after_seq: 0 });
    expect(calls[0].url).toBe("/api/v2/threads/a%2Fb%3Fc/messages?limit=20&after_seq=0");
  });

  it("accepts only same-origin path prefixes", () => {
    expect(assertSameOriginBasePath("/api")).toBe("/api");
    expect(assertSameOriginBasePath("/api/")).toBe("/api");
    for (const bad of ["https://evil.example/api", "//evil.example/api", "api", "/../api", "http://localhost:8000"]) {
      expect(() => assertSameOriginBasePath(bad)).toThrow();
    }
    expect(() => new WebApiV2Client({ fetch: fakeFetch().fetch, basePath: "https://api.example" })).toThrow();
  });

  it("requires an injected fetch (no implicit global)", () => {
    expect(() => new WebApiV2Client({} as never)).toThrow(/injected fetch/);
  });

  it("never sends Authorization, bot token, cookies or X-Telegram-User-ID", async () => {
    const { fetch, calls } = fakeFetch(csrf, () => json(201, fixtures.responses.threadCreated()));
    const client = new WebApiV2Client({ fetch });
    const key = randomUUID();
    await client.createThread("a1f59d0c-9838-523f-a412-b7eeb76d5954", { kind: "copilot" }, { idempotencyKey: key });
    for (const call of calls) {
      const names = Object.keys(call.headers);
      expect(names).not.toContain("authorization");
      expect(names).not.toContain("x-telegram-user-id");
      expect(names).not.toContain("cookie");
      expect(JSON.stringify(call)).not.toMatch(/BOT_BACKEND_TOKEN|telegram-user/i);
    }
    expect(calls[1].headers["idempotency-key"]).toBe(key);
  });
});

describe("WebApiV2Client — CSRF", () => {
  it("preflights Telegram origin eligibility independently and only attaches through CSRF-protected POST", async () => {
    const eligibility = { schema_version: "web_api.v2", eligible: true, thread_id: null };
    const attached = { schema_version: "web_api.v2", id: THREAD, origin_channel: "telegram" };
    const history = { schema_version: "web_api.v2", thread_id: THREAD, source_public_id: "c:10342", items: [], previous_before_id: null };
    const { fetch, calls } = fakeFetch(() => json(200, eligibility), csrf, () => json(200, attached), () => json(200, history));
    const client = new WebApiV2Client({ fetch });
    const body = { source_public_id: "c:10342", confirm: true } as const;
    await expect(client.getTelegramOriginEligibility("project", body.source_public_id)).resolves.toEqual(eligibility);
    await expect(client.attachTelegramOrigin("project", body)).resolves.toEqual(attached);
    await expect(client.getTelegramOriginHistory(THREAD, { before_id: 8, limit: 20 })).resolves.toEqual(history);
    expect(calls.map(({ init, url }) => [init.method, url])).toEqual([
      ["GET", "/api/v2/projects/project/telegram-origin?source_public_id=c%3A10342"],
      ["GET", "/api/v2/auth/csrf"],
      ["POST", "/api/v2/projects/project/telegram-origin"],
      ["GET", "/api/v2/threads/" + THREAD + "/telegram-origin?before_id=8&limit=20"],
    ]);
    expect(calls[2].body).toEqual(body);
    expect(calls[2].headers["x-csrf-token"]).toBe(fixtures.responses.authCsrf().csrf_token);
    expect(calls[2].init.credentials).toBe("same-origin");
    expect(calls[2].headers["x-telegram-user-id"]).toBeUndefined();
  });

  it("uses a separate authenticated endpoint for Telegram continuation consent", async () => {
    const off = { schema_version: "web_api.v2", active: false };
    const on = { ...off, active: true };
    const { fetch, calls } = fakeFetch(() => json(200, off), csrf, () => json(200, on), () => new Response(null, { status: 204 }));
    const client = new WebApiV2Client({ fetch });
    await expect(client.getTelegramContinuation(THREAD)).resolves.toEqual(off);
    await expect(client.setTelegramContinuation(THREAD)).resolves.toEqual(on);
    await expect(client.removeTelegramContinuation(THREAD)).resolves.toBeUndefined();
    const path = "/api/v2/threads/" + THREAD + "/telegram-continuation";
    expect(calls.map(({ init, url }) => [init.method, url])).toEqual([
      ["GET", path], ["GET", "/api/v2/auth/csrf"], ["PUT", path], ["DELETE", path],
    ]);
    expect(calls[0].headers["x-csrf-token"]).toBeUndefined();
    for (const call of calls.slice(2)) {
      expect(call.headers["x-csrf-token"]).toBe(fixtures.responses.authCsrf().csrf_token);
      expect(call.init.credentials).toBe("same-origin");
      expect(call.body).toBeUndefined();
      expect(call.headers["x-telegram-user-id"]).toBeUndefined();
    }
  });

  it("renames and removes a thread through authenticated same-origin writes", async () => {
    const updated = { ...fixtures.responses.threadCreated(), title: "Обновлённый диалог" };
    const { fetch, calls } = fakeFetch(csrf, () => json(200, updated), () => new Response(null, { status: 204 }));
    const client = new WebApiV2Client({ fetch });
    await expect(client.renameThread(THREAD, { title: updated.title })).resolves.toEqual(updated);
    await expect(client.removeThread(THREAD)).resolves.toBeUndefined();
    expect(calls.slice(1).map(({ init, url, body }) => [init.method, url, body])).toEqual([
      ["PATCH", `/api/v2/threads/${THREAD}`, { title: updated.title }],
      ["DELETE", `/api/v2/threads/${THREAD}`, undefined],
    ]);
    expect(calls.slice(1).every((call) => call.headers["x-csrf-token"] === fixtures.responses.authCsrf().csrf_token)).toBe(true);
  });

  it("blocks workspace operations in the real cabinet before they reach fetch", async () => {
    const { fetch, calls } = fakeFetch();
    const client = new WebApiV2Client({ fetch, allowedOperations: ["getMe"] });
    await expect(client.listThreads("p1")).rejects.toThrow(/unavailable in the authenticated cabinet/);
    await expect(client.submitMessage(THREAD, fixtures.requests.calculation())).rejects.toThrow(/unavailable in the authenticated cabinet/);
    expect(calls).toHaveLength(0);
  });

  it("forwards independent version tokens, the overwrite confirmation and the creation key", async () => {
    const { fetch, calls } = fakeFetch(
      csrf,
      () => json(201, fixtures.responses.project()),
      () => json(200, fixtures.responses.project()),
      () => json(200, fixtures.responses.projectBrand()),
      () => json(200, fixtures.responses.projectBrand()),
    );
    const client = new WebApiV2Client({ fetch });
    const key = randomUUID();
    await client.createProject("org", { name: "Проект", status: "active" }, key);
    await client.updateProject("p1", { expected_version: 2, name: "Новое название" });
    await client.updateProjectBrand("p1", { expected_version: 6, audience: "Покупатели" });
    await client.importTelegramBrand("p1", { expected_version: 7, confirm_overwrite: true });
    expect(calls.slice(1).map((call) => [call.init.method, call.url, call.body])).toEqual([
      ["POST", "/api/v2/orgs/org/projects", { name: "Проект", status: "active" }],
      ["PATCH", "/api/v2/projects/p1", { expected_version: 2, name: "Новое название" }],
      ["PATCH", "/api/v2/projects/p1/brand", { expected_version: 6, audience: "Покупатели" }],
      ["POST", "/api/v2/projects/p1/brand/import-telegram", { expected_version: 7, confirm_overwrite: true }],
    ]);
    expect(calls[1].headers["idempotency-key"]).toBe(key);
    expect(calls.slice(1).every((call) => call.headers["x-csrf-token"] === fixtures.responses.authCsrf().csrf_token)).toBe(true);
  });

  it("checks the bound account before retrying a write under a changed session", async () => {
    const other = fixtures.responses.me();
    other.user.id += 1;
    const { fetch, calls } = fakeFetch(
      () => json(200, fixtures.responses.me()), csrf, () => json(200, other),
    );
    const onUnauthenticated = vi.fn();
    const client = new WebApiV2Client({ fetch, onUnauthenticated, allowedOperations: ["getMe", "getCsrfToken", "updateProject"] });
    await client.getMe();
    await expect(client.updateProject("p1", { expected_version: 2, name: "A" })).rejects.toMatchObject({ status: 401 });
    expect(calls.map((call) => call.init.method)).toEqual(["GET", "GET", "GET"]);
    expect(onUnauthenticated).toHaveBeenCalledOnce();
  });

  it("fetches the CSRF token once and sends it on every unsafe method", async () => {
    const { fetch, calls } = fakeFetch(csrf, () => json(201, fixtures.responses.threadCreated()), () => json(201, fixtures.responses.threadCreated()));
    const client = new WebApiV2Client({ fetch });
    await client.createThread("p1", { kind: "copilot" });
    await client.createThread("p1", { kind: "copilot" });
    expect(calls.map((c) => `${c.init.method} ${c.url}`)).toEqual([
      "GET /api/v2/auth/csrf",
      "POST /api/v2/projects/p1/threads",
      "POST /api/v2/projects/p1/threads",
    ]);
    const token = fixtures.responses.authCsrf().csrf_token;
    expect(calls[1].headers["x-csrf-token"]).toBe(token);
    expect(calls[2].headers["x-csrf-token"]).toBe(token);
    expect(calls[1].headers["content-type"]).toBe("application/json");
  });

  it("uses the token from the login exchange and does not send CSRF on the exchange itself", async () => {
    const { fetch, calls } = fakeFetch(() => json(200, fixtures.responses.authExchange()), () => json(201, fixtures.responses.threadCreated()));
    const client = new WebApiV2Client({ fetch });
    const session = await client.exchangeTelegramLoginToken(fixtures.requests.authExchange());
    await client.createThread("p1", { kind: "copilot" });
    expect(calls[0].headers["x-csrf-token"]).toBeUndefined();
    expect(calls[1].headers["x-csrf-token"]).toBe(session.csrf_token);
  });

  it("after csrf_failed only an explicit second submission fetches a fresh token", async () => {
    const { fetch, calls } = fakeFetch(
      csrf,
      () => json(403, fixtures.errors.csrfFailed()),
      () => json(200, { ...fixtures.responses.authCsrf(), csrf_token: "B".repeat(43) }),
      () => json(200, fixtures.responses.messageDirect()),
    );
    const client = new WebApiV2Client({ fetch });
    const body = fixtures.requests.calculation();
    await expect(client.submitMessage(THREAD, body)).rejects.toMatchObject({ code: "csrf_failed" });
    expect(calls.map(c => c.init.method)).toEqual(["GET", "POST"]);
    const res = await client.submitMessage(fixtures.responses.messageDirect().thread_id, body);
    expect(res.httpStatus).toBe(200);
    const posts = calls.filter((c) => c.init.method === "POST");
    expect(posts).toHaveLength(2);
    expect(posts[0].body).toEqual(posts[1].body);
    expect(posts[1].headers["x-csrf-token"]).toBe("B".repeat(43));
  });

  it("does not replay a rejected Workspace submission", async () => {
    const { fetch, calls } = fakeFetch(csrf, () => json(403, fixtures.errors.csrfFailed()), csrf, () => json(403, fixtures.errors.csrfFailed()));
    const client = new WebApiV2Client({ fetch });
    await expect(client.submitMessage(THREAD, fixtures.requests.calculation())).rejects.toMatchObject({ code: "csrf_failed", status: 403 });
    expect(calls.filter((c) => c.init.method === "POST")).toHaveLength(1);
  });

  it("logout clears the in-memory token; logout without a session sends no token", async () => {
    const { fetch, calls } = fakeFetch(() => new Response(null, { status: 204 }), csrf, () => new Response(null, { status: 204 }));
    const client = new WebApiV2Client({ fetch });
    await client.logout();
    expect(calls[0].headers["x-csrf-token"]).toBeUndefined();
    await client.getCsrfToken();
    await client.logout();
    expect(calls[2].headers["x-csrf-token"]).toBe(fixtures.responses.authCsrf().csrf_token);
  });
});

describe("WebApiV2Client — typed errors", () => {
  it.each([
    [401, fixtures.errors.unauthenticated(), "unauthenticated", "reauthenticate"],
    [403, fixtures.errors.forbidden(), "forbidden", "never"],
    [404, fixtures.errors.notFoundProject(), "not_found", "never"],
    [409, fixtures.errors.threadBusy(), "thread_busy", "after_delay"],
    [409, fixtures.errors.requestConflict(), "request_conflict", "never"],
    [422, fixtures.errors.invalidRequest(), "invalid_request", "never"],
  ])("HTTP %i → %s", async (status, body, code, retry) => {
    const { fetch } = fakeFetch(() => json(status, body, { "X-Request-ID": body.request_id }));
    const err = await new WebApiV2Client({ fetch }).getProject("p1").catch((e) => e);
    expect(err).toBeInstanceOf(WebApiError);
    expect(err).toMatchObject({ kind: "http", status, code, requestId: body.request_id, operation: "getProject" });
    expect(err.retryPolicy).toBe(retry);
  });

  it("401 drops the CSRF token and notifies the app", async () => {
    const onUnauthenticated = vi.fn();
    const { fetch, calls } = fakeFetch(csrf, () => json(401, fixtures.errors.unauthenticated()), csrf, () => json(201, fixtures.responses.threadCreated()));
    const client = new WebApiV2Client({ fetch, onUnauthenticated });
    await expect(client.createThread("p1", { kind: "copilot" })).rejects.toMatchObject({ code: "unauthenticated" });
    expect(onUnauthenticated).toHaveBeenCalledTimes(1);
    await client.createThread("p1", { kind: "copilot" });
    expect(calls[2].url).toBe("/api/v2/auth/csrf"); // token re-fetched after the session ended
  });

  it("429 quota_exceeded carries Retry-After and resets_at and is never retried", async () => {
    const body = fixtures.errors.quotaExceeded();
    const { fetch, calls } = fakeFetch(csrf, () => json(429, body, { "Retry-After": "41400" }));
    const err = await new WebApiV2Client({ fetch }).submitMessage(THREAD, fixtures.requests.strategy()).catch((e) => e);
    expect(err).toMatchObject({ code: "quota_exceeded", status: 429, retryAfterSeconds: 41400, retryPolicy: "after_reset" });
    expect(err.quota?.resets_at).toBe(body.quota?.resets_at);
    expect(err.outcomeUnknown).toBe(false);
    expect(calls.filter((c) => c.init.method === "POST")).toHaveLength(1);
  });

  it("429 rate_limited prefers the body value and falls back to the Retry-After header", async () => {
    const { fetch } = fakeFetch(() => json(429, { ...fixtures.errors.rateLimited(), retry_after_seconds: null }, { "Retry-After": "12" }));
    const err = await new WebApiV2Client({ fetch }).getMe().catch((e) => e);
    expect(err).toMatchObject({ code: "rate_limited", retryAfterSeconds: 12 });
  });

  it("503 temporarily_unavailable on submit is an unknown outcome and is NOT retried", async () => {
    const { fetch, calls } = fakeFetch(csrf, () => json(503, fixtures.errors.temporarilyUnavailable(), { "Retry-After": "10" }));
    const err = await new WebApiV2Client({ fetch }).submitMessage(THREAD, fixtures.requests.strategy()).catch((e) => e);
    expect(err).toMatchObject({ kind: "http", code: "temporarily_unavailable", status: 503, retryAfterSeconds: 10, requestId: "req_fixture_0015" });
    expect(err.outcomeUnknown).toBe(true);
    expect(calls.filter((c) => c.init.method === "POST")).toHaveLength(1);
  });

  it("HTML 502 from the reverse proxy → edge temporarily_unavailable with the proxy request id", async () => {
    const { fetch } = fakeFetch(
      () => new Response("<html><body>502 Bad Gateway</body></html>", { status: 502, headers: { "Content-Type": "text/html", "X-Request-ID": "edge-req-1234" } }),
    );
    const err = await new WebApiV2Client({ fetch }).getMessage("m1").catch((e) => e);
    expect(err).toMatchObject({ kind: "edge", status: 502, code: "temporarily_unavailable", requestId: "edge-req-1234" });
    expect(err.outcomeUnknown).toBe(true);
  });

  it("empty 504 and non-JSON 503 are temporarily_unavailable; non-JSON 413 is payload_too_large", async () => {
    const empty504 = await new WebApiV2Client({ fetch: fakeFetch(() => new Response(null, { status: 504 })).fetch }).getMe().catch((e) => e);
    expect(empty504).toMatchObject({ kind: "edge", code: "temporarily_unavailable", status: 504 });
    const text503 = await new WebApiV2Client({ fetch: fakeFetch(() => new Response("Service Unavailable", { status: 503 })).fetch }).getMe().catch((e) => e);
    expect(text503).toMatchObject({ kind: "edge", code: "temporarily_unavailable" });
    const big = await new WebApiV2Client({ fetch: fakeFetch(csrf, () => new Response("<h1>413</h1>", { status: 413, headers: { "Content-Type": "text/html" } })).fetch })
      .submitMessage(THREAD, fixtures.requests.strategy())
      .catch((e) => e);
    expect(big).toMatchObject({ kind: "edge", code: "payload_too_large", status: 413 });
    expect(big.outcomeUnknown).toBe(false);
  });

  it("foreign JSON error bodies (not ErrorResponse) are classified by status only", async () => {
    const err = await new WebApiV2Client({ fetch: fakeFetch(() => json(404, { detail: "Not Found" })).fetch }).getMe().catch((e) => e);
    expect(err).toMatchObject({ kind: "edge", status: 404, code: null });
  });

  it("network failures are typed and mean 'outcome unknown'", async () => {
    const fetch: FetchLike = async () => {
      throw new TypeError("Failed to fetch");
    };
    const err = await new WebApiV2Client({ fetch }).getMe().catch((e) => e);
    expect(err).toMatchObject({ kind: "network", status: null, code: null });
    expect(err.outcomeUnknown).toBe(true);
  });

  it("a 2xx body that is not JSON, or has a foreign schema_version, is invalid_response", async () => {
    const html = await new WebApiV2Client({ fetch: fakeFetch(() => new Response("<html/>", { status: 200, headers: { "Content-Type": "text/html" } })).fetch })
      .getMe()
      .catch((e) => e);
    expect(html).toMatchObject({ kind: "invalid_response", status: 200 });
    const v3 = await new WebApiV2Client({ fetch: fakeFetch(() => json(200, { ...fixtures.responses.me(), schema_version: "web_api.v3" })).fetch })
      .getMe()
      .catch((e) => e);
    expect(v3).toMatchObject({ kind: "invalid_response" });
  });

  it("rejects 2xx JSON that is not a /v2 envelope (missing schema_version, arrays)", async () => {
    for (const body of [{ foo: 1 }, [], [fixtures.responses.me()], { ...fixtures.responses.me(), schema_version: undefined }]) {
      const err = await new WebApiV2Client({ fetch: fakeFetch(() => json(200, body)).fetch }).getMe().catch((e) => e);
      expect(err).toMatchObject({ kind: "invalid_response", status: 200, operation: "getMe" });
    }
    const submit = await new WebApiV2Client({ fetch: fakeFetch(csrf, () => json(200, { foo: 1 })).fetch })
      .submitMessage(THREAD, fixtures.requests.strategy())
      .catch((e) => e);
    expect(submit).toMatchObject({ kind: "invalid_response", operation: "submitMessage" });
    expect(submit.outcomeUnknown).toBe(true); // recovered by key, never resent
  });

  it("validates the snapshot envelope of getMessageResult (it has no top-level schema_version)", async () => {
    const ok = await new WebApiV2Client({ fetch: fakeFetch(() => json(200, fixtures.responses.resultSnapshotRun())).fetch }).getMessageResult("m1");
    expect(ok.result_kind).toBe("RUN");
    for (const body of [{ foo: 1 }, [], fixtures.responses.me(), { ...fixtures.responses.resultSnapshotRun(), envelope_version: 2 }]) {
      const err = await new WebApiV2Client({ fetch: fakeFetch(() => json(200, body)).fetch }).getMessageResult("m1").catch((e) => e);
      expect(err).toMatchObject({ kind: "invalid_response", operation: "getMessageResult" });
    }
  });

  it("only accepts a matching never-admitted receipt for bodyless cancellation", async () => {
    const pending = fixtures.responses.messagePendingResubmit();
    const cancelled = { ...pending, state: "expired", next_action: "start_new_request",
      user_message: { ...pending.user_message, state: "expired", state_reason: "never_admitted" } };
    const { fetch, calls } = fakeFetch(csrf, () => json(200, cancelled), () => json(200, pending));
    const api = new WebApiV2Client({ fetch });
    const id = pending.user_message.id;
    expect(await api.cancelPendingMessage(id)).toEqual(cancelled);
    expect(calls[1].url).toBe("/api/v2/messages/" + id + "/cancel");
    expect(calls[1].init.method).toBe("POST");
    expect(calls[1].init.body).toBeUndefined();
    expect(calls[1].headers["x-csrf-token"]).toBeTruthy();
    await expect(api.cancelPendingMessage(id)).rejects.toMatchObject({ kind: "invalid_response" });
    expect(calls).toHaveLength(3);
  });

  it("does not settle a request using a different thread, key or reply", async () => {
    const saved = fixtures.responses.messageStrategyCompleted();
    const wrongReply = { ...saved, assistant_message: { ...saved.assistant_message, reply_to: THREAD } };
    const { fetch } = fakeFetch(csrf, () => json(200, saved), () => json(200, saved), () => json(200, wrongReply));
    const api = new WebApiV2Client({ fetch });
    await expect(api.submitMessage(THREAD, fixtures.requests.strategy())).rejects.toMatchObject({ outcomeUnknown: true });
    await expect(api.getRequestByKey(saved.thread_id, fixtures.requests.calculation().request_key)).rejects.toMatchObject({ kind: "invalid_response" });
    await expect(api.getMessage(saved.user_message.id)).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("rejects a queued envelope that encourages replay or omits its poll interval", async () => {
    const job = fixtures.responses.messageWorkflowStarted();
    job.state = job.user_message.state = "queued";
    const { fetch } = fakeFetch(
      () => json(200, { ...job, next_action: "resubmit_same_key" }),
      () => json(200, { ...job, poll_after_ms: null }),
      () => json(200, job),
    );
    const api = new WebApiV2Client({ fetch });
    const read = () => api.getMessage(job.user_message.id);
    await expect(read()).rejects.toMatchObject({ kind: "invalid_response" });
    await expect(read()).rejects.toMatchObject({ kind: "invalid_response" });
    await expect(read()).resolves.toEqual(job);
  });

  it("maps 200 and 202 of submitMessage", async () => {
    const { fetch } = fakeFetch(csrf, () => json(202, fixtures.responses.messageWorkflowStarted()));
    const res = await new WebApiV2Client({ fetch }).submitMessage(fixtures.responses.messageWorkflowStarted().thread_id, fixtures.requests.strategy());
    expect(res.httpStatus).toBe(202);
    expect(res.result.next_action).toBe("poll");
  });
});

describe("WebApiV2Client — cancellation and timeouts", () => {
  const hanging: FetchLike = (_url, init) =>
    new Promise((_, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });

  it("caller abort → kind aborted", async () => {
    const controller = new AbortController();
    const pending = new WebApiV2Client({ fetch: hanging }).getMessage("m1", { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: "aborted", code: null });
  });

  it("an already-aborted signal sends nothing", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetch = vi.fn(hanging);
    await expect(new WebApiV2Client({ fetch }).getMe({ signal: controller.signal })).rejects.toMatchObject({ kind: "aborted" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("read timeout → kind timeout (outcome unknown)", async () => {
    vi.useFakeTimers();
    const pending = new WebApiV2Client({ fetch: hanging, timeoutMs: 1000 }).getMessage("m1").catch((e) => e);
    await vi.advanceTimersByTimeAsync(1001);
    const err = await pending;
    expect(err).toMatchObject({ kind: "timeout" });
    expect(err.outcomeUnknown).toBe(true);
  });

  it("waits for erasure to finish after the off-host journal acknowledgement", async () => {
    vi.useFakeTimers();
    const { fetch, calls } = fakeFetch(csrf, ({ init }) => new Promise((resolve, reject) => {
      const finish = setTimeout(() => resolve(new Response(null, { status: 204 })), 36_000);
      init.signal?.addEventListener("abort", () => {
        clearTimeout(finish);
        reject(init.signal?.reason);
      }, { once: true });
    }));
    const result = new WebApiV2Client({ fetch }).erasePersonalData({ confirm: true });
    const check = expect(result).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(36_000);
    await check;
    expect(calls.map(({ init }) => init.method)).toEqual(["GET", "POST"]);
  });

  it("ends an unconfirmed erasure after 60 seconds without sending it again", async () => {
    vi.useFakeTimers();
    const { fetch, calls } = fakeFetch(csrf, ({ url, init }) => hanging(url, init));
    const result = new WebApiV2Client({ fetch }).erasePersonalData({ confirm: true }).catch((error) => error);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(calls[1].init.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toMatchObject({ kind: "timeout", operation: "erasePersonalData", outcomeUnknown: true });
    expect(calls.map(({ init }) => init.method)).toEqual(["GET", "POST"]);
  });

  it("submit uses its own longer timeout (edge allows 330 s)", async () => {
    vi.useFakeTimers();
    let posted = false;
    const fetch: FetchLike = (url, init) => {
      if (url.endsWith("/auth/csrf")) return Promise.resolve(csrf());
      posted = true;
      return hanging(url, init);
    };
    const client = new WebApiV2Client({ fetch, timeoutMs: 1000 });
    const pending = client.submitMessage(THREAD, fixtures.requests.strategy()).catch((e) => e);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(posted).toBe(true);
    let settled = false;
    void pending.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(330_000);
    expect(await pending).toMatchObject({ kind: "timeout", operation: "submitMessage" });
  });
});

it("discards a late response and blocks new requests after the cabinet transport closes", async () => {
  let finish!: (response: Response) => void;
  const { fetch, calls } = fakeFetch(() => new Promise<Response>((resolve) => { finish = resolve; }));
  const client = new WebApiV2Client({ fetch });
  const result = client.getMe();
  client.close();
  expect(calls[0].init.signal?.aborted).toBe(true);
  finish(json(200, fixtures.responses.me()));
  await expect(result).rejects.toMatchObject({ kind: "aborted" });
  await expect(client.getMe()).rejects.toMatchObject({ kind: "aborted" });
  expect(calls).toHaveLength(1);
});

it("rejects a session response without a valid principal", async () => {
  const { fetch } = fakeFetch(() => json(200, { schema_version: "web_api.v2" }));
  await expect(new WebApiV2Client({ fetch }).getMe()).rejects.toMatchObject({ kind: "invalid_response" });
});

it("attributes a delayed 401 to the session at dispatch even after a renewed /me", async () => {
  const me = fixtures.responses.me();
  const newer = { ...me, session: { ...me.session, issued_at: new Date(Date.parse(me.session.issued_at) + 60000).toISOString() } };
  let release!: (response: Response) => void;
  const slow = new Promise<Response>(resolve => { release = resolve; });
  const { fetch } = fakeFetch(() => json(200, me), () => slow, () => json(200, newer));
  const onUnauthenticated = vi.fn();
  const client = new WebApiV2Client({ fetch, onUnauthenticated });
  await client.getMe();
  const pending = client.listOrganizations();
  await client.getMe();
  release(json(401, fixtures.errors.unauthenticated()));
  await expect(pending).rejects.toMatchObject({ status: 401 });
  expect(onUnauthenticated).toHaveBeenCalledWith(Date.parse(me.session.issued_at));
});
