"use client";

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { SESSION_CHANNEL, REFRESH_SESSIONS } from "./sessionRefresh";
import { Button } from "@/components/ui/Button";
import { createCabinetApi, type CabinetApi } from "@/lib/api/v2/cabinet";
import { clearDocumentAiIntents } from "@/features/documents/documentAi";
import { clearProjectAttempts } from "@/features/projects/projectAttempt";
import { clearDocumentDrafts } from "@/features/documents/drafts";
import { clearTabDrafts, prepareTabDrafts, TAB_DRAFTS_ENABLED } from "@/features/workspace/tabDrafts";
import type { Me } from "@/lib/api/v2/types";
import { clearPendingRequestsForUser } from "@/lib/api/v2/pending-store";
import { LOGIN_PATH } from "@/lib/cabinet-mode";
import styles from "./TelegramLogin.module.css";

type Session = { api: CabinetApi; me: Me; logout: () => Promise<void>; completeLogout: () => void };
const SessionContext = createContext<Session | null>(null);


export function useCabinetSession() {
  const session = useContext(SessionContext);
  if (!session) throw new Error("Cabinet session is unavailable");
  return session;
}

export function CabinetSession({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me>();
  const [failed, setFailed] = useState(false);
  const [blocked, setBlocked] = useState(true);
  const ended = useRef(false);
  const principal = useRef<Me | null>(null);
  const privatePanel = useRef<HTMLDivElement>(null);
  const channel = useRef<BroadcastChannel>(null);
  const [check, setCheck] = useState(0);
  const [api] = useState(() => createCabinetApi(issuedAt => endSession(true, issuedAt)));

  function endSession(serverEnded: boolean, dispatchedAt?: number) {
    if (ended.current) return;
    ended.current = true;
    if (serverEnded) {
      // A late 401 may belong to a previous cookie. Peers must verify their own session.
      try { channel.current?.postMessage(REFRESH_SESSIONS); }
      catch { /* Focus and visibility still trigger revalidation. */ }
    }
    api.close();
    setMe(undefined);
    setFailed(false);
    const destination = serverEnded ? LOGIN_PATH + "?session=ended" : LOGIN_PATH;
    const userId = principal.current?.user.id;
    const issuedAt = principal.current?.session.issued_at;
    if (TAB_DRAFTS_ENABLED) clearTabDrafts();
    if (userId === undefined) {
      window.location.replace(destination);
      return;
    }

    clearDocumentDrafts(userId);
    clearProjectAttempts(userId);
    clearDocumentAiIntents(userId);
    void clearPendingRequestsForUser(String(userId), serverEnded && issuedAt ? dispatchedAt ?? Date.parse(issuedAt) : undefined).catch(() => undefined).finally(() => window.location.replace(destination));
  }

  useEffect(() => {
    if (TAB_DRAFTS_ENABLED) prepareTabDrafts();
    let controller: AbortController | undefined;
    const verify = () => {
      if (ended.current) return;
      controller?.abort();
      setBlocked(true);
      const current = new AbortController();
      controller = current;
      void api.getMe({ signal: current.signal }).then(
        (value) => {
          if (current.signal.aborted || ended.current) return;
          if (TAB_DRAFTS_ENABLED && !value.features.copilot_requests) clearTabDrafts();
          principal.current = value;
          setMe(value);
          if (privatePanel.current) {
            privatePanel.current.hidden = false;
            privatePanel.current.inert = false;
          }
          setBlocked(false);
          setFailed(false);
        },
        () => {
          if (current.signal.aborted || ended.current) return;
          setBlocked(true);
          setFailed(true);
        },
      );
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) verify();
    };
    const prepareForHistory = () => {
      // Hide the current view before the browser can snapshot it for back/forward navigation.
      if (privatePanel.current) {
        privatePanel.current.hidden = true;
        privatePanel.current.inert = true;
      }
    };
    const checkVisibility = () => {
      if (document.visibilityState === "visible") verify();
    };
    verify();
    window.addEventListener(REFRESH_SESSIONS, verify);
    window.addEventListener("focus", verify);
    window.addEventListener("pagehide", prepareForHistory);
    window.addEventListener("pageshow", restore);
    document.addEventListener("visibilitychange", checkVisibility);
    return () => {
      controller?.abort();
      window.removeEventListener(REFRESH_SESSIONS, verify);
      window.removeEventListener("focus", verify);
      window.removeEventListener("pagehide", prepareForHistory);
      window.removeEventListener("pageshow", restore);
      document.removeEventListener("visibilitychange", checkVisibility);
    };
  }, [api, check]);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    let broadcast: BroadcastChannel;
    try {
      broadcast = new BroadcastChannel(SESSION_CHANNEL);
    } catch {
      return;
    }
    channel.current = broadcast;
    broadcast.onmessage = ({ data }) => {
      if (data === "logout") endSession(false);
      if (data === REFRESH_SESSIONS) setCheck((value) => value + 1);
    };
    return () => {
      channel.current = null;
      broadcast.close();
    };
  }, [api]);

  async function logout() {
    await api.getCsrfToken();
    await api.logout();
    completeLogout();
  }

  function completeLogout() {
    try {
      channel.current?.postMessage("logout");
    } catch {
      // Other tabs still revalidate when they regain focus.
    } finally {
      endSession(false);
    }
  }

  const verification = failed ? (
    <div className={styles.card}>
      <p role="alert">Не удалось проверить сессию Brenvio.</p>
      <Button onClick={() => { setFailed(false); setCheck((value) => value + 1); }}>Повторить</Button>
    </div>
  ) : <p role="status">Проверяем сессию…</p>;

  if (!me) return <main className={styles.page}>{verification}</main>;
  return <>
    <SessionContext.Provider key={String(me.user.id)} value={{ api, me, logout, completeLogout }}>
      {/* Preserve unsent edits across temporary verification failures while keeping the cabinet inaccessible. */}
      <div ref={privatePanel} hidden={blocked} inert={blocked}>{children}</div>
    </SessionContext.Provider>
    {blocked && <SessionVerificationDialog>{verification}</SessionVerificationDialog>}
  </>;
}

function SessionVerificationDialog({ children }: { children: ReactNode }) {
  const panel = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const current = panel.current;
    current?.showModal();
    return () => current?.close();
  }, []);
  // A native dialog in the hidden cabinet can still own the top layer; the session prompt must stack above it.
  return <dialog ref={panel} className={styles.sessionCheck} aria-label="Проверка сессии"
    onCancel={(event) => event.preventDefault()}>
    {children}
  </dialog>;
}
