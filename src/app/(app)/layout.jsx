// src/app/(app)/layout.jsx
"use client";

import { SessionProvider } from "@/contexts/SessionContext";
import AppShell from "@/components/AppShell";
import SubscriptionGuard from "@/components/SubscriptionGuard";
import InatividadeGuard from "@/components/InatividadeGuard";

export default function AppLayout({ children }) {
  return (
    // Sai sozinho após 4h sem uso neste aparelho (ver src/lib/inatividade.ts).
    <InatividadeGuard>
    <SessionProvider>
      {/* Paywall: bloqueia o app sem assinatura ativa (libera /assinatura e /conta). */}
      <SubscriptionGuard>
        <AppShell>
          {/* Container central padrão para páginas do app (max-w + padding).
              Páginas que precisam de largura cheia podem usar negativos
              ou estruturar seu próprio layout. */}
          <div className="mx-auto w-full max-w-6xl p-4">{children}</div>
        </AppShell>
      </SubscriptionGuard>
    </SessionProvider>
    </InatividadeGuard>
  );
}
