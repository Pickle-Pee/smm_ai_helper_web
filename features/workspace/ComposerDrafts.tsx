"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { ScenarioId } from "@/lib/types";
import { DRAFT_TTL, sweepTabDrafts } from "./tabDrafts";

export type CabinetComposerDraft = {
  rejectedKey?: string; memoryOnly?: boolean; text: string; image: boolean; scenario: ScenarioId | null;
  version?: string; saved?: number;
};
type Drafts = Record<string, CabinetComposerDraft>;
const DraftContext = createContext<[Drafts, React.Dispatch<React.SetStateAction<Drafts>>] | null>(null);
export const DraftSession = createContext<string | undefined>(undefined);

// Mounted below the verified, user-keyed session, above the per-route Workspace.
export function ComposerDrafts({ children, session }: { children: ReactNode; session?: string }) {
  const state = useState<Drafts>({});
  const [drafts, setDrafts] = state;
  useEffect(() => {
    if (!session) return;
    let timer: number;
    const sweep = () => {
      window.clearTimeout(timer);
      const now = Date.now();
      const valid = Object.entries(drafts).filter(([, draft]) =>
        draft.saved === undefined || (draft.saved <= now && now - draft.saved < DRAFT_TTL));
      if (valid.length !== Object.keys(drafts).length) {
        setDrafts(current => current === drafts ? Object.fromEntries(valid) : current);
      }
      const next = valid.reduce((delay, [, draft]) =>
        Math.min(delay, (draft.saved ?? now) + DRAFT_TTL - now), sweepTabDrafts(session));
      timer = window.setTimeout(sweep, Math.max(1, next));
    };
    sweep();
    window.addEventListener("pageshow", sweep);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pageshow", sweep);
    };
  }, [session, drafts, setDrafts]);
  const dirty = Object.values(state[0]).some(draft => draft.text);
  useEffect(() => {
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  return <DraftSession.Provider value={session}>
    <DraftContext.Provider value={state}>{children}</DraftContext.Provider>
  </DraftSession.Provider>;
}

export function useComposerDrafts() {
  const cabinet = useContext(DraftContext);
  const local = useState<Drafts>({});
  return cabinet ?? local;
}
