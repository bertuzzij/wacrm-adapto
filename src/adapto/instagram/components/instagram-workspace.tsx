'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  AlertTriangle,
  Loader2,
  MessageCircle,
  MessageSquare,
  PlugZap,
  RefreshCw,
  Settings,
} from 'lucide-react';
import { InstagramIcon } from './instagram-icon';
import { formatDistanceToNow } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { toast } from 'sonner';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { hasMinRole } from '@/lib/auth/roles';
import { cn } from '@/lib/utils';
import type {
  InstagramComment,
  InstagramConnectionSummary,
  InstagramConversation,
} from '@/adapto/channels/types';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { InstagramDmsView } from './instagram-dms-view';
import { InstagramCommentsView } from './instagram-comments-view';
import {
  LinkContactDialog,
  type LinkContactTarget,
} from './link-contact-dialog';

export function InstagramWorkspace() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { accountId, accountRole, canEditSettings } = useAuth();
  const canWrite = accountRole ? hasMinRole(accountRole, 'agent') : false;

  const [tab, setTab] = useState<'dms' | 'comments'>('dms');
  const [summary, setSummary] = useState<InstagramConnectionSummary | null>(
    null,
  );
  const [statusLoading, setStatusLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const [conversations, setConversations] = useState<InstagramConversation[]>(
    [],
  );
  const [conversationsLoading, setConversationsLoading] = useState(false);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);

  const [comments, setComments] = useState<InstagramComment[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);

  const [linkTarget, setLinkTarget] = useState<LinkContactTarget | null>(null);

  const isConnected = summary?.connection?.status === 'connected';

  const fetchStatus = useCallback(async (opts: { silent?: boolean } = {}) => {
    if (!opts.silent) {
      setStatusLoading(true);
    }
    try {
      const res = await fetch('/api/adapto/channels/instagram/status', {
        cache: 'no-store',
      });
      if (!res.ok) throw new Error('Falha ao verificar conexão Instagram.');
      const data = (await res.json()) as InstagramConnectionSummary;
      setSummary(data);
      return data;
    } catch (err) {
      console.error('[instagram-workspace]', err);
      return null;
    } finally {
      if (!opts.silent) {
        setStatusLoading(false);
      }
    }
  }, []);

  const fetchConversations = useCallback(
    async (opts: { silent?: boolean } = {}) => {
      if (!opts.silent) setConversationsLoading(true);
      try {
        const res = await fetch('/api/adapto/instagram/conversations', {
          cache: 'no-store',
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          conversations: InstagramConversation[];
        };
        setConversations(data.conversations ?? []);
      } finally {
        if (!opts.silent) setConversationsLoading(false);
      }
    },
    [],
  );

  const fetchComments = useCallback(
    async (opts: { silent?: boolean } = {}) => {
      if (!opts.silent) setCommentsLoading(true);
      try {
        const res = await fetch('/api/adapto/instagram/comments', {
          cache: 'no-store',
        });
        if (!res.ok) return;
        const data = (await res.json()) as { comments: InstagramComment[] };
        setComments(data.comments ?? []);
      } finally {
        if (!opts.silent) setCommentsLoading(false);
      }
    },
    [],
  );

  const triggerSync = useCallback(
    async (opts: { force?: boolean; silent?: boolean } = {}) => {
      if (!canWrite) return;
      if (!opts.silent) setSyncing(true);
      try {
        const res = await fetch('/api/adapto/instagram/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scope: 'all', force: opts.force === true }),
        });
        const data = (await res.json()) as {
          throttled?: boolean;
          conversationsSynced?: number;
          messagesInserted?: number;
          commentsSynced?: number;
          warnings?: string[];
          error?: string;
        };
        if (!res.ok) {
          if (!opts.silent) {
            toast.error(data.error || 'Falha ao sincronizar Instagram.');
          }
          return;
        }
        await Promise.all([
          fetchConversations({ silent: true }),
          fetchComments({ silent: true }),
          fetchStatus({ silent: true }),
        ]);
        if (!opts.silent && !data.throttled) {
          toast.success(
            `Atualizado: ${data.messagesInserted ?? 0} novas DMs e ${data.commentsSynced ?? 0} novos comentários.`,
          );
          if (data.warnings && data.warnings.length > 0) {
            toast.warning(data.warnings[0]);
          }
        }
      } finally {
        if (!opts.silent) setSyncing(false);
      }
    },
    [canWrite, fetchComments, fetchConversations, fetchStatus],
  );

  // Carregamento inicial + tratamento de retorno do OAuth
  useEffect(() => {
    const igConnected = searchParams.get('ig_connected');
    const igError = searchParams.get('ig_error');

    if (igError) {
      const errorMessages: Record<string, string> = {
        invalid_state: 'Sessão de autorização expirada. Tente conectar novamente.',
        account_mismatch: 'A conta autenticada não corresponde à conexão iniciada.',
        oauth_failed: 'Autorização cancelada ou rejeitada pelo Instagram.',
        not_active: 'A conexão ainda não ficou ativa no Composio.',
        persist_failed: 'Não foi possível salvar a conexão no banco.',
        callback_error: 'Erro ao concluir conexão com o Instagram.',
      };
      toast.error(errorMessages[igError] || 'Erro na conexão com o Instagram.');
      router.replace('/instagram', { scroll: false });
    }

    void fetchStatus().then((data) => {
      if (data?.connection?.status === 'connected') {
        void Promise.all([fetchConversations(), fetchComments()]);
        if (igConnected === '1') {
          toast.success('Instagram conectado com sucesso! Sincronizando dados…');
          router.replace('/instagram', { scroll: false });
          void triggerSync({ force: true, silent: true });
        }
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Supabase Realtime nas tabelas isoladas do Instagram (atualização 100% silenciosa)
  useEffect(() => {
    if (!isConnected || !accountId) return;
    const supabase = createClient();
    const channel = supabase
      .channel(`adapto-ig-workspace-${accountId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'adapto_instagram_conversations',
          filter: `account_id=eq.${accountId}`,
        },
        () => void fetchConversations({ silent: true }),
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'adapto_instagram_comments',
          filter: `account_id=eq.${accountId}`,
        },
        () => void fetchComments({ silent: true }),
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'adapto_channel_connections',
          filter: `account_id=eq.${accountId}`,
        },
        () => void fetchStatus({ silent: true }),
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [isConnected, accountId, fetchConversations, fetchComments, fetchStatus]);

  const handleConnect = async () => {
    setConnecting(true);
    try {
      const res = await fetch('/api/adapto/channels/instagram/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ returnTo: '/instagram' }),
      });
      const data = (await res.json()) as {
        redirectUrl?: string;
        error?: string;
      };
      if (!res.ok || !data.redirectUrl) {
        throw new Error(data.error || 'Erro ao iniciar conexão OAuth.');
      }
      window.location.href = data.redirectUrl;
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Erro ao conectar Instagram.',
      );
      setConnecting(false);
    }
  };

  const unreadDmCount = useMemo(
    () => conversations.filter((c) => c.unread_count > 0).length,
    [conversations],
  );
  const pendingCommentCount = useMemo(
    () => comments.filter((c) => c.status === 'pending').length,
    [comments],
  );

  if (statusLoading) {
    return (
      <div className="flex h-[calc(100vh-8rem)] items-center justify-center text-sm text-muted-foreground">
        <Loader2 className="mr-2 h-5 w-5 animate-spin text-primary" />
        Carregando canal Instagram…
      </div>
    );
  }

  // Estado desconectado: onboarding guiado
  if (!isConnected) {
    return (
      <div className="mx-auto max-w-2xl py-8">
        <Card>
          <CardHeader>
            <div className="flex items-center gap-3">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-tr from-amber-500 via-pink-500 to-purple-600 text-white shadow-sm">
                <InstagramIcon className="h-6 w-6" />
              </div>
              <div>
                <CardTitle className="text-lg">
                  Atendimento Instagram (DMs e Comentários)
                </CardTitle>
                <CardDescription>
                  Conecte seu perfil profissional via OAuth do Composio para
                  responder Direct Messages e comentários sem sair do CRM.
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-5">
            {!summary?.composioConfigured ? (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                  <div className="space-y-2">
                    <p className="font-medium text-foreground">
                      Falta configurar a chave do Composio no servidor
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Adicione <code>COMPOSIO_API_KEY</code> no arquivo{' '}
                      <code>.env.local</code> do projeto (e opcionalmente{' '}
                      <code>COMPOSIO_INSTAGRAM_AUTH_CONFIG_ID</code>) e
                      reinicie a aplicação.
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <>
                <div className="rounded-lg border border-border bg-muted/30 p-4 text-xs text-muted-foreground space-y-2">
                  <p className="font-semibold text-foreground">
                    Checklist rápido antes de conectar:
                  </p>
                  <ul className="list-disc space-y-1 pl-4">
                    <li>
                      Conta Instagram do tipo{' '}
                      <strong>Profissional (Business ou Creator)</strong>.
                    </li>
                    <li>
                      No aplicativo do Instagram:{' '}
                      <em>
                        Configurações → Mensagens e respostas ao story →
                        Controles de mensagem → Permitir acesso às mensagens
                      </em>
                      .
                    </li>
                    <li>
                      Este canal opera de forma totalmente isolada da sua Inbox
                      de WhatsApp e com atendimento humano.
                    </li>
                  </ul>
                </div>

                {canEditSettings ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      onClick={() => void handleConnect()}
                      disabled={connecting}
                      className="gap-2"
                    >
                      {connecting ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <PlugZap className="h-4 w-4" />
                      )}
                      Conectar Instagram via Composio
                    </Button>
                    <Button
                      variant="outline"
                      nativeButton={false}
                      render={<Link href="/settings?tab=channels" />}
                    >
                      <Settings className="mr-1.5 h-4 w-4" />
                      Configurações de Canais
                    </Button>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Peça a um administrador ou proprietário da conta para
                    conectar o Instagram em{' '}
                    <strong>Configurações → Canais</strong>.
                  </p>
                )}
              </>
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex h-[calc(100dvh-5.5rem)] min-h-[520px] w-full min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card">
      {/* Barra superior responsiva da seção Instagram */}
      <div className="flex flex-col gap-2.5 border-b border-border px-3 py-2.5 sm:px-4 md:flex-row md:items-center md:justify-between">
        <div className="flex items-center justify-between gap-2 md:justify-start">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-tr from-amber-500 via-pink-500 to-purple-600 text-white">
              <InstagramIcon className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-sm font-semibold text-foreground">
                  {summary?.connection?.username
                    ? `@${summary.connection.username}`
                    : summary?.connection?.display_name || 'Instagram'}
                </h2>
                <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
              </div>
              <p className="truncate text-[11px] text-muted-foreground">
                {summary?.connection?.last_synced_at
                  ? `Sincronizado ${formatDistanceToNow(
                      new Date(summary.connection.last_synced_at),
                      { addSuffix: true, locale: ptBR },
                    )}`
                  : 'Pronto para sincronizar'}
              </p>
            </div>
          </div>

          {/* Ações no mobile (alinhadas ao lado do perfil) */}
          <div className="flex shrink-0 items-center gap-1.5 md:hidden">
            {canWrite ? (
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                disabled={syncing}
                onClick={() => void triggerSync({ force: true, silent: false })}
                title="Sincronizar agora"
              >
                <RefreshCw
                  className={cn('h-3.5 w-3.5', syncing && 'animate-spin')}
                />
              </Button>
            ) : null}
            {canEditSettings ? (
              <Button
                variant="ghost"
                size="icon-sm"
                nativeButton={false}
                render={<Link href="/settings?tab=channels" />}
                title="Configurações do Instagram"
              >
                <Settings className="h-4 w-4" />
              </Button>
            ) : null}
          </div>
        </div>

        {/* Abas DMs | Comentários (largura total no mobile, compacta no desktop) */}
        <Tabs
          value={tab}
          onValueChange={(value) => {
            if (value === 'dms' || value === 'comments') setTab(value);
          }}
          className="w-full md:w-auto"
        >
          <TabsList className="grid h-8 w-full grid-cols-2 md:inline-flex md:w-auto">
            <TabsTrigger value="dms" className="gap-1.5 text-xs">
              <MessageSquare className="h-3.5 w-3.5" />
              Direct (DMs)
              {unreadDmCount > 0 ? (
                <span className="ml-0.5 rounded-full bg-primary px-1.5 py-0.2 text-[10px] font-semibold text-primary-foreground">
                  {unreadDmCount}
                </span>
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="comments" className="gap-1.5 text-xs">
              <MessageCircle className="h-3.5 w-3.5" />
              Comentários
              {pendingCommentCount > 0 ? (
                <span className="ml-0.5 rounded-full bg-amber-500 px-1.5 py-0.2 text-[10px] font-semibold text-white">
                  {pendingCommentCount}
                </span>
              ) : null}
            </TabsTrigger>
          </TabsList>
        </Tabs>

        {/* Ações no desktop */}
        <div className="hidden shrink-0 items-center gap-1.5 md:flex">
          {canWrite ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={syncing}
              onClick={() => void triggerSync({ force: true, silent: false })}
              className="gap-1.5"
            >
              <RefreshCw
                className={cn('h-3.5 w-3.5', syncing && 'animate-spin')}
              />
              <span>Sincronizar</span>
            </Button>
          ) : null}
          {canEditSettings ? (
            <Button
              variant="ghost"
              size="icon-sm"
              nativeButton={false}
              render={<Link href="/settings?tab=channels" />}
              title="Configurações do Instagram"
            >
              <Settings className="h-4 w-4" />
            </Button>
          ) : null}
        </div>
      </div>

      {/* Conteúdo da aba ativa */}
      {tab === 'dms' ? (
        <InstagramDmsView
          conversations={conversations}
          loading={conversationsLoading}
          canWrite={canWrite}
          activeId={activeConvId}
          onSelectConversation={(conv) => setActiveConvId(conv?.id ?? null)}
          onConversationUpdated={(updated) =>
            setConversations((prev) =>
              prev.map((c) => (c.id === updated.id ? updated : c)),
            )
          }
          onLinkContact={(conv) =>
            setLinkTarget({
              externalUserId: conv.participant_ig_id,
              username: conv.participant_username,
              displayName: conv.participant_name,
              avatarUrl: conv.participant_avatar_url,
              conversationId: conv.id,
            })
          }
        />
      ) : (
        <InstagramCommentsView
          comments={comments}
          loading={commentsLoading}
          canWrite={canWrite}
          onCommentUpdated={(updated) =>
            setComments((prev) =>
              prev.map((c) => (c.id === updated.id ? updated : c)),
            )
          }
          onCommentDeleted={(deletedId) =>
            setComments((prev) => prev.filter((c) => c.id !== deletedId))
          }
          onLinkContact={(comment) =>
            setLinkTarget({
              externalUserId: comment.author_ig_id ?? '',
              username: comment.author_username,
              displayName: comment.author_username
                ? `@${comment.author_username}`
                : null,
              commentId: comment.id,
            })
          }
        />
      )}

      <LinkContactDialog
        target={linkTarget}
        onClose={() => setLinkTarget(null)}
        onLinked={() => {
          void Promise.all([fetchConversations(), fetchComments()]);
        }}
      />
    </div>
  );
}
