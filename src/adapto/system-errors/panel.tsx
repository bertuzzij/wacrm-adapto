'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useFormatter, useTranslations } from 'next-intl';
import {
  AlertTriangle,
  CheckCircle2,
  Code2,
  EyeOff,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  WifiOff,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { retryNeedsConfirm } from '@/adapto/inbox/retry';
import type {
  OutboundFailedMessageItem,
  SystemErrorRow,
  SystemErrorsSummary,
} from './server';

interface ErrorsResponse {
  summary: SystemErrorsSummary;
  errors: SystemErrorRow[];
  outboundFailed: OutboundFailedMessageItem[];
  canManage: boolean;
}

type ActiveTab = 'integration' | 'outbound';
type StatusFilter = 'open' | 'resolved' | 'dismissed' | 'all';
type CategoryFilter = 'all' | 'lid_resolution' | 'waha_unreachable' | 'webhook_processing';

export function SystemErrorsPanel() {
  const t = useTranslations('Errors');
  const format = useFormatter();

  const [tab, setTab] = useState<ActiveTab>('integration');
  const [status, setStatus] = useState<StatusFilter>('open');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const [data, setData] = useState<ErrorsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [retryingOutboundId, setRetryingOutboundId] = useState<string | null>(null);
  const [retryingAll, setRetryingAll] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [inspectItem, setInspectItem] = useState<SystemErrorRow | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      else setRefreshing(true);

      try {
        const params = new URLSearchParams({
          status,
          category,
          ...(debouncedSearch.trim() ? { search: debouncedSearch.trim() } : {}),
        });
        const res = await fetch(`/api/adapto/errors?${params.toString()}`, {
          cache: 'no-store',
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const json = (await res.json()) as ErrorsResponse;
        setData(json);
      } catch {
        toast.error(t('loadError'));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [status, category, debouncedSearch, t],
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  const handleRetryOne = async (item: SystemErrorRow) => {
    setRetryingId(item.id);
    try {
      const res = await fetch(`/api/adapto/errors/${item.id}/retry`, {
        method: 'POST',
      });
      const json = (await res.json()) as {
        resolved?: boolean;
        errorMessage?: string;
        error?: string;
      };
      if (!res.ok) {
        toast.error(json.error || t('retryError'));
        return;
      }
      if (json.resolved) {
        toast.success(t('retrySuccess'));
      } else {
        toast.error(json.errorMessage || t('retryStillFailed'));
      }
      await load(true);
    } catch {
      toast.error(t('retryError'));
    } finally {
      setRetryingId(null);
    }
  };

  const handleRetryAll = async () => {
    setRetryingAll(true);
    try {
      const res = await fetch('/api/adapto/errors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'retry_all_open' }),
      });
      const json = (await res.json()) as {
        attempted?: number;
        resolved?: number;
        failed?: number;
        error?: string;
      };
      if (!res.ok) {
        toast.error(json.error || t('retryError'));
        return;
      }
      toast.success(
        t('retryAllSummary', {
          resolved: json.resolved ?? 0,
          attempted: json.attempted ?? 0,
          failed: json.failed ?? 0,
        }),
      );
      await load(true);
    } catch {
      toast.error(t('retryError'));
    } finally {
      setRetryingAll(false);
    }
  };

  const handleRetryOutbound = async (item: OutboundFailedMessageItem) => {
    if (
      retryNeedsConfirm({ created_at: item.at }) &&
      !window.confirm(t('outboundRetryConfirm'))
    ) {
      return;
    }

    setRetryingOutboundId(item.id);
    try {
      const res = await fetch(`/api/adapto/messages/${item.id}/retry`, {
        method: 'POST',
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        toast.error(json.error || t('outboundRetryFailed'));
        return;
      }
      toast.success(t('outboundRetrySuccess'));
      await load(true);
    } catch {
      toast.error(t('outboundRetryFailed'));
    } finally {
      setRetryingOutboundId(null);
    }
  };

  const handleUpdateStatus = async (
    id: string,
    nextStatus: 'resolved' | 'dismissed' | 'open',
  ) => {
    setUpdatingId(id);
    try {
      const res = await fetch(`/api/adapto/errors/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!res.ok) {
        toast.error(t('updateError'));
        return;
      }
      toast.success(t('updateSuccess'));
      await load(true);
    } catch {
      toast.error(t('updateError'));
    } finally {
      setUpdatingId(null);
    }
  };

  const summary = data?.summary ?? {
    openCount: 0,
    lidErrors24h: 0,
    failedOutbound24h: 0,
  };
  const canManage = data?.canManage ?? false;

  const categoryLabel = (cat: string) => {
    if (cat === 'lid_resolution') return t('categories.lid_resolution');
    if (cat === 'waha_unreachable') return t('categories.waha_unreachable');
    return t('categories.webhook_processing');
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            {t('title')}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">{t('description')}</p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void load(true)}
            disabled={refreshing || loading}
          >
            <RefreshCw
              className={cn('mr-2 h-4 w-4', refreshing && 'animate-spin')}
              aria-hidden
            />
            {t('refresh')}
          </Button>
          {canManage && summary.openCount > 0 ? (
            <Button
              size="sm"
              onClick={handleRetryAll}
              disabled={retryingAll}
            >
              {retryingAll ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />
              ) : (
                <RotateCcw className="mr-2 h-4 w-4" aria-hidden />
              )}
              {t('retryAllOpen', { count: summary.openCount })}
            </Button>
          ) : null}
        </div>
      </div>

      {/* Summary KPI cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
              <AlertTriangle className="h-4 w-4 text-destructive" aria-hidden />
              {t('kpi.openErrors')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums text-foreground">
              {summary.openCount}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
              <WifiOff className="h-4 w-4 text-amber-500" aria-hidden />
              {t('kpi.lid24h')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums text-foreground">
              {summary.lidErrors24h}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
              <Send className="h-4 w-4 text-muted-foreground" aria-hidden />
              {t('kpi.outboundFailed24h')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums text-foreground">
              {summary.failedOutbound24h}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-border pb-2">
        <button
          type="button"
          onClick={() => setTab('integration')}
          className={cn(
            'rounded-lg px-3 py-1.5 text-sm font-medium transition-colors',
            tab === 'integration'
              ? 'bg-primary/10 text-primary'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          )}
        >
          {t('tabs.integration')}
          {summary.openCount > 0 ? (
            <span className="ml-2 rounded-full bg-destructive px-1.5 py-0.5 text-[10px] font-semibold text-destructive-foreground">
              {summary.openCount}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          onClick={() => setTab('outbound')}
          className={cn(
            'rounded-lg px-3 py-1.5 text-sm font-medium transition-colors',
            tab === 'outbound'
              ? 'bg-primary/10 text-primary'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          )}
        >
          {t('tabs.outbound')}
          {summary.failedOutbound24h > 0 ? (
            <span className="ml-2 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-foreground">
              {summary.failedOutbound24h}
            </span>
          ) : null}
        </button>
      </div>

      {tab === 'integration' ? (
        <div className="space-y-4">
          {/* Filters */}
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1 rounded-lg border border-border bg-card p-1">
              {(['open', 'resolved', 'dismissed', 'all'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setStatus(s)}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                    status === s
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {t(`status.${s}`)}
                </button>
              ))}
            </div>

            <select
              aria-label={t('categoryFilter')}
              value={category}
              onChange={(e) => setCategory(e.target.value as CategoryFilter)}
              className="h-9 rounded-lg border border-border bg-card px-3 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="all">{t('categories.all')}</option>
              <option value="lid_resolution">{t('categories.lid_resolution')}</option>
              <option value="waha_unreachable">{t('categories.waha_unreachable')}</option>
              <option value="webhook_processing">
                {t('categories.webhook_processing')}
              </option>
            </select>

            <div className="relative min-w-[220px] flex-1 max-w-sm">
              <Search className="pointer-events-none absolute top-2.5 left-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('searchPlaceholder')}
                className="h-9 pl-8 text-xs"
              />
            </div>
          </div>

          {/* List */}
          {loading ? (
            <div className="flex items-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              {t('loading')}
            </div>
          ) : !data?.errors.length ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center gap-2 py-12 text-center">
                <CheckCircle2 className="h-8 w-8 text-emerald-500" aria-hidden />
                <p className="text-sm font-medium text-foreground">
                  {t('emptyTitle')}
                </p>
                <p className="text-xs text-muted-foreground">{t('emptyDesc')}</p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-3">
              {data.errors.map((item) => {
                const isBusy =
                  retryingId === item.id || updatingId === item.id;
                return (
                  <Card key={item.id}>
                    <CardContent className="p-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge
                              variant={
                                item.status === 'open'
                                  ? 'destructive'
                                  : item.status === 'resolved'
                                    ? 'default'
                                    : 'secondary'
                              }
                            >
                              {t(`status.${item.status}`)}
                            </Badge>
                            <Badge variant="outline">
                              {categoryLabel(item.category)}
                            </Badge>
                            {item.event_type ? (
                              <span className="font-mono text-[11px] text-muted-foreground">
                                {item.event_type}
                              </span>
                            ) : null}
                            <span className="text-xs text-muted-foreground tabular-nums">
                              {format.dateTime(new Date(item.created_at), {
                                day: '2-digit',
                                month: '2-digit',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          </div>

                          <p className="text-sm font-medium text-foreground">
                            {item.error_message}
                          </p>

                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                            {item.sender_name || item.sender_ref ? (
                              <span>
                                <strong>{t('senderLabel')}:</strong>{' '}
                                {item.sender_name ? `${item.sender_name} ` : ''}
                                {item.sender_ref ? (
                                  <code className="rounded bg-muted px-1 py-0.5 text-[11px]">
                                    {item.sender_ref}
                                  </code>
                                ) : null}
                              </span>
                            ) : null}
                            <span>
                              <strong>{t('codeLabel')}:</strong>{' '}
                              <code className="rounded bg-muted px-1 py-0.5 text-[11px]">
                                {item.error_code}
                              </code>
                            </span>
                            {item.retry_count > 0 ? (
                              <span>
                                {t('retriesCount', { count: item.retry_count })}
                              </span>
                            ) : null}
                          </div>

                          {item.message_preview ? (
                            <p className="rounded-md bg-muted/50 px-2.5 py-1.5 text-xs text-foreground/90">
                              “{item.message_preview}”
                            </p>
                          ) : null}
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setInspectItem(item)}
                          >
                            <Code2 className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                            {t('details')}
                          </Button>

                          {canManage && item.status === 'open' && item.raw_payload ? (
                            <Button
                              size="sm"
                              onClick={() => void handleRetryOne(item)}
                              disabled={isBusy}
                            >
                              {retryingId === item.id ? (
                                <Loader2
                                  className="mr-1.5 h-3.5 w-3.5 animate-spin"
                                  aria-hidden
                                />
                              ) : (
                                <RotateCcw
                                  className="mr-1.5 h-3.5 w-3.5"
                                  aria-hidden
                                />
                              )}
                              {t('retry')}
                            </Button>
                          ) : null}

                          {canManage && item.status === 'open' ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                void handleUpdateStatus(item.id, 'dismissed')
                              }
                              disabled={isBusy}
                              title={t('dismiss')}
                            >
                              <EyeOff className="h-3.5 w-3.5" aria-hidden />
                            </Button>
                          ) : null}

                          {canManage && item.status !== 'open' ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                void handleUpdateStatus(item.id, 'open')
                              }
                              disabled={isBusy}
                            >
                              {t('reopen')}
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        /* Outbound failed messages tab */
        <div className="space-y-3">
          {loading ? (
            <div className="flex items-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              {t('loading')}
            </div>
          ) : !data?.outboundFailed.length ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center gap-2 py-12 text-center">
                <CheckCircle2 className="h-8 w-8 text-emerald-500" aria-hidden />
                <p className="text-sm font-medium text-foreground">
                  {t('outboundEmptyTitle')}
                </p>
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardContent className="divide-y divide-border p-0">
                {data.outboundFailed.map((m) => (
                  <div
                    key={m.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-muted/30"
                  >
                    <Link
                      href={`/inbox?c=${m.conversationId}`}
                      className="min-w-0 flex-1"
                    >
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="truncate text-sm font-medium text-foreground">
                          {m.contactName || m.contactPhone || t('unknownContact')}
                        </span>
                        <time
                          className="shrink-0 text-xs text-muted-foreground tabular-nums"
                          dateTime={m.at}
                        >
                          {format.dateTime(new Date(m.at), {
                            day: '2-digit',
                            month: '2-digit',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </time>
                      </div>
                      <p className="mt-0.5 text-xs text-destructive">
                        {m.errorTitle || t('unknownReason')}
                        {m.errorCode ? ` (${m.errorCode})` : ''}
                      </p>
                      {m.preview ? (
                        <p className="mt-0.5 truncate text-xs text-muted-foreground">
                          {m.preview}
                        </p>
                      ) : null}
                    </Link>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {m.canRetry ? (
                        <Button
                          size="sm"
                          onClick={() => void handleRetryOutbound(m)}
                          disabled={retryingOutboundId === m.id}
                        >
                          {retryingOutboundId === m.id ? (
                            <Loader2
                              className="mr-1.5 h-3.5 w-3.5 animate-spin"
                              aria-hidden
                            />
                          ) : (
                            <RotateCcw
                              className="mr-1.5 h-3.5 w-3.5"
                              aria-hidden
                            />
                          )}
                          {t('outboundRetry')}
                        </Button>
                      ) : null}
                      <Link
                        href={`/inbox?c=${m.conversationId}`}
                        className="inline-flex h-8 items-center rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted"
                      >
                        {t('openConversation')}
                      </Link>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {/* Technical details dialog */}
      <Dialog
        open={Boolean(inspectItem)}
        onOpenChange={(open) => {
          if (!open) setInspectItem(null);
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t('detailsTitle')}</DialogTitle>
            <DialogDescription>
              {inspectItem?.error_code} — {inspectItem?.sender_ref ?? ''}
            </DialogDescription>
          </DialogHeader>
          {inspectItem ? (
            <div className="space-y-4 text-xs">
              <div>
                <h4 className="mb-1 font-semibold text-foreground">
                  {t('diagnosticsHeading')}
                </h4>
                <pre className="max-h-56 overflow-auto rounded-lg bg-muted p-3 font-mono text-[11px]">
                  {JSON.stringify(inspectItem.diagnostics ?? {}, null, 2)}
                </pre>
              </div>
              <div>
                <h4 className="mb-1 font-semibold text-foreground">
                  {t('payloadHeading')}
                </h4>
                <pre className="max-h-72 overflow-auto rounded-lg bg-muted p-3 font-mono text-[11px]">
                  {JSON.stringify(inspectItem.raw_payload ?? {}, null, 2)}
                </pre>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
