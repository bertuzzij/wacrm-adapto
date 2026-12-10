'use client';

// ============================================================
// Copilot de conversa — painel flutuante da Inbox.
//
// O atendente aciona o botão flutuante na área de mensagens e recebe,
// sob demanda, uma leitura da conversa: o que está acontecendo, o que
// trava, como conduzir e uma resposta sugerida. Nada é enviado sozinho —
// a resposta só chega ao compositor quando o atendente clica em
// "Usar no chat", e o envio continua sendo decisão humana.
// ============================================================

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ClipboardCopy,
  Compass,
  Loader2,
  MessageSquareQuote,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';

import { cn } from '@/lib/utils';
import type { Message } from '@/types';
import {
  countMessagesAfterAnalysis,
  formatCopilotAsPlainText,
  isCopilotAnalysisStale,
  type CopilotPlainLabels,
} from './rules';
import type { CopilotAnalysis, CopilotApiResponse } from './types';

interface CopilotPanelProps {
  conversationId: string;
  /** Mensagens visíveis na conversa — base do aviso de análise velha. */
  messages: Message[];
  /** Sem permissão de envio (viewer), o botão de usar no chat não aparece. */
  canUseReply: boolean;
  /** Coloca a resposta sugerida no compositor. */
  onUseReply: (text: string) => void;
}

type PanelStatus =
  'idle' | 'loading' | 'ready' | 'error' | 'not_configured' | 'no_messages';

/** Retorna o `created_at` da mensagem mais recente da lista. */
function latestCreatedAt(messages: Message[]): string | null {
  let latest: string | null = null;
  let latestTs = -Infinity;
  for (const m of messages) {
    const ts = Date.parse(m.created_at);
    if (Number.isFinite(ts) && ts > latestTs) {
      latestTs = ts;
      latest = m.created_at;
    }
  }
  return latest;
}

