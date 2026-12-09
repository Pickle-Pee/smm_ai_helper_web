"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Field, Select } from "@/components/ui/Form";
import type { Document } from "./drafts";
import { editInstructions, newDocumentAiIntent, saveDocumentAiIntent, type EditInstruction } from "./documentAi";
import styles from "./CabinetDocuments.module.css";

export function DocumentAiActions({ document, userId, disabled, selection }: {
  document: Document; userId: number; disabled: boolean; selection: () => [number, number];
}) {
  const router = useRouter();
  const [instruction, setInstruction] = useState<EditInstruction>("rewrite");
  const [error, setError] = useState("");

  function handoff() {
    const [start, end] = selection();
    const intent = newDocumentAiIntent(document, instruction, start, end);
    if (!intent) {
      setError("Выделите непустой фрагмент короче 11 500 символов.");
      return;
    }
    if (!saveDocumentAiIntent(userId, intent)) {
      setError("Браузер заблокировал передачу черновика в AI Workspace.");
      return;
    }
    setError("");
    const query = new URLSearchParams({ new: "1", project: document.project_id, documentEdit: intent.id });
    router.push("/workspace?" + query.toString());
  }

  return <details className={styles.aiOptions}>
    <summary>Редактирование с AI</summary>
    <p className={styles.muted}>Выделите фрагмент в редакторе или работайте со всем текстом. Проверьте запрос перед отправкой в AI Workspace.</p>
    <div className={styles.actions}>
      <Field label="Действие">
        {(control) => <Select {...control} value={instruction} disabled={disabled}
          onChange={(event) => setInstruction(event.target.value as EditInstruction)}>
          {Object.entries(editInstructions).map(([key, { label }]) => <option value={key} key={key}>{label}</option>)}
        </Select>}
      </Field>
      <Button variant="ai" size="sm" icon={Sparkles} disabled={disabled || !document.markdown.trim()} onClick={handoff}>
        Открыть черновик запроса
      </Button>
    </div>
    {error && <p role="alert" className={styles.error}>{error}</p>}
  </details>;
}
