"use client";

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { createCabinetApi, type CabinetApi } from "@/lib/api/v2/cabinet";
import { clearDocumentAiIntents } from "@/features/documents/documentAi";
import { clearDocumentDrafts } from "@/features/documents/drafts";
import type { Me } from "@/lib/api/v2/types";
import { clearPendingRequestsForUser } from "@/lib/api/v2/pending-store";
import { LOGIN_PATH } from "@/lib/cabinet-mode";
import styles from "./TelegramLogin.module.css";

type Session = { api: CabinetApi; me: Me; logout: () => Promise<void> };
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
  const [check, setCheck] = useState(0);
  const [api] = useState(() => createCabinetApi(endSession));

  function endSession() {
    if (ended.current) return;
    ended.current = true;
    setMe(undefined);
    setFailed(false);
    window.location.replace(LOGIN_PATH);
  }

  useEffect(() => {
    let controller: AbortController | undefined;
    const verify = () => {
      if (ended.current) return;
      controller?.abort();
      const current = new AbortController();
      controller = current;
      void api.getMe({ signal: current.signal }).then(
        (value) => {
          if (current.signal.aborted || ended.current) return;
          setMe(value);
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
      if (event.persisted) {
        setBlocked(true);
        verify();
      }
    };
    verify();
    window.addEventListener("focus", verify);
    window.addEventListener("pageshow", restore);
    return () => {
      controller?.abort();
      window.removeEventListener("focus", verify);
      window.removeEventListener("pageshow", restore);
    };
  }, [api, check]);

  async function logout() {
    await api.getCsrfToken();
    await api.logout();
    if (me) {
      clearDocumentDrafts(me.user.id);
      clearDocumentAiIntents(me.user.id);
      await clearPendingRequestsForUser(String(me.user.id)).catch(() => undefined);
    }
    endSession();
  }

  const verification = failed ? (
    <div className={styles.card}>
      <p role="alert">Не удалось проверить сессию Brenvio.</p>
      <Button onClick={() => { setFailed(false); setCheck((value) => value + 1); }}>Повторить</Button>
    </div>
  ) : <p role="status">Проверяем сессию…</p>;

  if (!me) return <main className={styles.page}>{verification}</main>;
  return <>
    <SessionContext.Provider key={String(me.user.id)} value={{ api, me, logout }}>
      {/* Preserve unsent edits across temporary verification failures while keeping the cabinet inaccessible. */}
      <div hidden={blocked} inert={blocked}>{children}</div>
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
