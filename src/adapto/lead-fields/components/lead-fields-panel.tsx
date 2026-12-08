'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Loader2,
  Settings,
  Sparkles,
} from 'lucide-react';
import { useTranslations } from 'next-intl';

import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { useCan } from '@/hooks/use-can';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import {
  buildPanelGroups,
  computeCompletion,
  isLeadFieldType,
  normalizeFieldType,
  planSingleFieldWrite,
  validateFieldValue,
} from '../rules';
import type { LeadField, LeadFieldScope, LeadFieldValues } from '../types';
import { LeadFieldInput } from './lead-field-input';

export interface LeadFieldsPanelProps {
  contactId: string;
  /** `contact` na Fase 1; `deal` na Fase 2. */
  scope?: LeadFieldScope;
  /**
   * `sidebar` é o layout compacto da Inbox; `card` é o da ficha do
   * contato. Mesmos campos, mesma ordem, mesmos controles.
   */
  variant?: 'sidebar' | 'card';
  /** Nome do contato — usado na mensagem de vazio, quando houver. */
  contactName?: string | null;
}

interface LoadedState {
  /** Contato a que este estado pertence. Ver `stateIsForContact`. */
  contactId: string | null;
  fields: LeadField[];
  values: LeadFieldValues;
}

const EMPTY: LoadedState = { contactId: null, fields: [], values: {} };

/**
 * Aba "Dados do lead": catálogo tipado + valores do contato.
 *
 * A leitura acontece uma vez por contato; cada campo grava sozinho no
 * `blur` (auto-save por campo), sem botão global "Salvar". Isso é
 * deliberado: numa ficha com 12 campos o agente esquece de salvar, e
 * um botão salvar-é-tudo também sobrescreve edição alheia em
 * andamento.
 *
 * O painel é somente leitura para `viewer` — a RLS de
 * `contact_custom_values` já barra a escrita, mas bloqueamos o
 * controle antes para não oferecer o que vai falhar.
 */
