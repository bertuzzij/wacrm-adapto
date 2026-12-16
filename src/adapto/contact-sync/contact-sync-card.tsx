'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Loader2, Users } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/use-auth';

/**
 * Botão e resultado da sincronização de nome/foto de contatos.
 *
 * Não pertence a um gateway específico: o endpoint
 * `/api/adapto/contacts/sync` resolve o gateway ativo da conta (WAHA ou
 * AstraCalls). Era renderizado só dentro do card do WAHA conectado, o que
 * escondia a ação inteira para contas no AstraCalls.
 */
export function ContactSyncCard({ className }: { className?: string }) {
  const t = useTranslations('Settings.waha');
  const { canEditSettings } = useAuth();

  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<{
    examined: number;
    nameUpdated: number;
    photoUpdated: number;
    withoutPhoto: number;
    namePreserved: number;
    failed: number;
    firstError: string | null;
  } | null>(null);

  if (!canEditSettings) return null;

  const handleSyncContacts = async () => {
    setSyncing(true);
    setSyncResult(null);
    try {
      const res = await fetch('/api/adapto/contacts/sync', { method: 'POST' });
      const json = (await res.json()) as {
        error?: string;
        examined?: number;
        nameUpdated?: number;
        photoUpdated?: number;
        withoutPhoto?: number;
        namePreserved?: number;
        failed?: number;
        firstError?: string | null;
      };
      if (!res.ok) {
        toast.error(t('syncError'));
        return;
      }
      setSyncResult({
        examined: json.examined ?? 0,
        nameUpdated: json.nameUpdated ?? 0,
        photoUpdated: json.photoUpdated ?? 0,
        withoutPhoto: json.withoutPhoto ?? 0,
        namePreserved: json.namePreserved ?? 0,
        failed: json.failed ?? 0,
        firstError: json.firstError ?? null,
      });
      toast.success(t('syncDone'));
    } catch {
      toast.error(t('syncError'));
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className={className}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">
            {t('syncTitle')}
          </p>
          <p className="text-xs text-muted-foreground">{t('syncDesc')}</p>
        </div>
        <Button
          onClick={handleSyncContacts}
          disabled={syncing}
          size="sm"
          variant="outline"
        >
          {syncing ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />
          ) : (
            <Users className="mr-2 h-4 w-4" aria-hidden />
          )}
          {syncing ? t('syncing') : t('syncAction')}
        </Button>
      </div>

      {syncResult ? (
        <div className="mt-3 space-y-1 rounded-lg border border-border bg-muted/20 p-3 text-xs text-muted-foreground">
          <p className="font-medium text-foreground">
            {t('syncResultTitle')}
          </p>
          <p>{t('syncResultExamined', { count: syncResult.examined })}</p>
          <p>{t('syncResultNames', { count: syncResult.nameUpdated })}</p>
          <p>{t('syncResultPhotos', { count: syncResult.photoUpdated })}</p>
          {syncResult.withoutPhoto > 0 ? (
            <p>{t('syncResultNoPhoto', { count: syncResult.withoutPhoto })}</p>
          ) : null}
          {syncResult.namePreserved > 0 ? (
            <p>
              {t('syncResultPreserved', { count: syncResult.namePreserved })}
            </p>
          ) : null}
          {syncResult.failed > 0 ? (
            <p className="text-destructive">
              {t('syncResultFailed', { count: syncResult.failed })}
              {syncResult.firstError ? ` — ${syncResult.firstError}` : ''}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
