import type { Metadata } from "next";
import { Suspense } from "react";
import { DocumentsView } from "@/features/documents/DocumentsView";
import { ComingSoon } from "@/components/ui/ComingSoon";
import { CabinetDocuments } from "@/features/documents/CabinetDocuments";
import { CABINET_ENABLED, DOCUMENTS_UI_ENABLED } from "@/lib/cabinet-mode";

export const metadata: Metadata = { title: "Документы" };

export default function DocumentsPage() {
  if (CABINET_ENABLED && !DOCUMENTS_UI_ENABLED) return <ComingSoon title="Документы" description="Хранилище документов недоступно в этой версии кабинета." />;
  return (
    <Suspense>
      {CABINET_ENABLED ? <CabinetDocuments /> : <DocumentsView />}
    </Suspense>
  );
}