export function LeadFieldsPanel({
  contactId,
  scope = 'contact',
  variant = 'sidebar',
  contactName = null,
}: LeadFieldsPanelProps) {
  const t = useTranslations('Inbox.sidebar.leadFields');
  const tTypes = useTranslations('Inbox.sidebar.leadFields.errors');
  const { accountId, defaultCurrency } = useAuth();
  const canEdit = useCan('send-messages');
  const isAdmin = useCan('edit-settings');

  const [state, setState] = useState<LoadedState>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    if (!accountId || !contactId) return;
    setLoading(true);
    setLoadFailed(false);

    try {
      const supabase = createClient();
      const [fieldsRes, valuesRes] = await Promise.all([
        supabase
          .from('custom_fields')
          .select(
            'id, account_id, user_id, field_name, field_type, field_options, section, sort_order, is_required, is_active, show_in_inbox, placeholder, help_text, applies_to, created_at',
          )
          .order('sort_order', { ascending: true }),
        supabase
          .from('contact_custom_values')
          .select('custom_field_id, value')
          .eq('contact_id', contactId),
      ]);

      if (fieldsRes.error || valuesRes.error) {
        setLoadFailed(true);
        return;
      }

      // O banco é do upstream e `field_type` é TEXT sem CHECK: uma
      // linha vinda de outra versão pode trazer qualquer coisa. O
      // cast é seguro porque `normalizeFieldType` trata o resto.
      const fields = ((fieldsRes.data ?? []) as Array<Record<string, unknown>>).map(
        (row) =>
          ({
            ...row,
            field_type: normalizeFieldType(row.field_type),
            is_active: row.is_active !== false,
            show_in_inbox: row.show_in_inbox !== false,
            sort_order: typeof row.sort_order === 'number' ? row.sort_order : 0,
          }) as LeadField,
      );

      const values: LeadFieldValues = {};
      for (const row of (valuesRes.data ?? []) as Array<{
        custom_field_id: string;
        value: string | null;
      }>) {
        values[row.custom_field_id] = row.value ?? '';
      }

      setState({ contactId, fields, values });
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, [accountId, contactId]);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * O estado carregado pertence ao contato exibido?
   *
   * `load()` roda num efeito, ou seja DEPOIS do primeiro render em que
   * `contactId` mudou. Sem esta checagem, trocar de conversa mostraria
   * por um frame os dados do lead do contato anterior sob o nome do
   * novo — e um agente rápido pode editar o campo errado nesse
   * intervalo.
   */
  const stateIsForContact = state.contactId === contactId;
  const values = stateIsForContact ? state.values : EMPTY.values;
  const showLoading = loading || !stateIsForContact;

  const panelFields = useMemo(
    () => buildPanelGroups(state.fields, { scope }).flatMap((g) => g.fields),
    [state.fields, scope],
  );

  const groups = useMemo(
    () => buildPanelGroups(state.fields, { scope }),
    [state.fields, scope],
  );

  const completion = useMemo(
    () => computeCompletion(panelFields, values),
    [panelFields, values],
  );

  const handleCommit = useCallback(
    async (field: LeadField, raw: string): Promise<boolean> => {
      if (!canEdit) return false;

      const validation = validateFieldValue(field, raw);
      if (!validation.ok) {
        setErrors((prev) => ({
          ...prev,
          [field.id]: tTypes(validation.reason),
        }));
        return false;
      }

      setErrors((prev) => {
        if (!(field.id in prev)) return prev;
        const next = { ...prev };
        delete next[field.id];
        return next;
      });

      const plan = planSingleFieldWrite(contactId, field.id, validation.value);
      const supabase = createClient();

      try {
        if (plan.upserts.length > 0) {
          const { error } = await supabase
            .from('contact_custom_values')
            .upsert(plan.upserts, { onConflict: 'contact_id,custom_field_id' });
          if (error) throw error;
        }

        if (plan.clearedFieldIds.length > 0) {
          const { error } = await supabase
            .from('contact_custom_values')
            .delete()
            .eq('contact_id', contactId)
            .in('custom_field_id', plan.clearedFieldIds);
          if (error) throw error;
        }
      } catch {
        toast.error(t('saveFailed'));
        return false;
      }

      setState((prev) => ({
        ...prev,
        values: { ...prev.values, [field.id]: validation.value },
      }));
      return true;
    },
    [canEdit, contactId, t, tTypes],
  );

  if (showLoading) {
    return (
      <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        {t('loading')}
      </div>
    );
  }

  if (loadFailed) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-lg border border-border bg-muted/50 px-3 py-6 text-center">
        <AlertCircle className="h-4 w-4 text-destructive" />
        <p className="text-xs text-muted-foreground">{t('loadFailed')}</p>
        <button
          type="button"
          onClick={() => void load()}
          className="text-xs font-medium text-primary hover:underline"
        >
          {t('retry')}
        </button>
      </div>
    );
  }

  if (panelFields.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border px-3 py-6 text-center">
        <Sparkles className="h-4 w-4 text-muted-foreground" />
        <p className="text-xs text-muted-foreground">{t('empty')}</p>
        {isAdmin ? (
          <Link
            href="/settings?tab=lead-fields"
            className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
          >
            <Settings className="h-3 w-3" />
            {t('configure')}
          </Link>
        ) : null}
      </div>
    );
  }

  const isSidebar = variant === 'sidebar';

  return (
    <div className="space-y-3">
      {/* Progresso: o agente vê de imediato o que falta. */}
      <div className="flex items-center justify-between gap-2 px-1">
        <span className="text-[11px] font-medium text-muted-foreground">
          {t('progress', { filled: completion.filled, total: completion.total })}
        </span>
        {completion.missingRequired.length > 0 ? (
          <span
            className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-500"
            title={completion.missingRequired.join(', ')}
          >
            {t('missingRequired', { count: completion.missingRequired.length })}
          </span>
        ) : null}
      </div>

      {!canEdit ? (
        <p className="px-1 text-[10px] text-muted-foreground">{t('readOnly')}</p>
      ) : null}

      <div className={cn('space-y-3', isSidebar && 'space-y-2.5')}>
        {groups.map((group) => {
          // Grupo sem seção não tem cabeçalho: são campos soltos,
          // quase sempre obrigatórios do topo da ficha.
          const key = group.section ?? '__none__';
          const isCollapsed = collapsed[key] === true;
          const filledInGroup = group.fields.filter(
            (f) => values[f.id] && values[f.id].trim() !== '',
          ).length;

          return (
            <section key={key} className="space-y-2">
              {group.section ? (
                <button
                  type="button"
                  onClick={() =>
                    setCollapsed((prev) => ({ ...prev, [key]: !isCollapsed }))
                  }
                  aria-expanded={!isCollapsed}
                  className="flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left text-[10px] font-semibold tracking-wider text-muted-foreground uppercase transition-colors hover:text-foreground"
                >
                  {isCollapsed ? (
                    <ChevronRight className="h-3 w-3 shrink-0" />
                  ) : (
                    <ChevronDown className="h-3 w-3 shrink-0" />
                  )}
                  <span className="min-w-0 flex-1 truncate">{group.section}</span>
                  <span className="shrink-0 font-normal tabular-nums normal-case">
                    {filledInGroup}/{group.fields.length}
                  </span>
                </button>
              ) : null}

              {!isCollapsed ? (
                <div className="space-y-2">
                  {group.fields.map((field) => (
                    <LeadFieldInput
                      key={field.id}
                      field={field}
                      value={values[field.id] ?? ''}
                      onCommit={(next) => handleCommit(field, next)}
                      disabled={!canEdit}
                      error={errors[field.id] ?? null}
                      currency={defaultCurrency}
                    />
                  ))}
                </div>
              ) : null}
            </section>
          );
        })}
      </div>

      {contactName && isSidebar ? (
        <p className="px-1 text-[10px] text-muted-foreground">
          {t('sharedAcrossTeam')}
        </p>
      ) : null}
    </div>
  );
}

export { isLeadFieldType };
