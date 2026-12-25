// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { FIXTURE_IDS, fixtures } from "@/lib/api/v2/fixtures";
import { WebApiV2Client } from "@/lib/api/v2/http-client";
import { ToastProvider } from "@/components/ui/Toast";
import { FixtureWebApiV2Client, type FixtureClientOptions } from "@/lib/api/v2/fixture-client";
import { LocalSubmitGuardError, MemoryPendingRequestStore, type Sleep } from "@/lib/api/v2/requests";
import { AppTestProviders } from "@/features/testing/AppTestProviders";
import { useWorkspace } from "./store";
import { WorkspaceV2Controller } from "./v2/controller";
import { FIXTURE_LABEL } from "./v2/simulation";
import { ComposerDrafts } from "./ComposerDrafts";
import * as tabDrafts from "./tabDrafts";
import { WorkspaceScreen, WorkspaceView } from "./WorkspaceView";
import { CabinetWorkspaceControllerProvider } from "./v2/provider";

/* ---------- next/navigation: a tiny in-memory router ---------- */
const nav = vi.hoisted(() => {
  let search = "";
  const listeners = new Set<() => void>();
  const go = (url: string) => {
    search = url.includes("?") ? url.slice(url.indexOf("?") + 1) : "";
    listeners.forEach((l) => l());
  };
  return {
    get search() {
      return search;
    },
    set(url: string) {
      search = url;
    },
    go,
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    router: { push: vi.fn((url: string) => go(url)), replace: vi.fn((url: string) => go(url)), back: vi.fn(), prefetch: vi.fn() },
  };
});

vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useRouter: () => nav.router,
    useSearchParams: () => new URLSearchParams(useSyncExternalStore(nav.subscribe, () => nav.search, () => nav.search)),
    usePathname: () => "/workspace",
  };
});

beforeAll(() => {
  // jsdom has no modal dialog implementation.
  const proto = HTMLDialogElement.prototype as HTMLDialogElement & { showModal: () => void };
  proto.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  proto.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
  if (!window.matchMedia) {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  }
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const noSleep: Sleep = async (_ms, signal) => {
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
};

function DraftFrom({ draft }: { draft?: { projectId: string | null; text: string } }) {
  const { prepareDraft, pendingDraft } = useWorkspace();
  return draft && !pendingDraft ? (
    <button type="button" onClick={() => prepareDraft({ ...draft, scenarioId: null })}>
      prepare-draft
    </button>
  ) : null;
}

function renderWorkspace(url: string, options: FixtureClientOptions = {}, extra: { sleep?: Sleep; draft?: { projectId: string | null; text: string } } = {}) {
  nav.set(url.replace(/^\/workspace\??/, ""));
  const api = new FixtureWebApiV2Client(options);
  const submit = vi.spyOn(api, "submitMessage");
  const recover = vi.spyOn(api, "getRequestByKey");
  const getMessage = vi.spyOn(api, "getMessage");
  const controller = new WorkspaceV2Controller({
    api,
    pendingStore: { kind: "transient", store: new MemoryPendingRequestStore(), reason: "no_verified_principal" },
    simulation: api,
    sleep: extra.sleep ?? noSleep,
    newId: (() => {
      let i = 0;
      return () => `idem-${++i}`;
    })(),
  });
  const wrap = (children: ReactNode) => (
    <AppTestProviders api={api} controller={controller}>
      {children}
    </AppTestProviders>
  );
  const view = render(
    wrap(
      <>
        <DraftFrom draft={extra.draft} />
        <WorkspaceView />
      </>,
    ),
  );
  return { api, controller, submit, recover, getMessage, view };
}

const composer = () => screen.getByLabelText("Сообщение для AI") as HTMLTextAreaElement;
const sendButton = () => screen.getByRole("button", { name: "Отправить" });
const answerSelect = () => screen.getByLabelText("Тестовый ответ сервера:") as HTMLSelectElement;
const projectSelect = () => screen.getByLabelText("Проект для запроса") as HTMLSelectElement;

it("opens and rereads a saved cabinet result through the typed HTTP transport", async () => {
  const threadId = FIXTURE_IDS.strategyThreadId;
  nav.set(`thread=${threadId}`);
  const stored = fixtures.responses.threadMessagesReopen();
  const telegramAuthor = { is_self: false, display_name: "Тестовый автор" };
  const page = { ...stored, items: stored.items.map((item) => item.role === "user"
    ? { ...item, source_channel: "telegram", author: { ...item.author, ...telegramAuthor } }
    : { ...item, source_channel: "telegram" }) };
  const completed = fixtures.responses.messageStrategyCompleted();
  const status = {
    ...completed,
    user_message: { ...completed.user_message, source_channel: "telegram", author: { ...completed.user_message.author, ...telegramAuthor } },
    assistant_message: { ...completed.assistant_message, source_channel: "telegram" },
  };
  const { id: assistantId } = page.items.find((item) => item.role === "assistant")!;
  const resultPath = `/api/v2/messages/${assistantId}/result`;
  const threads = fixtures.responses.threadsList();
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    expect(init.method).toBe("GET");
    expect(init.credentials).toBe("same-origin");
    const body = url === "/api/v2/orgs" ? fixtures.responses.orgs()
      : /\/orgs\/.*\/projects$/.test(url) ? fixtures.responses.projectsList()
      : /\/projects\/.*\/threads$/.test(url) ? { ...threads, items: threads.items.filter((item) => url === `/api/v2/projects/${item.project_id}/threads`) }
      : url === `/api/v2/threads/${threadId}` ? page.thread
      : url === `/api/v2/threads/${threadId}/messages` ? page
      : url === resultPath ? fixtures.responses.resultSnapshotRun()
      : status;
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  });
  const organizationId = fixtures.responses.orgs().items[0].organization.id;
  const controller = new WorkspaceV2Controller({ api: new WebApiV2Client({ fetch }), organizationId });
  render(<CabinetWorkspaceControllerProvider controller={controller}>
    <ToastProvider><WorkspaceScreen selectedProjectId={null} selectProject={() => {}} /></ToastProvider>
  </CabinetWorkspaceControllerProvider>);

  const result = await screen.findByRole("article", { name: "Стратегия продвижения" });
  expect(result.textContent).not.toContain(FIXTURE_LABEL);
  expect(screen.getAllByText("Telegram", { selector: "span" })).toHaveLength(page.items.length);
  expect(screen.getAllByText("Тестовый автор")).toHaveLength(page.items.filter((item) => item.role === "user").length);
  expect(screen.queryByLabelText("Тестовый ответ сервера:")).toBeNull();
  expect(screen.queryByText(/AI не подключён/i)).toBeNull();
  fireEvent.click(within(result).getByRole("button", { name: "Открыть сохранённый результат" }));
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => url === resultPath)).toBe(true));
});

