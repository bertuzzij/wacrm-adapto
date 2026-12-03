"use client";

import { useEffect, useId, useRef, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import type { Message } from "@/types";
import {
  DEFAULT_NOTIFICATION_LABELS,
  buildNotificationContent,
  conversationHref,
  getNotificationPermission,
  pickContactDisplayName,
  readBrowserNotifyPref,
  shouldNotifyForMessage,
  subscribeBrowserNotifyPref,
  viewedConversationFromLocation,
  type NotificationLabels,
} from "@/lib/notifications/browser-notify";
import {
  playNotificationSound,
  primeAudio,
  readSoundPref,
} from "@/adapto/notifications/sound";
import { showDeviceNotification } from "@/adapto/pwa/notify";
import { useRealtimeBus } from "@/adapto/realtime/realtime-bus";

const serverSnapshot = () => false;

/**
 * The device-scoped "browser notifications" opt-in, kept in sync with
 * localStorage across this tab (settings toggle) and other tabs.
 */
export function useBrowserNotifyPref(): boolean {
  return useSyncExternalStore(
    subscribeBrowserNotifyPref,
    readBrowserNotifyPref,
    serverSnapshot,
  );
}

/**
 * Desktop notifications for new inbound customer messages. Mount ONCE
 * per signed-in dashboard tab (the dashboard shell does this via
 * <BrowserNotificationsListener />) so alerts fire on any page.
 *
 * Listens for realtime INSERTs on `messages` — RLS scopes the stream to
 * the caller's account, same as useTotalUnread / useRealtime. Only
 * live events are considered: there is no initial fetch, so an existing
 * backlog never produces a burst of alerts on page load.
 *
 * Own channel name so it coexists with the inbox page's subscription
 * and the sidebar's unread counters.
 *
 * Fires only while a dashboard tab is open — there is no service worker
 * or Web Push here, so a closed browser stays quiet.
 */
export function useBrowserNotifications(): void {
  const enabled = useBrowserNotifyPref();
  const bus = useRealtimeBus();
  const router = useRouter();
  const t = useTranslations("Settings.browserNotifications.labels");
  const channelSuffix = useId().replace(/[^a-zA-Z0-9_-]/g, "");

  // Translated labels, read inside the async Realtime callback. Kept in
  // a ref (assigned in an effect, not during render) so a locale change
  // doesn't tear down and re-open the channel.
  const labelsRef = useRef<NotificationLabels>(DEFAULT_NOTIFICATION_LABELS);
  useEffect(() => {
    labelsRef.current = {
      fallbackTitle: t("fallbackTitle"),
      image: t("image"),
      audio: t("audio"),
      video: t("video"),
      document: t("document"),
      location: t("location"),
      template: t("template"),
    };
  });

  // Message ids already handled, for replay dedupe. Survives re-renders,
  // pruned by shouldNotifyForMessage.
  const seenRef = useRef<Map<string, number>>(new Map());

  // Destrava o áudio no primeiro gesto do usuário.
  //
  // O navegador mantém o AudioContext suspenso até um clique ou tecla real,
  // e um som disparado antes disso toca mudo. Registrar isto uma vez, no
  // início da sessão, é o que garante que o PRIMEIRO aviso já tenha som.
  // `once: true` porque depois do primeiro gesto o contexto fica liberado.
  useEffect(() => {
    // Sem gate de `enabled`: o áudio é independente do opt-in de
    // notificação. Amarrar os dois fazia o som nunca destravar para quem
    // só queria o aviso sonoro.
    const unlock = () => primeAudio();
    window.addEventListener("pointerdown", unlock, { once: true });
    window.addEventListener("keydown", unlock, { once: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  useEffect(() => {
    // `unsupported` não impede o som: são recursos independentes. O que
    // NÃO pode acontecer é o som depender do opt-in de notificação —
    // `enabled` é a preferência de NOTIFICAÇÃO, não de áudio. Amarrar os
    // dois foi o que deixou a caixa de entrada muda para quem só queria
    // o aviso sonoro (o usuário ligava o som e nada acontecia, porque o
    // switch de notificação continuava desligado).

    const supabase = createClient();
    let cancelled = false;

    const notify = async (msg: Message) => {
      // Usa o cache compartilhado do barramento Realtime quando disponível,
      // evitando consultas duplicadas entre o toast e a notificação do sistema.
      const contact = bus
        ? await bus.resolveConversationContact(msg.conversation_id)
        : (
            (
              await supabase
                .from("conversations")
                .select("contact:contacts(name, wa_username, phone)")
                .eq("id", msg.conversation_id)
                .maybeSingle()
            ).data as {
              contact?: {
                name?: string | null;
                wa_username?: string | null;
                phone?: string | null;
              } | null;
            } | null
          )?.contact;
      if (cancelled) return;

      const { title, body } = buildNotificationContent(
        msg,
        pickContactDisplayName(contact),
        labelsRef.current,
      );

      try {
        // Rota pelo service worker quando existe (ver src/adapto/pwa/notify.ts).
        // `new Notification` direto na página LANÇA no Android Chrome, que é
        // justamente onde o aviso mais importa — no PWA instalado.
        await showDeviceNotification(title, {
          body,
          // One alert per conversation: a second message from the same
          // customer replaces the first instead of stacking.
          tag: msg.conversation_id,
          url: conversationHref(msg.conversation_id),
        });
      } catch (err) {
        // Non-fatal: um aviso que não aparece não pode interromper o
        // listener de realtime.
        console.error("[useBrowserNotifications] failed to show:", err);
      }
    };

    const handleInsert = (msg: Message) => {
      const shouldNotify = shouldNotifyForMessage(msg, {
        // Exige foco além de visibilidade: uma aba aberta num segundo
        // monitor ou atrás de outro app está "visible", mas o atendente
        // não está olhando para ela.
        documentVisible:
          document.visibilityState === "visible" && document.hasFocus(),
        viewingConversationId: viewedConversationFromLocation(
          window.location.pathname,
          window.location.search,
        ),
        seen: seenRef.current,
      });
      if (!shouldNotify) return;

      // Som: preferência própria, independente do switch de notificação.
      if (readSoundPref()) playNotificationSound();

      // Notificação do sistema: exige o opt-in E a permissão do
      // navegador. Re-checada a cada evento porque o usuário pode
      // revogar a permissão sem o switch mudar.
      if (!enabled) return;
      if (getNotificationPermission() !== "granted") return;
      void notify(msg);
    };

    if (bus) {
      const off = bus.subscribeMessages((event) => {
        if (event.eventType === "INSERT") handleInsert(event.new);
      });
      return () => {
        cancelled = true;
        off();
      };
    }

    const channel = supabase
      // Nome único por instância: supabase-js deduplica canais por nome e
      // devolve o MESMO objeto, então um segundo mount cairia no erro
      // "cannot add postgres_changes callbacks after subscribe()". É o
      // mesmo bug que derrubou o dashboard em use-total-unread.ts.
      .channel(`browser-notifications-${channelSuffix}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "messages" },
        (payload) => {
          handleInsert(payload.new as Message);
        },
      )
      .subscribe((status, err) => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          console.warn("[useBrowserNotifications] realtime:", status, err);
        }
      });

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [bus, enabled, channelSuffix]);

  // Clique no aviso exibido pelo service worker.
  //
  // O SW não pode navegar sozinho dentro de uma aba já aberta sem perder o
  // estado do inbox, então ele manda a rota por postMessage e a navegação
  // acontece aqui, pelo router do Next (transição suave em vez de reload).
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;

    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; url?: string } | null;
      if (data?.type !== "navigate" || !data.url) return;

      // Só caminhos internos: um `url` externo num postMessage viraria
      // navegação arbitrária.
      let target: URL;
      try {
        target = new URL(data.url, window.location.origin);
      } catch {
        return;
      }
      if (target.origin !== window.location.origin) return;

      router.push(`${target.pathname}${target.search}`);
    };

    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => {
      navigator.serviceWorker.removeEventListener("message", onMessage);
    };
  }, [router]);
}
