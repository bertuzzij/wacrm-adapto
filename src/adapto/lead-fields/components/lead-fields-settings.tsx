'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  EyeOff,
  GripVertical,
  Loader2,
  Pencil,
  Plus,
} from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';

import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { useCan } from '@/hooks/use-can';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  FIELD_TYPE_LABELS,
  compareLeadFields,
  normalizeFieldType,
  readChoices,
  sanitizeChoices,
} from '../rules';
import type { LeadField } from '../types';
import { invalidateLeadFieldsCatalog } from '../use-lead-fields-catalog';
import {
  LeadFieldEditorDialog,
  type LeadFieldDraft,
} from './lead-field-editor-dialog';

const FIELD_SELECT =
  'id, account_id, user_id, field_name, field_type, field_options, section, sort_order, is_required, is_active, show_in_inbox, placeholder, help_text, applies_to, created_at';

/**
 * Configurações → Dados do lead.
 *
 * Duas listas: campos ativos (com drag para reordenar) e arquivados.
 *
 * ARQUIVAR em vez de excluir é a regra do módulo: excluir
 * `custom_fields` leva junto, em cascata, o valor de todo contato —
 * e o histórico comercial é justamente o que não se pode perder por
 * um clique errado. A exclusão definitiva existe, mas fica num
 * botão separado, dentro dos arquivados, e avisa quantos valores
 * serão apagados antes de agir.
 */
