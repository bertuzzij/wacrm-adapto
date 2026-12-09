'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Download, Loader2, RefreshCw, Search } from 'lucide-react';
import { toast } from 'sonner';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { useCan } from '@/hooks/use-can';
import { APP_TIME_ZONE } from '@/i18n/time-zone';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';
import {
  archiveDeal,
  loadPipelineOptions,
  loadPipelineReport,
  reopenDeal,
  type PipelineOption,
} from '../client';
import {
  buildReportCsv,
  buildReportFilename,
  filterLeads,
  formatDateTimePt,
  isReportRange,
  REPORT_RANGES,
  searchLeads,
  type LeadListFilter,
  type ReportRange,
} from '../rules';
import type { PipelineReport, PipelineReportLead } from '../types';
import { useReportRealtime } from '../use-report-realtime';
import { ReportMetrics } from './report-metrics';
import { StageTable } from './stage-table';
import { AgentsTable } from './agents-table';
import { OutcomesCard } from './outcomes-card';
import { LeadsTable } from './leads-table';

function downloadCsv(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

export function ReportsWorkspace() {
  const t = useTranslations('PipelineReports');
  const router = useRouter();
  const searchParams = useSearchParams();
  const supabase = useMemo(() => createClient(), []);
  const { accountId, defaultCurrency } = useAuth();
  const canMutate = useCan('send-messages');

  const rawRange = Number(searchParams.get('range'));
  const range: ReportRange = isReportRange(rawRange) ? rawRange : 30;
  const pipelineFilter = searchParams.get('pipeline') ?? '';

  const [options, setOptions] = useState<PipelineOption[]>([]);
  const [report, setReport] = useState<PipelineReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [listFilter, setListFilter] = useState<LeadListFilter>('board');
  const [search, setSearch] = useState('');
  const [busyDealId, setBusyDealId] = useState<string | null>(null);

  const requestRef = useRef(0);

  // ------------------------------------------------------------------
  // Dados
  // ------------------------------------------------------------------

  const loadOptions = useCallback(async () => {
    try {
      const list = await loadPipelineOptions(supabase);
      setOptions(list);
      return list;
    } catch (err) {
      console.error('[pipeline-reports] pipelines failed:', err);
      return [] as PipelineOption[];
    }
  }, [supabase]);

  const load = useCallback(
    async (silent: boolean) => {
      const request = ++requestRef.current;
      if (!silent) setLoading(true);
      else setRefreshing(true);

      try {
        const data = await loadPipelineReport(supabase, {
          pipelineId: pipelineFilter || null,
          range,
          tz: APP_TIME_ZONE,
        });
        if (request !== requestRef.current) return;
        setReport(data);
        setFailed(false);
      } catch (err) {
        if (request !== requestRef.current) return;
        console.error('[pipeline-reports] report failed:', err);
        setFailed(true);
      } finally {
        if (request === requestRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [supabase, pipelineFilter, range],
  );

  useEffect(() => {
    if (!accountId) return;
    void loadOptions();
  }, [accountId, loadOptions]);

  useEffect(() => {
    if (!accountId) return;
    void load(false);
  }, [accountId, load]);

  const handleRealtimeChange = useCallback(() => {
    void load(true);
  }, [load]);

  useReportRealtime({
    accountId,
    enabled: Boolean(accountId),
    onChange: handleRealtimeChange,
  });

  // ------------------------------------------------------------------
  // Ações
  // ------------------------------------------------------------------

  const handleReopen = useCallback(
    async (lead: PipelineReportLead) => {
      setBusyDealId(lead.dealId);
      try {
        await reopenDeal(supabase, lead.dealId);
        toast.success(t('toast.reopened'));
        await load(true);
      } catch (err) {
        console.error('[pipeline-reports] reopen failed:', err);
        toast.error(t('toast.reopenFailed'));
      } finally {
        setBusyDealId(null);
      }
    },
    [supabase, load, t],
  );

  const handleArchive = useCallback(
    async (lead: PipelineReportLead) => {
      setBusyDealId(lead.dealId);
      try {
        await archiveDeal(supabase, lead.dealId);
        toast.success(t('toast.archived'));
        await load(true);
      } catch (err) {
        console.error('[pipeline-reports] archive failed:', err);
        toast.error(t('toast.archiveFailed'));
      } finally {
        setBusyDealId(null);
      }
    },
    [supabase, load, t],
  );

  // ------------------------------------------------------------------
  // Derivados
  // ------------------------------------------------------------------

  const leads = useMemo(() => report?.leads ?? [], [report]);
  const visibleLeads = useMemo(
    () => searchLeads(filterLeads(leads, listFilter), search),
    [leads, listFilter, search],
  );

  const archiveStageId = report?.summary.archiveStageId ?? null;
  const selectedPipeline = options.find((p) => p.id === pipelineFilter);

  function updateParams(patch: Record<string, string | null>) {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(patch)) {
      if (value == null || value === '') params.delete(key);
      else params.set(key, value);
    }
    router.replace(`/reports?${params.toString()}`, { scroll: false });
  }

  function handleExport() {
    if (!report) return;
    downloadCsv(
      buildReportFilename(),
      buildReportCsv(visibleLeads, APP_TIME_ZONE),
    );
  }

  // ------------------------------------------------------------------
  // Render
  // ------------------------------------------------------------------

  if (failed && !report) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border py-16 text-center">
        <p className="text-sm text-muted-foreground">{t('loadFailed')}</p>
        <Button variant="outline" size="sm" onClick={() => void load(false)}>
          {t('retry')}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Cabeçalho */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            {t('title')}
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            {t('description')}
          </p>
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
          <Button
            variant="outline"
            size="sm"
            onClick={handleExport}
            disabled={!report || visibleLeads.length === 0}
          >
            <Download className="mr-2 h-4 w-4" aria-hidden />
            {t('export')}
          </Button>
        </div>
      </div>

      {/* Filtros */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1 rounded-lg border border-border bg-card p-1">
          {options.length > 1 && (
            <button
              type="button"
              onClick={() => updateParams({ pipeline: null })}
              className={cn(
                'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                !pipelineFilter
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              {t('allPipelines')}
            </button>
          )}
          {options.map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => updateParams({ pipeline: option.id })}
              className={cn(
                'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                pipelineFilter === option.id
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              {option.name}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-border bg-card p-1">
          {REPORT_RANGES.map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => updateParams({ range: String(option) })}
              className={cn(
                'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                range === option
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              {t(`range.${option}`)}
            </button>
          ))}
        </div>

        {report && (
          <p className="text-xs text-muted-foreground">
            {t('periodLabel', {
              from: formatDateTimePt(report.period.from, APP_TIME_ZONE),
              to: formatDateTimePt(report.period.to, APP_TIME_ZONE),
            })}
          </p>
        )}
      </div>

      {/* Aviso da regra de limpeza desligada */}
      {!loading && options.length > 0 && !options.some(
        (o) => o.auto_archive_after_hours != null,
      ) && (
        <Card>
          <CardContent className="flex flex-col items-start gap-1 py-4 text-sm">
            <p className="font-medium text-foreground">{t('cleanupOff.title')}</p>
            <p className="text-muted-foreground">
              {t('cleanupOff.description')}
            </p>
          </CardContent>
        </Card>
      )}

      {loading ? (
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      ) : report ? (
        <>
          <ReportMetrics
            summary={report.summary}
            currency={defaultCurrency}
          />

          <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
            <div className="space-y-4">
              <section>
                <h2 className="mb-2 text-sm font-semibold text-foreground">
                  {t('sections.stages')}
                </h2>
                <StageTable
                  stages={report.stages}
                  archiveStageId={archiveStageId}
                />
              </section>

              <section>
                <h2 className="mb-2 text-sm font-semibold text-foreground">
                  {t('sections.agents')}
                </h2>
                <AgentsTable agents={report.agents} />
              </section>
            </div>

            <div>
              <OutcomesCard
                outcomes={report.outcomes}
                currency={defaultCurrency}
              />
            </div>
          </div>

          <section>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-foreground">
                {t('sections.leads')}
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <Tabs
                  value={listFilter}
                  onValueChange={(value) =>
                    setListFilter(value as LeadListFilter)
                  }
                >
                  <TabsList>
                    <TabsTrigger value="board">
                      {t('leadFilters.board')}
                    </TabsTrigger>
                    <TabsTrigger value="attended">
                      {t('leadFilters.attended')}
                    </TabsTrigger>
                    <TabsTrigger value="all">
                      {t('leadFilters.all')}
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
                <div className="relative w-56">
                  <Search
                    className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                    aria-hidden
                  />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t('searchPlaceholder')}
                    className="h-8 border-border bg-card pl-8 text-xs text-foreground"
                  />
                </div>
              </div>
            </div>

            <LeadsTable
              leads={visibleLeads}
              timeZone={APP_TIME_ZONE}
              currency={defaultCurrency}
              canMutate={canMutate}
              busyDealId={busyDealId}
              onReopen={handleReopen}
              onArchive={handleArchive}
            />
            {visibleLeads.length > 0 && (
              <p className="mt-2 text-[11px] text-muted-foreground">
                {t('leadsCount', { count: visibleLeads.length })}
                {selectedPipeline
                  ? ` · ${selectedPipeline.name}`
                  : ` · ${t('allPipelines')}`}
              </p>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
