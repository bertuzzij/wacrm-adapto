'use client';

/**
 * "Respostas" tab — every variable the flows captured from this contact,
 * grouped by run, newest first.
 *
 * The data lives in `flow_runs.vars` and, until now, the only place to
 * read it was the run viewer under Fluxos → Execuções, one run at a
 * time. Working a conversation meant remembering which flow ran and
 * opening its history. This is the same data turned around the contact.
 *
 * Read-only on purpose. The canonical editors are the flow itself (the
 * `set_field` node writes to the lead's record) and, for fields, the
 * "Dados do lead" tab. Editing a captured answer here would create a
 * second source of truth for the same string.
 */

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { cn } from '@/lib/utils';

interface AnswerEntry {
  key: string;
  value: string;
}

interface RunAnswers {
  run_id: string;
  flow_id: string;
  flow_name: string | null;
  status: string;
  started_at: string;
  answers: AnswerEntry[];
}

const STATUS_TONE: Record<string, string> = {
  active: 'border-blue-500/30 bg-blue-500/10 text-blue-300',
  completed: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  handed_off: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  timed_out: 'border-slate-500/30 bg-slate-500/10 text-muted-foreground',
  paused_by_agent: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  cancelled: 'border-slate-500/30 bg-slate-500/10 text-muted-foreground',
  failed: 'border-red-500/30 bg-red-500/10 text-red-300',
};

export function FlowAnswersPanel({ contactId }: { contactId: string }) {
  const t = useTranslations('Inbox.sidebar.flowAnswers');
  const [runs, setRuns] = useState<RunAnswers[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const res = await fetch(`/api/contacts/${contactId}/flow-answers`, {
        cache: 'no-store',
      });
      const data = (await res.json().catch(() => ({}))) as {
        answers?: RunAnswers[];
      };
      if (!res.ok) {
        setFailed(true);
        return;
      }
      setRuns(data.answers ?? []);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [contactId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <div className="flex justify-center py-6">
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (failed) {
    return <p className="text-xs text-red-400">{t('loadFailed')}</p>;
  }

  if (runs.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">{t('empty')}</p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {runs.map((run) => (
        <section
          key={run.run_id}
          className="rounded-lg border border-border bg-card-2 p-3"
        >
          <header className="mb-2 flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-foreground">
                {run.flow_name ?? t('unknownFlow')}
              </p>
              <p className="text-[10px] text-muted-foreground">
                {new Date(run.started_at).toLocaleString()}
              </p>
            </div>
            <span
              className={cn(
                'shrink-0 rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide',
                STATUS_TONE[run.status] ??
                  'border-border bg-muted text-muted-foreground',
              )}
            >
              {t(`status.${run.status}` as never)}
            </span>
            <Link
              href={`/flows/${run.flow_id}/runs`}
              className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              title={t('openRun')}
              aria-label={t('openRun')}
            >
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </header>
          <dl className="flex flex-col gap-1.5">
            {run.answers.map((a) => (
              <div
                key={a.key}
                className="flex flex-col gap-0.5 rounded bg-muted/40 px-2 py-1.5"
              >
                <dt className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  {a.key}
                </dt>
                <dd className="break-words text-xs text-foreground">
                  {a.value || t('blank')}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}