export function CopilotPanel({
  conversationId,
  messages,
  canUseReply,
  onUseReply,
}: CopilotPanelProps) {
  const t = useTranslations('Inbox.copilot');

  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<PanelStatus>('idle');
  const [analysis, setAnalysis] = useState<CopilotAnalysis | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Uma resposta em voo só pode pintar o painel se a conversa ainda for a
  // mesma. Sem isto, trocar de conversa durante a geração mostraria a
  // análise de um cliente no painel de outro. O ref espelha a conversa
  // atual para a promises em voo lerem o valor de agora — e não o que a
  // closure capturou quando a requisição foi disparada.
  const activeConversationRef = useRef(conversationId);
  useEffect(() => {
    activeConversationRef.current = conversationId;
  }, [conversationId]);

  const messageCreatedAts = useMemo(
    () => messages.map((m) => m.created_at),
    [messages]
  );
  const latestAt = useMemo(() => latestCreatedAt(messages), [messages]);

  const staleCount = useMemo(() => {
    if (!analysis) return 0;
    return countMessagesAfterAnalysis(
      analysis.analyzed_through,
      messageCreatedAts
    );
  }, [analysis, messageCreatedAts]);

  const stale = useMemo(
    () =>
      analysis
        ? isCopilotAnalysisStale(analysis.analyzed_through, latestAt)
        : false,
    [analysis, latestAt]
  );

  // Trocar de conversa fecha o painel e descarta a análise anterior: o
  // diagnóstico pertence à conversa que estava aberta. Ajuste feito
  // durante o render (padrão do React para "estado derivado de prop"),
  // não num efeito — um efeito custaria um render extra com a análise
  // antiga visível na conversa nova.
  const [panelConversationId, setPanelConversationId] =
    useState(conversationId);
  if (conversationId !== panelConversationId) {
    setPanelConversationId(conversationId);
    setOpen(false);
    setStatus('idle');
    setAnalysis(null);
    setErrorMessage(null);
  }

  // Esc fecha o painel — padrão de painel flutuante.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const runAnalysis = useCallback(async () => {
    // A análise pertence à conversa que estava aberta quando o atendente
    // clicou. Se ele trocar de conversa durante a geração, a resposta é
    // descartada em vez de pintar o painel de outro cliente.
    const requestConversationId = conversationId;
    setStatus('loading');
    setErrorMessage(null);
    try {
      const res = await fetch('/api/ai/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversation_id: conversationId }),
      });
      const data = (await res
        .json()
        .catch(() => ({}))) as Partial<CopilotApiResponse> & {
        error?: string;
        code?: string;
      };

      if (activeConversationRef.current !== requestConversationId) return;

      if (!res.ok || !data.analysis) {
        if (data.code === 'ai_not_configured') {
          setStatus('not_configured');
          return;
        }
        // Conversa sem mensagens úteis não é falha — é o estado normal de
        // uma conversa recém-aberta. Mostra a dica, não um erro vermelho.
        if (data.code === 'no_messages') {
          setStatus('no_messages');
          return;
        }
        setStatus('error');
        setErrorMessage(data.error ?? t('analyzeFailed'));
        return;
      }

      setAnalysis(data.analysis);
      setStatus('ready');
    } catch {
      if (activeConversationRef.current !== requestConversationId) return;
      setStatus('error');
      setErrorMessage(t('analyzeFailed'));
    }
  }, [conversationId, t]);

  // Abrir pela primeira vez já dispara a análise — o botão é o gatilho, e
  // pedir um segundo clique para "analisar" seria atrito no atendimento.
  // O disparo fica fora do updater de `setOpen`: updater deve ser puro, e o
  // StrictMode o chama duas vezes (duas requisições, dois gastos na chave).
  const handleToggle = useCallback(() => {
    const next = !open;
    setOpen(next);
    if (next && status === 'idle') {
      void runAnalysis();
    }
  }, [open, runAnalysis, status]);

  const handleUseReply = useCallback(() => {
    const reply = analysis?.suggested_reply?.trim();
    if (!reply) return;
    onUseReply(reply);
  }, [analysis, onUseReply]);

  const handleCopy = useCallback(async () => {
    if (!analysis) return;
    const labels: Partial<CopilotPlainLabels> = {
      header: t('plainHeader'),
      situation: t('situation'),
      intent: t('intent'),
      blocker: t('blocker'),
      guidance: t('guidance'),
      ask: t('question'),
      reply: t('suggestedReply'),
      needsCheck: t('needsCheck'),
    };
    try {
      await navigator.clipboard.writeText(
        formatCopilotAsPlainText(analysis, { labels })
      );
      setCopied(true);
      toast.success(t('copied'));
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error(t('copyFailed'));
    }
  }, [analysis, t]);

  const busy = status === 'loading';

  return (
    <>
      {/* Botão flutuante. Ancorado no canto inferior direito da área de
          mensagens; sobe um pouco quando o compositor ocupa o rodapé e
          continua visível abaixo do painel (que abre acima dele), servindo
          de fechar rápido. */}
      <button
        type="button"
        onClick={handleToggle}
        aria-expanded={open}
        aria-label={open ? t('close') : t('open')}
        title={open ? t('close') : t('open')}
        className="focus-visible:ring-offset-background absolute right-4 bottom-16 z-20 flex h-11 items-center gap-2 rounded-full border border-cyan-700 bg-cyan-400 px-3.5 text-sm font-medium text-slate-950 shadow-lg transition-colors hover:bg-cyan-300 focus-visible:ring-2 focus-visible:ring-cyan-600 focus-visible:ring-offset-2 focus-visible:outline-none"
      >
        {busy ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        ) : (
          <Sparkles className="h-4 w-4" aria-hidden="true" />
        )}
        <span className="hidden sm:inline">{t('title')}</span>
        {stale && !open ? (
          <span
            className="ml-0.5 h-2 w-2 rounded-full bg-amber-300 ring-1 ring-slate-950"
            aria-hidden="true"
          />
        ) : null}
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label={t('title')}
          className="copilot-dialog bg-card absolute right-4 bottom-28 z-20 flex max-h-[calc(100%-8rem)] w-[min(26rem,calc(100%-2rem))] flex-col overflow-hidden rounded-xl border border-cyan-500/35 shadow-2xl"
        >
          {/* Cabeçalho */}
          <div className="flex shrink-0 items-start justify-between gap-2 border-b border-cyan-500/20 bg-cyan-500/5 px-3.5 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-cyan-500/15 text-[color:var(--copilot-ink)]">
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <p className="text-foreground truncate text-sm font-semibold">
                  {t('title')}
                </p>
                <p className="text-muted-foreground truncate text-[11px]">
                  {t('subtitle')}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => void runAnalysis()}
                disabled={busy}
                title={analysis ? t('refreshAnalysis') : t('analyze')}
                aria-label={analysis ? t('refreshAnalysis') : t('analyze')}
                className="text-muted-foreground hover:bg-muted hover:text-foreground rounded-md p-1.5 transition-colors disabled:opacity-50"
              >
                <RefreshCw
                  className={cn('h-3.5 w-3.5', busy && 'animate-spin')}
                  aria-hidden="true"
                />
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                title={t('close')}
                aria-label={t('close')}
                className="text-muted-foreground hover:bg-muted hover:text-foreground rounded-md p-1.5 transition-colors"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Corpo */}
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-3.5 py-3">
            {status === 'loading' && !analysis ? (
              <div className="space-y-2.5" aria-live="polite">
                <p className="flex items-center gap-2 text-xs font-medium text-[color:var(--copilot-ink)]">
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin"
                    aria-hidden="true"
                  />
                  {t('analyzing')}
                </p>
                <div className="space-y-2">
                  <div className="bg-muted h-3 w-3/4 animate-pulse rounded" />
                  <div className="bg-muted h-3 w-full animate-pulse rounded" />
                  <div className="bg-muted h-3 w-5/6 animate-pulse rounded" />
                  <div className="bg-muted h-3 w-2/3 animate-pulse rounded" />
                </div>
              </div>
            ) : status === 'no_messages' ? (
              <div className="border-border bg-muted/20 text-muted-foreground rounded-lg border p-3 text-xs">
                <p>{t('noMessages')}</p>
              </div>
            ) : status === 'not_configured' ? (
              <div className="border-border bg-muted/20 text-muted-foreground rounded-lg border p-3 text-xs">
                <p>{t('notConfiguredHint')}</p>
                <Link
                  href="/settings?section=ai"
                  className="mt-2 inline-block text-[11px] font-medium text-[color:var(--copilot-ink)] hover:underline"
                >
                  {t('openAiSettings')}
                </Link>
              </div>
            ) : status === 'error' ? (
              <div className="border-destructive/30 bg-destructive/10 rounded-lg border p-3 text-xs text-[color:var(--copilot-error)]">
                <p className="flex items-start gap-1.5">
                  <AlertTriangle
                    className="mt-0.5 h-3.5 w-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span>{errorMessage ?? t('analyzeFailed')}</span>
                </p>
                <button
                  type="button"
                  onClick={() => void runAnalysis()}
                  className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold underline underline-offset-2 hover:opacity-80"
                >
                  <RefreshCw className="h-2.5 w-2.5" aria-hidden="true" />
                  {t('retry')}
                </button>
              </div>
            ) : analysis ? (
              <div className="space-y-3">
                {/* Aviso de análise desatualizada */}
                {stale ? (
                  <div className="flex items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-[11px] text-[color:var(--copilot-warning)]">
                    <AlertTriangle
                      className="mt-0.5 h-3 w-3 shrink-0"
                      aria-hidden="true"
                    />
                    <span className="flex-1">
                      {staleCount > 0
                        ? t('staleCount', { count: staleCount })
                        : t('staleGeneric')}
                    </span>
                  </div>
                ) : null}

                {/* O que está acontecendo */}
                <section>
                  <h3 className="text-muted-foreground flex items-center gap-1.5 text-[11px] font-semibold tracking-wide uppercase">
                    <Compass className="h-3 w-3 shrink-0" aria-hidden="true" />
                    {t('situation')}
                  </h3>
                  <p className="text-foreground mt-1 text-xs leading-relaxed">
                    {analysis.situation}
                  </p>
                  {analysis.intent ? (
                    <p className="text-muted-foreground mt-1.5 text-[11px]">
                      <span className="text-foreground font-medium">
                        {t('intent')}:
                      </span>{' '}
                      {analysis.intent}
                    </p>
                  ) : null}
                  {analysis.blocker ? (
                    <p className="text-muted-foreground mt-1 text-[11px]">
                      <span className="text-foreground font-medium">
                        {t('blocker')}:
                      </span>{' '}
                      {analysis.blocker}
                    </p>
                  ) : null}
                </section>

                {/* Como conduzir */}
                <section className="rounded-lg border border-cyan-500/25 bg-cyan-500/5 p-2.5">
                  <h3 className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-[color:var(--copilot-ink)] uppercase">
                    <ArrowRight
                      className="h-3 w-3 shrink-0"
                      aria-hidden="true"
                    />
                    {t('guidance')}
                  </h3>
                  <p className="text-foreground mt-1 text-xs leading-relaxed">
                    {analysis.guidance}
                  </p>
                  {analysis.question ? (
                    <p className="text-foreground/90 mt-2 flex items-start gap-1.5 text-[11px]">
                      <MessageSquareQuote
                        className="mt-0.5 h-3 w-3 shrink-0 text-[color:var(--copilot-ink)]"
                        aria-hidden="true"
                      />
                      <span>
                        <span className="font-medium">{t('question')}:</span>{' '}
                        {analysis.question}
                      </span>
                    </p>
                  ) : null}
                </section>

                {/* Confirmar antes de responder */}
                {analysis.needs_check ? (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5">
                    <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-[color:var(--copilot-warning)]">
                      <AlertTriangle
                        className="mt-0.5 h-3 w-3 shrink-0"
                        aria-hidden="true"
                      />
                      <span>
                        <span className="font-semibold">
                          {t('needsCheck')}:
                        </span>{' '}
                        {analysis.needs_check}
                      </span>
                    </p>
                  </div>
                ) : null}

                {/* Resposta sugerida */}
                {analysis.suggested_reply ? (
                  <section className="border-border bg-muted/15 rounded-lg border p-2.5">
                    <h3 className="text-muted-foreground flex items-center gap-1.5 text-[11px] font-semibold tracking-wide uppercase">
                      <Sparkles
                        className="h-3 w-3 shrink-0 text-[color:var(--copilot-ink)]"
                        aria-hidden="true"
                      />
                      {t('suggestedReply')}
                    </h3>
                    <p className="text-foreground/90 mt-1 text-xs leading-relaxed break-words whitespace-pre-wrap">
                      {analysis.suggested_reply}
                    </p>

                    <div className="mt-2 grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={handleUseReply}
                        disabled={!canUseReply}
                        title={canUseReply ? undefined : t('readOnly')}
                        className="flex items-center justify-center gap-1 rounded-md bg-cyan-400 px-2 py-1.5 text-[11px] font-semibold text-slate-950 transition-colors hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <ArrowRight className="h-3 w-3" aria-hidden="true" />
                        {t('useInChat')}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopy()}
                        className="border-border bg-muted/40 text-foreground flex items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors hover:border-cyan-500/40 hover:bg-cyan-500/5"
                      >
                        {copied ? (
                          <Check
                            className="h-3 w-3 text-emerald-500"
                            aria-hidden="true"
                          />
                        ) : (
                          <ClipboardCopy
                            className="text-muted-foreground h-3 w-3"
                            aria-hidden="true"
                          />
                        )}
                        {t('copy')}
                      </button>
                    </div>
                  </section>
                ) : (
                  <p className="border-border bg-muted/15 text-muted-foreground rounded-lg border px-2.5 py-2 text-[11px] italic">
                    {t('noSuggestedReply')}
                  </p>
                )}

                {/* Rodapé de metadados */}
                <p className="text-muted-foreground text-[10px]">
                  {t('meta', { count: analysis.messages_analyzed })}
                </p>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}
