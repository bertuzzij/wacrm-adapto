'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Lock } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useEntitlements } from './context';
import { MODULE_META, PLAN_META, requiredModuleForPath } from './modules';

/**
 * Bloqueia acesso direto via URL a módulos não incluídos no plano da
 * instituição sem exigir alterações nos arquivos `page.tsx` do upstream.
 */
export function ModuleRouteGuard({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { plan, loading, hasModule } = useEntitlements();
  const t = useTranslations('Entitlements');

  const required = requiredModuleForPath(pathname);
  if (!required) {
    return <>{children}</>;
  }

  if (loading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <div className="h-7 w-7 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }

  if (!hasModule(required)) {
    const moduleMeta = MODULE_META[required];
    const currentPlanMeta = PLAN_META[plan];
    const minPlanMeta = PLAN_META[moduleMeta.minPlan];

    return (
      <div className="mx-auto flex max-w-lg items-center justify-center py-12">
        <Card className="w-full border-border bg-card text-center">
          <CardHeader className="items-center">
            <div className="mb-2 flex size-12 items-center justify-center rounded-xl bg-muted text-muted-foreground">
              <Lock className="size-6" />
            </div>
            <CardTitle className="text-lg text-foreground">
              {t('lockedTitle', { module: moduleMeta.label })}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {t('lockedDescription', {
                currentPlan: currentPlanMeta.label,
                minPlan: minPlanMeta.label,
              })}
            </p>
            <p className="text-xs text-muted-foreground">
              {t('lockedContactAdmin')}
            </p>
            <div className="pt-2">
              <Link href="/dashboard">
                <Button variant="default">{t('backToDashboard')}</Button>
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return <>{children}</>;
}
