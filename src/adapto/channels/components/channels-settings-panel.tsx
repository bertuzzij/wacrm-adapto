'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  PlugZap,
  RefreshCw,
  ShieldCheck,
  Unplug,
  AlertTriangle,
} from 'lucide-react';
import { InstagramIcon } from '@/adapto/instagram/components/instagram-icon';
import { toast } from 'sonner';
import { formatDistanceToNow } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { InstagramConnectionSummary } from '@/adapto/channels/types';

export function ChannelsSettingsPanel() {
  const [summary, setSummary] = useState<InstagramConnectionSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectDialogOpen, setDisconnectDialogOpen] = useState(false);
  const [clearHistoryOnDisconnect, setClearHistoryOnDisconnect] =
    useState(false);
  const [syncing, setSyncing] = useState(false);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/adapto/channels/instagram/status', {
        cache: 'no-store',
      });
      if (!res.ok) throw new Error('Falha ao consultar status do Instagram');
      const data = (await res.json()) as InstagramConnectionSummary;
      setSummary(data);
    } catch (err) {
      console.error('[channels-settings]', err);
      toast.error('Não foi possível carregar o status dos canais.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleConnect = async () => {
    setConnecting(true);
    try {
      const res = await fetch('/api/adapto/channels/instagram/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ returnTo: '/settings?tab=channels' }),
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

  const handleDisconnect = async () => {
    setDisconnecting(true);
    try {
      const res = await fetch('/api/adapto/channels/instagram/connect', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clearHistory: clearHistoryOnDisconnect }),
      });
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        throw new Error(data.error || 'Erro ao desconectar Instagram.');
      }
      toast.success(
        clearHistoryOnDisconnect
          ? 'Instagram desconectado e histórico local limpo.'
          : 'Instagram desconectado. O histórico local foi preservado.',
      );
      setDisconnectDialogOpen(false);
      setClearHistoryOnDisconnect(false);
      await loadStatus();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Erro ao desconectar Instagram.',
      );
    } finally {
      setDisconnecting(false);
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    try {
      const res = await fetch('/api/adapto/instagram/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'all', force: true }),
      });
      const data = (await res.json()) as {
        conversationsSynced?: number;
        messagesInserted?: number;
        commentsSynced?: number;
        warnings?: string[];
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'Falha na sincronização.');
      }
      toast.success(
        `Sincronizado: ${data.conversationsSynced ?? 0} conversas, ${data.messagesInserted ?? 0} novas DMs e ${data.commentsSynced ?? 0} comentários.`,
      );
      if (data.warnings && data.warnings.length > 0) {
        toast.warning(data.warnings[0]);
      }
      await loadStatus();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Erro ao sincronizar Instagram.',
      );
    } finally {
      setSyncing(false);
    }
  };

  const webhookUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/adapto/channels/composio/webhook`
      : '/api/adapto/channels/composio/webhook';

  const copyWebhookUrl = async () => {
    try {
      await navigator.clipboard.writeText(webhookUrl);
      toast.success('URL do webhook copiada.');
    } catch {
      toast.error('Não foi possível copiar a URL.');
    }
  };

  const conn = summary?.connection;
  const isConnected = conn?.status === 'connected';
  const isPending = conn?.status === 'pending';

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-tr from-amber-500 via-pink-500 to-purple-600 text-white shadow-sm">
                <InstagramIcon className="h-5 w-5" />
              </div>
              <div>
                <CardTitle className="flex items-center gap-2 text-base">
                  Instagram (via Composio)
                  {loading ? null : isConnected ? (
                    <Badge
                      variant="outline"
                      className="border-emerald-500/40 bg-emerald-500/10 text-emerald-500"
                    >
                      <CheckCircle2 className="mr-1 h-3 w-3" />
                      Conectado
                    </Badge>
                  ) : isPending ? (
                    <Badge
                      variant="outline"
                      className="border-amber-500/40 bg-amber-500/10 text-amber-500"
                    >
                      Aguardando OAuth
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="text-muted-foreground">
                      Desconectado
                    </Badge>
                  )}
                </CardTitle>
                <CardDescription>
                  Atendimento humano de Direct Messages (DMs) e comentários em
                  posts/reels usando OAuth gerenciado pelo Composio.
                </CardDescription>
              </div>
            </div>

            {isConnected ? (
              <Button
                variant="outline"
                size="sm"
                nativeButton={false}
                render={<Link href="/instagram" />}
              >
                Abrir seção Instagram
                <ExternalLink className="ml-1.5 h-3.5 w-3.5" />
              </Button>
            ) : null}
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {loading ? (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Carregando status da integração…
            </div>
          ) : !summary?.composioConfigured ? (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                <div className="space-y-2">
                  <p className="font-medium text-foreground">
                    Configure a chave do Composio no servidor para ativar o OAuth
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Adicione as variáveis abaixo no <code>.env.local</code> (ou
                    painel de deploy) e reinicie o servidor:
                  </p>
                  <pre className="overflow-x-auto rounded-md border border-border bg-background p-2.5 text-xs">
{`COMPOSIO_API_KEY=ak_sua_chave_aqui
# Opcional — se omitido, o sistema cria/usa automaticamente o Auth Config Managed do Instagram:
COMPOSIO_INSTAGRAM_AUTH_CONFIG_ID=ac_seu_auth_config_aqui`}
                  </pre>
                </div>
              </div>
            </div>
          ) : (
            <>
              {isConnected && conn ? (
                <div className="grid gap-3 rounded-lg border border-border bg-muted/30 p-4 sm:grid-cols-3">
                  <div>
                    <p className="text-xs text-muted-foreground">Conta conectada</p>
                    <p className="mt-0.5 text-sm font-semibold text-foreground">
                      {conn.username
                        ? `@${conn.username}`
                        : conn.display_name || 'Instagram Profissional'}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">ID Composio</p>
                    <p className="mt-0.5 truncate font-mono text-xs text-foreground">
                      {conn.composio_connected_account_id || '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">
                      Última sincronização
                    </p>
                    <p className="mt-0.5 text-sm text-foreground">
                      {conn.last_synced_at
                        ? formatDistanceToNow(new Date(conn.last_synced_at), {
                            addSuffix: true,
                            locale: ptBR,
                          })
                        : 'Ainda não sincronizado'}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-border bg-muted/20 p-4 text-xs text-muted-foreground space-y-1.5">
                  <p className="font-medium text-foreground">
                    Antes de conectar sua conta:
                  </p>
                  <ul className="list-disc space-y-1 pl-4">
                    <li>
                      A conta precisa ser <strong>Instagram Profissional</strong>{' '}
                      (Business ou Creator). Contas pessoais não são suportadas pela
                      API da Meta.
                    </li>
                    <li>
                      No app do Instagram (celular), ative:{' '}
                      <em>
                        Configurações → Mensagens e respostas ao story → Controles
                        de mensagem → Permitir acesso às mensagens
                      </em>
                      .
                    </li>
                    <li>
                      A janela de resposta de DM segue a regra oficial da Meta de{' '}
                      <strong>24 horas</strong> após a última mensagem do cliente.
                    </li>
                  </ul>
                </div>
              )}

              {conn?.last_error ? (
                <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  Último aviso: {conn.last_error}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                {!isConnected ? (
                  <>
                    <Button
                      onClick={handleConnect}
                      disabled={connecting}
                      className="gap-2"
                    >
                      {connecting ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <PlugZap className="h-4 w-4" />
                      )}
                      {isPending
                        ? 'Continuar conexão OAuth'
                        : 'Conectar Instagram via Composio'}
                    </Button>
                    {isPending || conn?.status === 'error' ? (
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        onClick={() => setDisconnectDialogOpen(true)}
                        disabled={disconnecting}
                        className="gap-1.5"
                      >
                        <Unplug className="h-3.5 w-3.5" />
                        Desconectar Instagram
                      </Button>
                    ) : null}
                  </>
                ) : (
                  <>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleSync}
                      disabled={syncing}
                      className="gap-2"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`}
                      />
                      Sincronizar agora
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleConnect}
                      disabled={connecting}
                    >
                      Reconectar OAuth
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      onClick={() => setDisconnectDialogOpen(true)}
                      disabled={disconnecting}
                      className="gap-1.5 sm:ml-auto"
                    >
                      <Unplug className="h-3.5 w-3.5" />
                      Desconectar Instagram
                    </Button>
                  </>
                )}
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Webhook opcional para tempo real */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <ShieldCheck className="h-4 w-4 text-primary" />
            Webhook Push do Composio (Opcional — Tempo Real)
          </CardTitle>
          <CardDescription>
            O módulo já funciona via sincronização incremental sem configurar
            webhook. Caso ative triggers push no painel do Composio, aponte o
            destino para esta URL e defina <code>COMPOSIO_WEBHOOK_SECRET</code>.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center gap-2">
            <code className="flex-1 truncate rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
              {webhookUrl}
            </code>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={copyWebhookUrl}
              className="shrink-0 gap-1.5"
            >
              <Copy className="h-3.5 w-3.5" />
              Copiar
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Status da assinatura HMAC:{' '}
            {summary?.webhookConfigured ? (
              <span className="font-medium text-emerald-500">
                Configurada (COMPOSIO_WEBHOOK_SECRET ativo)
              </span>
            ) : (
              <span>Não configurada (usando sincronização incremental)</span>
            )}
          </p>
        </CardContent>
      </Card>

      <Dialog
        open={disconnectDialogOpen}
        onOpenChange={(open) => {
          if (!disconnecting) setDisconnectDialogOpen(open);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Desconectar Instagram?</DialogTitle>
            <DialogDescription>
              A autorização OAuth no Composio será revogada e a sincronização
              automática de DMs e comentários desta conta será interrompida.
              Você poderá reconectar esta ou outra conta a qualquer momento.
            </DialogDescription>
          </DialogHeader>

          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-muted/30 p-3 text-xs">
            <Checkbox
              checked={clearHistoryOnDisconnect}
              onCheckedChange={(checked) =>
                setClearHistoryOnDisconnect(checked === true)
              }
              disabled={disconnecting}
              className="mt-0.5"
            />
            <span className="space-y-0.5">
              <span className="block font-medium text-foreground">
                Também limpar DMs e comentários sincronizados localmente
              </span>
              <span className="block text-muted-foreground">
                Opcional — útil se você for conectar outro perfil do Instagram.
                Seus contatos e conversas do WhatsApp não são afetados.
              </span>
            </span>
          </label>

          <DialogFooter className="gap-2 sm:gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={disconnecting}
              onClick={() => setDisconnectDialogOpen(false)}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={disconnecting}
              onClick={() => void handleDisconnect()}
              className="gap-1.5"
            >
              {disconnecting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Unplug className="h-3.5 w-3.5" />
              )}
              Desconectar Instagram
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
