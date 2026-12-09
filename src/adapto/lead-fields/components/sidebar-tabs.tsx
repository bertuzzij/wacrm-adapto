'use client';

import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { MessageSquareText, User, Sparkles } from 'lucide-react';

import { cn } from '@/lib/utils';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

export interface ContactSidebarTabsProps {
  /** Conteúdo atual da barra lateral, intacto. */
  contactTab: ReactNode;
  /** Aba "Dados do lead" — só é montada quando há contato ativo. */
  leadTab?: ReactNode;
  /**
   * Quantos campos do lead estão preenchidos, para o selo na aba.
   * `null` esconde o selo (ainda carregando ou sem catálogo).
   */
  leadBadge?: string | null;
  /** Rótulo curto da aba de contato, quando o catálogo existe. */
  showContactTabLabel?: boolean;
  /**
   * Aba "Respostas" — variáveis que os fluxos capturaram para este
   * contato. Independente do catálogo de campos: uma conta sem "Dados
   * do lead" ainda pode ter fluxos com `collect_input`, então esta aba
   * aparece sozinha quando é passada.
   */
  answersTab?: ReactNode;
  /** Quantas respostas, para o selo. `null`/ausente esconde. */
  answersBadge?: string | null;
}

/**
 * Casca de abas da barra lateral da Inbox.
 *
 * Existe como componente próprio (em vez de `<Tabs>` direto no
 * `contact-sidebar.tsx`, que é arquivo do upstream) para manter o
 * diff contra o upstream em uma linha de import + um wrapper. Se um
 * dia a barra ganhar mais uma aba (ex.: "Ficha do negócio" na Fase
 * 2), ela entra aqui e o arquivo do upstream não muda de novo.
 */
export function ContactSidebarTabs({
  contactTab,
  leadTab,
  leadBadge = null,
  showContactTabLabel = false,
  answersTab,
  answersBadge = null,
}: ContactSidebarTabsProps) {
  const t = useTranslations('Inbox.sidebar.leadFields');

  // Sem nenhuma aba extra, a barra volta ao layout antigo — uma casca
  // de abas com um único painel só ocuparia altura.
  if (!leadTab && !answersTab) {
    return <>{contactTab}</>;
  }

  return (
    <Tabs defaultValue="contact" className="flex h-full min-h-0 flex-col gap-0">
      <TabsList
        variant="line"
        className="mx-0 h-9 w-full shrink-0 justify-start gap-1 border-b border-border px-2"
      >
        <TabsTrigger
          value="contact"
          className={cn(
            'h-7 gap-1 px-2 text-[11px] font-medium',
            'data-active:text-primary',
          )}
        >
          <User className="h-3 w-3" />
          {showContactTabLabel ? t('tabContact') : null}
        </TabsTrigger>
        {leadTab ? (
          <TabsTrigger
            value="lead"
            className="h-7 gap-1 px-2 text-[11px] font-medium data-active:text-primary"
          >
            <Sparkles className="h-3 w-3" />
            {t('tabLead')}
            {leadBadge ? (
              <span className="ml-0.5 rounded-full bg-primary/15 px-1 text-[9px] font-semibold text-primary tabular-nums">
                {leadBadge}
              </span>
            ) : null}
          </TabsTrigger>
        ) : null}
        {answersTab ? (
          <TabsTrigger
            value="answers"
            className="h-7 gap-1 px-2 text-[11px] font-medium data-active:text-primary"
          >
            <MessageSquareText className="h-3 w-3" />
            {t('tabAnswers')}
            {answersBadge ? (
              <span className="ml-0.5 rounded-full bg-primary/15 px-1 text-[9px] font-semibold text-primary tabular-nums">
                {answersBadge}
              </span>
            ) : null}
          </TabsTrigger>
        ) : null}
      </TabsList>

      {/* `keepMounted` na aba de contato: sem isso o Base UI desmonta o
          painel ao trocar de aba e o agente perde a posição de scroll
          (o histórico de notas/negócios é longo). A aba do lead NÃO é
          mantida montada — ela carrega dados e deve ser preguiçosa. */}
      <TabsContent
        value="contact"
        keepMounted
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
      >
        {contactTab}
      </TabsContent>

      {leadTab ? (
        <TabsContent
          value="lead"
          className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
        >
          <div className="min-w-0 p-4">{leadTab}</div>
        </TabsContent>
      ) : null}

      {answersTab ? (
        <TabsContent
          value="answers"
          className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
        >
          <div className="min-w-0 p-4">{answersTab}</div>
        </TabsContent>
      ) : null}
    </Tabs>
  );
}