export function LeadFieldsSettings({
  /** Esconde título/descrição quando embutido num diálogo que já os tem. */
  embedded = false,
}: {
  embedded?: boolean;
} = {}) {
  const t = useTranslations('Settings.leadFields');
  const { accountId, user } = useAuth();
  const canEdit = useCan('edit-settings');

  const [fields, setFields] = useState<LeadField[]>([]);
  const [loading, setLoading] = useState(true);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<LeadField | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<LeadField | null>(null);
  const [deleteCount, setDeleteCount] = useState<number | null>(null);

  const load = useCallback(async () => {
    if (!accountId) return;
    setLoading(true);
    const supabase = createClient();
    const { data, error } = await supabase
      .from('custom_fields')
      .select(FIELD_SELECT)
      .order('sort_order', { ascending: true })
      .order('field_name', { ascending: true });

    if (error) {
      toast.error(t('loadFailed'));
      setLoading(false);
      return;
    }

    const rows = ((data ?? []) as Array<Record<string, unknown>>).map(
      (row) =>
        ({
          ...row,
          field_type: normalizeFieldType(row.field_type),
          is_active: row.is_active !== false,
          show_in_inbox: row.show_in_inbox !== false,
          sort_order: typeof row.sort_order === 'number' ? row.sort_order : 0,
        }) as LeadField,
    );

    invalidateLeadFieldsCatalog(accountId);
    setFields(rows);
    setLoading(false);
  }, [accountId, t]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const activeFields = useMemo(
    () => fields.filter((f) => f.is_active).sort(compareLeadFields),
    [fields],
  );
  const archivedFields = useMemo(
    () => fields.filter((f) => !f.is_active).sort(compareLeadFields),
    [fields],
  );

  const sections = useMemo(
    () =>
      Array.from(
        new Set(fields.map((f) => (f.section ?? '').trim()).filter(Boolean)),
      ),
    [fields],
  );

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  /**
   * Reordenação: grava o `sort_order` de TODOS os ativos de uma vez,
   * porque os valores existentes nasceram 0 e gravar só uma linha
   * deixa a lista inconsistente para os outros membros da conta.
   */
  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    if (!canEdit) return;

    const oldIndex = activeFields.findIndex((f) => f.id === active.id);
    const newIndex = activeFields.findIndex((f) => f.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;

    const reordered = arrayMove(activeFields, oldIndex, newIndex);
    const withOrder = reordered.map((field, index) => ({ ...field, sort_order: index }));

    setFields((prev) => {
      const byId = new Map(withOrder.map((f) => [f.id, f]));
      return prev.map((f) => byId.get(f.id) ?? f);
    });

    const supabase = createClient();
    const updates = withOrder.map((field) =>
      supabase
        .from('custom_fields')
        .update({ sort_order: field.sort_order })
        .eq('id', field.id),
    );

    const results = await Promise.all(updates);
    if (results.some((r) => r.error)) {
      toast.error(t('reorderFailed'));
      await load();
      return;
    }
    toast.success(t('reordered'));
  };

  const handleSave = async (draft: LeadFieldDraft): Promise<boolean> => {
    if (!accountId || !user) {
      toast.error(t('noAccount'));
      return false;
    }
    const supabase = createClient();

    const payload = {
      field_name: draft.field_name,
      field_type: draft.field_type,
      field_options: sanitizeChoices(draft.choices)
        ? { choices: sanitizeChoices(draft.choices) }
        : null,
      section: draft.section || null,
      placeholder: draft.placeholder || null,
      help_text: draft.help_text || null,
      is_required: draft.is_required,
      show_in_inbox: draft.show_in_inbox,
    };

    if (editing) {
      const { error } = await supabase
        .from('custom_fields')
        .update(payload)
        .eq('id', editing.id);
      if (error) {
        toast.error(t('saveFailed'));
        return false;
      }
      toast.success(t('updated', { name: draft.field_name }));
      await load();
      return true;
    }

    const nextOrder =
      activeFields.length === 0
        ? 0
        : Math.max(...activeFields.map((f) => f.sort_order)) + 1;

    const { error } = await supabase.from('custom_fields').insert({
      ...payload,
      user_id: user.id,
      account_id: accountId,
      sort_order: nextOrder,
      is_active: true,
      applies_to: 'contact',
    });

    if (error) {
      // 23505 não existe para custom_fields (sem unique), então a
      // causa mais provável aqui é RLS: conta sem papel admin.
      toast.error(t('saveFailed'));
      return false;
    }

    toast.success(t('created', { name: draft.field_name }));
    await load();
    return true;
  };

  const setActive = async (field: LeadField, active: boolean) => {
    if (!canEdit) return;
    setBusyId(field.id);
    const supabase = createClient();
    const { error } = await supabase
      .from('custom_fields')
      .update({ is_active: active })
      .eq('id', field.id);
    setBusyId(null);

    if (error) {
      toast.error(active ? t('restoreFailed') : t('archiveFailed'));
      return;
    }
    toast.success(active ? t('restored', { name: field.field_name }) : t('archived', { name: field.field_name }));
    await load();
  };

  /** Antes de apagar de vez, conta quantos valores existem para o campo. */
  const openDelete = async (field: LeadField) => {
    setDeleteTarget(field);
    setDeleteCount(null);
    const supabase = createClient();
    const { count } = await supabase
      .from('contact_custom_values')
      .select('id', { count: 'exact', head: true })
      .eq('custom_field_id', field.id);
    setDeleteCount(count ?? 0);
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setBusyId(deleteTarget.id);
    const supabase = createClient();
    const { error } = await supabase
      .from('custom_fields')
      .delete()
      .eq('id', deleteTarget.id);
    setBusyId(null);

    if (error) {
      toast.error(t('deleteFailed'));
      return;
    }
    toast.success(t('deleted', { name: deleteTarget.field_name }));
    setDeleteTarget(null);
    setDeleteCount(null);
    await load();
  };

  if (!canEdit) {
    return (
      <section className="max-w-3xl">
        <p className="text-sm text-muted-foreground">{t('adminOnly')}</p>
      </section>
    );
  }

  return (
    <section className="max-w-3xl space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        {embedded ? null : (
          <div className="min-w-0">
            <h2 className="text-lg font-semibold tracking-tight text-foreground">
              {t('title')}
            </h2>
            <p className="mt-1 max-w-[62ch] text-sm text-muted-foreground">
              {t('description')}
            </p>
          </div>
        )}
        <Button
          onClick={() => {
            setEditing(null);
            setEditorOpen(true);
          }}
          className="shrink-0 gap-1.5 bg-primary text-primary-foreground hover:bg-primary/90"
        >
          <Plus className="h-4 w-4" />
          {t('newField')}
        </Button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t('loading')}
        </div>
      ) : activeFields.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border px-4 py-10 text-center">
          <p className="text-sm font-medium text-foreground">{t('emptyTitle')}</p>
          <p className="mx-auto mt-1 max-w-[46ch] text-xs text-muted-foreground">
            {t('emptyDescription')}
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center justify-between px-1">
            <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
              {t('activeFields', { count: activeFields.length })}
            </span>
            <span className="text-[10px] text-muted-foreground">
              {t('dragHint')}
            </span>
          </div>

          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={(event) => void handleDragEnd(event)}
          >
            <SortableContext
              items={activeFields.map((f) => f.id)}
              strategy={verticalListSortingStrategy}
            >
              <div className="space-y-1.5">
                {activeFields.map((field) => (
                  <SortableFieldRow
                    key={field.id}
                    field={field}
                    busy={busyId === field.id}
                    onEdit={() => {
                      setEditing(field);
                      setEditorOpen(true);
                    }}
                    onArchive={() => void setActive(field, false)}
                    t={t}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        </div>
      )}

      {/* Arquivados: separados, recolhidos por padrão. */}
      {archivedFields.length > 0 ? (
        <div className="space-y-2 border-t border-border pt-3">
          <button
            type="button"
            onClick={() => setShowArchived((prev) => !prev)}
            aria-expanded={showArchived}
            className="flex w-full items-center justify-between rounded px-1 py-1 text-left text-[11px] font-semibold tracking-wider text-muted-foreground uppercase transition-colors hover:text-foreground"
          >
            <span>{t('archivedFields', { count: archivedFields.length })}</span>
            <span className="text-[10px] font-normal normal-case">
              {showArchived ? t('hide') : t('show')}
            </span>
          </button>

          {showArchived ? (
            <div className="space-y-1.5">
              <p className="px-1 text-[10px] text-muted-foreground">
                {t('archivedHint')}
              </p>
              {archivedFields.map((field) => (
                <div
                  key={field.id}
                  className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/40 px-3 py-2"
                >
                  <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground line-through">
                    {field.field_name}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busyId === field.id}
                    onClick={() => void setActive(field, true)}
                    className="h-7 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                  >
                    <ArchiveRestore className="h-3 w-3" />
                    {t('restore')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    disabled={busyId === field.id}
                    onClick={() => void openDelete(field)}
                    className="shrink-0 text-muted-foreground hover:text-red-400"
                    title={t('deleteForever')}
                  >
                    <Archive className="h-3 w-3" />
                  </Button>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <LeadFieldEditorDialog
        open={editorOpen}
        onOpenChange={setEditorOpen}
        field={editing}
        existingNames={fields
          .filter((f) => f.id !== editing?.id)
          .map((f) => f.field_name)}
        existingSections={sections}
        onSave={handleSave}
      />

      {/* Exclusão definitiva: separada, com contagem explícita. */}
      {deleteTarget ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-border bg-popover p-4 text-popover-foreground">
            <h3 className="text-sm font-semibold">
              {t('deleteForeverTitle', { name: deleteTarget.field_name })}
            </h3>
            <p className="mt-2 text-xs text-muted-foreground">
              {deleteCount === null
                ? t('counting')
                : deleteCount === 0
                  ? t('deleteNoValues')
                  : t('deleteValuesCount', { count: deleteCount })}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteCount(null);
                }}
                className="border-border"
              >
                {t('cancel')}
              </Button>
              <Button
                variant="destructive"
                disabled={busyId === deleteTarget.id}
                onClick={() => void confirmDelete()}
              >
                {busyId === deleteTarget.id ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : null}
                {t('deleteForever')}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function SortableFieldRow({
  field,
  busy,
  onEdit,
  onArchive,
  t,
}: {
  field: LeadField;
  busy: boolean;
  onEdit: () => void;
  onArchive: () => void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  t: any;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: field.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  const choices = readChoices(field);

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="flex items-center gap-2 rounded-lg border border-border bg-muted/70 px-2 py-2"
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        className="shrink-0 cursor-grab touch-none text-muted-foreground hover:text-foreground active:cursor-grabbing"
        aria-label={t('dragToReorder')}
      >
        <GripVertical className="h-4 w-4" />
      </button>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-sm font-medium text-foreground">
            {field.field_name}
          </span>
          {field.is_required ? (
            <span className="shrink-0 rounded bg-destructive/15 px-1 text-[9px] font-semibold text-destructive">
              {t('requiredBadge')}
            </span>
          ) : null}
          {!field.show_in_inbox ? (
            <EyeOff
              className="h-3 w-3 shrink-0 text-muted-foreground"
              aria-label={t('hiddenInInbox')}
            />
          ) : null}
        </div>
        <p className="truncate text-[10px] text-muted-foreground">
          {FIELD_TYPE_LABELS[normalizeFieldType(field.field_type)]}
          {field.section ? ` · ${field.section}` : ''}
          {choices.length > 0 ? ` · ${choices.length}` : ''}
        </p>
      </div>

      <Button
        variant="ghost"
        size="icon-sm"
        disabled={busy}
        onClick={onEdit}
        className="shrink-0 text-muted-foreground hover:text-foreground"
        title={t('edit')}
      >
        <Pencil className="h-3 w-3" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={busy}
        onClick={onArchive}
        className="shrink-0 text-muted-foreground hover:text-foreground"
        title={t('archive')}
      >
        {busy ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          <Archive className="h-3 w-3" />
        )}
      </Button>
    </div>
  );
}

export { cn };
