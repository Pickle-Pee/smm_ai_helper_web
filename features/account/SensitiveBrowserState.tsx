"use client";

import { useEffect } from "react";
import { isAuthPage } from "@/lib/security/auth-page";

export function SensitiveBrowserState() {
  useEffect(() => {
    const clearPasswords = () => {
      for (const field of document.querySelectorAll<HTMLInputElement>('input[type="password"], input[data-password]')) {
        field.value = "";
      }
    };
    const restoreAuthPage = (event: PageTransitionEvent) => {
      // Proofs were stripped from the URL. A restored document starts a fresh auth flow.
      if (event.persisted && isAuthPage(window.location.pathname)) window.location.reload();
    };

    window.addEventListener("pagehide", clearPasswords);
    window.addEventListener("pageshow", restoreAuthPage);
    return () => {
      window.removeEventListener("pagehide", clearPasswords);
      window.removeEventListener("pageshow", restoreAuthPage);
    };
  }, []);
  return null;
}
