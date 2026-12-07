// ============================================================
// Regras de exibição do painel de gestão para adaptações da conta.
//
// Duas decisões por conta alteram o que o painel deve mostrar e para
// onde seus atalhos devem levar:
//
//   - `enforceMessagingWindow`: quando desligada (modo WAHA), não
//     existe janela gratuita de 24h da Meta — esconder o card e o
//     selo na fila evita mostrar um alerta que não se aplica.
//   - `waitingOnlyUnread`: quando ligada, "Aguardando resposta" conta
//     só conversas não lidas; clicar no card leva ao filtro `unread`
//     da inbox em vez de `waiting`, mantendo painel e inbox coerentes.
//
// Módulo puro, testável sem React e sem rede.
// ============================================================

import type { DashboardOverview, QueueItem } from '@/lib/dashboard/overview';

/** O card "Janelas de resposta fechando" deve aparecer no painel? */
export function showWindowClosingCard(enforceMessagingWindow?: boolean): boolean {
  // Ausente = payload anterior à migração 075; preserva comportamento padrão.
  return enforceMessagingWindow !== false;
}

/** O selo "Janela fecha em …" deve aparecer nos itens da fila de respostas? */
export function shouldShowQueueWindowBadge(
  enforceMessagingWindow: boolean | undefined,
  windowLeftMinutes: number,
  warningThresholdMinutes: number,
): boolean {
  if (!showWindowClosingCard(enforceMessagingWindow)) return false;
  return windowLeftMinutes > 0 && windowLeftMinutes <= warningThresholdMinutes;
}

/** Rota da inbox ao clicar em "Aguardando resposta" / "Abrir caixa de entrada". */
export function waitingQueueHref(waitingOnlyUnread?: boolean): string {
  return waitingOnlyUnread ? '/inbox?filter=unread' : '/inbox?filter=waiting';
}

export type ReplyQueueView = 'unread' | 'unanswered';

/** Visão inicial do card "Fila de respostas" conforme a regra da conta. */
export function defaultReplyQueueView(waitingOnlyUnread?: boolean): ReplyQueueView {
  return waitingOnlyUnread ? 'unread' : 'unanswered';
}

/**
 * O seletor rápido ("Não lidas" / "Sem resposta") só faz sentido quando a
 * conta usa a regra de apenas não lidas e o payload já traz `queueUnanswered`
 * (migração 091+).
 */
export function canToggleReplyQueueView(
  data: Pick<DashboardOverview, 'waitingOnlyUnread' | 'attention'> | null | undefined,
): boolean {
  if (!data?.waitingOnlyUnread) return false;
  return Array.isArray(data.attention.queueUnanswered);
}

/**
 * Quantas conversas abertas sem resposta ficam ocultas pela regra
 * `waitingOnlyUnread = true` (já foram abertas/lidas, mas ninguém respondeu).
 */
export function hiddenUnansweredCount(
  data: Pick<DashboardOverview, 'waitingOnlyUnread' | 'attention'> | null | undefined,
): number {
  if (!data?.waitingOnlyUnread) return 0;
  const total = data.attention.waitingUnanswered;
  if (typeof total !== 'number') return 0;
  return Math.max(0, total - data.attention.waiting);
}

/**
 * Resolve os itens exibidos na Fila de respostas e o link correspondente da
 * caixa de entrada para a visão selecionada no card.
 */
export function resolveReplyQueue(
  data: Pick<DashboardOverview, 'waitingOnlyUnread' | 'attention'>,
  view: ReplyQueueView,
): { items: QueueItem[]; inboxHref: string } {
  if (data.waitingOnlyUnread && view === 'unanswered' && Array.isArray(data.attention.queueUnanswered)) {
    return {
      items: data.attention.queueUnanswered,
      inboxHref: '/inbox?filter=waiting',
    };
  }
  return {
    items: data.attention.queue,
    inboxHref: waitingQueueHref(data.waitingOnlyUnread),
  };
}
