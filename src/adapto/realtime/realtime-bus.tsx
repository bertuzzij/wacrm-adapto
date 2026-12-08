'use client';

// ============================================================
// Barramento único de Supabase Realtime por aba autenticada.
//
// Antes, com a Inbox aberta, a mesma aba mantinha 4 canais separados:
//   1. `inbox-realtime`           -> messages (*) + conversations (*)
//   2. `total-unread-realtime-*`  -> conversations (*)
//   3. `browser-notifications-*`  -> messages (INSERT)
//   4. `new-message-alert-*`      -> messages (INSERT)
//
// Cada listener separado em `messages` obriga o Supabase Realtime (US-East)
// a reavaliar a policy de RLS (`EXISTS (SELECT 1 FROM conversations ...)`)
// 3 vezes por aba a cada mensagem recebida.
//
// Este provider abre 1 único canal por aba (filtrando `conversations` por
// `account_id`) e distribui os eventos em memória para todos os hooks.
// Também compartilha um mini-cache de contato por conversa para evitar
// consultas duplicadas entre o toast e a notificação do navegador.
// ============================================================

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import type { Conversation, Message } from '@/types';
import type { WhatsAppCallRecord } from '@/adapto/whatsapp-calls/types';

export interface RealtimeRowEvent<T> {
  eventType: 'INSERT' | 'UPDATE' | 'DELETE';
  new: T;
  old: Partial<T>;
}

export interface ConversationContactInfo {
  name?: string | null;
  wa_username?: string | null;
  phone?: string | null;
}

type MessageListener = (event: RealtimeRowEvent<Message>) => void;
type ConversationListener = (event: RealtimeRowEvent<Conversation>) => void;
type CallListener = (event: RealtimeRowEvent<WhatsAppCallRecord>) => void;

export interface RealtimeBusValue {
  isConnected: boolean;
  subscribeMessages: (listener: MessageListener) => () => void;
  subscribeConversations: (listener: ConversationListener) => () => void;
  subscribeCalls: (listener: CallListener) => () => void;
  resolveConversationContact: (
    conversationId: string,
  ) => Promise<ConversationContactInfo | null>;
}

const RealtimeBusContext = createContext<RealtimeBusValue | null>(null);

const CONTACT_CACHE_TTL_MS = 5 * 60 * 1000;
const CONTACT_CACHE_MAX = 200;

