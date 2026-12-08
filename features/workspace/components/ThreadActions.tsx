"use client";

import { useId, useRef, useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Form";
import { isWebApiError } from "@/lib/api/v2/errors";
import { presentError, type ThreadSummaryView } from "@/lib/api/v2/presenters";
import type { WorkspaceV2Controller } from "../v2/controller";

export function ThreadActions({ thread, controller, onRemoved }: {
  thread: ThreadSummaryView;
  controller: WorkspaceV2Controller;
  onRemoved: () => void;
}) {
  const titleId = useId();
  const formId = useId();
  const pending = useRef(false);
  const [action, setAction] = useState<"rename" | "remove" | null>(null);
  const [title, setTitle] = useState(thread.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function open(next: "rename" | "remove") {
    setTitle(thread.title);
    setError("");
    setAction(next);
  }

  async function save() {
    if (!action || pending.current || (action === "rename" && !title.trim())) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      if (action === "rename") await controller.renameThread(thread.id, title.trim());
      else {
        await controller.removeThread(thread.id);
        onRemoved();
      }
      setAction(null);
    } catch (failure) {
      setError(isWebApiError(failure) ? presentError(failure).text : "Не удалось изменить диалог.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const removing = action === "remove";
  return (
    <>
      {thread.canRename && <IconButton icon={Pencil} label="Переименовать диалог" onClick={() => open("rename")} />}
      {thread.canRemove && <IconButton icon={Trash2} label="Удалить диалог" onClick={() => open("remove")} />}
      <Dialog
        open={action !== null}
        onClose={() => setAction(null)}
        size="sm"
        title={removing ? "Удалить диалог?" : "Переименовать диалог"}
        description={removing ? "Диалог и его сообщения исчезнут из проекта. Записи AI сохраняются." : undefined}
        footer={
          <>
            <Button onClick={() => setAction(null)}>Закрыть</Button>
            <Button type="submit" form={formId} variant={removing ? "danger" : "primary"} disabled={busy || (!removing && !title.trim())}>
              {removing ? "Удалить" : "Сохранить"}
            </Button>
          </>
        }
      >
        <form id={formId} onSubmit={(event) => { event.preventDefault(); void save(); }} aria-busy={busy}>
          {!removing && <>
            <label htmlFor={titleId}>Название диалога</label>
            <Input id={titleId} maxLength={200} required value={title} onChange={(event) => setTitle(event.target.value)} />
          </>}
          {error && <p role="alert">{error}</p>}
        </form>
      </Dialog>
    </>
  );
}
