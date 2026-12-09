'use client'

import { useRouter } from 'next/navigation'
import { useFormatter, useTranslations } from 'next-intl'
import { ArrowUpRight, Loader2, MessageSquare, Phone } from 'lucide-react'

import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { cn } from '@/lib/utils'

import type { FunnelStep, InsightLead } from '../rules'

/**
 * "Ver leads" do degrau clicado. Cada linha abre a conversa na Inbox
 * (`/inbox?c=<id>`) — o caminho que o resto do CRM já usa para deep
 * link (`conversation-list`, `deal-card`, notificações).
 *
 * A lista vem do RPC já recortada pelo degrau: o "Ver leads" de
 * "Venda" lista quem fechou, não quem chegou.
 */
export function LeadsSheet({
  open,
  onOpenChange,
  step,
  leads,
  loading,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  step: FunnelStep
  leads: InsightLead[]
  loading: boolean
}) {
  const t = useTranslations('Dashboard.insights.leads')
  const tStep = useTranslations('Dashboard.insights.funnel.label')
  const tGroup = useTranslations('Dashboard.insights.group')
  const format = useFormatter()
  const router = useRouter()

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        <SheetHeader className="border-b border-border px-4 py-4">
          <SheetTitle>{t('title', { step: tStep(step) })}</SheetTitle>
          <SheetDescription>{t('description', { step: tStep(step) })}</SheetDescription>
        </SheetHeader>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden />
              {t('loading')}
            </div>
          ) : leads.length === 0 ? (
            <div className="px-4 py-16 text-center text-sm text-muted-foreground">
              <p>{t('empty')}</p>
              <p className="mt-1 text-xs text-muted-foreground/80">{t('emptyHint')}</p>
            </div>
          ) : (
            <ul className="divide-y divide-border">
              {leads.map((lead) => (
                <li key={lead.conversationId}>
                  <button
                    type="button"
                    onClick={() => {
                      onOpenChange(false)
                      router.push(`/inbox?c=${lead.conversationId}`)
                    }}
                    className="flex w-full items-start justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">
                        {lead.name?.trim() || t('unnamed')}
                      </p>
                      <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
                        <Phone className="size-3" aria-hidden />
                        {lead.phone || t('noPhone')}
                      </p>
                      <p className="mt-1 text-[11px] text-muted-foreground/80">
                        {t('arrivedAt', {
                          date: format.dateTime(new Date(lead.arrivedAt), {
                            day: '2-digit',
                            month: 'short',
                            year: 'numeric',
                          }),
                        })}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <span
                        className={cn(
                          'rounded-full px-1.5 py-0.5 text-[10px] font-medium',
                          lead.group === 'new'
                            ? 'bg-primary/12 text-primary'
                            : 'bg-muted text-muted-foreground',
                        )}
                      >
                        {tGroup(lead.group)}
                      </span>
                      {lead.initiatedByUs ? (
                        <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          {t('initiatedByUs')}
                        </span>
                      ) : null}
                      <ArrowUpRight className="mt-1 size-3.5 text-muted-foreground" aria-hidden />
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {leads.length >= 50 ? (
          <p className="border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
            {t('capped', { count: format.number(leads.length) })}
          </p>
        ) : null}

        <div className="border-t border-border px-4 py-2">
          <p className="flex items-center gap-1 text-[11px] text-muted-foreground">
            <MessageSquare className="size-3" aria-hidden />
            {t('hint')}
          </p>
        </div>
      </SheetContent>
    </Sheet>
  )
}
