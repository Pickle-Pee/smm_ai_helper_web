"use client";

import { useEffect, useRef, useState } from "react";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Select } from "@/components/ui/Form";
import { isWebApiError } from "@/lib/api/v2/errors";
import type { Schemas } from "@/lib/api/v2/types";
import { useCabinetSession } from "./CabinetSession";

type Section = Schemas["PrivacySection"];
const sectionLabels: Record<Section, string> = {
  profile: "Профиль",
  projects: "Проекты",
  documents: "Документы",
  history: "История",
};

type Failure = "fresh" | "review" | "export" | "erase";

export function PrivacySettings() {
  const { api, me, completeLogout } = useCabinetSession();
  const [section, setSection] = useState<Section>("profile");
  const [after, setAfter] = useState<string>();
  const [downloaded, setDownloaded] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<"download" | "erase">();
  const [failure, setFailure] = useState<Failure>();
  const pending = useRef(false);
  const exportRequest = useRef<AbortController>(null);
  useEffect(() => () => exportRequest.current?.abort(), []);

  function changeSection(value: Section) {
    setSection(value);
    setAfter(undefined);
    setDownloaded(false);
    setFailure(undefined);
  }

  async function download() {
    if (pending.current) return;
    pending.current = true;
    setBusy("download");
    setFailure(undefined);
    const controller = new AbortController();
    exportRequest.current = controller;
    try {
      const result = await api.exportPersonalData({ section, after }, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const link = document.createElement("a");
      const url = URL.createObjectURL(result.file);
      link.href = url;
      link.download = `brenvio-${section}.json`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setAfter(result.nextAfter ?? undefined);
      setDownloaded(true);
    } catch (reason) {
      if (!controller.signal.aborted) {
        setFailure(isWebApiError(reason) && reason.code === "fresh_auth_required" ? "fresh" : "export");
      }
    } finally {
      exportRequest.current = null;
      pending.current = false;
      setBusy(undefined);
    }
  }

  async function erase() {
    if (pending.current) return;
    pending.current = true;
    setBusy("erase");
    setFailure(undefined);
    try {
      await api.erasePersonalData({ confirm: true });
      completeLogout();
    } catch (reason) {
      if (isWebApiError(reason) && reason.code === "fresh_auth_required") setFailure("fresh");
      else if (isWebApiError(reason) && reason.code === "privacy_scope_requires_review") setFailure("review");
      else setFailure("erase");
      setConfirming(false);
    } finally {
      pending.current = false;
      setBusy(undefined);
    }
  }

  return (
    <Card padded aria-labelledby="personal-data">
      <CardHeader plain id="personal-data" title="Персональные данные" />
      {failure === "fresh" && (
        <div role="alert">
          <p>Для этого действия нужен недавний вход.</p>
          {me.identities.some(({ provider }) => provider === "email")
            ? <ButtonLink href="/login">Войти заново</ButtonLink>
            : <p>Откройте свежую ссылку для входа из Telegram и повторите действие.</p>}
        </div>
      )}
      {failure === "review" && <p role="alert">Удаление этого аккаунта требует отдельной проверки.</p>}
      {failure === "export" && <p role="alert">Не удалось скачать данные. Попробуйте ещё раз.</p>}
      {failure === "erase" && <p role="alert">Удаление не подтверждено. Проверьте сессию перед повтором.</p>}
      <Field label="Раздел экспорта">
        {(control) => <Select {...control} value={section} disabled={Boolean(busy)}
          onChange={(event) => changeSection(event.target.value as Section)}>
          {Object.entries(sectionLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select>}
      </Field>
      <Button disabled={Boolean(busy)} onClick={() => void download()}>
        {busy === "download" ? "Готовим файл…" : after ? "Скачать следующую часть" : "Скачать данные"}
      </Button>
      {downloaded && <p role="status">{after ? "Доступна следующая часть экспорта." : "Экспорт раздела завершён."}</p>}
      <CardHeader plain title="Удаление аккаунта" headingLevel={3}
        description="После подтверждения сервер отзовёт доступ и завершит активные сессии. При необходимости скачайте данные до удаления." />
      <Button variant="danger" disabled={Boolean(busy)} onClick={() => { setFailure(undefined); setConfirming(true); }}>Удалить аккаунт</Button>
      <Dialog
        open={confirming}
        onClose={() => { if (!pending.current) setConfirming(false); }}
        title="Удалить аккаунт"
        description="После удаления вы потеряете доступ к аккаунту в этой и других вкладках."
        footer={<>
          <Button disabled={Boolean(busy)} onClick={() => setConfirming(false)}>Отмена</Button>
          <Button variant="danger" disabled={Boolean(busy)} onClick={() => void erase()}>Подтвердить удаление</Button>
        </>}
      />
    </Card>
  );
}
