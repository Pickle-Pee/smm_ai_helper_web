"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { readDocumentAiIntent, saveDocumentAiIntent, type DocumentAiIntent } from "./documentAi";
import { documentHref } from "./routes";
import styles from "./CabinetDocuments.module.css";

export function OfferDocumentSuggestion({ intent, userId, reply }: {
  intent: DocumentAiIntent; userId: number; reply: string;
}) {
  const router = useRouter();
  const [failed, setFailed] = useState(false);

  function review() {
    const current = readDocumentAiIntent(userId, intent.orgId, intent.id);
    if (!current || !saveDocumentAiIntent(userId, { ...current, candidate: reply })) {
      setFailed(true);
      return;
    }
    const href = documentHref(current.projectId, current.documentId) + "&suggestion=" + encodeURIComponent(current.id);
    router.push(href);
  }

  return <div className={styles.actions}>
    <Button size="sm" onClick={review}>Сравнить с текстом документа</Button>
    {failed && <p role="alert" className={styles.error}>Черновик редактирования недоступен. Откройте документ и начните новый запрос.</p>}
  </div>;
}
