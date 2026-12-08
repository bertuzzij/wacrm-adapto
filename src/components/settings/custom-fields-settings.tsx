'use client';

import Link from 'next/link';
import { ArrowRight, Shield, SlidersHorizontal } from 'lucide-react';

import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { useTranslations } from 'next-intl';
import { useAuth } from '@/hooks/use-auth';
import { LeadFieldsSettings } from '@/adapto/lead-fields/components/lead-fields-settings';
import { SettingsChip } from './settings-chip';

/**
 * Settings → Custom fields card. Manages the account-wide contact
 * field catalogue — the same catalogue the Inbox sidebar's "Lead
 * data" tab renders.
 *
 * Antes, este cartão renderizava o `CustomFieldsPanel` do upstream
 * (só texto livre, sem tipo/seção/ordem). Foram unificados: um campo
 * cadastrado no diálogo de Contatos, aqui ou em "Dados do lead" é o
 * MESMO registro, e os três editam com o mesmo formulário.
 * Writes are admin-gated by the caller and enforced by `custom_fields`
 * RLS.
 */
export function CustomFieldsSettings() {
  const t = useTranslations('Settings.tagsAndFields');
  const { accountId } = useAuth();

  return (
    <div className="space-y-3">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-foreground">
            <SlidersHorizontal className="size-4 text-primary" />
            {t('fieldsTitle')}
            <SettingsChip variant="admin" className="font-medium">
              <Shield />
              {t('adminRole')}
            </SettingsChip>
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            {t('fieldsDesc')}
          </CardDescription>
          <Link
            href="/settings?tab=lead-fields"
            className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
          >
            {t('openLeadFieldsEditor')}
            <ArrowRight className="size-3" />
          </Link>
        </CardHeader>
      </Card>

      {/* O editor completo. Mantém a mesma tela acessível pelo diálogo
          de Contatos e pela aba dedicada, sem duplicar formulário. */}
      <div key={accountId ?? 'no-account'}>
        <LeadFieldsSettings />
      </div>
    </div>
  );
}
