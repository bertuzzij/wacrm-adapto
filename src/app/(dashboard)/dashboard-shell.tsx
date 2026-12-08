"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { AuthProvider, useAuth } from "@/hooks/use-auth";
import { Sidebar } from "@/components/layout/sidebar";
import { Header } from "@/components/layout/header";
import { AccountAccessAlert } from "@/components/layout/account-access-alert";
import { PresenceHeartbeat } from "@/components/presence/presence-heartbeat";
import { BrowserNotificationsListener } from "@/components/notifications/browser-notifications-listener";
import { ServiceWorkerRegistrar } from "@/components/pwa/service-worker-registrar";
import { UnreadCountProvider } from "@/adapto/inbox/unread-count-context";
import { NewMessageAlert } from "@/adapto/notifications/new-message-alert";
import { OneSignalIdentity } from "@/adapto/onesignal/identity";
import { RealtimeBusProvider } from "@/adapto/realtime/realtime-bus";
import { WhatsAppCallProvider } from "@/adapto/whatsapp-calls/call-provider";
import { EntitlementsProvider } from "@/adapto/entitlements/context";
import { ModuleRouteGuard } from "@/adapto/entitlements/module-route-guard";

// Auth-gated dashboard shell. Extracted from the layout so the layout
// itself can stay a server component and export metadata (noindex) —
// client components can't export Next's metadata object.

function DashboardShellInner({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const t = useTranslations("DashboardShell");

  // Sidebar drawer state — only used on mobile. On lg+ the sidebar is
  // always visible and this stays at `false` (ignored by the component).
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const closeSidebar = useCallback(() => setSidebarOpen(false), []);

  useEffect(() => {
    if (!loading && !user) {
      router.push("/login");
    }
  }, [user, loading, router]);

  if (loading) {
    return (
      <div className="flex h-app items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          <p className="text-sm text-muted-foreground">{t("loading")}</p>
        </div>
      </div>
    );
  }

  if (!user) return null;

  return (
    // Barramento único de Supabase Realtime por aba: inbox, contador de não-lidas,
    // notificações do navegador e toasts compartilham 1 único canal em vez de 4.
    <RealtimeBusProvider>
      <WhatsAppCallProvider>
      {/* Provider único da contagem de não-lidas: o Header (sino) e a
          Sidebar (badge) leem o MESMO valor de UMA subscription. */}
      <UnreadCountProvider>
        <div className="flex h-app overflow-hidden bg-background">
          {/* Reports this tab's online/away presence once we know a user is
              signed in. Headless — renders nothing. */}
          <PresenceHeartbeat />
          {/* Desktop alerts for new customer messages (opt-in via Settings →
              Your profile). Headless — renders nothing. */}
          <BrowserNotificationsListener />
          {/* Registra o service worker (headless). Sem ele, o aviso de
              mensagem nova não aparece no Android: lá o Chrome exige
              `ServiceWorkerRegistration.showNotification()` e proíbe
              `new Notification()` na página. */}
          <ServiceWorkerRegistrar />
          {/* Amarra este aparelho ao usuário logado no OneSignal (headless).
              Sem isto o aparelho fica anônimo e nenhum envio por external_id
              o alcança — "ativei, ficou verde e não chega nada". */}
          <OneSignalIdentity />
          {/* Toast de mensagem nova em QUALQUER página do dashboard. Antes
              isto morava em inbox/page.tsx e só existia para quem já estava
              na inbox. */}
          <NewMessageAlert />
          <Sidebar open={sidebarOpen} onClose={closeSidebar} />
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <Header onOpenSidebar={() => setSidebarOpen(true)} />
            {/* Thinner horizontal padding on mobile so cards have room to breathe. */}
            <main
              className="flex-1 overflow-y-auto p-4 sm:p-6"
              // Soma o recorte inferior (barra de gestos / indicador de home)
              // ao padding normal, para o último card não ficar atrás dele.
              style={{
                paddingBottom: "calc(1rem + env(safe-area-inset-bottom, 0px))",
              }}
            >
              {/* Above every page: writes are being rejected and here's why.
                  Renders nothing unless the account/role failed to resolve. */}
              <AccountAccessAlert />
              <ModuleRouteGuard>{children}</ModuleRouteGuard>
            </main>
          </div>
        </div>
      </UnreadCountProvider>
      </WhatsAppCallProvider>
    </RealtimeBusProvider>
  );
}

export function DashboardShell({ children }: { children: React.ReactNode }) {
  return (
    <AuthProvider>
      <EntitlementsProvider>
        <DashboardShellInner>{children}</DashboardShellInner>
      </EntitlementsProvider>
    </AuthProvider>
  );
}
