'use client';

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { useTranslations } from 'next-intl';
import { LeadFieldsSettings } from '@/adapto/lead-fields/components/lead-fields-settings';

interface CustomFieldsManagerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Dialog do catálogo de campos, aberto pela página de Contatos.
 *
 * Renderiza o MESMO `<LeadFieldsSettings>` de Configurações → Dados do
 * lead. Antes ele apontava para um `CustomFieldsPanel` local, que só
 * criava campo de texto livre — um campo cadastrado aqui não podia ser
 * uma lista ou uma data na Inbox. O painel antigo foi removido: dois
 * editores gravando a mesma tabela com semânticas diferentes é
 * exatamente o tipo de divergência que a unificação existe para evitar.
 *
 * O conteúdo do diálogo é desmontado ao fechar (Base UI), então ele
 * refaz a leitura a cada abertura.
 */
export function CustomFieldsManager({
  open,
  onOpenChange,
}: CustomFieldsManagerProps) {
  const t = useTranslations('Contacts.customFields');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="border-border bg-popover text-popover-foreground sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-popover-foreground">{t('title')}</DialogTitle>
          <DialogDescription className="text-muted-foreground">
            {t('desc')}
          </DialogDescription>
        </DialogHeader>
        <LeadFieldsSettings embedded />
      </DialogContent>
    </Dialog>
  );
}