it("loads the previous messages without starting a request", async () => {
  const threadId = FIXTURE_IDS.strategyThreadId;
  const fixture = new FixtureWebApiV2Client();
  const latest = await fixture.listThreadMessages(threadId, { limit: 1 });
  const history = vi.spyOn(FixtureWebApiV2Client.prototype, "listThreadMessages").mockResolvedValueOnce(latest);
  try {
    const { submit } = renderWorkspace(`/workspace?thread=${threadId}`);
    fireEvent.click(await screen.findByRole("button", { name: "Загрузить предыдущие сообщения" }));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Загрузить предыдущие сообщения" })).toBeNull();
      expect(within(screen.getByRole("log", { name: "Сообщения" })).getAllByRole("listitem").length).toBeGreaterThan(1);
    });
    expect(submit).not.toHaveBeenCalled();
  } finally {
    history.mockRestore();
  }
});

it("shows a busy tab refusal over the previous result and preserves the new input", async () => {
  nav.set("thread=" + FIXTURE_IDS.strategyThreadId);
  const api = new FixtureWebApiV2Client();
  const submit = vi.spyOn(api, "submitMessage");
  const controller = new WorkspaceV2Controller({
    api, organizationId: FIXTURE_IDS.orgId,
    threadLock: async () => { throw new LocalSubmitGuardError("submission_in_progress"); },
  });
  render(<CabinetWorkspaceControllerProvider controller={controller}>
    <ToastProvider><WorkspaceScreen selectedProjectId={null} selectProject={() => {}} /></ToastProvider>
  </CabinetWorkspaceControllerProvider>);
  await screen.findByRole("article", { name: "Стратегия продвижения" });
  await waitFor(() => expect(controller.getSnapshot().details[FIXTURE_IDS.strategyThreadId].request.phase).toBe("settled"));
  fireEvent.change(composer(), { target: { value: "Следующий вопрос" } });
  fireEvent.click(sendButton());
  expect(await screen.findByText(/Запрос уже отправляется/)).toBeTruthy();
  expect(composer().value).toBe("Следующий вопрос");
  expect(submit).not.toHaveBeenCalled();
});

it.each(["new", "existing"])("passes the selected competitor source through a %s cabinet thread", async (mode) => {
  const thread = FIXTURE_IDS.strategyThreadId;
  nav.set(mode === "new" ? "new=1&project=" + FIXTURE_IDS.projectId : "thread=" + thread);
  const api = new FixtureWebApiV2Client();
  const submit = vi.spyOn(api, "submitMessage");
  const controller = new WorkspaceV2Controller({ api, organizationId: FIXTURE_IDS.orgId });
  render(<CabinetWorkspaceControllerProvider controller={controller}>
    <ToastProvider><WorkspaceScreen selectedProjectId={null} selectProject={() => {}} /></ToastProvider>
  </CabinetWorkspaceControllerProvider>);
  if (mode === "existing") {
    await waitFor(() => expect(controller.getSnapshot().details[thread]?.request.phase).toBe("settled"));
  } else {
    await waitFor(() => expect(projectSelect().value).toBe(FIXTURE_IDS.projectId));
  }
  fireEvent.click((await screen.findAllByRole("button", { name: /^Анализ конкурентов/ }))[0]);
  const source = "https://north.example.test/menu";
  const text = composer().value + source;
  expect(submit).not.toHaveBeenCalled();
  fireEvent.change(composer(), { target: { value: text } });
  fireEvent.click(sendButton());
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(submit.mock.calls[0][1]).toMatchObject({ message: text, competitor_urls: [source], revision: 1 });
});

