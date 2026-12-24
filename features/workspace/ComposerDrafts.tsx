"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { ScenarioId } from "@/lib/types";

export type CabinetComposerDraft = { rejectedKey?: string; text: string; image: boolean; scenario: ScenarioId | null };
type Drafts = Record<string, CabinetComposerDraft>;
const DraftContext = createContext<[Drafts, React.Dispatch<React.SetStateAction<Drafts>>] | null>(null);

// Mounted below the verified, user-keyed session, above the per-route Workspace.
// No browser storage, URL, cross-tab broadcast or network writes for unsent input.
export function ComposerDrafts({ children }: { children: ReactNode }) {
  const state = useState<Drafts>({});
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
  return <DraftContext.Provider value={state}>{children}</DraftContext.Provider>;
}

export function useComposerDrafts() {
  const cabinet = useContext(DraftContext);
  const local = useState<Drafts>({});
  return cabinet ?? local;
}