export function RealtimeBusProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user, accountId } = useAuth();
  const channelSuffix = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [isConnected, setIsConnected] = useState(false);

  const messageListenersRef = useRef<Set<MessageListener>>(new Set());
  const conversationListenersRef = useRef<Set<ConversationListener>>(new Set());
  const callListenersRef = useRef<Set<CallListener>>(new Set());

  const contactCacheRef = useRef<
    Map<string, { contact: ConversationContactInfo | null; expiresAt: number }>
  >(new Map());
  const contactInFlightRef = useRef<
    Map<string, Promise<ConversationContactInfo | null>>
  >(new Map());

  const subscribeMessages = useCallback((listener: MessageListener) => {
    messageListenersRef.current.add(listener);
    return () => {
      messageListenersRef.current.delete(listener);
    };
  }, []);

  const subscribeConversations = useCallback((listener: ConversationListener) => {
    conversationListenersRef.current.add(listener);
    return () => {
      conversationListenersRef.current.delete(listener);
    };
  }, []);

  const subscribeCalls = useCallback((listener: CallListener) => {
    callListenersRef.current.add(listener);
    return () => {
      callListenersRef.current.delete(listener);
    };
  }, []);

  const resolveConversationContact = useCallback(
    async (conversationId: string): Promise<ConversationContactInfo | null> => {
      const now = Date.now();
      const cached = contactCacheRef.current.get(conversationId);
      if (cached && cached.expiresAt > now) {
        return cached.contact;
      }

      const inFlight = contactInFlightRef.current.get(conversationId);
      if (inFlight) return inFlight;

      const supabase = createClient();
      const promise = (async () => {
        try {
          const { data } = await supabase
            .from('conversations')
            .select('contact:contacts(name, wa_username, phone)')
            .eq('id', conversationId)
            .maybeSingle();

          const raw = (data as { contact?: ConversationContactInfo | ConversationContactInfo[] | null } | null)?.contact;
          const contact = Array.isArray(raw) ? (raw[0] ?? null) : (raw ?? null);

          if (contactCacheRef.current.size >= CONTACT_CACHE_MAX) {
            const oldest = contactCacheRef.current.keys().next().value;
            if (oldest !== undefined) contactCacheRef.current.delete(oldest);
          }
          contactCacheRef.current.set(conversationId, {
            contact,
            expiresAt: Date.now() + CONTACT_CACHE_TTL_MS,
          });
          return contact;
        } catch {
          return null;
        } finally {
          contactInFlightRef.current.delete(conversationId);
        }
      })();

      contactInFlightRef.current.set(conversationId, promise);
      return promise;
    },
    [],
  );

  useEffect(() => {
    if (!user) return;

    const supabase = createClient();
    const convFilter = accountId
      ? {
          event: '*' as const,
          schema: 'public',
          table: 'conversations',
          filter: `account_id=eq.${accountId}`,
        }
      : {
          event: '*' as const,
          schema: 'public',
          table: 'conversations',
        };

    const channel = supabase
      .channel(`realtime-bus-${channelSuffix}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'messages' },
        (payload) => {
          const event: RealtimeRowEvent<Message> = {
            eventType: payload.eventType as RealtimeRowEvent<Message>['eventType'],
            new: payload.new as Message,
            old: payload.old as Partial<Message>,
          };
          for (const listener of messageListenersRef.current) {
            try {
              listener(event);
            } catch (err) {
              console.error('[RealtimeBus] message listener failed:', err);
            }
          }
        },
      )
      .on('postgres_changes', convFilter, (payload) => {
        const event: RealtimeRowEvent<Conversation> = {
          eventType: payload.eventType as RealtimeRowEvent<Conversation>['eventType'],
          new: payload.new as Conversation,
          old: payload.old as Partial<Conversation>,
        };
        for (const listener of conversationListenersRef.current) {
          try {
            listener(event);
          } catch (err) {
            console.error('[RealtimeBus] conversation listener failed:', err);
          }
        }
      });

    for (const change of ['INSERT', 'UPDATE'] as const) {
      if (!accountId) break;
      channel.on('postgres_changes', {
        event: change,
        schema: 'public',
        table: 'adapto_whatsapp_calls',
        filter: `account_id=eq.${accountId}`,
      }, (payload) => {
        const event: RealtimeRowEvent<WhatsAppCallRecord> = {
          eventType: payload.eventType as RealtimeRowEvent<WhatsAppCallRecord>['eventType'],
          new: payload.new as WhatsAppCallRecord,
          old: payload.old as Partial<WhatsAppCallRecord>,
        };
        for (const listener of callListenersRef.current) {
          try {
            listener(event);
          } catch (err) {
            console.error('[RealtimeBus] call listener failed:', err);
          }
        }
      });
    }
    channel.subscribe((status) => {
      setIsConnected(status === 'SUBSCRIBED');
    });

    return () => {
      supabase.removeChannel(channel);
      setIsConnected(false);
    };
  }, [user, accountId, channelSuffix]);

  const value = useMemo<RealtimeBusValue>(
    () => ({
      isConnected,
      subscribeMessages,
      subscribeConversations,
      subscribeCalls,
      resolveConversationContact,
    }),
    [
      isConnected,
      subscribeMessages,
      subscribeConversations,
      subscribeCalls,
      resolveConversationContact,
    ],
  );

  return (
    <RealtimeBusContext.Provider value={value}>
      {children}
    </RealtimeBusContext.Provider>
  );
}

/**
 * Devolve o barramento compartilhado quando montado sob `<RealtimeBusProvider>`,
 * ou `null` fora dele (testes isolados / telas fora do dashboard shell).
 */
export function useRealtimeBus(): RealtimeBusValue | null {
  return useContext(RealtimeBusContext);
}