it("sends a cabinet image request through the existing coordinator", async () => {
  const threadId = FIXTURE_IDS.strategyThreadId;
  nav.set(`thread=${threadId}`);
  const api = new FixtureWebApiV2Client();
  const submit = vi.spyOn(api, "submitMessage");
  const controller = new WorkspaceV2Controller({
    api,
    organizationId: fixtures.responses.orgs().items[0].organization.id,
  });
  render(<CabinetWorkspaceControllerProvider controller={controller}>
    <ToastProvider><WorkspaceScreen selectedProjectId={null} selectProject={() => {}} imagesEnabled /></ToastProvider>
  </CabinetWorkspaceControllerProvider>);
  // The image toggle mounts before the thread and its request state have loaded.
  await screen.findByRole("article", { name: "Стратегия продвижения" });
  await waitFor(() => expect(controller.getSnapshot().details[threadId].request.phase).toBe("settled"));
  for (const length of [11999, 12000, 12001]) {
    fireEvent.change(composer(), { target: { value: "А".repeat(length - 3) + "\n😀й" } });
    expect((sendButton() as HTMLButtonElement).disabled).toBe(length > 12000);
  }
  fireEvent.click(await screen.findByRole("checkbox", { name: "Создать изображение" }));
  const input = composer();
  fireEvent.change(input, { target: { value: "😀".repeat(4000) } });
  expect((sendButton() as HTMLButtonElement).disabled).toBe(false);
  fireEvent.change(input, { target: { value: "А".repeat(4001) } });
  expect((sendButton() as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(input, { target: { value: "Баннер о графике записи" } });
  await waitFor(() => expect((sendButton() as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(sendButton());
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(submit.mock.calls[0][0]).toBe(threadId);
  expect(submit.mock.calls[0][1]).toMatchObject({
    message: "Баннер о графике записи", image: { variants: 1 }, revision: 1,
  });
});

it("keeps cabinet drafts and image settings in their own project and thread", async () => {
  const orgId = fixtures.responses.orgs().items[0].organization.id;
  const first = FIXTURE_IDS.projectId;
  const second = fixtures.responses.projectsList().items.find((item) => item.id !== first)!.id;
  nav.set("new=1&project=" + first);
  const api = new FixtureWebApiV2Client();
  const submit = vi.spyOn(api, "submitMessage");
  const controller = new WorkspaceV2Controller({ api, organizationId: orgId });
  const workspace = <CabinetWorkspaceControllerProvider controller={controller}>
    <ToastProvider><WorkspaceScreen selectedProjectId={null} selectProject={() => {}} imagesEnabled /></ToastProvider>
  </CabinetWorkspaceControllerProvider>;
  const view = render(<ComposerDrafts key="owner">{workspace}</ComposerDrafts>);

  await waitFor(() => expect(projectSelect().value).toBe(first));
  expect(screen.queryByRole("button", { name: /Вложения появятся/ })).toBeNull();
  const image = () => screen.getByRole("checkbox", { name: "Создать изображение" }) as HTMLInputElement;
  fireEvent.change(composer(), { target: { value: "Закрытый черновик первого проекта" } });
  fireEvent.click(image());
  expect(image().checked).toBe(true);
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  fireEvent.click(document.querySelector("button.introCard")!);
  expect(confirm).toHaveBeenCalledTimes(1);
  view.rerender(<ComposerDrafts key="owner">Другой раздел</ComposerDrafts>);
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
  view.rerender(<ComposerDrafts key="owner">{workspace}</ComposerDrafts>);
  await waitFor(() => expect(projectSelect().value).toBe(first));
  expect(composer().value).toBe("Закрытый черновик первого проекта");
  expect(image().checked).toBe(true);
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);

  fireEvent.change(projectSelect(), { target: { value: second } });
  expect(composer().value).toBe("");
  expect(image().checked).toBe(false);
  fireEvent.click(sendButton());
  expect(submit).not.toHaveBeenCalled();
  fireEvent.change(composer(), { target: { value: "Черновик второго проекта" } });

  fireEvent.change(projectSelect(), { target: { value: first } });
  expect(composer().value).toBe("Закрытый черновик первого проекта");
  expect(image().checked).toBe(true);
  await act(async () => nav.go("/workspace?thread=" + FIXTURE_IDS.strategyThreadId));
  await screen.findByRole("log", { name: "Сообщения" });
  expect(composer().value).toBe("");
  expect(image().checked).toBe(false);

  await act(async () => nav.go("/workspace?new=1&project=" + second));
  await waitFor(() => expect(projectSelect().value).toBe(second));
  expect(composer().value).toBe("Черновик второго проекта");
  view.rerender(<ComposerDrafts key="other">{workspace}</ComposerDrafts>);
  await waitFor(() => expect(projectSelect().value).toBe(second));
  expect(composer().value).toBe("");
  expect(submit).not.toHaveBeenCalled();
});

it("does not navigate away from another project when thread creation finishes late", async () => {
  const orgId = fixtures.responses.orgs().items[0].organization.id;
  const first = FIXTURE_IDS.projectId;
  const second = fixtures.responses.projectsList().items.find((item) => item.id !== first)!.id;
  nav.set("new=1&project=" + first);
  const api = new FixtureWebApiV2Client();
  const controller = new WorkspaceV2Controller({ api, organizationId: orgId });
  let finish!: (value: { threadId: string }) => void;
  const create = vi.spyOn(controller, "createThreadAndSubmit")
    .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  render(<CabinetWorkspaceControllerProvider controller={controller}>
    <ToastProvider><WorkspaceScreen selectedProjectId={null} selectProject={() => {}} /></ToastProvider>
  </CabinetWorkspaceControllerProvider>);

  await waitFor(() => expect(projectSelect().value).toBe(first));
  fireEvent.change(composer(), { target: { value: "Запрос первого проекта" } });
  fireEvent.click(sendButton());
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ projectId: first, text: "Запрос первого проекта" }));

  await act(async () => nav.go("/workspace?new=1&project=" + second));
  await waitFor(() => expect(projectSelect().value).toBe(second));
  fireEvent.change(composer(), { target: { value: "Новый черновик второго проекта" } });
  await act(async () => finish({ threadId: FIXTURE_IDS.strategyThreadId }));
  expect(nav.search).toBe("new=1&project=" + second);
  expect(composer().value).toBe("Новый черновик второго проекта");
});

it("shows a retry when a direct thread cannot load before it has a summary", async () => {
  const threadId = FIXTURE_IDS.strategyThreadId;
  nav.set("thread=" + threadId);
  const api = new FixtureWebApiV2Client();
  vi.spyOn(api, "listThreads").mockResolvedValue({ schema_version: "web_api.v2", items: [], next_cursor: null });
  const read = vi.spyOn(api, "getThread").mockRejectedValueOnce(new Error("network unavailable"));
  const controller = new WorkspaceV2Controller({ api, organizationId: fixtures.responses.orgs().items[0].organization.id });
  render(<CabinetWorkspaceControllerProvider controller={controller}>
    <ToastProvider><WorkspaceScreen selectedProjectId={null} selectProject={() => {}} /></ToastProvider>
  </CabinetWorkspaceControllerProvider>);

  expect(await screen.findByRole("heading", { name: "Диалог не загрузился" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  expect(await screen.findByRole("log", { name: "Сообщения" })).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(2);
});

async function ready() {
  await screen.findByRole("heading", { name: /С чего начнём|Новый диалог/ }, { timeout: 3000 }).catch(() => undefined);
  await waitFor(() => expect(screen.queryAllByLabelText("Загрузка диалогов")).toHaveLength(0));
}

async function sendNew(text: string, answer: string) {
  await ready();
  await waitFor(() => expect(projectSelect().value).toBe(FIXTURE_IDS.projectId));
  fireEvent.change(answerSelect(), { target: { value: answer } });
  fireEvent.change(composer(), { target: { value: text } });
  fireEvent.click(sendButton());
  await waitFor(() => expect(nav.search).toMatch(/^thread=/));
  return nav.search.slice("thread=".length);
}

describe("AI Workspace on Web API v2 fixtures", () => {
  it("shows fixture projects and threads; the thread list does not load message history", async () => {
    const { api } = renderWorkspace("/workspace?new=1");
    const messages = vi.spyOn(api, "listThreadMessages");
    await ready();
    await waitFor(() => expect(projectSelect().value).toBe(FIXTURE_IDS.projectId));
    expect(within(projectSelect()).getAllByRole("option").map((o) => o.textContent)).toEqual(["Выберите проект", "Кофейня «Зерно»", "Студия керамики «Глина»"]);
    expect(screen.getAllByRole("link", { name: /Расчёт лидов/ }).length).toBeGreaterThan(0);
    expect(messages).not.toHaveBeenCalled();
    expect(screen.getByText(/AI не подключён, данные сбрасываются при перезагрузке/)).toBeTruthy();
  });

  it("project selection → new copilot thread → request → DIRECT_RESULT labelled as test data", async () => {
    const { submit, api } = renderWorkspace("/workspace?new=1");
    const create = vi.spyOn(api, "createThread");
    await ready();
    await waitFor(() => expect(projectSelect().value).toBe(FIXTURE_IDS.projectId));
    fireEvent.change(projectSelect(), { target: { value: "368e72ce-4e3c-5ac8-85aa-91145dd9603c" } });
    fireEvent.change(composer(), { target: { value: "Рассчитай лиды при бюджете 10000 ₽" } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(nav.search).toMatch(/^thread=/));
    expect(create).toHaveBeenCalledWith("368e72ce-4e3c-5ac8-85aa-91145dd9603c", expect.objectContaining({ kind: "copilot" }), expect.anything());
    const card = await screen.findByRole("article", { name: "Расчёт" });
    expect(within(card).getByText(FIXTURE_LABEL)).toBeTruthy();
    expect(submit).toHaveBeenCalledTimes(1);
    // Technical stored/provenance fields are not part of the main content.
    expect(card.textContent).not.toMatch(/sha256|payload_sha|w-[0-9a-f]{8}/);
  });

  it("MODULE_RESULT", async () => {
    renderWorkspace("/workspace?new=1");
    await sendNew("Напиши пост о сезонном меню", "module_result");
    expect(await screen.findByRole("article", { name: "Публикация" })).toBeTruthy();
  });

  it("WORKFLOW_STARTED: shows progress while polling, then the result", async () => {
    let release: () => void = () => {};
    const gate: Sleep = (_ms, signal) =>
      new Promise((resolve, reject) => {
        release = resolve;
        signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      });
    const { getMessage } = renderWorkspace("/workspace?new=1", { pollsUntilDone: 3 }, { sleep: gate });
    await sendNew("Разработай стратегию", "workflow");
    const status = await screen.findByRole("region", { name: "Состояние запроса" });
    await waitFor(() => expect(status.getAttribute("data-state")).toBe("running"));
    expect(within(status).getByRole("button", { name: "Перестать ждать" })).toBeTruthy();
    expect(composer().getAttribute("aria-describedby")).toContain("workspace-composer-reason");
    for (let i = 0; i < 5 && !screen.queryByRole("article", { name: "Стратегия продвижения" }); i++) {
      await act(async () => release());
    }
    expect(await screen.findByRole("article", { name: "Стратегия продвижения" })).toBeTruthy();
    expect(getMessage.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("NEEDS_INPUT: clarification form answers with the same key and revision 2", async () => {
    const { submit } = renderWorkspace("/workspace?new=1");
    await sendNew("Сформулируй позиционирование кофейни", "needs_input");
    const form = await screen.findByRole("form", { name: "Ответ на уточнение" });
    fireEvent.change(within(form).getByLabelText("С чем вас сравнивают клиенты"), { target: { value: "Сетевая кофейня" } });
    fireEvent.click(within(form).getByRole("checkbox", { name: /свежей обжаркой/ }));
    fireEvent.click(within(form).getByRole("button", { name: "Ответить на уточнение" }));
    await screen.findByText(/Уточнение к запросу · версия 2/);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[1][1]).toMatchObject({ request_key: submit.mock.calls[0][1].request_key, revision: 2, message: "Сформулируй позиционирование кофейни" });
    expect(screen.queryByRole("form", { name: "Ответ на уточнение" })).toBeNull();
  });

  it("failed / blocked show the reason and only a warned new request", async () => {
    renderWorkspace("/workspace?new=1", { pollsUntilDone: 1 });
    await sendNew("Разработай стратегию", "workflow_blocked");
    const status = await screen.findByRole("region", { name: "Состояние запроса" });
    await waitFor(() => expect(status.getAttribute("data-state")).toBe("blocked"));
    expect(within(status).getByText("Не хватает данных")).toBeTruthy();
    expect(within(status).getByRole("button", { name: "Начать новый запрос…" })).toBeTruthy();
    expect(within(status).queryByRole("button", { name: "Отправить тот же запрос" })).toBeNull();
  });

  it("ambiguous: explained, no automatic retry; new request only after explicit confirmation", async () => {
    const { submit } = renderWorkspace("/workspace?new=1");
    const id = await sendNew("Проанализируй конкурента", "ambiguous");
    const status = await screen.findByRole("region", { name: "Состояние запроса" });
    expect(within(status).getByText("Исход неизвестен")).toBeTruthy();
    expect((sendButton() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(status).getByRole("button", { name: "Начать новый запрос…" }));
    const dialog = await screen.findByRole("dialog", { name: "Начать новый запрос?" });
    const confirm = within(dialog).getByRole("button", { name: "Начать новый запрос" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(submit).toHaveBeenCalledTimes(1);
    fireEvent.change(answerSelect(), { target: { value: "direct_result" } });
    fireEvent.click(within(dialog).getByRole("checkbox"));
    fireEvent.click(confirm);
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
    expect(submit.mock.calls[1][1].request_key).not.toBe(submit.mock.calls[0][1].request_key);
    expect(nav.search).toBe(`thread=${id}`);
  });

  it("expired (seeded): explained without resubmission", async () => {
    const { submit } = renderWorkspace("/workspace?thread=600e47c6-40b2-5f64-b626-0c893bf4ad86");
    const status = await screen.findByRole("region", { name: "Состояние запроса" });
    await waitFor(() => expect(status.getAttribute("data-state")).toBe("expired"));
    expect(within(status).getByText(/не успел сохраниться до истечения срока хранения. Повторной генерации не будет/)).toBeTruthy();
    expect(submit).not.toHaveBeenCalled();
  });

  it("503 with successful recovery: result shown, POST sent once", async () => {
    const { submit, recover } = renderWorkspace("/workspace?new=1");
    await sendNew("Рассчитай лиды", "unavailable_after_admission");
    expect(await screen.findByRole("article", { name: "Расчёт" })).toBeTruthy();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(recover).toHaveBeenCalledTimes(1);
  });

  it("503 with undetermined recovery: unresolved, sending blocked, 'check status' only reads", async () => {
    const { submit, recover } = renderWorkspace("/workspace?new=1", { readOutages: 1 });
    await sendNew("Рассчитай лиды", "unavailable_after_admission");
    const status = await screen.findByRole("region", { name: "Состояние запроса" });
    await waitFor(() => expect(status.getAttribute("data-phase")).toBe("unknown"));
    expect(within(status).getByText(/статус пока прочитать не удалось/)).toBeTruthy();
    expect((sendButton() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(status).getByRole("button", { name: "Проверить статус" }));
    expect(await screen.findByRole("article", { name: "Расчёт" })).toBeTruthy();
    expect(recover).toHaveBeenCalledTimes(2);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("404 on recovery: no automatic retry, original text kept, no new key without confirmation", async () => {
    const { submit } = renderWorkspace("/workspace?new=1");
    await sendNew("Рассчитай лиды при бюджете 10000", "unavailable_before_admission");
    const status = await screen.findByRole("region", { name: "Состояние запроса" });
    await waitFor(() => expect(status.getAttribute("data-phase")).toBe("unknown"));
    expect(within(status).getByText(/не доказывает, что генерация не запускалась/)).toBeTruthy();
    expect(within(status).getByText("Запрос: «Рассчитай лиды при бюджете 10000»")).toBeTruthy();
    fireEvent.click(within(status).getByRole("button", { name: "Проверить статус" }));
    await waitFor(() => expect(status.getAttribute("data-phase")).toBe("unknown"));
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("double submit: two quick clicks send one request", async () => {
    const { submit } = renderWorkspace("/workspace?new=1");
    await ready();
    await waitFor(() => expect(projectSelect().value).toBe(FIXTURE_IDS.projectId));
    fireEvent.change(composer(), { target: { value: "Рассчитай лиды" } });
    fireEvent.click(sendButton());
    fireEvent.click(sendButton());
    fireEvent.keyDown(composer(), { key: "Enter" });
    await screen.findByRole("article", { name: "Расчёт" });
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("leaving the page stops waiting without cancelling the request", async () => {
    const neverEnding: Sleep = (_ms, signal) =>
      new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))));
    const { view, getMessage, api } = renderWorkspace("/workspace?new=1", { pollsUntilDone: 10 }, { sleep: neverEnding });
    const id = await sendNew("Разработай стратегию", "workflow");
    await waitFor(() => expect(screen.getByRole("region", { name: "Состояние запроса" }).getAttribute("data-state")).toBe("running"));
    const reads = getMessage.mock.calls.length;
    view.unmount();
    await new Promise((r) => setTimeout(r, 10));
    expect(getMessage.mock.calls.length).toBe(reads);
    expect((await api.getThread(id)).in_flight).not.toBeNull();
  });

  it("opens a stored snapshot from history and shows unavailable results as their own state", async () => {
    const { api } = renderWorkspace(`/workspace?thread=${FIXTURE_IDS.strategyThreadId}`);
    const result = vi.spyOn(api, "getMessageResult");
    const card = await screen.findByRole("article", { name: "Стратегия продвижения" });
    fireEvent.click(within(card).getByRole("button", { name: "Открыть сохранённый результат" }));
    await waitFor(() => expect(result).toHaveBeenCalledWith(FIXTURE_IDS.strategyAssistantMessageId));

    act(() => nav.go(`/workspace?thread=${FIXTURE_IDS.formatUnsupportedThreadId}`));
    expect(await screen.findByRole("article", { name: "Формат результата не поддерживается" })).toBeTruthy();
  });

  it("viewer role: sending is disabled and explained", async () => {
    const { submit } = renderWorkspace(`/workspace?thread=${FIXTURE_IDS.strategyThreadId}`, { viewer: "viewer_member" });
    await screen.findByRole("article", { name: "Стратегия продвижения" });
    fireEvent.change(composer(), { target: { value: "Ещё запрос" } });
    expect((sendButton() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Отправка запросов сейчас недоступна.")).toBeTruthy();
    fireEvent.keyDown(composer(), { key: "Enter" });
    expect(submit).not.toHaveBeenCalled();
    expect(screen.getByText(/Автор запроса: Мария$/)).toBeTruthy();
  });

  it("links to legacy demo threads are explained, not silently redirected", async () => {
    renderWorkspace("/workspace?thread=t-lf-strategy");
    expect(await screen.findByRole("heading", { name: "Этот диалог из старого демо-набора" })).toBeTruthy();
  });

  it("a draft for a legacy project id is not sent to another project", async () => {
    const { submit } = renderWorkspace("/workspace?new=1", {}, { draft: { projectId: "p-little-feet", text: "Контент-план на неделю" } });
    await ready();
    fireEvent.click(await screen.findByRole("button", { name: "prepare-draft" }));
    await screen.findByText(/из демо-набора документов не связан с проектами тестовых данных Web API v2/);
    expect(composer().value).toBe("Контент-план на неделю");
    expect(projectSelect().value).toBe("");
    expect((sendButton() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(composer(), { key: "Enter" });
    expect(submit).not.toHaveBeenCalled();
  });
});

describe("request state visibility", () => {
  it("429 quota: explained with the reset time, nothing admitted, sending stays possible", async () => {
    const { submit, api } = renderWorkspace("/workspace?new=1");
    await sendNew("Разработай стратегию", "quota_exceeded");
    const status = await screen.findByRole("region", { name: "Состояние запроса" });
    await waitFor(() => expect(status.getAttribute("data-phase")).toBe("rejected"));
    expect(within(status).getByText("Запрос не принят")).toBeTruthy();
    expect(within(status).getByText(/Достигнут дневной лимит генераций\. Ничего не было запущено\./)).toBeTruthy();
    expect(within(status).getByText(/Лимит обновится/)).toBeTruthy();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(api.stats.simulatedCoreAdmissions).toBe(0);
    fireEvent.change(composer(), { target: { value: "Позже" } });
    expect((sendButton() as HTMLButtonElement).disabled).toBe(false);
  });

  it("unconfirmed outcome: thread is marked in the history list and internal diagnostics stay private", async () => {
    renderWorkspace("/workspace?new=1", { readOutages: 1 });
    const id = await sendNew("Рассчитай лиды", "unavailable_after_admission");
    const status = await screen.findByRole("region", { name: "Состояние запроса" });
    await waitFor(() => expect(status.getAttribute("data-phase")).toBe("unknown"));
    const link = screen.getAllByRole("link").find((a) => a.getAttribute("href") === `/workspace?thread=${id}`)!;
    expect(within(link).getByText("Исход запроса не подтверждён")).toBeTruthy();
    expect(status.textContent).not.toMatch(/Данные для поддержки|код обращения|w-[0-9a-f]{8}-/i);

    fireEvent.click(within(status).getByRole("button", { name: "Проверить статус" }));
    await screen.findByRole("article", { name: "Расчёт" });
    expect(within(link).queryByText("Исход запроса не подтверждён")).toBeNull();
    expect(screen.queryByText("Данные для поддержки")).toBeNull();
  });

  it("a running request shows progress without technical identifiers", async () => {
    const neverEnding: Sleep = (_ms, signal) =>
      new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))));
    const { controller } = renderWorkspace("/workspace?new=1", { pollsUntilDone: 10 }, { sleep: neverEnding });
    const id = await sendNew("Разработай стратегию", "workflow");
    const status = await screen.findByRole("region", { name: "Состояние запроса" });
    await waitFor(() => expect(status.getAttribute("data-state")).toBe("running"));
    expect(within(status).queryByText("Данные для поддержки")).toBeNull();
    expect(status.textContent).not.toMatch(/w-[0-9a-f]{8}-/);
    const link = screen.getAllByRole("link").find((a) => a.getAttribute("href") === `/workspace?thread=${id}`)!;
    expect(within(link).getByText("Запрос выполняется")).toBeTruthy();
    controller.dispose();
  });
});

it("restores unsent text only in the same verified cabinet session, without a POST", async () => {
  const orgId = fixtures.responses.orgs().items[0].organization.id;
  nav.set("new=1&project=" + FIXTURE_IDS.projectId);
  const api = new FixtureWebApiV2Client();
  const submit = vi.spyOn(api, "submitMessage");
  const mount = (session: string) => {
    const controller = new WorkspaceV2Controller({ api, organizationId: orgId });
    return render(<ComposerDrafts session={session}>
      <CabinetWorkspaceControllerProvider controller={controller}>
        <ToastProvider><WorkspaceScreen selectedProjectId={null} selectProject={() => {}} /></ToastProvider>
      </CabinetWorkspaceControllerProvider>
    </ComposerDrafts>);
  };
  sessionStorage.clear();
  const view = mount("one");
  await waitFor(() => expect(projectSelect().value).toBe(FIXTURE_IDS.projectId));
  const text = "  Вопрос\nи <теги>  ";
  fireEvent.change(composer(), { target: { value: text } });
  view.unmount();
  const restored = mount("one");
  await waitFor(() => expect(composer().value).toBe(text));
  restored.unmount();
  mount("two");
  await waitFor(() => expect(projectSelect().value).toBe(FIXTURE_IDS.projectId));
  expect(composer().value).toBe("");
  expect(submit).not.toHaveBeenCalled();
  expect(sessionStorage.length).toBe(0);
});

it("keeps a thread draft on navigation and removes its copy at handoff", async () => {
  const threadId = FIXTURE_IDS.strategyThreadId;
  nav.set("thread=" + threadId);
  const api = new FixtureWebApiV2Client();
  const submit = vi.spyOn(api, "submitMessage");
  const controller = new WorkspaceV2Controller({ api, organizationId: fixtures.responses.orgs().items[0].organization.id });
  sessionStorage.clear();
  render(<ComposerDrafts session="test"><CabinetWorkspaceControllerProvider controller={controller}>
    <ToastProvider><WorkspaceScreen selectedProjectId={null} selectProject={() => {}} /></ToastProvider>
  </CabinetWorkspaceControllerProvider></ComposerDrafts>);
  await waitFor(() => expect(controller.getSnapshot().details[threadId]?.request.phase).toBe("settled"));
  fireEvent.change(composer(), { target: { value: "Проверка отправки" } });
  fireEvent.click(screen.getAllByRole("button", { name: "Новый диалог" }).at(-1)!);
  expect(sessionStorage.length).toBe(1);
  await act(async () => nav.go("/workspace?thread=" + threadId));
  await waitFor(() => expect((sendButton() as HTMLButtonElement).disabled).toBe(false));
  expect(composer().value).toBe("Проверка отправки");
  fireEvent.click(sendButton());
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(sessionStorage.length).toBe(0);
});

it("keeps the replacement prompt if creating the conversation fails before dispatch", async () => {
  nav.set("new=1&project=" + FIXTURE_IDS.projectId);
  const api = new FixtureWebApiV2Client();
  vi.spyOn(api, "createThread").mockRejectedValueOnce(new Error("offline"));
  const controller = new WorkspaceV2Controller({ api, organizationId: fixtures.responses.orgs().items[0].organization.id });
  sessionStorage.clear();
  render(<ComposerDrafts session="test"><CabinetWorkspaceControllerProvider controller={controller}>
    <ToastProvider><WorkspaceScreen selectedProjectId={null} selectProject={() => {}} /></ToastProvider>
  </CabinetWorkspaceControllerProvider></ComposerDrafts>);
  await waitFor(() => expect(projectSelect().value).toBe(FIXTURE_IDS.projectId));
  fireEvent.change(composer(), { target: { value: "Заменить" } });
  vi.stubGlobal("confirm", () => true);
  fireEvent.click(document.querySelector("button.introCard")!);
  const expected = composer().value;
  expect(expected).not.toBe("Заменить");
  fireEvent.click(sendButton());
  await waitFor(() => expect(controller.getSnapshot().createError).toBeTruthy());
  expect(JSON.parse(sessionStorage.getItem(sessionStorage.key(0)!)!).rows[0].text).toBe(expected);
  sessionStorage.clear();
});

it("locks all draft controls when the session has no eligible version", async () => {
  nav.set("new=1&project=" + FIXTURE_IDS.projectId);
  const allowed = vi.spyOn(tabDrafts, "allowedScopes").mockReturnValue(new Map());
  const controller = new WorkspaceV2Controller({
    api: new FixtureWebApiV2Client(), organizationId: fixtures.responses.orgs().items[0].organization.id,
  });
  sessionStorage.clear();
  try {
    render(<ComposerDrafts session="test"><CabinetWorkspaceControllerProvider controller={controller}>
      <ToastProvider><WorkspaceScreen imagesEnabled selectedProjectId={null} selectProject={() => {}} /></ToastProvider>
    </CabinetWorkspaceControllerProvider></ComposerDrafts>);
    await waitFor(() => expect(projectSelect().value).toBe(FIXTURE_IDS.projectId));
    expect(composer().readOnly).toBe(true);
    const image = screen.getByRole("checkbox", { name: "Создать изображение" }) as HTMLInputElement;
    const intro = document.querySelector<HTMLButtonElement>("button.introCard")!;
    const context = document.querySelector<HTMLButtonElement>("button.scenarioItem")!;
    fireEvent.click(image);
    fireEvent.click(intro);
    fireEvent.click(context);
    expect.soft(image.disabled).toBe(true);
    expect.soft(intro.disabled).toBe(true);
    expect.soft(context.disabled).toBe(true);
    expect(composer().value).toBe("");
    expect(sessionStorage.length).toBe(0);
  } finally {
    allowed.mockRestore();
    controller.dispose();
  }
});

it("recovers a new edit of a rejected request only against its original rejection, without storing a key", async () => {
  const threadId = FIXTURE_IDS.strategyThreadId;
  nav.set("thread=" + threadId);
  const api = new FixtureWebApiV2Client();
  const submit = vi.spyOn(api, "submitMessage");
  const store = new MemoryPendingRequestStore();
  const projectId = FIXTURE_IDS.projectId;
  const request_key = "w-0193a4f2-0008-7a08-8c08-000000000008";
  const original = "Отклонённый текст";
  const record = { threadId, projectId, requestKey: request_key, status: "rejected" as const, revision: 1,
    draftRevision: crypto.randomUUID(), createdAt: new Date().toISOString(), composerText: original, payload: { message: original, revision: 1, request_key } };
  store.put(record);
  const mount = async () => {
    const controller = new WorkspaceV2Controller({ api, organizationId: fixtures.responses.orgs().items[0].organization.id,
      pendingStore: { kind: "transient", store, reason: "no_verified_principal" } });
    render(<ComposerDrafts session="test"><CabinetWorkspaceControllerProvider controller={controller}>
      <ToastProvider><WorkspaceScreen imagesEnabled selectedProjectId={null} selectProject={() => {}} /></ToastProvider>
    </CabinetWorkspaceControllerProvider></ComposerDrafts>);
    await waitFor(() => expect(controller.getSnapshot().details[threadId]?.request.phase).toBe("settled"));
  };
  sessionStorage.clear();
  await mount();
  expect(composer().value).toBe(original);
  const image = () => screen.getByRole("checkbox", { name: "Создать изображение" }) as HTMLInputElement;
  fireEvent.click(image());
  expect(JSON.stringify(sessionStorage)).not.toContain(original);
  cleanup();
  await mount();
  expect(image().checked).toBe(true);
  expect(composer().value).toBe(original);
  const edit = " Новая правка\nв две строки ";
  fireEvent.change(composer(), { target: { value: edit } });
  expect(JSON.stringify(sessionStorage)).not.toContain(request_key);
  cleanup();
  await mount();
  expect(composer().value).toBe(edit);
  cleanup();
  store.put({ ...record, draftRevision: undefined });
  await mount();
  expect(sessionStorage.length).toBe(0);
  expect(composer().value).toBe(original);
  fireEvent.change(composer(), { target: { value: "Редактирование документа" } });
  expect(sessionStorage.length).toBe(0);
  cleanup();
  store.delete(request_key);
  await mount();
  expect(composer().value).toBe("");
  expect(submit).not.toHaveBeenCalled();
  sessionStorage.clear();
});

it("keeps a document prompt memory-only through a local refusal and further edits", async () => {
  const threadId = FIXTURE_IDS.strategyThreadId;
  nav.set("thread=" + threadId);
  const api = new FixtureWebApiV2Client();
  const submit = vi.spyOn(api, "submitMessage");
  const controller = new WorkspaceV2Controller({
    api, organizationId: FIXTURE_IDS.orgId,
    threadLock: async () => { throw new LocalSubmitGuardError("submission_in_progress"); },
  });
  sessionStorage.clear();
  render(<ComposerDrafts session="test"><CabinetWorkspaceControllerProvider controller={controller}>
    <ToastProvider><WorkspaceScreen selectedProjectId={null} selectProject={() => {}} /></ToastProvider>
  </CabinetWorkspaceControllerProvider></ComposerDrafts>);
  await waitFor(() => expect(controller.getSnapshot().details[threadId]?.request.phase).toBe("settled"));
  await act(async () => controller.submit(threadId, "Текст документа"));
  expect(composer().value).toBe("Текст документа");
  for (const edit of ["Первая правка", "Вторая правка"]) {
    fireEvent.change(composer(), { target: { value: edit } });
    expect(sessionStorage.length).toBe(0);
    fireEvent.click(sendButton());
    await waitFor(() => expect(composer().value).toBe(edit));
  }
  expect(submit).not.toHaveBeenCalled();
});
