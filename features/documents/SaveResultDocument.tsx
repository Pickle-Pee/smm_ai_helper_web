"use client";

import { useEffect, useRef, useState } from "react";
import { FilePlus } from "lucide-react";
import { Button, ButtonLink } from "@/components/ui/Button";
import { useCabinetSession } from "@/features/account/CabinetSession";
import { documentHref } from "./routes";
import { documentFieldsFromResult, type AvailableResult } from "./resultMarkdown";
import { documentError } from "./useDocumentEditor";
import styles from "./CabinetDocuments.module.css";

export function SaveResultDocument({ projectId, orgId, messageId, result }: {
  projectId: string; orgId: string; messageId: string; result: AvailableResult;
}) {
  const { api } = useCabinetSession();
  const key = useRef<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const [documentId, setDocumentId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => request.current?.abort(), []);
  const fields = documentFieldsFromResult(result);
  if (!fields) return null;

  async function save(fields: NonNullable<ReturnType<typeof documentFieldsFromResult>>) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    key.current ??= crypto.randomUUID();
    setSaving(true);
    setError("");
    try {
      const document = await api.createDocument(projectId, { ...fields, source_result_id: messageId }, key.current, { signal: controller.signal });
      if (document.project_id !== projectId || document.org_id !== orgId || document.source_result_id !== messageId) throw new Error("Document scope mismatch");
      if (!controller.signal.aborted) setDocumentId(document.id);
    } catch (failure) {
      if (!controller.signal.aborted) setError(documentError(failure, "Не удалось создать документ. Повторите попытку."));
    } finally {
      if (!controller.signal.aborted) setSaving(false);
      request.current = null;
    }
  }

  return <div className={styles.actions}>
    {documentId ? <ButtonLink size="sm" href={documentHref(projectId, documentId)}>Открыть документ</ButtonLink>
      : <Button icon={FilePlus} size="sm" disabled={saving} onClick={() => void save(fields)}>
        {saving ? "Создаём документ…" : "Создать документ"}
      </Button>}
    {error && <p role="alert" className={styles.error}>{error}</p>}
  </div>;
}
