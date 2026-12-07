'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { format } from 'date-fns';
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Copy,
  Loader2,
  RefreshCw,
  Sparkles,
  StickyNote,
} from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { useCan } from '@/hooks/use-can';
import { useRealtimeBus } from '@/adapto/realtime/realtime-bus';
import { cn } from '@/lib/utils';
import type { Contact, Conversation } from '@/types';
import {
  computeSummaryOutdated,
  formatSummaryAsPlainText,
  isNewLeadMessageAfterSummary,
} from './rules';
import {
  DEFAULT_SUMMARY_LIMIT,
  SUMMARY_LIMIT_OPTIONS,
  type ConversationSummaryRecord,
  type SummaryApiGetResponse,
  type SummaryApiPostResponse,
  type SummaryFieldKey,
  type SummaryLimitOption,
} from './types';

interface ConversationSummaryPanelProps {
  contact: Contact;
  conversation: Conversation;
  /** Chamado após salvar o resumo em `contact_notes` para atualizar a lista de Notas. */
  onNoteSaved?: () => void;
}

const ORDERED_FIELDS: SummaryFieldKey[] = [
  'context',
  'objective',
  'need',
  'timing',
  'authority',
  'solution',
];

export function ConversationSummaryPanel({
  contact,
  conversation,
  onNoteSaved,
}: ConversationSummaryPanelProps) {
  const t = useTranslations('Inbox.sidebar.summary');
  const { accountId } = useAuth();
  const canEdit = useCan('send-messages');
  const realtimeBus = useRealtimeBus();

  const [collapsed, setCollapsed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showMissing, setShowMissing] = useState(false);

  const [summaryRecord, setSummaryRecord] =
    useState<ConversationSummaryRecord | null>(null);
  const [serverNewCount, setServerNewCount] = useState(0);
  const [liveLeadCount, setLiveLeadCount] = useState(0);
  const [aiConfigured, setAiConfigured] = useState(true);
  const [selectedLimit, setSelectedLimit] = useState<SummaryLimitOption>(
    DEFAULT_SUMMARY_LIMIT,
  );

  const conversationId = conversation.id;
  const summaryRef = useRef<ConversationSummaryRecord | null>(null);
  const seenLiveMsgIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    summaryRef.current = summaryRecord;
  }, [summaryRecord]);

  useEffect(() => {
    if (!conversationId) return;
    let cancelled = false;
    const controller = new AbortController();

    setLoading(true);
    setShowMissing(false);
    setLiveLeadCount(0);
    seenLiveMsgIdsRef.current.clear();

    (async () => {
      try {
        const res = await fetch(
          `/api/adapto/ai/conversation-summary?conversation_id=${encodeURIComponent(conversationId)}`,
          { cache: 'no-store', signal: controller.signal },
        );
        if (cancelled) return;
        if (!res.ok) {
          setSummaryRecord(null);
          setServerNewCount(0);
          return;
        }
        const data = (await res.json()) as SummaryApiGetResponse;
        if (cancelled) return;
        setSummaryRecord(data.summary ?? null);
        setServerNewCount(data.new_messages_count ?? 0);
        setAiConfigured(Boolean(data.ai_configured));
        if (
          data.summary?.message_limit &&
          (SUMMARY_LIMIT_OPTIONS as readonly number[]).includes(
            data.summary.message_limit,
          )
        ) {
          setSelectedLimit(data.summary.message_limit as SummaryLimitOption);
        } else {
          setSelectedLimit(DEFAULT_SUMMARY_LIMIT);
        }
      } catch {
        if (!cancelled) {
          // Falha silenciosa na leitura auxiliar da sidebar
          setSummaryRecord(null);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [conversationId]);

  // Escuta mensagens novas do lead em tempo real para sinalizar imediatamente
  // que o resumo salvo precisa ser atualizado.
  useEffect(() => {
    if (!realtimeBus || !conversationId) return;
    return realtimeBus.subscribeMessages((event) => {
      if (event.eventType !== 'INSERT') return;
      const msg = event.new;
      if (!msg?.id || seenLiveMsgIdsRef.current.has(msg.id)) return;
      if (!isNewLeadMessageAfterSummary(summaryRef.current, msg)) return;

      seenLiveMsgIdsRef.current.add(msg.id);
      setLiveLeadCount((prev) => prev + 1);
    });
  }, [realtimeBus, conversationId]);

  const handleGenerate = useCallback(
    async (limitOverride?: SummaryLimitOption) => {
      if (!canEdit || generating) return;
      const limitToUse = limitOverride ?? selectedLimit;
      setGenerating(true);
      try {
        const res = await fetch('/api/adapto/ai/conversation-summary', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            conversation_id: conversationId,
            limit: limitToUse,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as Partial<
          SummaryApiPostResponse
        > & { error?: string; code?: string };

        if (!res.ok || !data.summary) {
          if (data.code === 'ai_not_configured') {
            setAiConfigured(false);
            toast.error(t('notConfiguredToast'));
          } else if (data.code === 'no_messages') {
            toast.info(t('noMessages'));
          } else {
            toast.error(data.error ?? t('generateFailed'));
          }
          return;
        }

        setSummaryRecord(data.summary);
        setServerNewCount(0);
        setLiveLeadCount(0);
        seenLiveMsgIdsRef.current.clear();
        setAiConfigured(true);
        setCollapsed(false);
        toast.success(t('generated'));
      } catch {
        toast.error(t('generateFailed'));
      } finally {
        setGenerating(false);
      }
    },
    [canEdit, generating, selectedLimit, conversationId, t],
  );

  const plainTextLabels = useMemo(
    () => ({
      header: t('plainHeader'),
      context: t('fields.context.label'),
      objective: t('fields.objective.label'),
      need: t('fields.need.label'),
      timing: t('fields.timing.label'),
      authority: t('fields.authority.label'),
      solution: t('fields.solution.label'),
      nextStep: t('nextStep'),
    }),
    [t],
  );

  const handleCopy = useCallback(async () => {
    if (!summaryRecord) return;
    const text = formatSummaryAsPlainText(summaryRecord.summary, {
      messagesAnalyzed: summaryRecord.messages_analyzed,
      labels: plainTextLabels,
    });
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast.success(t('copied'));
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error(t('copyFailed'));
    }
  }, [summaryRecord, plainTextLabels, t]);

  const handleSaveAsNote = useCallback(async () => {
    if (!summaryRecord || !accountId || !canEdit || savingNote) return;
    setSavingNote(true);
    try {
      const supabase = createClient();
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const userId = session?.user?.id;

      const noteText = formatSummaryAsPlainText(summaryRecord.summary, {
        messagesAnalyzed: summaryRecord.messages_analyzed,
        labels: plainTextLabels,
      });

      const { error } = await supabase.from('contact_notes').insert({
        contact_id: contact.id,
        account_id: accountId,
        user_id: userId,
        note_text: noteText,
      });

      if (error) {
        toast.error(t('saveNoteFailed'));
        return;
      }

      toast.success(t('savedAsNote'));
      onNoteSaved?.();
    } catch {
      toast.error(t('saveNoteFailed'));
    } finally {
      setSavingNote(false);
    }
  }, [
    summaryRecord,
    accountId,
    canEdit,
    savingNote,
    contact.id,
    plainTextLabels,
    onNoteSaved,
    t,
  ]);

  const { outdated, newMessagesCount } = useMemo(
    () =>
      computeSummaryOutdated(
        summaryRecord,
        conversation.last_inbound_at,
        serverNewCount,
        liveLeadCount,
      ),
    [summaryRecord, conversation.last_inbound_at, serverNewCount, liveLeadCount],
  );

  const filledFields = useMemo(() => {
    if (!summaryRecord) return [];
    return ORDERED_FIELDS.filter((key) => Boolean(summaryRecord.summary[key]));
  }, [summaryRecord]);

  const missingFields = useMemo(() => {
    if (!summaryRecord) return [];
    return ORDERED_FIELDS.filter((key) => !summaryRecord.summary[key]);
  }, [summaryRecord]);

  return (
    <div>
      {/* Header */}
      <div className="flex items-center justify-between gap-1 px-1">
        <button
          type="button"
          onClick={() => setCollapsed((prev) => !prev)}
          className="flex min-w-0 items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground"
        >
          <Sparkles className="h-3 w-3 shrink-0 text-primary" />
          <span className="truncate">{t('title')}</span>
          {outdated ? (
            <span
              title={
                newMessagesCount === 1
                  ? t('outdatedLeadOne')
                  : newMessagesCount > 1
                    ? t('outdatedLeadMany', { count: newMessagesCount })
                    : t('outdatedLeadGeneric')
              }
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-semibold normal-case tracking-normal text-amber-600 dark:text-amber-400"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse" />
              {newMessagesCount > 0 ? `+${newMessagesCount}` : t('updateShort')}
            </span>
          ) : null}
        </button>

        <div className="flex shrink-0 items-center gap-1">
          {summaryRecord && canEdit && aiConfigured ? (
            <button
              type="button"
              onClick={() => void handleGenerate()}
              disabled={generating}
              title={t('refresh')}
              aria-label={t('refresh')}
              className={cn(
                'rounded p-1 transition-colors hover:bg-muted disabled:opacity-50',
                outdated
                  ? 'text-amber-600 hover:text-amber-500 dark:text-amber-400'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <RefreshCw
                className={cn('h-3 w-3', generating && 'animate-spin')}
              />
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            aria-label={collapsed ? t('expand') : t('collapse')}
            className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {collapsed ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronUp className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      {collapsed ? null : (
        <div className="mt-2.5">
          {loading ? (
            <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
              <div className="h-3 w-2/3 animate-pulse rounded bg-muted" />
              <div className="h-3 w-full animate-pulse rounded bg-muted" />
              <div className="h-3 w-4/5 animate-pulse rounded bg-muted" />
            </div>
          ) : !aiConfigured && !summaryRecord ? (
            <div className="rounded-lg border border-border bg-muted/20 p-2.5 text-xs text-muted-foreground">
              <p>{t('notConfiguredHint')}</p>
              <Link
                href="/settings?section=ai"
                className="mt-1.5 inline-block text-[11px] font-medium text-primary hover:underline"
              >
                {t('openAiSettings')}
              </Link>
            </div>
          ) : !summaryRecord ? (
            <div className="rounded-lg border border-border bg-muted/20 p-2.5">
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t('emptyHint')}
              </p>

              {/* Seletor de janela de mensagens */}
              <div className="mt-2.5 flex items-center justify-between gap-1">
                <span className="text-[10px] font-medium text-muted-foreground">
                  {t('windowLabel')}
                </span>
                <div className="flex items-center gap-1">
                  {SUMMARY_LIMIT_OPTIONS.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => setSelectedLimit(opt)}
                      disabled={generating}
                      className={cn(
                        'rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors',
                        selectedLimit === opt
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-muted text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              </div>

              {canEdit ? (
                <button
                  type="button"
                  onClick={() => void handleGenerate()}
                  disabled={generating}
                  className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg border border-primary/30 bg-primary/10 px-2.5 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/15 disabled:opacity-60"
                >
                  {generating ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      {t('generating', { count: selectedLimit })}
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-3.5 w-3.5" />
                      {t('generate')}
                    </>
                  )}
                </button>
              ) : (
                <p className="mt-2 text-[11px] text-muted-foreground">
                  {t('viewerOnly')}
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              {/* Aviso destacado de novas mensagens do lead */}
              {outdated ? (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-[11px] text-amber-700 dark:text-amber-300">
                  <div className="flex items-start gap-1.5">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                    <div className="min-w-0 flex-1">
                      <p className="font-medium leading-snug">
                        {newMessagesCount === 1
                          ? t('outdatedLeadOne')
                          : newMessagesCount > 1
                            ? t('outdatedLeadMany', { count: newMessagesCount })
                            : t('outdatedLeadGeneric')}
                      </p>
                      {canEdit ? (
                        <button
                          type="button"
                          onClick={() => void handleGenerate()}
                          disabled={generating}
                          className="mt-1 inline-flex items-center gap-1 font-semibold text-amber-700 underline underline-offset-2 hover:opacity-80 disabled:opacity-50 dark:text-amber-300"
                        >
                          <RefreshCw
                            className={cn(
                              'h-2.5 w-2.5',
                              generating && 'animate-spin',
                            )}
                          />
                          {generating ? t('updating') : t('updateNow')}
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              ) : null}

              {/* Seletor rápido de janela quando o usuário quer regenerar com outro alcance */}
              {canEdit ? (
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[10px] text-muted-foreground">
                    {t('windowLabel')}
                  </span>
                  <div className="flex items-center gap-1">
                    {SUMMARY_LIMIT_OPTIONS.map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => setSelectedLimit(opt)}
                        disabled={generating}
                        className={cn(
                          'rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors',
                          selectedLimit === opt
                            ? 'bg-primary/15 text-primary'
                            : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                        )}
                      >
                        {opt}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* Lista estruturada inspirada na referência — mantém o resumo salvo visível durante atualização */}
              <div
                className={cn(
                  'space-y-2.5 rounded-lg border border-border bg-muted/15 p-2.5 transition-opacity',
                  generating && 'opacity-65',
                )}
              >
                {generating ? (
                  <div className="flex items-center gap-2 rounded-md bg-primary/10 px-2 py-1.5 text-[11px] font-medium text-primary">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    <span>{t('generating', { count: selectedLimit })}</span>
                  </div>
                ) : null}
                <>
                    {filledFields.map((key) => {
                      const value = summaryRecord.summary[key];
                      if (!value) return null;
                      return (
                        <div key={key} className="flex items-start gap-2">
                          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
                          <div className="min-w-0 flex-1">
                            <p className="text-[11px] leading-snug">
                              <span className="font-semibold text-foreground">
                                {t(`fields.${key}.label`)}
                              </span>
                              <span className="text-muted-foreground">
                                {' '}
                                · {t(`fields.${key}.subtitle`)}
                              </span>
                            </p>
                            <p className="mt-0.5 break-words text-xs leading-relaxed text-foreground/90">
                              <Sparkles className="mr-1 inline h-2.5 w-2.5 align-baseline text-primary/70" />
                              {value}
                            </p>
                          </div>
                        </div>
                      );
                    })}

                    {/* Campos ainda não identificados (colapsáveis) */}
                    {missingFields.length > 0 ? (
                      <div className="pt-0.5">
                        <button
                          type="button"
                          onClick={() => setShowMissing((prev) => !prev)}
                          className="text-[10px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                        >
                          {showMissing
                            ? t('hideMissing')
                            : t('showMissing', { count: missingFields.length })}
                        </button>

                        {showMissing ? (
                          <div className="mt-2 space-y-1.5 border-t border-border/60 pt-2">
                            {missingFields.map((key) => (
                              <div
                                key={key}
                                className="flex items-start gap-2 opacity-70"
                              >
                                <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground/60" />
                                <div className="min-w-0 flex-1">
                                  <p className="text-[11px] leading-snug">
                                    <span className="font-medium text-muted-foreground">
                                      {t(`fields.${key}.label`)}
                                    </span>
                                    <span className="text-muted-foreground/80">
                                      {' '}
                                      · {t(`fields.${key}.subtitle`)}
                                    </span>
                                  </p>
                                  <p className="text-[10px] italic text-muted-foreground/80">
                                    {t('notIdentified')}
                                  </p>
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {/* Card destacado de Próximo Passo */}
                    <div className="rounded-lg border border-primary/25 bg-primary/5 p-2.5">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-primary">
                        <ArrowRight className="h-3.5 w-3.5 shrink-0" />
                        <span>{t('nextStep')}</span>
                      </div>
                      <p className="mt-1 break-words text-xs leading-relaxed text-foreground">
                        <Sparkles className="mr-1 inline h-2.5 w-2.5 align-baseline text-primary/70" />
                        {summaryRecord.summary.next_step}
                      </p>
                    </div>
                  </>
              </div>

              {/* Metadados + ações rápidas */}
              <div className="space-y-1.5">
                <p className="px-0.5 text-[10px] text-muted-foreground">
                  {t('meta', {
                    count: summaryRecord.messages_analyzed,
                    time: format(
                      new Date(summaryRecord.generated_at),
                      'dd/MM HH:mm',
                    ),
                  })}
                </p>

                <div
                  className={cn(
                    'grid gap-1.5',
                    canEdit ? 'grid-cols-2' : 'grid-cols-1',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => void handleCopy()}
                    disabled={generating}
                    className="flex items-center justify-center gap-1 rounded-lg border border-border bg-muted/40 px-2 py-1.5 text-[11px] font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-primary/5 disabled:opacity-50"
                  >
                    {copied ? (
                      <Check className="h-3 w-3 text-emerald-500" />
                    ) : (
                      <Copy className="h-3 w-3 text-muted-foreground" />
                    )}
                    {t('copy')}
                  </button>

                  {canEdit ? (
                    <button
                      type="button"
                      onClick={() => void handleSaveAsNote()}
                      disabled={generating || savingNote}
                      className="flex items-center justify-center gap-1 rounded-lg border border-border bg-muted/40 px-2 py-1.5 text-[11px] font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-primary/5 disabled:opacity-50"
                    >
                      {savingNote ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <StickyNote className="h-3 w-3 text-primary" />
                      )}
                      {t('saveNote')}
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
