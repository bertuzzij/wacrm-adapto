'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  Loader2,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOff,
  PhoneOutgoing,
  RefreshCw,
  Search,
  Video,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { useAuth } from '@/hooks/use-auth';
import { formatCallDuration } from './rules';
import {
  filterCalls,
  formatTotalTalkTime,
  groupCallsByDay,
  summarizeCalls,
  type CallDirectionFilter,
  type CallStatusFilter,
} from './history';
import type { WhatsAppCallRecord } from './types';

interface CallsResponse {
  calls: WhatsAppCallRecord[];
  activeGateway: string;
  callsEnabled: boolean;
}

const STATUS_FILTERS: CallStatusFilter[] = [
  'all',
  'answered',
  'missed',
  'rejected',
  'auto_rejected',
];

const DIRECTION_FILTERS: CallDirectionFilter[] = ['all', 'inbound', 'outbound'];

function statusTone(status: WhatsAppCallRecord['status']): string {
  if (status === 'missed' || status === 'failed') return 'text-destructive';
  if (status === 'rejected' || status === 'auto_rejected') return 'text-amber-500';
  if (status === 'active' || status === 'on_hold' || status === 'reconnecting') {
    return 'text-emerald-500';
  }
  return 'text-muted-foreground';
}

export function CallsWorkspace() {
  const t = useTranslations('Calls');
  const { accountId } = useAuth();

  const [calls, setCalls] = useState<WhatsAppCallRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [callsEnabled, setCallsEnabled] = useState(false);
  const [status, setStatus] = useState<CallStatusFilter>('all');
  const [direction, setDirection] = useState<CallDirectionFilter>('all');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      else setRefreshing(true);
      try {
        const res = await fetch('/api/adapto/calls?limit=100', { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as CallsResponse;
        setCalls(Array.isArray(json.calls) ? json.calls : []);
        setCallsEnabled(Boolean(json.callsEnabled));
      } catch {
        toast.error(t('loadError'));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [t],
  );

  useEffect(() => {
    if (!accountId) return;
    void load(false);
  }, [accountId, load]);

  const filtered = useMemo(
    () => filterCalls(calls, { status, direction, search: debouncedSearch }),
    [calls, status, direction, debouncedSearch],
  );
  const totals = useMemo(() => summarizeCalls(filtered), [filtered]);
  const groups = useMemo(() => groupCallsByDay(filtered), [filtered]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            {t('title')}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">{t('description')}</p>
        </div>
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
      </div>

      {!loading && !callsEnabled && (
        <Card>
          <CardContent className="flex flex-col items-start gap-1 py-4 text-sm">
            <p className="font-medium text-foreground">{t('gatewayInactiveTitle')}</p>
            <p className="text-muted-foreground">{t('gatewayInactiveDesc')}</p>
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground">
              {t('kpi.total')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums text-foreground">
              {totals.total}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground">
              {t('kpi.answered')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums text-emerald-500">
              {totals.answered}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground">
              {t('kpi.missed')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums text-destructive">
              {totals.missed}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground">
              {t('kpi.talkTime')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums text-foreground">
              {formatTotalTalkTime(totals.talkSeconds)}
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1 rounded-lg border border-border bg-card p-1">
          {STATUS_FILTERS.map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => setStatus(option)}
              className={cn(
                'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                status === option
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t(`status.${option}`)}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-border bg-card p-1">
          {DIRECTION_FILTERS.map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => setDirection(option)}
              className={cn(
                'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                direction === option
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t(`direction.${option}`)}
            </button>
          ))}
        </div>

        <div className="relative min-w-[220px] max-w-sm flex-1">
          <Search className="pointer-events-none absolute top-2.5 left-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t('searchPlaceholder')}
            className="h-9 pl-8 text-xs"
          />
        </div>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 py-12 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          {t('loading')}
        </div>
      ) : filtered.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center gap-2 py-12 text-center">
            <Phone className="h-8 w-8 text-muted-foreground" aria-hidden />
            <p className="text-sm font-medium text-foreground">{t('emptyTitle')}</p>
            <p className="text-xs text-muted-foreground">{t('emptyDesc')}</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-6">
          {groups.map((group) => (
            <div key={group.day}>
              <div className="mb-2 flex items-center gap-2">
                <span className="text-xs font-medium text-muted-foreground">
                  {new Date(`${group.day}T12:00:00`).toLocaleDateString('pt-BR', {
                    day: '2-digit',
                    month: 'long',
                    year: 'numeric',
                  })}
                </span>
                <span className="text-xs text-muted-foreground/70">
                  {t('dayCount', { count: group.calls.length })}
                </span>
              </div>
              <ul className="divide-y divide-border rounded-lg border border-border bg-card">
                {group.calls.map((call) => {
                  const isVideo = call.call_type === 'video';
                  const Icon = isVideo
                    ? Video
                    : call.status === 'missed'
                      ? PhoneMissed
                      : call.status === 'rejected' ||
                          call.status === 'auto_rejected' ||
                          call.status === 'failed'
                        ? PhoneOff
                        : call.direction === 'inbound'
                          ? PhoneIncoming
                          : PhoneOutgoing;

                  return (
                    <li key={call.id} className="flex items-center gap-3 px-4 py-3">
                      <span
                        className={cn(
                          'flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted',
                          statusTone(call.status),
                        )}
                      >
                        <Icon className="h-4 w-4" aria-hidden />
                      </span>

                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-foreground">
                          {call.peer_name || `+${call.peer_phone}`}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {new Date(call.started_at).toLocaleTimeString('pt-BR', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                          {' · '}
                          {t(`status.${call.status}`)}
                          {call.duration_seconds != null && call.duration_seconds > 0
                            ? ` · ${formatCallDuration(call.duration_seconds)}`
                            : ''}
                        </p>
                      </div>

                      {call.recording_storage_path && (
                        <span
                          className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[10px] font-medium text-muted-foreground"
                          title={t('hasRecording')}
                        >
                          {t('recordingBadge')}
                        </span>
                      )}

                      {call.conversation_id && (
                        <a
                          href={`/inbox?c=${encodeURIComponent(call.conversation_id)}`}
                          className="shrink-0 text-xs font-medium text-primary hover:underline"
                        >
                          {t('openConversation')}
                        </a>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
