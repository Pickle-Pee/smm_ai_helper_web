"use client";

import { useRef, useState } from "react";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Page, PageHeader } from "@/components/ui/PageHeader";
import { OrganizationSelector } from "@/features/projects/CabinetProjectsView";
import { ACCOUNT_LINK_UI_ENABLED, EMAIL_ATTACHMENT_UI_ENABLED, EMAIL_AUTH_UI_ENABLED, PRIVACY_UI_ENABLED } from "@/lib/cabinet-mode";
import { CabinetUsage } from "./CabinetUsage";
import { PrivacySettings } from "./PrivacySettings";
import { SessionManagement } from "./SessionManagement";
import { useCabinetSession } from "./CabinetSession";
import { ConnectedAccounts } from "./ConnectedAccounts";
import { EmailPasswordSettings } from "./EmailPasswordSettings";

export function CabinetSettings() {
  const { me, logout } = useCabinetSession();
  const hasTelegram = me.identities.some(({ provider }) => provider === "telegram");
  const hasEmail = me.identities.some(({ provider }) => provider === "email");
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function signOut() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setFailed(false);
    try {
      await logout();
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <Page>
      <PageHeader title="Настройки" />
      <Card padded>
        <CardHeader plain title="Аккаунт" description={me.user.display_name ?? "Пользователь Brenvio"} />
        <Button disabled={busy} onClick={() => void signOut()}>Выйти из аккаунта</Button>
        {failed && <p role="alert">Не удалось завершить сессию. Проверьте подключение и повторите.</p>}
      </Card>
      <SessionManagement />
      {PRIVACY_UI_ENABLED && <PrivacySettings />}
      <section id="workspace" aria-label="Организация"><OrganizationSelector /></section>
      <CabinetUsage />
      {EMAIL_AUTH_UI_ENABLED && me.features.email_login && <EmailPasswordSettings />}
      {ACCOUNT_LINK_UI_ENABLED && me.features.email_login && hasEmail && <ConnectedAccounts />}
      {EMAIL_ATTACHMENT_UI_ENABLED && me.features.email_login && hasTelegram && !hasEmail && (
        <Card padded>
          <CardHeader plain title="Подключённые аккаунты" description="Telegram" />
          <ButtonLink href="/attach-email">Добавить email</ButtonLink>
        </Card>
      )}
    </Page>
  );
}
